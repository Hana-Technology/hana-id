// createSodaxSuiProvider (createSuiProvider with a node stand-in; the Solana and Sui providers design, part 4): Sodax's
// ISuiWalletProvider over the real hana.sui, a vault that decides as the vault does and the real @mysten/sui building
// offline. signAndExecuteTxn takes the wallet-list entry's path (sui-sign.ts signSuiAppTransaction), then executes;
// viewContract and getCoins only read. Each refusal: its reason, the existing words, nothing asked of the vault,
// nothing executed, the prepared window let go. The result mappers are checked against @sodax/types' own.
import { SUI_TRANSACTION_REFUSALS, SUI_TOKEN_REFUSALS, base64Decode, base64Encode, suiTransactionDigest } from '@hana-id/core';
import { HanaError } from '@hana-id/web';
import { Transaction } from '@mysten/sui/transactions';
import { verifyTransactionSignature } from '@mysten/sui/verify';
import { type ISuiWalletProvider, type SuiExecutionResult, type SuiPaginatedCoins, toSuiExecutionResult as sodaxExecutionResult, toSuiPaginatedCoins as sodaxPaginatedCoins } from '@sodax/types';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { MYSTEN_SUI_MISSING, mystenSuiLoader } from '../src/sui-peer.ts';
import { type SodaxSuiProviderDeps, SUI_GET_COINS_LIMIT, createSuiProvider, toSuiExecutionResult, toSuiPaginatedCoins } from '../src/sui-provider.ts';
import { SUI_NODE_TIMEOUT, SUI_NODE_TIMEOUT_MS, SUI_OFF_MESSAGE, type SuiLibrary } from '../src/sui-sign.ts';
import { type SodaxSuiProvider, createSodaxSuiProvider } from '../src/sui.ts';
import { rejection } from './helpers.ts';
import {
  FakeHana,
  FakeNode,
  FakeSuiVault,
  GRPC,
  NO_KEY,
  OTHER_KEY,
  OTHER_SUI,
  SIGNED_IN_OTHER,
  SUI,
  SUI_OFF,
  TOKEN_TYPE,
  gate,
  newTx,
  plainSend,
  sodaxDepositNative,
  sodaxDepositToken,
  sodaxSendMessage,
  suiAnswerTampers,
  tamperSuiAnswers,
  tokenSendBase64,
  wrap,
} from './sui-helpers.ts';

const NOT_OURS = 'The address is not the Journear Passport account';
const DISPOSED = 'This Journear Passport provider was disposed';
const WRONG_NETWORK = 'grpcUrl is not a Sui testnet node';

interface Executed {
  transaction: Uint8Array;
  signatures: string[];
}

/** The node stand-in with the provider's calls: execute, simulate and list coins, scripted per test. */
class ProviderNode {
  static executed: Executed[] = [];
  static execute: (o: Executed) => unknown = (o) => ({ $kind: 'Transaction', Transaction: { digest: suiTransactionDigest(o.transaction), signatures: o.signatures, status: { success: true, error: null } } });
  static executeGate: Promise<void> | null = null;
  static executeHang = 0;
  static simulated: { transaction: Transaction; include: unknown; checksEnabled: unknown }[] = [];
  static simulation: unknown = { $kind: 'Transaction', Transaction: {}, commandResults: [{ returnValues: [{ bcs: Uint8Array.of(1, 2, 3) }, { bcs: Uint8Array.of() }], mutatedReferences: [] }] };
  static listed: unknown[] = [];
  static coins: unknown = {
    objects: [
      { objectId: `0x${'e1'.repeat(32)}`, version: '12', digest: 'D1gest', owner: { $kind: 'AddressOwner', AddressOwner: SUI }, type: `0x2::coin::Coin<${TOKEN_TYPE}>`, balance: '700' },
      { objectId: `0x${'e2'.repeat(32)}`, version: '13', digest: 'D2gest', owner: { $kind: 'AddressOwner', AddressOwner: SUI }, type: `0x2::coin::Coin<${TOKEN_TYPE}>`, balance: '5' },
    ],
    hasNextPage: true,
    cursor: 'next-page',
  };

  readonly core: FakeNode['core'] & {
    executeTransaction(o: Executed): Promise<unknown>;
    simulateTransaction(o: { transaction: Transaction; include: unknown; checksEnabled: unknown }): Promise<unknown>;
    listCoins(o: unknown): Promise<unknown>;
  };

  constructor(options: { network: string; baseUrl: string }) {
    const base = new FakeNode(options);
    this.core = {
      getChainIdentifier: base.core.getChainIdentifier,
      executeTransaction: async (o) => {
        ProviderNode.executed.push({ transaction: Uint8Array.from(o.transaction), signatures: [...o.signatures] });
        if (ProviderNode.executeHang > 0) {
          ProviderNode.executeHang -= 1;
          return new Promise<never>(() => {});
        }
        if (ProviderNode.executeGate !== null) await ProviderNode.executeGate;
        return ProviderNode.execute(o);
      },
      simulateTransaction: async (o) => {
        ProviderNode.simulated.push(o);
        return ProviderNode.simulation;
      },
      listCoins: async (o) => {
        ProviderNode.listed.push(o);
        return ProviderNode.coins;
      },
    };
  }

  static reset(): void {
    FakeNode.reset();
    ProviderNode.executed = [];
    ProviderNode.execute = (o) => ({ $kind: 'Transaction', Transaction: { digest: suiTransactionDigest(o.transaction), signatures: o.signatures, status: { success: true, error: null } } });
    ProviderNode.executeGate = null;
    ProviderNode.executeHang = 0;
    ProviderNode.simulated = [];
    ProviderNode.listed = [];
  }
}

const LIB: SuiLibrary = Object.freeze({ Transaction, SuiGrpcClient: ProviderNode as never });

beforeEach(() => ProviderNode.reset());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(hana = new FakeHana(), deps: Partial<SodaxSuiProviderDeps> = {}) {
  const provider = createSuiProvider(hana.client as never, { network: 'testnet', grpcUrl: GRPC }, { loadSui: deps.loadSui ?? (async () => LIB) });
  return { hana, vault: hana.vault, provider };
}

async function refusal(p: Promise<unknown>): Promise<HanaError> {
  const e = await rejection(p);
  expect(e).toBeInstanceOf(HanaError);
  return e as HanaError;
}

describe('the provider', () => {
  it('fits Sodax’s ISuiWalletProvider (compile-time), is SUI and frozen', () => {
    expectTypeOf<SodaxSuiProvider>().toExtend<ISuiWalletProvider>();
    expectTypeOf<ReturnType<typeof createSodaxSuiProvider>>().toEqualTypeOf<SodaxSuiProvider>();
    expectTypeOf<SodaxSuiProvider['signAndExecuteTxn']>().returns.toEqualTypeOf<Promise<string>>();
    const { provider } = setup();
    expect(provider.chainType).toBe('SUI');
    expect(Object.isFrozen(provider)).toBe(true);
    expect(Object.keys(provider).sort()).toEqual(['chainType', 'dispose', 'getCoins', 'getWalletAddress', 'signAndExecuteTxn', 'viewContract']);
  });

  it.each([
    [[null, { network: 'testnet', grpcUrl: GRPC }], 'createSodaxSuiProvider takes the Journear Passport client (createHana)'],
    [[{ sui: {} }, { network: 'testnet', grpcUrl: GRPC }], 'createSodaxSuiProvider takes the Journear Passport client (createHana)'],
    [['hana', undefined], 'createSodaxSuiProvider takes { network, grpcUrl }'],
    [['hana', { network: 'devnet', grpcUrl: GRPC }], "network must be 'testnet' or 'mainnet'"],
    [['hana', { network: 'testnet' }], /grpcUrl/u],
    [['hana', { network: 'testnet', grpcUrl: 'ftp://x.test' }], /grpcUrl/u],
  ] as const)('checks the client and the config %#', ([h, config], message) => {
    const hana = h === 'hana' ? new FakeHana().client : h;
    expect(() => createSodaxSuiProvider(hana as never, config as never)).toThrow(message);
  });

  it('the entry’s provider loads the app’s @mysten/sui on first use only', async () => {
    const provider = createSodaxSuiProvider(new FakeHana().client as never, { network: 'testnet', grpcUrl: GRPC });
    expect(provider.chainType).toBe('SUI');
    provider.dispose();
  });
});

describe('getWalletAddress', () => {
  it('signs in in the call (so a click opens the window), then gives the Sui address', async () => {
    const hana = new FakeHana(undefined, null);
    const { provider } = setup(hana);
    const p = provider.getWalletAddress();
    expect(hana.login).toHaveBeenCalledTimes(1);
    await expect(p).resolves.toBe(SUI);
  });

  it('needs no public key (an older vault reports the address alone)', async () => {
    await expect(setup(new FakeHana(undefined, NO_KEY)).provider.getWalletAddress()).resolves.toBe(SUI);
  });

  it('where Sui is off: 4100 in hana.sui’s words', async () => {
    const hana = new FakeHana(undefined, SUI_OFF);
    hana.next = SUI_OFF;
    const e = await refusal(setup(hana).provider.getWalletAddress());
    expect([e.code, e.message]).toEqual([4100, SUI_OFF_MESSAGE]);
  });
});

// M4: a mainnet provider, for Journear's staff mainnet demo: a mainnet node, mainnet passed on, the vault decides.
describe('a mainnet provider', () => {
  const mainnet = (hana = new FakeHana()) => ({ hana, vault: hana.vault, provider: createSuiProvider(hana.client as never, { network: 'mainnet', grpcUrl: GRPC }, { loadSui: async () => LIB }) });

  it('a mainnet node: the node is made for mainnet, the vault asked for mainnet, its mainnet_not_allowed passed through, nothing executed', async () => {
    FakeNode.chainIdentifier = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
    const { provider, vault } = mainnet();
    const e = await refusal(provider.signAndExecuteTxn(wrap(plainSend())));
    expect([e.code, (e.data as { reason: string }).reason]).toEqual([4100, 'mainnet_not_allowed']);
    expect(vault.seen('sui_signTransaction').map((c) => c.params.network)).toEqual(['mainnet']);
    expect(FakeNode.made).toEqual([{ network: 'mainnet', baseUrl: GRPC }]);
    expect(ProviderNode.executed).toEqual([]);
  });

  it('in the staff demo (the vault allows it): signed for mainnet and executed', async () => {
    FakeNode.chainIdentifier = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
    const { provider, vault } = mainnet();
    vault.mainnetAllowed = true;
    const bytes = await plainSend().build();
    await expect(provider.signAndExecuteTxn(wrap(plainSend()))).resolves.toBe(suiTransactionDigest(bytes));
    expect(ProviderNode.executed).toHaveLength(1);
  });

  it('a testnet node: refused before the vault', async () => {
    const { provider, vault } = mainnet();
    const e = await refusal(provider.signAndExecuteTxn(wrap(plainSend())));
    expect([e.code, e.message]).toEqual([-32603, 'grpcUrl is not a Sui mainnet node']);
    expect(vault.calls).toEqual([]);
  });
});

describe('signAndExecuteTxn: what Journear signs', () => {
  it('a plain SUI send: the window opens in the call; built with the user as sender, signed, executed; the digest', async () => {
    const { provider, hana, vault } = setup();
    const p = provider.signAndExecuteTxn(wrap(plainSend({ sender: null })));
    expect(hana.prepareApproval).toHaveBeenCalledTimes(1);
    const digest = await p;
    const bytes = await plainSend().build();
    expect(vault.seen('sui_signTransaction')[0]!.params).toEqual({ network: 'testnet', transaction: base64Encode(bytes) });
    expect(ProviderNode.executed).toHaveLength(1);
    const [executed] = ProviderNode.executed;
    expect(executed!.transaction).toEqual(bytes);
    expect((await verifyTransactionSignature(bytes, executed!.signatures[0]!)).toSuiAddress()).toBe(SUI);
    expect(digest).toBe(suiTransactionDigest(bytes));
    expect(hana.tickets[0]!.cancel).not.toHaveBeenCalled();
    expect(FakeNode.made).toEqual([{ network: 'testnet', baseUrl: GRPC }]);
  });

  it('a token send in the one shape (hana.sui.tokenSend’s bytes, base64)', async () => {
    const { provider, hana } = setup();
    const b64 = tokenSendBase64(hana);
    const digest = await provider.signAndExecuteTxn(wrap(b64));
    expect(digest).toBe(suiTransactionDigest(base64Decode(b64)));
  });

  it('checks the node once, before the first build', async () => {
    const { provider } = setup();
    await provider.signAndExecuteTxn(wrap(plainSend()));
    await provider.signAndExecuteTxn(wrap(plainSend()));
    expect(FakeNode.asked).toBe(1);
    expect(ProviderNode.executed).toHaveLength(2);
  });
});

describe('signAndExecuteTxn: what is refused', () => {
  async function ruled(tx: Transaction | string, reason: string, hana = new FakeHana()) {
    const { provider, vault } = setup(hana);
    const e = await refusal(provider.signAndExecuteTxn(wrap(tx)));
    expect(e.code).toBe(4100);
    expect(e.data).toEqual({ reason, chain: 'sui' });
    expect(e.message).toBe(SUI_TRANSACTION_REFUSALS[reason as keyof typeof SUI_TRANSACTION_REFUSALS]);
    expect(vault.calls).toEqual([]);
    expect(ProviderNode.executed).toEqual([]);
    expect(hana.tickets).toHaveLength(1);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
  }

  it.each([
    ['a Sodax deposit of SUI (asset_manager::transfer)', sodaxDepositNative],
    ['a Sodax deposit of a token', sodaxDepositToken],
    ['a Sodax message (connection::send_message_ua)', sodaxSendMessage],
  ] as const)('%s: refused before the vault, in the existing words', async (_label, make) => {
    await ruled(make(), 'sui_move_call');
  });

  it.each([
    ['from another sender', () => plainSend({ sender: OTHER_SUI }), 'sui_other_sender'],
    ['with a sponsored fee', () => plainSend({ gasOwner: OTHER_SUI }), 'sui_sponsored'],
    ['to the user’s own address', () => plainSend({}, 5n, SUI), 'sui_send_to_self'],
    ['with nothing in it', () => newTx(), 'sui_not_a_send'],
  ] as const)('a transaction %s', async (_label, make, reason) => {
    await ruled(make(), reason);
  });

  it('the early refusal is the vault’s for each Sodax fixture (rule drift)', async () => {
    for (const make of [sodaxDepositNative, sodaxDepositToken, sodaxSendMessage]) {
      const vault = new FakeSuiVault();
      const late = await rejection(vault.request('sui_signTransaction', { network: 'testnet', transaction: base64Encode(await make().build()) }));
      expect((late.data as { reason: string }).reason).toBe('sui_move_call');
    }
  });

  it('a token send where the env’s check is off: the vault refuses; nothing executed; the window let go', async () => {
    const hana = new FakeHana();
    hana.vault.tokenSends = false;
    const { provider } = setup(hana);
    const e = await refusal(provider.signAndExecuteTxn(wrap(tokenSendBase64(hana))));
    expect(e).toMatchObject({ code: 4100, message: SUI_TOKEN_REFUSALS.sui_token_check_off, data: { reason: 'sui_token_check_off' } });
    expect(ProviderNode.executed).toEqual([]);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('the user rejecting in the window: 4001; nothing executed', async () => {
    const hana = new FakeHana();
    hana.vault.reject = true;
    expect((await refusal(setup(hana).provider.signAndExecuteTxn(wrap(plainSend())))).code).toBe(4001);
    expect(ProviderNode.executed).toEqual([]);
  });

  it('logged out, or Sui off: 4100 before any window', async () => {
    for (const session of [null, SUI_OFF]) {
      const hana = new FakeHana(undefined, session);
      const e = await refusal(setup(hana).provider.signAndExecuteTxn(wrap(plainSend())));
      expect([e.code, e.message]).toEqual([4100, SUI_OFF_MESSAGE]);
      expect(hana.prepareApproval).not.toHaveBeenCalled();
    }
  });

  it('a transaction that isn’t one: -32602 before any window; a toJSON that gives no string: -32602, the window let go', async () => {
    const a = setup();
    for (const txn of [null, {}, { toJSON: 'x' }]) expect((await refusal(a.provider.signAndExecuteTxn(txn as never))).code).toBe(-32602);
    expect(a.hana.prepareApproval).not.toHaveBeenCalled();
    const b = setup();
    const e = await refusal(b.provider.signAndExecuteTxn({ toJSON: async () => 42 as never }));
    expect([e.code, e.message]).toEqual([-32602, 'transaction.toJSON() must resolve a string (Transaction JSON or base64 bytes)']);
    expect(b.hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('a node of another network: refused before anything is built or asked, and stays refused', async () => {
    FakeNode.chainIdentifier = 'mainnet-ish';
    const { provider, vault, hana } = setup();
    for (let i = 0; i < 2; i++) expect(await refusal(provider.signAndExecuteTxn(wrap(plainSend())))).toMatchObject({ code: -32603, message: WRONG_NETWORK });
    expect(FakeNode.asked).toBe(1);
    expect(vault.calls).toEqual([]);
    expect(hana.tickets.map((t) => t.cancel.mock.calls.length)).toEqual([1, 1]);
    // Reads go through the same check.
    expect(await refusal(provider.getCoins(SUI, TOKEN_TYPE))).toMatchObject({ message: WRONG_NETWORK });
    expect(await refusal(provider.viewContract(wrap(new Transaction()), '0x2', 'm', 'f', [], []))).toMatchObject({ message: WRONG_NETWORK });
    expect(ProviderNode.simulated).toEqual([]);
    expect(ProviderNode.listed).toEqual([]);
  });

  it('without @mysten/sui installed: -32603 and the developer message, the window let go, nothing asked', async () => {
    const loadSui = mystenSuiLoader(async () => {
      throw new Error("Cannot find module '@mysten/sui/transactions'");
    }) as () => Promise<SuiLibrary>;
    const { provider, vault, hana } = setup(new FakeHana(), { loadSui });
    expect(await refusal(provider.signAndExecuteTxn(wrap(plainSend())))).toMatchObject({ code: -32603, message: MYSTEN_SUI_MISSING });
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
    expect(vault.calls).toEqual([]);
    expect(await refusal(provider.getCoins(SUI, TOKEN_TYPE))).toMatchObject({ message: MYSTEN_SUI_MISSING });
  });

  it('a vault answer signed by another key than the account’s: 4100, nothing executed', async () => {
    const vault = new FakeSuiVault();
    const honest = vault.request;
    vault.request = async (method: string, params?: unknown) => {
      const r = (await honest(method, params)) as { bytes: string; signature: string; digest: string };
      const sig = base64Decode(r.signature);
      sig.set(OTHER_KEY, 65);
      return { ...r, signature: base64Encode(sig) };
    };
    const hana = new FakeHana(vault);
    expect(await refusal(setup(hana).provider.signAndExecuteTxn(wrap(plainSend())))).toMatchObject({ code: 4100, message: NOT_OURS });
    expect(ProviderNode.executed).toEqual([]);
  });
});

describe('signAndExecuteTxn: the vault’s answer is checked before executing', () => {
  it('must be exactly the bytes built, their digest, and a signature that verifies under the account’s key', async () => {
    for (const [name, tamper] of await suiAnswerTampers()) {
      ProviderNode.reset();
      const vault = new FakeSuiVault();
      tamperSuiAnswers(vault, tamper);
      const hana = new FakeHana(vault);
      const e = await refusal(setup(hana).provider.signAndExecuteTxn(wrap(plainSend())));
      expect([e.code, e.message], name).toEqual([4100, NOT_OURS]);
      expect(ProviderNode.executed, name).toEqual([]);
      expect(hana.tickets[0]!.cancel, name).toHaveBeenCalled();
    }
  });
});

describe('signAndExecuteTxn: executing', () => {
  it('a failure on chain: -32603 naming the digest, with the chain’s error', async () => {
    ProviderNode.execute = (o) => ({ $kind: 'FailedTransaction', FailedTransaction: { digest: suiTransactionDigest(o.transaction), status: { success: false, error: { message: 'InsufficientCoinBalance' } } } });
    const { provider } = setup();
    const e = await refusal(provider.signAndExecuteTxn(wrap(plainSend())));
    const digest = suiTransactionDigest(await plainSend().build());
    expect(e.code).toBe(-32603);
    expect(e.message).toBe(`Sui transaction ${digest} failed on chain: InsufficientCoinBalance`);
    expect(e.data).toEqual({ digest });
  });

  it.each([
    ['another transaction', () => ({ $kind: 'Transaction', Transaction: { digest: 'Other', status: { success: true, error: null } } }), 'The Sui node reported another transaction'],
    ['a malformed result', () => ({ nope: true }), 'The Sui node returned a malformed transaction result'],
    ['the node’s own error', () => { throw new Error('UNAVAILABLE: upstream'); }, 'UNAVAILABLE: upstream'],
  ])('%s: -32603 naming the digest', async (_label, answer, message) => {
    ProviderNode.execute = answer as never;
    const e = await refusal(setup().provider.signAndExecuteTxn(wrap(plainSend())));
    expect([e.code, e.message]).toEqual([-32603, message]);
    expect(e.data).toEqual({ digest: suiTransactionDigest(await plainSend().build()) });
  });

  it('a node that doesn’t answer the execute: -32603 after 20 s, naming the digest; the next call executes', async () => {
    vi.useFakeTimers();
    ProviderNode.executeHang = 1;
    const { provider } = setup();
    const p = refusal(provider.signAndExecuteTxn(wrap(plainSend())));
    await vi.waitFor(() => expect(ProviderNode.executed).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(SUI_NODE_TIMEOUT_MS);
    const e = await p;
    expect([e.code, e.message]).toEqual([-32603, SUI_NODE_TIMEOUT]);
    expect((e.data as { digest: string }).digest).toBe(suiTransactionDigest(await plainSend().build()));
    vi.useRealTimers();
    await expect(provider.signAndExecuteTxn(wrap(plainSend()))).resolves.toEqual(expect.any(String));
  });
});

describe('signAndExecuteTxn: checked again after every await', { retry: 0 }, () => {
  it('dispose() while @mysten/sui loads: 4900 at once, no node made, nothing built', async () => {
    const g = gate();
    const { provider, hana, vault } = setup(new FakeHana(), {
      loadSui: async () => {
        await g.wait;
        return LIB;
      },
    });
    const p = refusal(provider.signAndExecuteTxn(wrap(plainSend())));
    provider.dispose();
    expect(await p).toMatchObject({ code: 4900, message: DISPOSED });
    g.open();
    await new Promise((r) => setTimeout(r, 10));
    expect(FakeNode.made).toEqual([]);
    expect(vault.calls).toEqual([]);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('dispose() while the node is checked: 4900 at once, nothing built', async () => {
    const g = gate();
    FakeNode.gate = g.wait;
    const { provider, vault } = setup();
    const p = refusal(provider.signAndExecuteTxn(wrap(plainSend())));
    await vi.waitFor(() => expect(FakeNode.asked).toBe(1));
    provider.dispose();
    expect(await p).toMatchObject({ code: 4900 });
    g.open();
    expect(vault.calls).toEqual([]);
  });

  it('another user while the node is checked: 4100, nothing asked of the vault', async () => {
    const g = gate();
    FakeNode.gate = g.wait;
    const { provider, vault, hana } = setup();
    const p = refusal(provider.signAndExecuteTxn(wrap(plainSend())));
    await vi.waitFor(() => expect(FakeNode.asked).toBe(1));
    hana.set(SIGNED_IN_OTHER);
    g.open();
    expect(await p).toMatchObject({ code: 4100, message: NOT_OURS });
    expect(vault.calls).toEqual([]);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('dispose(), a sign-out or another user while the window is open: nothing executed, the signature dropped', async () => {
    for (const change of ['dispose', 'signout', 'other'] as const) {
      ProviderNode.reset();
      const hana = new FakeHana();
      hana.vault.hold = true;
      const { provider } = setup(hana);
      const p = refusal(provider.signAndExecuteTxn(wrap(plainSend())));
      await vi.waitFor(() => expect(hana.vault.calls).toHaveLength(1));
      if (change === 'dispose') provider.dispose();
      if (change === 'signout') hana.set(null);
      if (change === 'other') hana.set(SIGNED_IN_OTHER);
      hana.vault.release();
      const e = await p;
      expect(e.code, change).toBe(change === 'dispose' ? 4900 : 4100);
      expect(ProviderNode.executed, change).toEqual([]);
    }
  });

  it('dispose() or another user while it executes: refused, naming the digest', async () => {
    for (const change of ['dispose', 'other'] as const) {
      ProviderNode.reset();
      const g = gate();
      ProviderNode.executeGate = g.wait;
      const hana = new FakeHana();
      const { provider } = setup(hana);
      const p = refusal(provider.signAndExecuteTxn(wrap(plainSend())));
      await vi.waitFor(() => expect(ProviderNode.executed).toHaveLength(1));
      if (change === 'dispose') provider.dispose();
      else hana.set(SIGNED_IN_OTHER);
      g.open();
      const e = await p;
      expect(e.code, change).toBe(change === 'dispose' ? 4900 : 4100);
      expect((e.data as { digest: string }).digest, change).toBe(suiTransactionDigest(await plainSend().build()));
    }
  });
});

describe('viewContract', () => {
  it('simulates the Move call on the app’s transaction, the user as sender, checks off: nothing signed, no window', async () => {
    const { provider, hana, vault } = setup();
    const tx = new Transaction();
    const state = tx.object(`0x${'a2'.repeat(32)}`);
    const r = await provider.viewContract(wrap(tx), `0x${'a1'.repeat(32)}`, 'asset_manager', 'get_balance', [state, tx.pure.u64(5)], [TOKEN_TYPE]);
    expect(r).toEqual({ returnValues: [[[1, 2, 3], ''], [[], '']] });
    expect(r).toEqual(sodaxExecutionResult((ProviderNode.simulation as { commandResults: never[] }).commandResults[0]!));
    const [sim] = ProviderNode.simulated;
    expect(sim!.include).toEqual({ commandResults: true });
    expect(sim!.checksEnabled).toBe(false);
    const data = sim!.transaction.getData();
    expect(data.sender).toBe(SUI);
    expect(data.commands).toHaveLength(1);
    const call = data.commands[0]!.MoveCall!;
    expect([call.package, call.module, call.function, call.typeArguments]).toEqual([`0x${'a1'.repeat(32)}`, 'asset_manager', 'get_balance', [TOKEN_TYPE]]);
    expect(call.arguments).toEqual([state, expect.objectContaining({ $kind: 'Input', Input: 1 })]);
    expect(data.inputs).toHaveLength(2);
    expect(hana.prepareApproval).not.toHaveBeenCalled();
    expect(hana.login).not.toHaveBeenCalled();
    expect(vault.calls).toEqual([]);
    expect(ProviderNode.executed).toEqual([]);
  });

  it('a simulation with no values: -32603', async () => {
    const before = ProviderNode.simulation;
    ProviderNode.simulation = { $kind: 'Transaction', Transaction: {}, commandResults: [] };
    try {
      expect(await refusal(setup().provider.viewContract(wrap(new Transaction()), '0x2', 'm', 'f', [], []))).toMatchObject({ code: -32603, message: 'The Sui simulation returned no values' });
    } finally {
      ProviderNode.simulation = before;
    }
  });

  it('arguments of the wrong shape: -32602; a bad target in @mysten/sui’s words: -32602; Sui off: 4100', async () => {
    const { provider } = setup();
    for (const args of [
      [null, '0x2', 'm', 'f', [], []],
      [wrap(new Transaction()), 2, 'm', 'f', [], []],
      [wrap(new Transaction()), '0x2', 'm', 'f', 'args', []],
      [wrap(new Transaction()), '0x2', 'm', 'f', [], [1]],
    ]) {
      expect((await refusal((provider.viewContract as (...a: unknown[]) => Promise<unknown>)(...args))).code).toBe(-32602);
    }
    const e = await refusal(provider.viewContract(wrap(new Transaction()), '0x2', 'm', 'f', [{ $kind: 'Input', Input: 9 }], []));
    expect(e.code).toBe(-32602);
    expect(e.message).toMatch(/references an input that does not exist/u);
    expect(await refusal(setup(new FakeHana(undefined, SUI_OFF)).provider.viewContract(wrap(new Transaction()), '0x2', 'm', 'f', [], []))).toMatchObject({ code: 4100, message: SUI_OFF_MESSAGE });
    expect(ProviderNode.simulated).toEqual([]);
  });
});

describe('getCoins', () => {
  it('lists 10 coins of the type on grpcUrl, in Sodax’s shape (the same as Sodax’s own mapper)', async () => {
    const { provider, vault } = setup();
    const r = await provider.getCoins(SUI, TOKEN_TYPE);
    expect(ProviderNode.listed).toEqual([{ owner: SUI, coinType: TOKEN_TYPE, limit: SUI_GET_COINS_LIMIT }]);
    expect(SUI_GET_COINS_LIMIT).toBe(10);
    expect(r).toEqual(sodaxPaginatedCoins(ProviderNode.coins as never, TOKEN_TYPE));
    expect(r.data.map((c) => c.balance)).toEqual(['700', '5']);
    expect(vault.calls).toEqual([]);
  });

  it('a malformed answer: -32603; arguments that aren’t strings: -32602', async () => {
    const before = ProviderNode.coins;
    ProviderNode.coins = { objects: [{ objectId: 1 }], hasNextPage: false, cursor: null };
    try {
      expect(await refusal(setup().provider.getCoins(SUI, TOKEN_TYPE))).toMatchObject({ code: -32603, message: 'The Sui node returned a malformed coin list' });
    } finally {
      ProviderNode.coins = before;
    }
    expect((await refusal(setup().provider.getCoins(1 as never, TOKEN_TYPE))).code).toBe(-32602);
    expect((await refusal(setup().provider.getCoins(SUI, ''))).code).toBe(-32602);
  });
});

describe('the result mappers', () => {
  const coinResponses = [
    { objects: [], hasNextPage: false, cursor: null },
    { objects: [{ objectId: '0x1', version: '1', digest: 'a', owner: { $kind: 'Immutable' }, type: '0x2::coin::Coin<0x2::sui::SUI>', balance: '0' }], hasNextPage: false, cursor: null },
    ProviderNode.coins,
  ];

  it.each(coinResponses.map((r, i) => [i, r]))('toSuiPaginatedCoins is Sodax’s %s', (_i, response) => {
    expect(toSuiPaginatedCoins(response, TOKEN_TYPE)).toEqual(sodaxPaginatedCoins(response as never, TOKEN_TYPE));
    expectTypeOf(toSuiPaginatedCoins).returns.toEqualTypeOf<SuiPaginatedCoins>();
  });

  it.each([
    [{ returnValues: [], mutatedReferences: [] }],
    [{ returnValues: [{ bcs: Uint8Array.of(255) }], mutatedReferences: [{ bcs: Uint8Array.of(1) }] }],
    [{ returnValues: [{ bcs: new Uint8Array(40).fill(7) }, { bcs: Uint8Array.of(0) }, { bcs: Uint8Array.of() }], mutatedReferences: [] }],
  ])('toSuiExecutionResult is Sodax’s %#', (command) => {
    expect(toSuiExecutionResult(command)).toEqual(sodaxExecutionResult(command));
    expectTypeOf(toSuiExecutionResult).returns.toEqualTypeOf<SuiExecutionResult>();
  });

  it('refuse what isn’t a node answer (where Sodax’s would pass it on)', () => {
    for (const bad of [null, { objects: 'x', hasNextPage: false, cursor: null }, { objects: [], hasNextPage: 'no', cursor: null }, { objects: [], hasNextPage: false, cursor: 3 }]) {
      expect(() => toSuiPaginatedCoins(bad, TOKEN_TYPE)).toThrow('malformed coin list');
    }
    for (const bad of [null, { returnValues: 'x' }, { returnValues: [{ bcs: [1] }] }]) expect(() => toSuiExecutionResult(bad)).toThrow('malformed simulation');
  });
});

describe('dispose()', () => {
  it('every member refuses with 4900 from then on, before any request; a second dispose does nothing', async () => {
    const { provider, hana } = setup();
    provider.dispose();
    provider.dispose();
    for (const p of [provider.getWalletAddress(), provider.signAndExecuteTxn(wrap(plainSend())), provider.viewContract(wrap(new Transaction()), '0x2', 'm', 'f', [], []), provider.getCoins(SUI, TOKEN_TYPE)]) {
      expect(await refusal(p)).toMatchObject({ code: 4900, message: DISPOSED });
    }
    expect(hana.login).not.toHaveBeenCalled();
    expect(hana.prepareApproval).not.toHaveBeenCalled();
    expect(FakeNode.made).toEqual([]);
  });

  it('a read in flight ends at once', { retry: 0 }, async () => {
    const g = gate();
    FakeNode.gate = g.wait;
    const { provider } = setup();
    const p = refusal(provider.getCoins(SUI, TOKEN_TYPE));
    await vi.waitFor(() => expect(FakeNode.asked).toBe(1));
    provider.dispose();
    expect(await p).toMatchObject({ code: 4900 });
    g.open();
    await new Promise((r) => setTimeout(r, 10));
    expect(ProviderNode.listed).toEqual([]);
  });
});
