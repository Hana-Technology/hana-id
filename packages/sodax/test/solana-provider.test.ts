// createSodaxSolanaProvider (the Solana and Sui providers design, part 3): Sodax's ISolanaWalletProvider over the real
// hana.solana, a vault that decides as the vault does (test/solana-helpers.ts) and a fake Solana RPC behind fetch.
// Each refusal: its reason, the existing words, no RPC call, no window, no vault request. Each request that fails
// after its window was prepared lets that window go, and nothing signed reaches the caller after dispose() or a
// user change.
import { SOLANA_DEVNET_GENESIS_HASH, SOLANA_TRANSACTION_REFUSALS, base64Decode, base64Encode, decodeSolanaTransaction, signSolanaTransfer, solanaSignedBy, solanaTransaction } from '@hana-id/core';
import { HanaError } from '@hana-id/web';
import type { Commitment, ISolanaWalletProvider, SolanaRawTransactionInstruction } from '@sodax/types';
import { TOKEN_2022_PROGRAM_ID, NATIVE_MINT, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import base58 from 'bs58';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { SODAX_DEPOSIT_NOT_ON_DEVNET, SOLANA_CONFIRM_POLL_MS, SOLANA_CONFIRM_TIMEOUT_MS, type SodaxSolanaProvider, createSodaxSolanaProvider } from '../src/solana.ts';
import { SOLANA_RPC_TIMEOUT_MS } from '../src/solana-provider.ts';
import { FakeNetwork, flush, rejection } from './helpers.ts';
import {
  BLOCKHASH,
  FakeHana,
  FakeSolanaVault,
  KEY,
  OTHER,
  OTHER_SOLANA,
  RECIPIENT,
  SIGNED_IN_OTHER,
  SOLANA,
  SOLANA_OFF,
  USDC_DEVNET,
  refusedFixtures,
  sodaxDepositIxs,
  sodaxSendMessageIxs,
  tokenSendIxs,
  transfer,
  v0,
  windowGate,
} from './solana-helpers.ts';

const RPC = 'https://solana-rpc.test';
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const OFF_WORDS = 'Not logged in, or Solana isn’t on in this Journear Passport environment';
const NOT_OURS = 'The address is not the Journear Passport account';
const DISPOSED = 'This Journear Passport provider was disposed';
const WRONG_NETWORK = 'rpcUrl is not a Solana devnet node';
const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const memo = (text: string) => new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(text) });

/** The client with prepareApproval, whose tickets are recorded. */
class ProviderHana extends FakeHana {
  readonly tickets: { cancel: ReturnType<typeof vi.fn> }[] = [];
  readonly prepareApproval = vi.fn(() => {
    const ticket = { cancel: vi.fn() };
    this.tickets.push(ticket);
    return ticket;
  });
}

/** Sodax's own instruction shape (SolanaRawTransactionInstruction) of a web3.js instruction. */
const raw = (ix: TransactionInstruction): SolanaRawTransactionInstruction => ({
  programId: ix.programId.toBase58(),
  keys: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })),
  data: Uint8Array.from(ix.data),
});

/** What @solana/web3.js compiles, as Sodax's own SolanaWalletProvider.buildV0Txn does (user paying, the RPC's blockhash). */
const web3Message = (ixs: TransactionInstruction[], blockhash = BLOCKHASH): Uint8Array =>
  Uint8Array.from(new TransactionMessage({ payerKey: KEY.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message().serialize());

let net: FakeNetwork;
/** Per JSON-RPC method: while set, the call waits for it. */
let holds: Record<string, Promise<void>>;
/** Per JSON-RPC method: how many calls never answer until their signal aborts. */
let hangs: Record<string, number>;
let statuses: unknown[];
/** Every JSON-RPC method fetch was called with, as it was called (before any hold). */
let started: string[];

function rpc(answers: Record<string, unknown> = {}) {
  net.rpc.set(RPC, {
    getGenesisHash: SOLANA_DEVNET_GENESIS_HASH,
    getLatestBlockhash: { context: { slot: 7 }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 99 } },
    sendTransaction: (params: unknown) => solanaIdOf(base64Decode((params as [string])[0])),
    getSignatureStatuses: () => statuses.shift() ?? { context: { slot: 9 }, value: [null] },
    getBalance: { context: { slot: 3 }, value: 1_500_000_000 },
    getTokenAccountBalance: { context: { slot: 4, apiVersion: '2.0.0' }, value: { amount: '2500000', decimals: 6, uiAmount: 2.5, uiAmountString: '2.5' } },
    ...answers,
  });
}

/** base58 of a wire transaction's first signature (its id), as a node answers sendTransaction. */
const solanaIdOf = (bytes: Uint8Array): string => bs58(decodeSolanaTransaction(bytes).signatures[0]!);
const bs58 = (bytes: Uint8Array): string => base58.encode(bytes);

beforeEach(() => {
  net = new FakeNetwork();
  holds = {};
  hangs = {};
  statuses = [];
  started = [];
  rpc();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { method } = JSON.parse(String(init.body)) as { method: string };
    started.push(method);
    if ((hangs[method] ?? 0) > 0) {
      hangs[method]! -= 1;
      net.calls.push({ url, method: 'POST', rpc: method, params: null, at: Date.now() });
      const signal = init.signal as AbortSignal;
      return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
    if (holds[method] !== undefined) await holds[method];
    return net.fetch(url, init);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(hana = new ProviderHana()) {
  const provider = createSodaxSolanaProvider(hana.client as never, { network: 'devnet', rpcUrl: RPC });
  return { hana, vault: hana.vault, provider };
}

const rpcMethods = () => net.rpcCalls(RPC).map((c) => c.rpc);

async function refusal(p: Promise<unknown>): Promise<HanaError> {
  const e = await rejection(p);
  expect(e).toBeInstanceOf(HanaError);
  return e as HanaError;
}

function gate(method: string): () => void {
  let open!: () => void;
  holds[method] = new Promise<void>((resolve) => (open = resolve));
  return () => {
    delete holds[method];
    open();
  };
}

describe('the provider', () => {
  it('fits Sodax’s ISolanaWalletProvider (compile-time), is SOLANA and frozen', () => {
    expectTypeOf<SodaxSolanaProvider>().toExtend<ISolanaWalletProvider>();
    expectTypeOf<SodaxSolanaProvider['buildV0Txn']>().parameters.toEqualTypeOf<[SolanaRawTransactionInstruction[]]>();
    expectTypeOf<SodaxSolanaProvider['buildV0Txn']>().returns.toEqualTypeOf<Promise<Uint8Array>>();
    expectTypeOf<SodaxSolanaProvider['waitForConfirmation']>().toBeCallableWith('sig', 'confirmed' as Commitment);
    const { provider } = setup();
    expect(provider.chainType).toBe('SOLANA');
    expect(Object.isFrozen(provider)).toBe(true);
    expect(Object.keys(provider).sort()).toEqual(
      ['buildV0Txn', 'chainType', 'dispose', 'getAssociatedTokenAddress', 'getBalance', 'getTokenAccountBalance', 'getWalletAddress', 'getWalletBase58PublicKey', 'sendTransaction', 'signAndSendSodaxDeposit', 'signAndSendTransaction', 'waitForConfirmation'].sort(),
    );
    expect([SOLANA_CONFIRM_POLL_MS, SOLANA_CONFIRM_TIMEOUT_MS, SOLANA_RPC_TIMEOUT_MS]).toEqual([2_000, 60_000, 20_000]);
  });

  it.each([
    [[null, { network: 'devnet', rpcUrl: RPC }], 'createSodaxSolanaProvider takes the Journear Passport client (createHana)'],
    [[{ solana: {} }, { network: 'devnet', rpcUrl: RPC }], 'createSodaxSolanaProvider takes the Journear Passport client (createHana)'],
    [['hana', null], 'createSodaxSolanaProvider takes { network, rpcUrl }'],
    [['hana', { network: 'mainnet-beta', rpcUrl: RPC }], "network must be 'devnet' or 'mainnet'"],
    [['hana', { network: 'testnet', rpcUrl: RPC }], "network must be 'devnet' or 'mainnet'"],
    [['hana', { network: 'devnet' }], /rpcUrl/u],
    [['hana', { network: 'devnet', rpcUrl: 'ftp://x.test' }], /rpcUrl/u],
    [['hana', { network: 'devnet', rpcUrl: 'http://rpc.example' }], /rpcUrl/u],
  ])('checks the client and the config %#', (args, message) => {
    const hana = new ProviderHana().client;
    const [h, c] = args as [unknown, unknown];
    expect(() => createSodaxSolanaProvider((h === 'hana' ? hana : h) as never, c as never)).toThrow(message);
  });

  it('a test app may use a loopback http RPC', () => {
    const hana = Object.assign(new ProviderHana().client, { testApp: true });
    expect(() => createSodaxSolanaProvider(hana as never, { network: 'devnet', rpcUrl: 'http://127.0.0.1:8899' })).not.toThrow();
  });
});

describe('the address', () => {
  it('getWalletAddress signs in in the call (so a click opens the window), then gives the Solana address', async () => {
    const hana = new ProviderHana(undefined, null);
    const { provider } = setup(hana);
    const p = provider.getWalletAddress();
    expect(hana.login).toHaveBeenCalledTimes(1);
    await expect(p).resolves.toBe(SOLANA);
  });

  it('where Solana is off, both refuse with 4100 in hana.solana’s words', async () => {
    const hana = new ProviderHana(undefined, SOLANA_OFF);
    hana.next = SOLANA_OFF;
    const { provider } = setup(hana);
    const e = await refusal(provider.getWalletAddress());
    expect([e.code, e.message]).toEqual([4100, OFF_WORDS]);
    expect(() => provider.getWalletBase58PublicKey()).toThrow(OFF_WORDS);
  });

  it('getWalletBase58PublicKey is synchronous: the address, or 4100 while logged out (it can’t sign in)', () => {
    expect(setup().provider.getWalletBase58PublicKey()).toBe(SOLANA);
    const out = new ProviderHana(undefined, null);
    expect(() => setup(out).provider.getWalletBase58PublicKey()).toThrow(OFF_WORDS);
    expect(out.login).not.toHaveBeenCalled();
  });

  it('getAssociatedTokenAddress is the user’s classic token account, as spl-token computes it, without the network', async () => {
    const { provider } = setup();
    await expect(provider.getAssociatedTokenAddress(USDC_DEVNET.toBase58())).resolves.toBe(getAssociatedTokenAddressSync(USDC_DEVNET, KEY.publicKey, true).toBase58());
    expect(net.calls).toEqual([]);
    const e = await refusal(provider.getAssociatedTokenAddress('not-a-mint'));
    expect([e.code, e.message]).toEqual([-32602, 'mint must be a Solana address']);
  });
});

describe('buildV0Txn: what Journear signs', () => {
  it('a plain SOL send: the v0 message web3.js compiles with the RPC’s blockhash, signed by the user, in one window', async () => {
    const { provider, vault, hana } = setup();
    const signed = await provider.buildV0Txn([raw(transfer())]);
    const message = web3Message([transfer()]);
    const sent = vault.seen('solana_signTransaction');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.params.network).toBe('devnet');
    expect(decodeSolanaTransaction(base64Decode(sent[0]!.params.transaction as string)).messageBytes).toEqual(message);
    expect(solanaSignedBy(signed, message, SOLANA)).not.toBeNull();
    expect(VersionedTransaction.deserialize(signed).message.recentBlockhash).toBe(BLOCKHASH);
    expect(rpcMethods()).toEqual(['getGenesisHash', 'getLatestBlockhash']);
    expect(hana.prepareApproval).toHaveBeenCalledTimes(1);
    expect(hana.tickets[0]!.cancel).not.toHaveBeenCalled();
  });

  it('opens the window in the call, before any await', async () => {
    const { provider, hana } = setup();
    const built = provider.buildV0Txn([raw(transfer())]);
    expect(hana.prepareApproval).toHaveBeenCalledTimes(1);
    // Its node reads run on this test's stubbed fetch: wait for them (left running, they reached the next test's fetch).
    await built;
  });

  it('a token send (open the recipient’s account if missing, then TransferChecked)', async () => {
    const { provider, vault } = setup();
    const signed = await provider.buildV0Txn(tokenSendIxs().map(raw));
    expect(solanaSignedBy(signed, web3Message(tokenSendIxs()), SOLANA)).not.toBeNull();
    expect(vault.seen('solana_signTransaction')).toHaveLength(1);
  });

  it('the blockhash is fetched for each transaction', async () => {
    const { provider } = setup();
    await provider.buildV0Txn([raw(transfer())]);
    await provider.buildV0Txn([raw(transfer(7))]);
    expect(rpcMethods()).toEqual(['getGenesisHash', 'getLatestBlockhash', 'getLatestBlockhash']);
  });
});

describe('buildV0Txn: what is refused before the network and the window', () => {
  const sodax: [string, () => TransactionInstruction[]][] = [
    ['a Sodax native deposit', () => sodaxDepositIxs()],
    ['a Sodax token deposit', () => sodaxDepositIxs(USDC_DEVNET)],
    ['a Sodax message to the hub (send_message)', () => sodaxSendMessageIxs()],
  ];
  const others: [string, () => TransactionInstruction[], string][] = [
    ['a compute-budget step before a plain send', () => [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), transfer()], 'solana_not_one_instruction'],
    ['a memo after a plain send', () => [transfer(), memo('hi')], 'solana_not_one_instruction'],
    ['a call to another program', () => [memo('hi')], 'solana_other_program'],
    ['no instruction', () => [], 'solana_not_one_instruction'],
    ['a send from another account (another signer)', () => [transfer(1, RECIPIENT, OTHER)], 'solana_other_signers'],
    ['a send to oneself', () => [transfer(1, KEY.publicKey)], 'solana_send_to_self'],
    ['no SOL', () => [transfer(0)], 'solana_zero_amount'],
    ['a Token-2022 send', () => tokenSendIxs(USDC_DEVNET, 6, TOKEN_2022_PROGRAM_ID), 'solana_token_2022'],
    ['a wrapped SOL send', () => tokenSendIxs(NATIVE_MINT, 9), 'solana_token_wrapped_sol'],
    ['a token send with the wrong decimals', () => tokenSendIxs(USDC_DEVNET, 9), 'solana_token_wrong_decimals'],
    ['a bare TransferChecked', () => tokenSendIxs().slice(1), 'solana_token_no_recipient'],
  ];

  it.each([...sodax.map(([n, ixs]) => [n, ixs, 'solana_not_one_instruction'] as const), ...others])('%s: %s', async (_name, ixs, reason) => {
    const { provider, vault, hana } = setup();
    const e = await refusal(provider.buildV0Txn(ixs().map(raw)));
    expect(e.code).toBe(4100);
    expect(e.data).toEqual({ reason, chain: 'solana' });
    // A deposit to Sodax's asset manager (this provider is devnet's): the rule's reason, in words that say deposits are mainnet's only.
    const deposit = _name === 'a Sodax native deposit' || _name === 'a Sodax token deposit';
    expect(e.message).toBe(deposit ? SODAX_DEPOSIT_NOT_ON_DEVNET : SOLANA_TRANSACTION_REFUSALS[reason as keyof typeof SOLANA_TRANSACTION_REFUSALS]);
    expect(net.calls).toEqual([]);
    expect(hana.prepareApproval).not.toHaveBeenCalled();
    expect(vault.calls).toEqual([]);
  });

  it('a Sodax deposit on devnet is refused in words that say deposits are mainnet’s only; a message to the hub in the existing words', async () => {
    const e = await refusal(setup().provider.buildV0Txn(sodaxDepositIxs().map(raw)));
    expect(e.message).toBe(SODAX_DEPOSIT_NOT_ON_DEVNET);
    const m = await refusal(setup().provider.buildV0Txn(sodaxSendMessageIxs().map(raw)));
    expect(m.message).toBe('Journear signs only a plain SOL or token send on Solana for now');
  });

  it('the early refusal is the vault’s for the same transaction (rule drift)', async () => {
    for (const [name, ixs, reason] of [...sodax.map(([n, i]) => [n, i, 'solana_not_one_instruction'] as const), ...others]) {
      const { provider } = setup();
      const early = await refusal(provider.buildV0Txn(ixs().map(raw)));
      const vault = new FakeSolanaVault();
      const bytes = new VersionedTransaction(new TransactionMessage({ payerKey: KEY.publicKey, recentBlockhash: BLOCKHASH, instructions: ixs() }).compileToV0Message()).serialize();
      const late = await rejection(vault.request('solana_signTransaction', { network: 'devnet', transaction: base64Encode(bytes) }));
      expect((early.data as { reason: string }).reason, name).toBe(reason);
      expect((late.data as { reason: string }).reason, name).toBe(reason);
    }
  });

  it('logged out or Solana off: 4100 in hana.solana’s words, nothing asked', async () => {
    for (const session of [null, SOLANA_OFF]) {
      const { provider, hana } = setup(new ProviderHana(undefined, session));
      const e = await refusal(provider.buildV0Txn([raw(transfer())]));
      expect([e.code, e.message]).toEqual([4100, OFF_WORDS]);
      expect(hana.prepareApproval).not.toHaveBeenCalled();
    }
    expect(net.calls).toEqual([]);
  });

  it.each([
    ['not an array', null],
    ['an instruction that isn’t one', [null]],
    ['a program that isn’t an address', [{ programId: 'x', keys: [], data: new Uint8Array() }]],
    ['an account that isn’t an address', [{ programId: MEMO.toBase58(), keys: [{ pubkey: 'x', isSigner: false, isWritable: false }], data: new Uint8Array() }]],
    ['flags that aren’t booleans', [{ programId: MEMO.toBase58(), keys: [{ pubkey: SOLANA, isSigner: 1, isWritable: false }], data: new Uint8Array() }]],
    ['data that isn’t bytes', [{ programId: MEMO.toBase58(), keys: [], data: 'hi' }]],
    ['too many instructions', Array.from({ length: 65 }, () => raw(memo('m')))],
  ])('refuses %s (-32602), before anything', async (_name, instructions) => {
    const { provider, hana } = setup();
    const e = await refusal(provider.buildV0Txn(instructions as never));
    expect(e.code).toBe(-32602);
    expect(e.message).toMatch(/^buildV0Txn takes Solana instructions/u);
    expect(hana.prepareApproval).not.toHaveBeenCalled();
    expect(net.calls).toEqual([]);
  });

  it('refuses a transaction over the network’s size limit (-32602), before anything', async () => {
    const { provider, hana } = setup();
    const big = new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.alloc(1300, 1) });
    const e = await refusal(provider.buildV0Txn([raw(big)]));
    expect(e.code).toBe(-32602);
    expect(e.message).toMatch(/size limit/u);
    expect(hana.prepareApproval).not.toHaveBeenCalled();
  });
});

describe('buildV0Txn: after the rule', () => {
  it('a token send where the env’s check is off: the vault refuses; the window is let go; nothing is returned', async () => {
    const hana = new ProviderHana();
    hana.vault.tokenSends = false;
    const { provider } = setup(hana);
    const e = await refusal(provider.buildV0Txn(tokenSendIxs().map(raw)));
    expect(e.data).toEqual({ reason: 'solana_token_check_off', chain: 'solana' });
    expect(hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
  });

  it('the user rejects in the window: 4001, the window let go', async () => {
    const hana = new ProviderHana();
    hana.vault.reject = true;
    const e = await refusal(setup(hana).provider.buildV0Txn([raw(transfer())]));
    expect(e.code).toBe(4001);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
  });

  it('an rpcUrl of another network: refused before the vault, every time, asked once', async () => {
    rpc({ getGenesisHash: MAINNET_GENESIS });
    const { provider, vault, hana } = setup();
    for (let i = 0; i < 2; i++) {
      const e = await refusal(provider.buildV0Txn([raw(transfer())]));
      expect([e.code, e.message]).toEqual([-32603, WRONG_NETWORK]);
    }
    expect(rpcMethods()).toEqual(['getGenesisHash']);
    expect(vault.calls).toEqual([]);
    expect(hana.tickets.map((t) => t.cancel.mock.calls.length)).toEqual([1, 1]);
    // Broadcasts and reads too.
    expect((await refusal(provider.sendTransaction(Uint8Array.of(1)))).message).toBe(WRONG_NETWORK);
    expect((await refusal(provider.getBalance(SOLANA))).message).toBe(WRONG_NETWORK);
    expect(rpcMethods()).toEqual(['getGenesisHash']);
  });

  it('an RPC fault during the check: refused (window let go), and the next call asks again', async () => {
    let n = 0;
    rpc({
      getGenesisHash: () => {
        n += 1;
        if (n === 1) throw { code: -32000, message: 'node behind' };
        return SOLANA_DEVNET_GENESIS_HASH;
      },
    });
    const { provider, hana } = setup();
    const e = await refusal(provider.buildV0Txn([raw(transfer())]));
    expect([e.code, e.message]).toEqual([-32603, 'Solana RPC error: node behind']);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
    await expect(provider.buildV0Txn([raw(transfer())])).resolves.toBeInstanceOf(Uint8Array);
    expect(rpcMethods()).toEqual(['getGenesisHash', 'getGenesisHash', 'getLatestBlockhash']);
  });

  it('a malformed blockhash or genesis hash: -32603, nothing signed, the window let go', async () => {
    rpc({ getLatestBlockhash: { context: { slot: 1 }, value: { blockhash: 'nope' } } });
    const a = setup();
    expect((await refusal(a.provider.buildV0Txn([raw(transfer())]))).message).toBe('Solana RPC returned a malformed getLatestBlockhash');
    expect(a.vault.calls).toEqual([]);
    expect(a.hana.tickets[0]!.cancel).toHaveBeenCalled();
    rpc({ getGenesisHash: 42 });
    const b = setup();
    expect((await refusal(b.provider.buildV0Txn([raw(transfer())]))).message).toBe('Solana RPC returned a malformed getGenesisHash');
  });

  it('every RPC call has a 20 s limit; one that never answers fails, and the next call tries again', async () => {
    const limits: number[] = [];
    const controllers: AbortController[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      limits.push(ms);
      const c = new AbortController();
      controllers.push(c);
      return c.signal;
    });
    hangs.getLatestBlockhash = 1;
    const { provider, hana, vault } = setup();
    const p = provider.buildV0Txn([raw(transfer())]);
    await vi.waitFor(() => expect(rpcMethods()).toEqual(['getGenesisHash', 'getLatestBlockhash']));
    controllers.at(-1)!.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    const e = await refusal(p);
    expect(e.code).toBe(-32603);
    expect(e.message).toMatch(/^Solana RPC request failed/u);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
    expect(vault.calls).toEqual([]);
    await expect(provider.buildV0Txn([raw(transfer())])).resolves.toBeInstanceOf(Uint8Array);
    expect(limits.every((ms) => ms === SOLANA_RPC_TIMEOUT_MS)).toBe(true);
  });

  it('a vault answer that isn’t the message asked for, or isn’t signed by the user, is refused (4100)', async () => {
    for (const tamper of ['message', 'signature', 'id'] as const) {
      const vault = new FakeSolanaVault();
      const honest = vault.request;
      vault.request = async (method: string, params?: unknown) => {
        const r = (await honest(method, params)) as { signature: string; signedTransaction: string };
        if (tamper === 'id') return { ...r, signature: bs58(new Uint8Array(64).fill(1)) };
        if (tamper === 'signature') {
          const b = base64Decode(r.signedTransaction);
          b[1] = (b[1] as number) ^ 1;
          return { ...r, signedTransaction: base64Encode(b) };
        }
        const other = signSolanaTransfer(vault.seed, web3Message([transfer(999)]), 'devnet');
        return other;
      };
      const hana = new ProviderHana(vault);
      const e = await refusal(setup(hana).provider.buildV0Txn([raw(transfer())]));
      expect([e.code, e.message], tamper).toEqual([4100, NOT_OURS]);
      expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
    }
  });
});

describe('buildV0Txn: checked again after every await', { retry: 0 }, () => {
  it.each(['getGenesisHash', 'getLatestBlockhash'])('dispose() while %s is in flight: 4900 at once, the window let go, nothing sent to the vault', async (method) => {
    const open = gate(method);
    const { provider, vault, hana } = setup();
    const p = provider.buildV0Txn([raw(transfer())]);
    await vi.waitFor(() => expect(started).toContain(method));
    provider.dispose();
    const e = await refusal(p);
    expect([e.code, e.message]).toEqual([4900, DISPOSED]);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
    open();
    await flush();
    expect(vault.calls).toEqual([]);
  });

  it.each(['getGenesisHash', 'getLatestBlockhash'])('another user signs in while %s is in flight: 4100, nothing sent to the vault', async (method) => {
    const open = gate(method);
    const { provider, vault, hana } = setup();
    const p = provider.buildV0Txn([raw(transfer())]);
    await vi.waitFor(() => expect(started).toContain(method));
    hana.set(SIGNED_IN_OTHER);
    open();
    const e = await refusal(p);
    expect([e.code, e.message]).toEqual([4100, NOT_OURS]);
    expect(vault.calls).toEqual([]);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('dispose(), a sign-out or another user while the window is open: the signature is never returned', async () => {
    for (const change of ['dispose', 'signout', 'other'] as const) {
      const hana = new ProviderHana();
      const { answer } = windowGate(hana.vault);
      const { provider } = setup(hana);
      const p = provider.buildV0Txn([raw(transfer())]);
      await vi.waitFor(() => expect(hana.vault.seen('solana_signTransaction')).toHaveLength(1));
      if (change === 'dispose') provider.dispose();
      if (change === 'signout') hana.set(null);
      if (change === 'other') hana.set(SIGNED_IN_OTHER);
      answer();
      const e = await refusal(p);
      expect(e.code, change).toBe(change === 'dispose' ? 4900 : 4100);
      expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
    }
  });
});

// M4: a mainnet provider, for Journear's staff mainnet demo. Its rpcUrl must be a mainnet node; the provider passes
// mainnet on and the vault decides (mainnet_not_allowed for every app outside the demo).
describe('a mainnet provider', () => {
  const unsigned = () => v0([transfer()]).serialize();
  const params = (bytes: Uint8Array) => ({ from: SOLANA, to: RECIPIENT.toBase58(), value: 1n, data: base64Encode(bytes) });
  const mainnet = (hana = new ProviderHana()) => ({ hana, vault: hana.vault, provider: createSodaxSolanaProvider(hana.client as never, { network: 'mainnet', rpcUrl: RPC }) });

  it('a devnet rpcUrl: refused before the vault (rpcUrl is not a Solana mainnet node)', async () => {
    const { provider, vault } = mainnet();
    const e = await refusal(provider.signAndSendTransaction(params(unsigned())));
    expect([e.code, e.message]).toEqual([-32603, 'rpcUrl is not a Solana mainnet node']);
    expect(vault.calls).toEqual([]);
  });

  it('a mainnet rpcUrl: asks the vault for mainnet and passes its mainnet_not_allowed through, nothing broadcast', async () => {
    rpc({ getGenesisHash: MAINNET_GENESIS });
    const { provider, vault } = mainnet();
    const e = await refusal(provider.signAndSendTransaction(params(unsigned())));
    expect([e.code, (e.data as { reason: string }).reason]).toEqual([4100, 'mainnet_not_allowed']);
    expect(vault.seen('solana_signTransaction').map((c) => c.params.network)).toEqual(['mainnet']);
    expect(net.rpcCalls(RPC, 'sendTransaction')).toEqual([]);
  });

  it('in the staff demo (the vault allows it): signed for mainnet and broadcast', async () => {
    rpc({ getGenesisHash: MAINNET_GENESIS });
    const { provider, vault } = mainnet();
    vault.mainnetAllowed = true;
    const id = await provider.signAndSendTransaction(params(unsigned()));
    expect(solanaSignedBy(base64Decode((net.rpcCalls(RPC, 'sendTransaction')[0]!.params as [string])[0]), decodeSolanaTransaction(unsigned()).messageBytes, SOLANA)).toBe(id);
  });
});

describe('signAndSendTransaction', () => {
  const unsigned = (ixs = [transfer()]) => v0(ixs).serialize();
  const params = (bytes: Uint8Array, from = SOLANA) => ({ from, to: RECIPIENT.toBase58(), value: 1n, data: base64Encode(bytes) });

  it('signs as `from` (the rule, then the window), broadcasts the signed bytes, returns the signature', async () => {
    const { provider, vault, hana } = setup();
    const id = await provider.signAndSendTransaction(params(unsigned()));
    const [sent] = net.rpcCalls(RPC, 'sendTransaction');
    const signedBytes = base64Decode((sent!.params as [string, unknown])[0]);
    expect((sent!.params as [string, unknown])[1]).toEqual({ encoding: 'base64', preflightCommitment: 'confirmed' });
    expect(solanaSignedBy(signedBytes, decodeSolanaTransaction(unsigned()).messageBytes, SOLANA)).toBe(id);
    expect(vault.seen('solana_signTransaction')).toHaveLength(1);
    expect(rpcMethods()).toEqual(['getGenesisHash', 'sendTransaction']);
    expect(hana.prepareApproval).toHaveBeenCalledTimes(1);
  });

  it('another `from`: 4100 before any window or request', async () => {
    const { provider, vault, hana } = setup();
    const e = await refusal(provider.signAndSendTransaction(params(unsigned(), OTHER_SOLANA)));
    expect([e.code, e.message]).toEqual([4100, NOT_OURS]);
    expect(hana.prepareApproval).not.toHaveBeenCalled();
    expect([vault.calls, net.calls]).toEqual([[], []]);
  });

  it('every refused fixture: its reason before any window, request or broadcast (and the vault agrees)', async () => {
    for (const fx of refusedFixtures()) {
      const { provider, vault, hana } = setup();
      const e = await refusal(provider.signAndSendTransaction(params(fx.bytes)));
      expect((e.data as { reason: string }).reason, fx.name).toBe(fx.reason);
      expect(hana.prepareApproval, fx.name).not.toHaveBeenCalled();
      expect(vault.calls, fx.name).toEqual([]);
      const { message } = decodeSolanaTransaction(fx.bytes);
      const rule = solanaTransaction(message, SOLANA, 'devnet');
      expect(rule.ok ? null : rule.reason, fx.name).toBe(fx.reason);
    }
    expect(net.calls).toEqual([]);
  });

  it('bytes that don’t decode go to the vault, which refuses them in its own words; nothing is broadcast', async () => {
    const { provider, vault, hana } = setup();
    const e = await refusal(provider.signAndSendTransaction(params(Uint8Array.of(1, 2, 3))));
    expect(e.code).toBe(-32602);
    expect(vault.seen('solana_signTransaction')).toHaveLength(1);
    expect(net.rpcCalls(RPC, 'sendTransaction')).toEqual([]);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it.each([
    ['no params', null],
    ['no from', { data: 'AA==' }],
    ['no data', { from: SOLANA }],
    ['empty data', { from: SOLANA, data: '' }],
    ['data that isn’t base64', { from: SOLANA, data: '!!' }],
  ])('refuses %s (-32602)', async (_name, p) => {
    const e = await refusal(setup().provider.signAndSendTransaction(p as never));
    expect(e.code).toBe(-32602);
  });

  it('the RPC refuses the broadcast: its code and message, and the signature it may still land under', async () => {
    rpc({ sendTransaction: () => { throw { code: -32002, message: 'Transaction simulation failed: Blockhash not found' }; } });
    const { provider, hana } = setup();
    const e = await refusal(provider.signAndSendTransaction(params(unsigned())));
    expect(e.code).toBe(-32603);
    expect(e.message).toBe('Solana RPC refused the transaction');
    expect(e.data).toMatchObject({ rpcCode: -32002, rpcMessage: 'Transaction simulation failed: Blockhash not found' });
    expect((e.data as { signature: string }).signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/u);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('an RPC that answers another signature: -32603, naming ours', async () => {
    rpc({ sendTransaction: bs58(new Uint8Array(64).fill(2)) });
    const e = await refusal(setup().provider.signAndSendTransaction(params(unsigned())));
    expect(e.message).toBe('Solana RPC returned another signature');
    expect((e.data as { signature: string }).signature).not.toBe(bs58(new Uint8Array(64).fill(2)));
  });

  it('dispose() or another user during the broadcast: refused, naming the signature', { retry: 0 }, async () => {
    for (const change of ['dispose', 'other'] as const) {
      started = [];
      const open = gate('sendTransaction');
      const { provider, hana } = setup();
      const p = provider.signAndSendTransaction(params(unsigned()));
            await vi.waitFor(() => expect(started).toContain('sendTransaction'));
      if (change === 'dispose') provider.dispose();
      else hana.set(SIGNED_IN_OTHER);
      open();
      const e = await refusal(p);
      expect(e.code, change).toBe(change === 'dispose' ? 4900 : 4100);
      expect((e.data as { signature?: string }).signature, change).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/u);
    }
  });
});

describe('signAndSendTransaction: the node and the window', () => {
  const params = (from = SOLANA) => ({ from, to: RECIPIENT.toBase58(), value: 1n, data: base64Encode(v0([transfer()]).serialize()) });

  it('an rpcUrl of another network: refused before the vault, nothing broadcast, the window let go', async () => {
    rpc({ getGenesisHash: MAINNET_GENESIS });
    const { provider, vault, hana } = setup();
    const e = await refusal(provider.signAndSendTransaction(params()));
    expect([e.code, e.message]).toEqual([-32603, WRONG_NETWORK]);
    expect(vault.calls).toEqual([]);
    expect(rpcMethods()).toEqual(['getGenesisHash']);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('dispose(), a sign-out or another user while the window is open: refused once answered, nothing broadcast', { retry: 0 }, async () => {
    for (const change of ['dispose', 'signout', 'other'] as const) {
      started = [];
      const hana = new ProviderHana();
      const { answer } = windowGate(hana.vault);
      const { provider } = setup(hana);
      const p = provider.signAndSendTransaction(params());
      await vi.waitFor(() => expect(hana.vault.seen('solana_signTransaction')).toHaveLength(1));
      if (change === 'dispose') provider.dispose();
      if (change === 'signout') hana.set(null);
      if (change === 'other') hana.set(SIGNED_IN_OTHER);
      answer();
      const e = await refusal(p);
      expect(e.code, change).toBe(change === 'dispose' ? 4900 : 4100);
      expect(started, change).not.toContain('sendTransaction');
      expect(hana.tickets[0]!.cancel, change).toHaveBeenCalled();
    }
  });

  it('a broadcast that never answers fails after 20 s, naming the signature it may still land under', async () => {
    const controllers: AbortController[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController();
      controllers.push(c);
      return c.signal;
    });
    hangs.sendTransaction = 1;
    const { provider, hana } = setup();
    const p = provider.signAndSendTransaction(params());
    await vi.waitFor(() => expect(rpcMethods()).toContain('sendTransaction'));
    controllers.at(-1)!.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    const e = await refusal(p);
    expect(e.code).toBe(-32603);
    expect(e.message).toMatch(/^Solana RPC request failed/u);
    // The same message signed again (Ed25519 is deterministic): the id the broadcast would have landed under.
    const signed = await provider.buildV0Txn([raw(transfer())]);
    expect((e.data as { signature: string }).signature).toBe(solanaIdOf(signed));
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
  });
});

describe('sendTransaction', () => {
  it('broadcasts the bytes as given (bytes or an array of byte values) and signs nothing', async () => {
    const { provider, vault, hana } = setup();
    const signed = await provider.buildV0Txn([raw(transfer())]);
    vault.calls.length = 0;
    const id = await provider.sendTransaction(signed);
    expect(await provider.sendTransaction([...signed])).toBe(id);
    expect(vault.calls).toEqual([]);
    expect(hana.prepareApproval).toHaveBeenCalledTimes(1); // the build's only
    const sends = net.rpcCalls(RPC, 'sendTransaction');
    expect(sends.map((c) => (c.params as [string])[0])).toEqual([base64Encode(signed), base64Encode(signed)]);
  });

  it.each([
    ['nothing', undefined],
    ['empty bytes', new Uint8Array()],
    ['too many bytes', new Uint8Array(1233)],
    ['values that aren’t bytes', [1, 256]],
    ['a string', 'AQ=='],
  ])('refuses %s (-32602), sending nothing', async (_name, bytes) => {
    const e = await refusal(setup().provider.sendTransaction(bytes as never));
    expect([e.code, e.message]).toEqual([-32602, 'sendTransaction takes a signed transaction (bytes)']);
    expect(net.calls).toEqual([]);
  });

  it('an rpcUrl of another network, with nothing built first: refused, nothing broadcast', async () => {
    const signed = await setup().provider.buildV0Txn([raw(transfer())]);
    net.calls.length = 0;
    rpc({ getGenesisHash: MAINNET_GENESIS });
    const e = await refusal(setup().provider.sendTransaction(signed));
    expect([e.code, e.message]).toEqual([-32603, WRONG_NETWORK]);
    expect(rpcMethods()).toEqual(['getGenesisHash']);
  });

  it('a failure names the signature the bytes land under (data.signature), so the app can look it up', async () => {
    const signed = await setup().provider.buildV0Txn([raw(transfer())]);
    const id = solanaIdOf(signed);
    // The node refuses it.
    rpc({ sendTransaction: () => { throw { code: -32002, message: 'Blockhash not found' }; } });
    const refused = await refusal(setup().provider.sendTransaction(signed));
    expect(refused.message).toBe('Solana RPC refused the transaction');
    expect(refused.data).toMatchObject({ rpcCode: -32002, signature: id });
    // It answers another signature.
    rpc({ sendTransaction: bs58(new Uint8Array(64).fill(2)) });
    const other = await refusal(setup().provider.sendTransaction(signed));
    expect([other.message, (other.data as { signature: string }).signature]).toEqual(['Solana RPC returned another signature', id]);
    // It never answers (20 s).
    rpc();
    const controllers: AbortController[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController();
      controllers.push(c);
      return c.signal;
    });
    hangs.sendTransaction = 1;
    const p = setup().provider.sendTransaction(signed);
    await vi.waitFor(() => expect(started.filter((m) => m === 'sendTransaction')).toHaveLength(3));
    controllers.at(-1)!.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    const timedOut = await refusal(p);
    expect(timedOut.message).toMatch(/^Solana RPC request failed/u);
    expect((timedOut.data as { signature: string }).signature).toBe(id);
  });

  it('dispose() during the broadcast: 4900 at once, naming the signature', { retry: 0 }, async () => {
    const signed = await setup().provider.buildV0Txn([raw(transfer())]);
    started = [];
    hangs.sendTransaction = 1;
    const { provider } = setup();
    const p = provider.sendTransaction(signed);
    await vi.waitFor(() => expect(started).toContain('sendTransaction'));
    provider.dispose();
    expect(await refusal(p)).toMatchObject({ code: 4900, data: { signature: solanaIdOf(signed) } });
  });

  it('bytes with no signature yet, or that don’t decode: a failure names none', async () => {
    rpc({ sendTransaction: () => { throw { code: -32003, message: 'Transaction signature verification failure' }; } });
    for (const bytes of [v0([transfer()]).serialize(), Uint8Array.of(1)]) {
      const e = await refusal(setup().provider.sendTransaction(bytes));
      expect(e.message).toBe('Solana RPC refused the transaction');
      expect(e.data).not.toHaveProperty('signature');
    }
  });

  it('a malformed answer is -32603', async () => {
    rpc({ sendTransaction: 'not-a-signature' });
    expect((await refusal(setup().provider.sendTransaction(Uint8Array.of(1)))).message).toBe('Solana RPC returned a malformed sendTransaction result');
  });
});

describe('waitForConfirmation', () => {
  const SIG = bs58(new Uint8Array(64).fill(4));
  const status = (confirmationStatus: string | undefined, err: unknown = null, extra: Record<string, unknown> = {}) => ({
    context: { slot: 50 },
    value: [{ slot: 49, confirmations: confirmationStatus === 'finalized' ? null : 1, err, ...(confirmationStatus === undefined ? {} : { confirmationStatus }), ...extra }],
  });

  beforeEach(() => vi.useFakeTimers());

  it('polls getSignatureStatuses every 2 s until the commitment is reached', async () => {
    statuses = [{ context: { slot: 1 }, value: [null] }, status('processed'), status('confirmed')];
    const { provider } = setup();
    const p = provider.waitForConfirmation(SIG, 'confirmed');
    await vi.advanceTimersByTimeAsync(SOLANA_CONFIRM_POLL_MS * 2);
    await expect(p).resolves.toEqual({ context: { slot: 50 }, value: { err: null } });
    const polls = net.rpcCalls(RPC, 'getSignatureStatuses');
    expect(polls).toHaveLength(3);
    expect(polls[0]!.params).toEqual([[SIG], { searchTransactionHistory: true }]);
    expect(polls[1]!.at - polls[0]!.at).toBe(SOLANA_CONFIRM_POLL_MS);
  });

  it('finalized by default; an older node’s `confirmations: null` is finalized; an error on chain is passed through', async () => {
    statuses = [status('confirmed'), { context: { slot: 60 }, value: [{ slot: 59, confirmations: null, err: { InstructionError: [0, 'Custom'] } }] }];
    const { provider } = setup();
    const p = provider.waitForConfirmation(SIG, undefined as never);
    await vi.advanceTimersByTimeAsync(SOLANA_CONFIRM_POLL_MS);
    await expect(p).resolves.toEqual({ context: { slot: 60 }, value: { err: { InstructionError: [0, 'Custom'] } } });
  });

  it.each([
    ['processed', 'processed'],
    ['recent', 'processed'],
    ['single', 'confirmed'],
    ['singleGossip', 'confirmed'],
    ['root', 'finalized'],
    ['max', 'finalized'],
  ])('%s is reached at %s', async (commitment, reached) => {
    statuses = [status(reached === 'processed' ? undefined : 'processed', null, reached === 'processed' ? { confirmations: 0, confirmationStatus: 'processed' } : {}), status(reached)];
    const { provider } = setup();
    const p = provider.waitForConfirmation(SIG, commitment as Commitment);
    await vi.advanceTimersByTimeAsync(SOLANA_CONFIRM_POLL_MS);
    await expect(p).resolves.toMatchObject({ value: { err: null } });
    expect(net.rpcCalls(RPC, 'getSignatureStatuses')).toHaveLength(reached === 'processed' ? 1 : 2);
  });

  it('RPC faults and malformed answers keep it polling; after 60 s: receipt_timeout with the last fault', async () => {
    let n = 0;
    rpc({
      getSignatureStatuses: () => {
        n += 1;
        if (n % 2 === 0) return { value: 'garbage' };
        throw { code: -32005, message: 'node is behind' };
      },
    });
    const { provider } = setup();
    const p = provider.waitForConfirmation(SIG, 'confirmed');
    const e = rejection(p);
    await vi.advanceTimersByTimeAsync(SOLANA_CONFIRM_TIMEOUT_MS + SOLANA_CONFIRM_POLL_MS);
    const err = await e;
    expect(err.code).toBe(-32603);
    expect(err.message).toBe(`Transaction ${SIG} was not confirmed on Solana devnet within 60 s`);
    expect(err.data).toMatchObject({ reason: 'receipt_timeout', signature: SIG });
    expect(typeof (err.data as { lastError?: string }).lastError).toBe('string');
    expect(n).toBe(SOLANA_CONFIRM_TIMEOUT_MS / SOLANA_CONFIRM_POLL_MS + 1);
  });

  it('a node of another network ends it at once', async () => {
    rpc({ getGenesisHash: MAINNET_GENESIS });
    const e = await refusal(setup().provider.waitForConfirmation(SIG, 'confirmed'));
    expect(e.message).toBe(WRONG_NETWORK);
    expect(net.rpcCalls(RPC, 'getSignatureStatuses')).toEqual([]);
  });

  it('dispose() ends it at once', { retry: 0 }, async () => {
    const { provider } = setup();
    const p = rejection(provider.waitForConfirmation(SIG, 'confirmed'));
    await vi.advanceTimersByTimeAsync(SOLANA_CONFIRM_POLL_MS / 2);
    provider.dispose();
    const e = await p;
    expect([e.code, e.message]).toEqual([4900, DISPOSED]);
  });

  it('refuses a signature or commitment that isn’t one (-32602)', async () => {
    const { provider } = setup();
    expect((await refusal(provider.waitForConfirmation('nope', 'confirmed'))).message).toBe('waitForConfirmation takes a transaction signature (base58)');
    expect((await refusal(provider.waitForConfirmation(SIG, 'soon' as never))).message).toBe('commitment must be processed, confirmed or finalized');
    expect(net.calls).toEqual([]);
  });
});

describe('reads', () => {
  it('getBalance and getTokenAccountBalance read rpcUrl at `confirmed`, after its check, and pass the answer through', async () => {
    const { provider, vault } = setup();
    await expect(provider.getBalance(SOLANA)).resolves.toBe(1_500_000_000);
    await expect(provider.getTokenAccountBalance(SOLANA)).resolves.toEqual({ context: { slot: 4, apiVersion: '2.0.0' }, value: { amount: '2500000', decimals: 6, uiAmount: 2.5, uiAmountString: '2.5' } });
    expect(rpcMethods()).toEqual(['getGenesisHash', 'getBalance', 'getTokenAccountBalance']);
    expect(net.rpcCalls(RPC, 'getBalance')[0]!.params).toEqual([SOLANA, { commitment: 'confirmed' }]);
    expect(vault.calls).toEqual([]);
  });

  it('malformed answers are -32603; an address that isn’t one is -32602', async () => {
    rpc({ getBalance: { value: -1 }, getTokenAccountBalance: { context: { slot: 1 }, value: { amount: '1.5', decimals: 6, uiAmount: 1.5 } } });
    const { provider } = setup();
    expect((await refusal(provider.getBalance(SOLANA))).message).toBe('Solana RPC returned a malformed getBalance');
    expect((await refusal(provider.getTokenAccountBalance(SOLANA))).message).toBe('Solana RPC returned a malformed getTokenAccountBalance');
    expect((await refusal(provider.getBalance('x'))).code).toBe(-32602);
    expect((await refusal(provider.getTokenAccountBalance('x'))).code).toBe(-32602);
  });
});

describe('dispose()', () => {
  it('every member refuses with 4900 from then on, before any request; a second dispose does nothing', async () => {
    const { provider, hana } = setup();
    provider.dispose();
    provider.dispose();
    const calls: Promise<unknown>[] = [
      provider.getWalletAddress(),
      provider.buildV0Txn([raw(transfer())]),
      provider.signAndSendTransaction({ from: SOLANA, to: SOLANA, value: 0n, data: base64Encode(v0([transfer()]).serialize()) }),
      provider.sendTransaction(Uint8Array.of(1)),
      provider.waitForConfirmation(bs58(new Uint8Array(64).fill(4)), 'confirmed'),
      provider.getAssociatedTokenAddress(USDC_DEVNET.toBase58()),
      provider.getBalance(SOLANA),
      provider.getTokenAccountBalance(SOLANA),
    ];
    for (const p of calls) {
      const e = await refusal(p);
      expect([e.code, e.message]).toEqual([4900, DISPOSED]);
    }
    expect(() => provider.getWalletBase58PublicKey()).toThrow(DISPOSED);
    expect(hana.login).not.toHaveBeenCalled();
    expect(hana.prepareApproval).not.toHaveBeenCalled();
    expect(net.calls).toEqual([]);
  });

  it('a sign-in that ends after dispose() gives no address', { retry: 0 }, async () => {
    const hana = new ProviderHana(undefined, null);
    const { provider } = setup(hana);
    const p = provider.getWalletAddress();
    provider.dispose();
    const e = await refusal(p);
    expect(e.code).toBe(4900);
  });
});
