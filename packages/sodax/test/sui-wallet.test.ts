// registerSodaxSuiWallet (createSodaxSuiWallet with the node stand-in): Journear Passport in a page's Sui wallet
// lists. The real hana.sui over a vault that decides as the vault does; transactions built with the real @mysten/sui
// (offline, everything set). Each refusal: its reason, the existing words, no vault request, the prepared window let go.
import { SUI_MESSAGE_REFUSALS, SUI_TOKEN_REFUSALS, SUI_TRANSACTION_REFUSALS, base64Decode, base64Encode, suiAddress, utf8 } from '@hana-id/core';
import { HANA_ID_NAME, HanaError } from '@hana-id/web';
import type { SuiSignPersonalMessageFeature, SuiSignTransactionFeature, StandardConnectFeature, StandardDisconnectFeature, StandardEventsFeature } from '@mysten/wallet-standard';
import { verifyPersonalMessageSignature, verifyTransactionSignature } from '@mysten/sui/verify';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { MYSTEN_SUI_MISSING, mystenSuiLoader } from '../src/sui-peer.ts';
import { SUI_NODE_TIMEOUT, SUI_NODE_TIMEOUT_MS, SUI_OFF_MESSAGE, type SuiLibrary, grpcWrongNetwork } from '../src/sui-sign.ts';

const SUI_GRPC_WRONG_NETWORK = 'grpcUrl is not a Sui testnet node';
import { type SodaxSuiWalletDeps, createSodaxSuiWallet } from '../src/sui-wallet.ts';
import type { SodaxSuiStandardWallet, SodaxSuiWalletRegistration } from '../src/sui.ts';
import { STANDARD_WALLET_ICON } from '../src/wallet-standard.ts';
import {
  FakeHana,
  FakeNode,
  FakeSuiVault,
  GRPC,
  LIB,
  NO_KEY,
  OTHER_SEED,
  OTHER_SUI,
  KEY,

  SIGNED_IN,
  SIGNED_IN_OTHER,
  SUI,
  SUI_OFF,
  countingLib,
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

type Apps = Awaited<typeof import('@wallet-standard/app')>;
const APP_URL = import.meta.resolve('@wallet-standard/app');
let copies = 0;
/** A new copy of `@wallet-standard/app` (its own list) on `win`. */
async function appCopy(win: EventTarget): Promise<ReturnType<Apps['getWallets']>> {
  vi.stubGlobal('window', win);
  copies += 1;
  return ((await import(/* @vite-ignore */ `${new URL('./wallets.js', APP_URL).href}?sui=${copies}`)) as Apps).getWallets();
}

const NOT_OURS = 'The address is not the Journear Passport account';
const UNREGISTERED = 'This Journear Passport wallet was unregistered';

let regs: SodaxSuiWalletRegistration[] = [];
beforeEach(() => FakeNode.reset());
afterEach(() => {
  for (const r of regs.splice(0)) r.unregister();
  vi.unstubAllGlobals();
});

function register(hana = new FakeHana(), o: { lib?: SuiLibrary; loadSui?: SodaxSuiWalletDeps['loadSui']; win?: EventTarget } = {}) {
  const win = o.win ?? new EventTarget();
  const reg = createSodaxSuiWallet(hana.client, { network: 'testnet', grpcUrl: GRPC }, { loadSui: o.loadSui ?? (async () => o.lib ?? LIB), window: win });
  regs.push(reg);
  const wallet = reg.wallet;
  const f = wallet.features;
  return { hana, reg, wallet, win, f };
}

async function connected(hana = new FakeHana(), o: Parameters<typeof register>[1] = {}) {
  const r = register(hana, o);
  await r.f['standard:connect'].connect();
  const account = r.wallet.accounts[0]!;
  const sign = (tx: Parameters<typeof wrap>[0], over: Record<string, unknown> = {}) => r.f['sui:signTransaction'].signTransaction({ transaction: wrap(tx), account, chain: 'sui:testnet', ...over } as never);
  return { ...r, account, sign };
}

async function refusal(p: Promise<unknown>): Promise<HanaError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(HanaError);
  return e as HanaError;
}

describe('the wallet', () => {
  it('fits @mysten/wallet-standard’s features (the types dapp-kit reads)', () => {
    type F = SodaxSuiStandardWallet['features'];
    expectTypeOf<F['standard:connect']>().toMatchTypeOf<StandardConnectFeature['standard:connect']>();
    expectTypeOf<F['standard:disconnect']>().toMatchTypeOf<StandardDisconnectFeature['standard:disconnect']>();
    expectTypeOf<F['standard:events']>().toMatchTypeOf<StandardEventsFeature['standard:events']>();
    expectTypeOf<F['sui:signTransaction']>().toMatchTypeOf<SuiSignTransactionFeature['sui:signTransaction']>();
    expectTypeOf<F['sui:signPersonalMessage']>().toMatchTypeOf<SuiSignPersonalMessageFeature['sui:signPersonalMessage']>();
  });

  it('is Journear Passport on Sui testnet, with exactly the features it signs through, frozen, listed by the page’s apps', async () => {
    const win = new EventTarget();
    const app = await appCopy(win);
    const { wallet } = register(undefined, { win });
    expect(app.get()).toEqual([wallet]);
    expect(wallet.name).toBe(HANA_ID_NAME);
    expect(wallet.icon).toBe(STANDARD_WALLET_ICON);
    expect(wallet.version).toBe('1.0.0');
    expect(wallet.chains).toEqual(['sui:testnet']);
    expect(Object.keys(wallet.features).sort()).toEqual(['standard:connect', 'standard:disconnect', 'standard:events', 'sui:signPersonalMessage', 'sui:signTransaction']);
    expect(wallet.features['sui:signTransaction'].version).toBe('2.0.0');
    expect(wallet.features['sui:signPersonalMessage'].version).toBe('1.1.0');
    expect(wallet.accounts).toEqual([]);
    expect(Object.isFrozen(wallet)).toBe(true);
    expect(Object.isFrozen(wallet.features)).toBe(true);
  });

  it.each([
    [[null, { network: 'testnet', grpcUrl: GRPC }], 'registerSodaxSuiWallet takes the Journear Passport client (createHana)'],
    [[{ sui: {} }, { network: 'testnet', grpcUrl: GRPC }], 'registerSodaxSuiWallet takes the Journear Passport client (createHana)'],
    [['hana', undefined], 'registerSodaxSuiWallet takes { network, grpcUrl }'],
    [['hana', { network: 'devnet', grpcUrl: GRPC }], "network must be 'testnet' or 'mainnet'"],
    [['hana', { network: 'testnet' }], 'grpcUrl must be a URL'],
    [['hana', { network: 'testnet', grpcUrl: 'ftp://x.test' }], /grpcUrl/u],
  ] as const)('refuses %j', ([h, config], message) => {
    const hana = h === 'hana' ? new FakeHana().client : h;
    expect(() => createSodaxSuiWallet(hana as never, config as never, { loadSui: async () => LIB, window: new EventTarget() })).toThrow(message);
  });

  it('needs a page', () => {
    expect(() => createSodaxSuiWallet(new FakeHana().client, { network: 'testnet', grpcUrl: GRPC }, { loadSui: async () => LIB, window: undefined })).toThrow('registerSodaxSuiWallet needs a browser window');
  });
});

describe('connect, disconnect and events', () => {
  it('connect signs in (at once when signed in) and gives the account: address, public key, testnet, the two signing features', async () => {
    const { f, wallet, hana } = register(new FakeHana(undefined, null));
    const r = await f['standard:connect'].connect();
    expect(hana.login).toHaveBeenCalledTimes(1);
    expect(r.accounts).toHaveLength(1);
    const a = r.accounts[0]!;
    expect(a.address).toBe(SUI);
    expect(a.publicKey).toEqual(KEY);
    expect(suiAddress(a.publicKey)).toBe(SUI);
    expect(a.chains).toEqual(['sui:testnet']);
    expect(a.features).toEqual(['sui:signTransaction', 'sui:signPersonalMessage']);
    expect(wallet.accounts).toEqual([a]);
    // The same object while the address stays; its key a copy each read.
    expect(wallet.accounts[0]).toBe(a);
    a.publicKey.fill(0);
    expect(a.publicKey).toEqual(KEY);
  });

  it('silent connect opens nothing: the account when signed in, else none', async () => {
    const out = register(new FakeHana(undefined, null));
    expect((await out.f['standard:connect'].connect({ silent: true })).accounts).toEqual([]);
    expect(out.hana.login).not.toHaveBeenCalled();
    const inn = register();
    expect((await inn.f['standard:connect'].connect({ silent: true })).accounts.map((a) => a.address)).toEqual([SUI]);
    expect(inn.hana.login).not.toHaveBeenCalled();
  });

  it.each([
    ['Sui is off', SUI_OFF],
    ['the vault reports no Sui key', NO_KEY],
  ] as const)('refuses where %s (4100, hana.sui’s words), and silent connect gives none', async (_label, session) => {
    const { f, wallet } = register(new FakeHana(undefined, session));
    const e = await refusal(f['standard:connect'].connect());
    expect(e).toMatchObject({ code: 4100, message: SUI_OFF_MESSAGE });
    expect(SUI_OFF_MESSAGE).toBe('Not logged in, or Sui isn’t on in this Journear Passport environment');
    expect((await f['standard:connect'].connect({ silent: true })).accounts).toEqual([]);
    expect(wallet.accounts).toEqual([]);
  });

  it('hana.sui uses the same words for no Sui account', async () => {
    const hana = new FakeHana(undefined, null);
    await expect(hana.sui.signTransaction({ network: 'testnet', transaction: new Uint8Array(8) })).rejects.toMatchObject({ message: SUI_OFF_MESSAGE });
  });

  it('disconnect forgets the account in this list only: the user stays signed in', async () => {
    const { f, wallet, hana } = await connected();
    const seen: unknown[] = [];
    f['standard:events'].on('change', (p) => seen.push(p.accounts?.map((a) => a.address)));
    await f['standard:disconnect'].disconnect();
    expect(wallet.accounts).toEqual([]);
    expect(seen).toEqual([[]]);
    expect(hana.addresses?.sui).toBe(SUI);
    expect(hana.sui.address).toBe(SUI);
  });

  it('change follows the client: sign-out empties the list, another user replaces the account; unsubscribing stops it', async () => {
    const { f, wallet, hana } = await connected();
    const seen: unknown[] = [];
    const off = f['standard:events'].on('change', (p) => seen.push(p.accounts?.map((a) => a.address)));
    hana.set(SIGNED_IN_OTHER);
    expect(wallet.accounts.map((a) => a.address)).toEqual([OTHER_SUI]);
    hana.set(null);
    expect(wallet.accounts).toEqual([]);
    expect(seen).toEqual([[OTHER_SUI], []]);
    // Signed in again: not connected in this list until connect.
    hana.set(SIGNED_IN);
    expect(wallet.accounts).toEqual([]);
    off();
    await f['standard:connect'].connect();
    expect(seen).toEqual([[OTHER_SUI], []]);
  });

  it('a listener that throws doesn’t stop the others (its error is reported from a timer)', async () => {
    vi.useFakeTimers();
    try {
      const { f, reg } = register();
      const after = vi.fn();
      f['standard:events'].on('change', () => {
        throw new Error('app bug');
      });
      f['standard:events'].on('change', after);
      await f['standard:connect'].connect();
      expect(after).toHaveBeenCalledTimes(1);
      expect(() => vi.runAllTimers()).toThrow('app bug');
      reg.unregister();
      expect(after).toHaveBeenCalledTimes(2);
      expect(() => vi.runAllTimers()).toThrow('app bug');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sui:signTransaction: what is signed', () => {
  it('a plain SUI send: the window opens in the call, the bytes are the app’s transaction built for the user, the vault signs them', async () => {
    const { sign, hana } = await connected();
    const tx = plainSend();
    const expected = await plainSend().build();
    const p = sign(tx);
    expect(hana.prepareApproval).toHaveBeenCalledTimes(1);
    const r = await p;
    const [call] = hana.vault.seen('sui_signTransaction');
    expect(call!.params).toEqual({ network: 'testnet', transaction: base64Encode(expected) });
    expect(r).toEqual({ bytes: base64Encode(expected), signature: expect.any(String) });
    expect(Object.keys(r).sort()).toEqual(['bytes', 'signature']);
    expect((await verifyTransactionSignature(base64Decode(r.bytes), r.signature)).toSuiAddress()).toBe(SUI);
    expect(hana.tickets[0]!.cancel).not.toHaveBeenCalled();
  });

  it('sets the user as sender when the app left it unset', async () => {
    const { sign, hana } = await connected();
    await sign(plainSend({ sender: null }));
    expect(base64Decode(hana.vault.seen('sui_signTransaction')[0]!.params.transaction as string)).toEqual(await plainSend().build());
  });

  it('a token send in the one shape (hana.sui.tokenSend’s bytes, handed on as base64): the same bytes reach the vault', async () => {
    const { sign, hana } = await connected();
    const b64 = tokenSendBase64(hana);
    const r = await sign(b64);
    expect(hana.vault.seen('sui_signTransaction')[0]!.params.transaction).toBe(b64);
    expect(r.bytes).toBe(b64);
  });

  it('checks the node once, before the first build, and builds against it', async () => {
    const { sign } = await connected();
    await sign(plainSend());
    await sign(plainSend());
    expect(FakeNode.made).toEqual([{ network: 'testnet', baseUrl: GRPC }]);
    expect(FakeNode.asked).toBe(1);
  });
});

describe('sui:signTransaction: what is refused', () => {
  /** A refusal by core's rule: the reason, the words, nothing asked of the vault, the prepared window let go. */
  async function ruled(tx: Parameters<typeof wrap>[0] | ((hana: FakeHana) => Parameters<typeof wrap>[0]), reason: string) {
    const c = await connected();
    const e = await refusal(c.sign(typeof tx === 'function' ? tx(c.hana) : tx));
    expect(e.code).toBe(4100);
    expect(e.data).toEqual({ reason, chain: 'sui' });
    expect(e.message).toBe(SUI_TRANSACTION_REFUSALS[reason as keyof typeof SUI_TRANSACTION_REFUSALS]);
    expect(c.hana.vault.calls).toEqual([]);
    expect(c.hana.tickets).toHaveLength(1);
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
  }

  it.each([
    ['Sodax deposit of SUI (asset_manager::transfer)', sodaxDepositNative, 'sui_move_call'],
    ['Sodax deposit of a token', sodaxDepositToken, 'sui_move_call'],
    ['Sodax message (connection::send_message_ua)', sodaxSendMessage, 'sui_move_call'],
  ] as const)('%s: refused before the vault, in the existing words', async (_label, make, reason) => {
    await ruled(make(), reason);
    expect(SUI_TRANSACTION_REFUSALS.sui_move_call).toBe('Journear signs only a plain SUI or token send on Sui for now: this calls another Move function');
  });

  it.each([
    ['from another sender', () => plainSend({ sender: OTHER_SUI }), 'sui_other_sender'],
    ['with a sponsored fee', () => plainSend({ gasOwner: OTHER_SUI }), 'sui_sponsored'],
    ['to the user’s own address', () => plainSend({}, 5n, SUI), 'sui_send_to_self'],
    ['with nothing in it', () => newTx(), 'sui_not_a_send'],
  ] as const)('a transaction %s', async (_label, make, reason) => {
    await ruled(make(), reason);
  });

  it('a token send where the env’s check is off: the vault refuses it (sui_token_check_off), the window its own', async () => {
    const c = await connected();
    c.hana.vault.tokenSends = false;
    const e = await refusal(c.sign(tokenSendBase64(c.hana)));
    expect(e).toMatchObject({ code: 4100, message: SUI_TOKEN_REFUSALS.sui_token_check_off, data: { reason: 'sui_token_check_off' } });
    expect(c.hana.vault.seen('sui_signTransaction')).toHaveLength(1);
  });

  // M4: an entry for Sui mainnet, for Journear's staff mainnet demo. The entry is never the gate: it lists
  // `sui:mainnet`, checks its node is mainnet's, and passes the request on; the vault refuses every app outside the demo.
  describe('a mainnet entry', () => {
    const MAINNET_ID = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
    async function mainnet(hana = new FakeHana(), demo = true) {
      hana.setDemo(demo);
      const reg = createSodaxSuiWallet(hana.client, { network: 'mainnet', grpcUrl: GRPC }, { loadSui: async () => LIB, window: new EventTarget() });
      regs.push(reg);
      const f = reg.wallet.features;
      await f['standard:connect'].connect();
      const account = reg.wallet.accounts[0]!;
      const sign = (tx: Parameters<typeof wrap>[0], over: Record<string, unknown> = {}) => f['sui:signTransaction'].signTransaction({ transaction: wrap(tx), account, chain: 'sui:mainnet', ...over } as never);
      return { hana, wallet: reg.wallet, account, sign };
    }

    // D1185 point 1: advisory listing. The entry lists the account on mainnet only in the staff demo; the vault stays the gate.
    it('outside the staff demo lists no account, and follows the demo turning on and off', async () => {
      const hana = new FakeHana();
      hana.setDemo(false, false); // not known yet: sign-in goes on, no account listed
      const reg = createSodaxSuiWallet(hana.client, { network: 'mainnet', grpcUrl: GRPC }, { loadSui: async () => LIB, window: new EventTarget() });
      regs.push(reg);
      const seen: number[] = [];
      reg.wallet.features['standard:events'].on('change', ({ accounts }) => seen.push(accounts?.length ?? -1));
      expect((await reg.wallet.features['standard:connect'].connect()).accounts).toEqual([]);
      hana.setDemo(true, false);
      expect(reg.wallet.accounts).toEqual([]);
      hana.setDemo(false);
      expect(reg.wallet.accounts).toEqual([]);
      hana.setDemo(true);
      expect(reg.wallet.accounts.map((a) => a.address)).toEqual([SUI]);
      hana.setDemo(false);
      expect(reg.wallet.accounts).toEqual([]);
      expect(seen).toEqual([1, 0]);
      reg.unregister();
      expect(hana.demoListeners.size).toBe(0);
    });

    it('connect outside the staff demo (known): refused before the sign-in window, in the vault’s words', async () => {
      const hana = new FakeHana();
      hana.setDemo(false);
      const reg = createSodaxSuiWallet(hana.client, { network: 'mainnet', grpcUrl: GRPC }, { loadSui: async () => LIB, window: new EventTarget() });
      regs.push(reg);
      await expect(reg.wallet.features['standard:connect'].connect()).rejects.toMatchObject({ code: 4100, message: 'Journear doesn’t sign on Sui mainnet yet.', data: { reason: 'mainnet_not_allowed', chain: 'sui', network: 'mainnet' }, userMessage: 'Journear doesn’t sign on Sui mainnet yet.' });
      expect(hana.login).not.toHaveBeenCalled();
      hana.setDemo(true);
      expect((await reg.wallet.features['standard:connect'].connect()).accounts.map((a) => a.address)).toEqual([SUI]);
    });

    it('lists sui:mainnet only, on the wallet and its account', async () => {
      const m = await mainnet();
      expect(m.wallet.chains).toEqual(['sui:mainnet']);
      expect(m.account.chains).toEqual(['sui:mainnet']);
    });

    it('a mainnet node: asks the vault for mainnet and passes its mainnet_not_allowed through', async () => {
      FakeNode.chainIdentifier = MAINNET_ID;
      const m = await mainnet();
      const e = await refusal(m.sign(plainSend()));
      expect(e).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed' } });
      expect(m.hana.vault.seen('sui_signTransaction').map((c) => c.params.network)).toEqual(['mainnet']);
    });

    it('in the staff demo (the vault allows it): signed for mainnet', async () => {
      FakeNode.chainIdentifier = MAINNET_ID;
      const m = await mainnet();
      m.hana.vault.mainnetAllowed = true;
      const out = await m.sign(plainSend());
      expect(await verifyTransactionSignature(base64Decode(out.bytes), out.signature, { address: SUI })).toBeTruthy();
    });

    it('a testnet node, or testnet’s chain asked: refused before the vault', async () => {
      const m = await mainnet();
      expect(await refusal(m.sign(plainSend()))).toMatchObject({ code: -32603, message: grpcWrongNetwork('mainnet') });
      // N5: mainnet's own words for another network, not testnet's sentence.
      expect(await refusal(m.sign(plainSend(), { chain: 'sui:testnet' }))).toMatchObject({ code: 4100, message: 'This is for another Sui network', data: { reason: 'sui_other_network' } });
      expect(m.hana.vault.calls).toEqual([]);
    });
  });

  it('another chain: refused in the existing words before any window', async () => {
    const c = await connected();
    const e = await refusal(c.sign(plainSend(), { chain: 'sui:mainnet' }));
    expect(e).toMatchObject({ code: 4100, message: SUI_TRANSACTION_REFUSALS.sui_other_network, data: { reason: 'sui_other_network', chain: 'sui' } });
    expect(c.hana.prepareApproval).not.toHaveBeenCalled();
    expect(c.hana.vault.calls).toEqual([]);
  });

  it('an account that isn’t the connected one, or none connected: refused before any window', async () => {
    const c = await connected();
    const other = { ...c.account, address: OTHER_SUI };
    expect(await refusal(c.sign(plainSend(), { account: other }))).toMatchObject({ code: 4100, message: NOT_OURS });
    await c.f['standard:disconnect'].disconnect();
    expect(await refusal(c.sign(plainSend()))).toMatchObject({ code: 4100, message: NOT_OURS });
    c.hana.set(null);
    expect(await refusal(c.sign(plainSend()))).toMatchObject({ code: 4100, message: SUI_OFF_MESSAGE });
    expect(c.hana.prepareApproval).not.toHaveBeenCalled();
    expect(c.hana.vault.calls).toEqual([]);
  });

  it('an input of the wrong shape: -32602, before any window', async () => {
    const c = await connected();
    for (const input of [undefined, {}, { transaction: {}, account: c.account, chain: 'sui:testnet' }, { transaction: 'AQID', account: c.account, chain: 'sui:testnet' }]) {
      const e = await refusal(c.f['sui:signTransaction'].signTransaction(input as never));
      expect(e).toMatchObject({ code: -32602, message: 'signTransaction takes { transaction, account, chain }' });
    }
    expect(c.hana.prepareApproval).not.toHaveBeenCalled();
  });

  it('a transaction whose toJSON gives no string: -32602, the window let go', async () => {
    const c = await connected();
    const e = await refusal(c.f['sui:signTransaction'].signTransaction({ transaction: { toJSON: async () => 42 }, account: c.account, chain: 'sui:testnet' } as never));
    expect(e).toMatchObject({ code: -32602, message: 'transaction.toJSON() must resolve a string (Transaction JSON or base64 bytes)' });
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('an aborted signal: refused before the window; aborted meanwhile, before the vault', async () => {
    const c = await connected();
    const done = new AbortController();
    done.abort();
    await expect(c.sign(plainSend(), { signal: done.signal })).rejects.toThrow();
    expect(c.hana.prepareApproval).not.toHaveBeenCalled();
    const later = new AbortController();
    const p = c.sign({ toJSON: async () => { later.abort(); return plainSend().toJSON(); } } as never, { signal: later.signal });
    await expect(p).rejects.toThrow();
    expect(c.hana.vault.calls).toEqual([]);
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('a node of another network: refused before anything is built or asked, and stays refused', async () => {
    FakeNode.chainIdentifier = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S'; // mainnet's
    const c = await connected();
    expect(grpcWrongNetwork('testnet')).toBe(SUI_GRPC_WRONG_NETWORK);
    expect(await refusal(c.sign(plainSend()))).toMatchObject({ code: -32603, message: SUI_GRPC_WRONG_NETWORK });
    expect(await refusal(c.sign(plainSend()))).toMatchObject({ message: SUI_GRPC_WRONG_NETWORK });
    expect(FakeNode.asked).toBe(1);
    expect(c.hana.vault.calls).toEqual([]);
    expect(c.hana.tickets.every((t) => t.cancel.mock.calls.length === 1)).toBe(true);
  });

  it('a node that can’t be reached: refused, and asked again next time', async () => {
    FakeNode.fail = 1;
    const c = await connected();
    expect(await refusal(c.sign(plainSend()))).toMatchObject({ code: -32603, message: 'fetch failed' });
    await c.sign(plainSend());
    expect(FakeNode.asked).toBe(2);
  });

  it('without @mysten/sui installed: -32603 and the developer message, the window let go, nothing asked', async () => {
    const hana = new FakeHana();
    const r = register(hana, { loadSui: mystenSuiLoader(() => Promise.reject(new Error("Cannot find package '@mysten/sui'"))) as unknown as SodaxSuiWalletDeps['loadSui'] });
    await r.f['standard:connect'].connect();
    const e = await refusal(r.f['sui:signTransaction'].signTransaction({ transaction: wrap(plainSend()), account: r.wallet.accounts[0]!, chain: 'sui:testnet' }));
    expect(e).toMatchObject({ code: -32603, message: MYSTEN_SUI_MISSING });
    expect(hana.tickets[0]!.cancel).toHaveBeenCalled();
    expect(hana.vault.calls).toEqual([]);
  });

  it('a transaction @mysten/sui can’t build: -32603 with its message, the window let go', async () => {
    const c = await connected();
    const e = await refusal(c.sign('not a transaction'));
    expect(e.code).toBe(-32603);
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalled();
    expect(c.hana.vault.calls).toEqual([]);
  });

  it('the user rejecting in the window: 4001 from the vault', async () => {
    const c = await connected();
    c.hana.vault.reject = true;
    expect(await refusal(c.sign(plainSend()))).toMatchObject({ code: 4001 });
  });
});

describe('sui:signPersonalMessage', () => {
  it('signs readable text through hana.sui: { bytes, signature }, exactly the bytes sent', async () => {
    const { f, account, hana } = await connected();
    const message = utf8('Hello from Sui');
    const r = await f['sui:signPersonalMessage'].signPersonalMessage({ message, account });
    expect(r.bytes).toBe(base64Encode(message));
    expect((await verifyPersonalMessageSignature(message, r.signature)).toSuiAddress()).toBe(SUI);
    expect(hana.vault.seen('sui_signPersonalMessage')).toHaveLength(1);
  });

  it('refuses what isn’t readable text before the vault (the message rule’s reason and words)', async () => {
    const { f, account, hana } = await connected();
    const e = await refusal(f['sui:signPersonalMessage'].signPersonalMessage({ message: Uint8Array.of(0, 1, 2, 0xff), account }));
    expect(e).toMatchObject({ code: 4100, data: { chain: 'sui' } });
    expect(e.message).toBe(SUI_MESSAGE_REFUSALS[(e.data as { reason: keyof typeof SUI_MESSAGE_REFUSALS }).reason]);
    expect(hana.vault.calls).toEqual([]);
  });

  it('refuses another account, none connected, and a message that isn’t bytes', async () => {
    const { f, account } = await connected();
    expect(await refusal(f['sui:signPersonalMessage'].signPersonalMessage({ message: utf8('hi'), account: { ...account, address: OTHER_SUI } }))).toMatchObject({ code: 4100, message: NOT_OURS });
    expect(await refusal(f['sui:signPersonalMessage'].signPersonalMessage({ message: 'hi' as never, account }))).toMatchObject({ code: -32602, message: 'message must be bytes (a Uint8Array)' });
    await f['standard:disconnect'].disconnect();
    expect(await refusal(f['sui:signPersonalMessage'].signPersonalMessage({ message: utf8('hi'), account }))).toMatchObject({ code: 4100, message: NOT_OURS });
  });
});

describe('while a request is in flight (the window open)', { retry: 0 }, () => {
  it('unregister: the signed transaction never reaches the app (4900)', async () => {
    const c = await connected();
    c.hana.vault.hold = true;
    const p = c.sign(plainSend());
    await vi.waitFor(() => expect(c.hana.vault.calls).toHaveLength(1));
    c.reg.unregister();
    c.hana.vault.release();
    expect(await refusal(p)).toMatchObject({ code: 4900, message: UNREGISTERED });
  });

  it('disconnect, sign-out or another user: refused (4100), nothing returned', async () => {
    for (const change of ['disconnect', 'signout', 'other'] as const) {
      const c = await connected();
      c.hana.vault.hold = true;
      const p = c.sign(plainSend());
      await vi.waitFor(() => expect(c.hana.vault.calls).toHaveLength(1));
      if (change === 'disconnect') await c.f['standard:disconnect'].disconnect();
      else if (change === 'signout') c.hana.set(null);
      else {
        c.hana.set(SIGNED_IN_OTHER);
        c.hana.vault.seed = OTHER_SEED;
      }
      c.hana.vault.release();
      expect((await refusal(p)).code).toBe(4100);
    }
  });

  it('unregister while a message is being signed: 4900', async () => {
    const c = await connected();
    c.hana.vault.hold = true;
    const p = c.f['sui:signPersonalMessage'].signPersonalMessage({ message: utf8('hi'), account: c.account });
    await vi.waitFor(() => expect(c.hana.vault.calls).toHaveLength(1));
    c.reg.unregister();
    c.hana.vault.release();
    expect(await refusal(p)).toMatchObject({ code: 4900, message: UNREGISTERED });
  });

  it('unregister while the transaction is being built: refused before the vault', async () => {
    const c = await connected();
    let go!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    const p = c.sign({ toJSON: async () => { await gate; return plainSend().toJSON(); } } as never);
    c.reg.unregister();
    go();
    expect(await refusal(p)).toMatchObject({ code: 4900 });
    expect(c.hana.vault.calls).toEqual([]);
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalled();
  });
});

describe('a node that doesn’t answer', () => {
  afterEach(() => vi.useRealTimers());

  it('the node check: -32603 after the timeout, the window let go, nothing built or asked; the next call asks again', async () => {
    vi.useFakeTimers();
    FakeNode.hang = 1;
    const { lib, builds } = countingLib();
    const c = await connected(new FakeHana(), { lib });
    const p = refusal(c.sign(plainSend()));
    await vi.advanceTimersByTimeAsync(SUI_NODE_TIMEOUT_MS - 1);
    expect(c.hana.tickets[0]!.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toMatchObject({ code: -32603, message: SUI_NODE_TIMEOUT });
    expect(SUI_NODE_TIMEOUT).toBe('The Sui node at grpcUrl did not answer in time');
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(builds()).toBe(0);
    expect(c.hana.vault.calls).toEqual([]);
    vi.useRealTimers();
    await c.sign(plainSend());
    expect(FakeNode.asked).toBe(2);
  });

  it('the build: -32603 after the timeout, the window let go, nothing asked of the vault; the next call builds again', async () => {
    vi.useFakeTimers();
    const hung = countingLib({ hang: 1 });
    const c = await connected(new FakeHana(), { lib: hung.lib });
    const p = refusal(c.sign(plainSend()));
    await vi.advanceTimersByTimeAsync(SUI_NODE_TIMEOUT_MS);
    expect(await p).toMatchObject({ code: -32603, message: SUI_NODE_TIMEOUT });
    expect(hung.builds()).toBe(1);
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(c.hana.vault.calls).toEqual([]);
    vi.useRealTimers();
    expect(await c.sign(plainSend())).toMatchObject({ signature: expect.any(String) });
    expect(hung.builds()).toBe(2);
    expect(FakeNode.asked).toBe(1);
  });
});

describe('a change during each step before the vault (each step checks again before the next)', { retry: 0 }, () => {
  it('unregistered while @mysten/sui loads: no node made, nothing built', async () => {
    const g = gate();
    const { lib, builds } = countingLib();
    let loading = 0;
    const c = await connected(new FakeHana(), {
      loadSui: async () => {
        loading += 1;
        await g.wait;
        return lib;
      },
    });
    const p = refusal(c.sign(plainSend()));
    await vi.waitFor(() => expect(loading).toBe(1));
    c.reg.unregister();
    g.open();
    expect(await p).toMatchObject({ code: 4900, message: UNREGISTERED });
    expect(FakeNode.made).toEqual([]);
    expect(builds()).toBe(0);
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('disconnected while the node is checked: nothing built', async () => {
    const g = gate();
    FakeNode.gate = g.wait;
    const { lib, builds } = countingLib();
    const c = await connected(new FakeHana(), { lib });
    const p = refusal(c.sign(plainSend()));
    await vi.waitFor(() => expect(FakeNode.asked).toBe(1));
    await c.f['standard:disconnect'].disconnect();
    g.open();
    expect(await p).toMatchObject({ code: 4100, message: NOT_OURS });
    expect(builds()).toBe(0);
    expect(c.hana.vault.calls).toEqual([]);
  });

  it('another user while the transaction builds: nothing asked of the vault', async () => {
    const g = gate();
    const { lib, builds } = countingLib({ before: g.wait });
    const c = await connected(new FakeHana(), { lib });
    const p = refusal(c.sign(plainSend()));
    await vi.waitFor(() => expect(builds()).toBe(1));
    c.hana.set(SIGNED_IN_OTHER);
    g.open();
    expect(await p).toMatchObject({ code: 4100, message: NOT_OURS });
    expect(c.hana.vault.calls).toEqual([]);
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalled();
  });

  it('aborted while the transaction builds: rejected at once (not when the build ends), the window let go', async () => {
    const g = gate();
    const { lib, builds } = countingLib({ before: g.wait });
    const c = await connected(new FakeHana(), { lib });
    const ctrl = new AbortController();
    const p = c.sign(plainSend(), { signal: ctrl.signal });
    await vi.waitFor(() => expect(builds()).toBe(1));
    ctrl.abort(new Error('the app gave up'));
    await expect(p).rejects.toThrow('the app gave up');
    expect(c.hana.tickets[0]!.cancel).toHaveBeenCalled();
    g.open();
    await new Promise((r) => setTimeout(r, 10));
    expect(c.hana.vault.calls).toEqual([]);
  });

  it('aborted while the vault’s window is open: the user’s answer is dropped, not returned', async () => {
    const c = await connected();
    c.hana.vault.hold = true;
    const ctrl = new AbortController();
    const p = c.sign(plainSend(), { signal: ctrl.signal });
    await vi.waitFor(() => expect(c.hana.vault.calls).toHaveLength(1));
    ctrl.abort(new Error('the app gave up'));
    c.hana.vault.release();
    await expect(p).rejects.toThrow('the app gave up');
  });
});

describe('unregister', () => {
  it('takes it out of the lists; after it every feature refuses (4900) and accounts is empty, whoever holds the object', async () => {
    const win = new EventTarget();
    const app = await appCopy(win);
    const c = await (async () => {
      const r = register(new FakeHana(), { win });
      await r.f['standard:connect'].connect();
      return r;
    })();
    const account = c.wallet.accounts[0]!;
    const seen: unknown[] = [];
    c.f['standard:events'].on('change', (p) => seen.push(p.accounts?.length));
    c.reg.unregister();
    expect(app.get()).toEqual([]);
    expect(c.wallet.accounts).toEqual([]);
    expect(seen).toEqual([0]);
    for (const p of [
      c.f['standard:connect'].connect(),
      c.f['standard:connect'].connect({ silent: true }),
      c.f['standard:disconnect'].disconnect(),
      c.f['sui:signTransaction'].signTransaction({ transaction: wrap(plainSend()), account, chain: 'sui:testnet' }),
      c.f['sui:signPersonalMessage'].signPersonalMessage({ message: utf8('hi'), account }),
    ]) {
      expect(await refusal(p)).toMatchObject({ code: 4900, message: UNREGISTERED });
    }
    expect(c.f['standard:events'].on('change', () => {})).toBeTypeOf('function');
    expect(c.hana.listeners.size).toBe(0);
    expect(c.hana.prepareApproval).not.toHaveBeenCalled();
    c.reg.unregister();
  });

  it('a re-sent app-ready from the same app joins it once; unregister leaves it', async () => {
    const win = new EventTarget();
    const app = await appCopy(win);
    const { reg, wallet } = register(undefined, { win });
    const register2 = vi.fn(() => () => {});
    const api = { register: register2 };
    for (let i = 0; i < 3; i++) win.dispatchEvent(Object.assign(new Event('wallet-standard:app-ready'), { detail: api }));
    expect(register2).toHaveBeenCalledTimes(1);
    expect(app.get()).toEqual([wallet]);
    reg.unregister();
    expect(app.get()).toEqual([]);
  });
});

describe('signing with a vault user switched under it', () => {
  it('a signature by another key than the account’s is never returned', async () => {
    const c = await connected();
    // The vault's session is another user's while the client still reports this one (a switch in flight).
    c.hana.vault.seed = OTHER_SEED;
    const e = await refusal(c.f['sui:signPersonalMessage'].signPersonalMessage({ message: utf8('hi'), account: c.account }));
    expect(e).toMatchObject({ code: 4100, message: NOT_OURS });
  });

  it('a vault answer that isn’t exactly the bytes built, signed by the account’s key, is never returned', async () => {
    for (const [name, tamper] of await suiAnswerTampers()) {
      const vault = new FakeSuiVault();
      tamperSuiAnswers(vault, tamper);
      const hana = new FakeHana(vault);
      const c = await connected(hana);
      expect(await refusal(c.sign(plainSend())), name).toMatchObject({ code: 4100, message: NOT_OURS });
    }
  });

  it('a transaction from this user is refused by the vault holding another (sui_other_sender)', async () => {
    const c = await connected();
    c.hana.vault.seed = OTHER_SEED;
    expect(await refusal(c.sign(plainSend()))).toMatchObject({ code: 4100, data: { reason: 'sui_other_sender' } });
  });
});


