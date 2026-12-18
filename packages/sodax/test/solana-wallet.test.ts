// registerSodaxSolanaWallet (the Solana and Sui providers design, part 1): Journear Passport in a page's Solana wallet
// lists, over the real hana.solana and a vault that decides as the vault does. Each test gets its own page (an
// EventTarget as `window`) and its own copy of `@wallet-standard/app`, as wallet-standard.test.ts does.
// test/solana-wallet.dom.test.ts drives the same wallet through the real wallet adapter Sodax's kit uses.
import { SOLANA_MESSAGE_REFUSALS, SOLANA_TRANSACTION_REFUSALS, base64Encode, decodeSolanaTransaction, signSolanaTransfer, solanaTransaction } from '@hana-id/core';
import { HANA_ID_NAME, HanaError } from '@hana-id/web';
import type { SolanaSignMessageFeature, SolanaSignTransactionFeature } from '@solana/wallet-standard-features';
import type { WalletAdapterCompatibleStandardWallet } from '@solana/wallet-adapter-base';
import { VersionedTransaction } from '@solana/web3.js';
import type { StandardConnectFeature, StandardDisconnectFeature, StandardEventsFeature } from '@wallet-standard/features';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { SODAX_DEPOSIT_NOT_ON_DEVNET, type SodaxSolanaStandardWallet, type SodaxSolanaWalletFeatures, registerSodaxSolanaWallet } from '../src/solana.ts';
import { STANDARD_WALLET_ICON } from '../src/wallet-standard.ts';
import { rejection } from './helpers.ts';
import {
  BLOCKHASH,
  FakeHana,
  KEY,
  OTHER_SEED,
  OTHER_SOLANA,
  SEED,
  SIGNED_IN,
  SIGNED_IN_OTHER,
  SOLANA,
  SOLANA_OFF,
  legacy,
  refusedFixtures,
  windowGate,
  tokenSendIxs,
  transfer,
  unsignedLegacy,
  v0,
} from './solana-helpers.ts';

type Apps = Awaited<typeof import('@wallet-standard/app')>;
const APP_URL = import.meta.resolve('@wallet-standard/app');
let copies = 0;

function page(): EventTarget {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  return win;
}

async function appCopy(): Promise<Apps> {
  copies += 1;
  return (await import(/* @vite-ignore */ `${new URL('./wallets.js', APP_URL).href}?solana=${copies}`)) as Apps;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const OFF_WORDS = 'Not logged in, or Solana isn’t on in this Journear Passport environment';
const UNREGISTERED = 'This Journear Passport wallet was unregistered';
const NOT_OURS = 'The address is not the Journear Passport account';

function setup(hana = new FakeHana()) {
  page();
  const reg = registerSodaxSolanaWallet(hana.client, { network: 'devnet' });
  return { hana, vault: hana.vault, ...reg, f: reg.wallet.features };
}

async function connected(hana = new FakeHana()) {
  const s = setup(hana);
  const { accounts } = await s.f['standard:connect'].connect();
  return { ...s, account: accounts[0]! };
}

describe('registration', () => {
  it('lists Journear Passport with a page app, on devnet, with exactly the five features', async () => {
    page();
    const app = (await appCopy()).getWallets();
    const { wallet } = registerSodaxSolanaWallet(new FakeHana().client, { network: 'devnet' });
    expect(app.get()).toEqual([wallet]);
    expect(wallet.version).toBe('1.0.0');
    expect(wallet.name).toBe(HANA_ID_NAME);
    expect(wallet.icon).toBe(STANDARD_WALLET_ICON);
    expect(wallet.chains).toEqual(['solana:devnet']);
    expect(Object.keys(wallet.features).sort()).toEqual(['solana:signMessage', 'solana:signTransaction', 'standard:connect', 'standard:disconnect', 'standard:events']);
    expect(wallet.features['solana:signTransaction'].supportedTransactionVersions).toEqual(['legacy', 0]);
    expect(wallet.features['solana:signMessage'].version).toBe('1.1.0');
    expect(wallet.accounts).toEqual([]);
    expect(Object.isFrozen(wallet)).toBe(true);
    expect(Object.isFrozen(wallet.features)).toBe(true);
    for (const f of Object.values(wallet.features)) expect(Object.isFrozen(f)).toBe(true);
  });

  it('checks the client, the config and the page', () => {
    page();
    const hana = new FakeHana().client;
    expect(() => registerSodaxSolanaWallet(null as never, { network: 'devnet' })).toThrow('registerSodaxSolanaWallet takes the Journear Passport client (createHana)');
    expect(() => registerSodaxSolanaWallet({} as never, { network: 'devnet' })).toThrow(TypeError);
    expect(() => registerSodaxSolanaWallet(hana, null as never)).toThrow('registerSodaxSolanaWallet takes { network }');
    expect(() => registerSodaxSolanaWallet(hana, { network: 'mainnet-beta' as never })).toThrow("network must be 'devnet' or 'mainnet'");
    expect(() => registerSodaxSolanaWallet(hana, {} as never)).toThrow("network must be 'devnet' or 'mainnet'");
    vi.stubGlobal('window', undefined);
    expect(() => registerSodaxSolanaWallet(hana, { network: 'devnet' })).toThrow('registerSodaxSolanaWallet needs a browser window');
  });

  it('fits the Wallet Standard features and the wallet adapter’s compatible wallet (compile-time)', () => {
    expectTypeOf<SodaxSolanaStandardWallet>().toExtend<WalletAdapterCompatibleStandardWallet>();
    expectTypeOf<SodaxSolanaWalletFeatures>().toExtend<StandardConnectFeature & StandardDisconnectFeature & StandardEventsFeature & SolanaSignTransactionFeature & SolanaSignMessageFeature>();
  });
});

describe('standard:connect', () => {
  it('signs in in the call (so a click opens the window), then gives the user’s account', async () => {
    const hana = new FakeHana(undefined, null);
    const { f, wallet } = setup(hana);
    const p = f['standard:connect'].connect();
    expect(hana.login).toHaveBeenCalledTimes(1); // synchronously, before connect awaits anything
    const { accounts } = await p;
    expect(accounts).toHaveLength(1);
    const [a] = accounts;
    expect(a?.address).toBe(SOLANA);
    expect(a?.publicKey).toEqual(KEY.publicKey.toBytes());
    expect(a?.chains).toEqual(['solana:devnet']);
    expect(a?.features).toEqual(['solana:signTransaction', 'solana:signMessage']);
    expect(wallet.accounts).toEqual(accounts);
    expect(wallet.accounts[0]).toBe(a); // the same object while the address stays
    expect(Object.isFrozen(a)).toBe(true);
    a!.publicKey[0] = 0; // a copy each time
    expect(a?.publicKey).toEqual(KEY.publicKey.toBytes());
  });

  it('signed in already: no new sign-in window (hana.login resolves at once)', async () => {
    const { hana, account } = await connected();
    expect(hana.login).toHaveBeenCalledTimes(1);
    expect(account.address).toBe(SOLANA);
  });

  it('silent: never signs in; the account if signed in, else none', async () => {
    const out = new FakeHana(undefined, null);
    const a = setup(out);
    await expect(a.f['standard:connect'].connect({ silent: true })).resolves.toEqual({ accounts: [] });
    expect(out.login).not.toHaveBeenCalled();
    const b = setup();
    const { accounts } = await b.f['standard:connect'].connect({ silent: true });
    expect(accounts.map((x) => x.address)).toEqual([SOLANA]);
    expect(b.hana.login).not.toHaveBeenCalled();
  });

  it('Solana off in this environment: 4100 in hana.solana’s own words', async () => {
    const hana = new FakeHana(undefined, SOLANA_OFF);
    const { f, wallet } = setup(hana);
    const e = await rejection(f['standard:connect'].connect());
    expect(e.code).toBe(4100);
    expect(e.message).toBe(OFF_WORDS);
    let own: unknown;
    try {
      hana.solana.offchainMessage('x');
    } catch (err) {
      own = err;
    }
    expect((own as HanaError).message).toBe(OFF_WORDS);
    await expect(f['standard:connect'].connect({ silent: true })).resolves.toEqual({ accounts: [] });
    expect(wallet.accounts).toEqual([]);
  });

  it('a sign-in the user cancels rejects with its error, and nothing is connected', async () => {
    const hana = new FakeHana(undefined, null);
    hana.login.mockRejectedValueOnce(new HanaError('login_cancelled', 'The sign-in was cancelled'));
    const { f, wallet } = setup(hana);
    expect((await rejection(f['standard:connect'].connect())).code).toBe('login_cancelled');
    expect(wallet.accounts).toEqual([]);
  });
});

describe('standard:disconnect and standard:events', () => {
  it('disconnect forgets the account in this list only: the user stays signed in', async () => {
    const { f, wallet, hana, account } = await connected();
    const change = vi.fn();
    f['standard:events'].on('change', change);
    await f['standard:disconnect'].disconnect();
    expect(wallet.accounts).toEqual([]);
    expect(change).toHaveBeenCalledWith({ accounts: [] });
    expect(hana.addresses).toEqual(SIGNED_IN);
    expect(hana.solana.address).toBe(SOLANA);
    const e = await rejection(f['solana:signMessage'].signMessage({ account, message: new TextEncoder().encode('hi') }));
    expect([e.code, e.message]).toEqual([4100, NOT_OURS]);
    expect(hana.vault.calls).toEqual([]);
  });

  it('sign-out empties the list; the next sign-in elsewhere doesn’t reconnect it', async () => {
    const { f, wallet, hana } = await connected();
    const change = vi.fn();
    f['standard:events'].on('change', change);
    hana.set(null);
    expect(change).toHaveBeenLastCalledWith({ accounts: [] });
    expect(wallet.accounts).toEqual([]);
    hana.set(SIGNED_IN);
    expect(wallet.accounts).toEqual([]);
    expect(change).toHaveBeenCalledTimes(1);
  });

  it('another user signing in: change with their account; the old account is refused', async () => {
    const { f, wallet, hana, account } = await connected();
    const change = vi.fn();
    f['standard:events'].on('change', change);
    hana.vault.seed = OTHER_SEED;
    hana.set(SIGNED_IN_OTHER);
    expect(wallet.accounts.map((a) => a.address)).toEqual([OTHER_SOLANA]);
    expect(change).toHaveBeenCalledWith({ accounts: wallet.accounts });
    const e = await rejection(f['solana:signTransaction'].signTransaction({ account, transaction: unsignedLegacy(legacy([transfer()])) }));
    expect([e.code, e.message]).toEqual([4100, NOT_OURS]);
    expect(hana.vault.calls).toEqual([]);
  });

  it('a Solana-off session after a sign-in empties the list', async () => {
    const { wallet, hana } = await connected();
    hana.set(SOLANA_OFF);
    expect(wallet.accounts).toEqual([]);
  });

  it('a listener that throws doesn’t stop the others; its error is reported afterwards; off() stops one', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => 0) as never);
    const { f, hana } = await connected();
    const boom = new Error('listener failed');
    const first = vi.fn(() => {
      throw boom;
    });
    const second = vi.fn();
    const off = f['standard:events'].on('change', first);
    f['standard:events'].on('change', second);
    hana.set(null);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    const reported = timers.mock.calls[0]?.[0] as () => void;
    expect(reported).toThrow(boom);
    off();
    await f['standard:connect'].connect();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('on() of another event, or without a listener, does nothing', () => {
    const { f } = setup();
    expect(f['standard:events'].on('other' as never, vi.fn())).toBeTypeOf('function');
    expect(f['standard:events'].on('change', undefined as never)).toBeTypeOf('function');
  });
});

// M4: an entry for Solana mainnet, for Journear's staff mainnet demo. The entry is never the gate: it lists
// `solana:mainnet` and passes the request on; the vault refuses every app outside the demo (mainnet_not_allowed).
describe('a mainnet entry', () => {
  function mainnet(hana = new FakeHana(), demo = true) {
    page();
    hana.setDemo(demo);
    const reg = registerSodaxSolanaWallet(hana.client, { network: 'mainnet' });
    return { hana, vault: hana.vault, ...reg, f: reg.wallet.features };
  }

  it('lists solana:mainnet only, on the wallet and its account', async () => {
    const { wallet, f } = mainnet();
    expect(wallet.chains).toEqual(['solana:mainnet']);
    const { accounts } = await f['standard:connect'].connect();
    expect(accounts[0]?.chains).toEqual(['solana:mainnet']);
  });

  it('asks the vault for mainnet (chain absent or solana:mainnet), and passes its mainnet_not_allowed through, before any window', async () => {
    const { f, vault } = mainnet();
    const [account] = (await f['standard:connect'].connect()).accounts;
    const bytes = unsignedLegacy(legacy([transfer()]));
    for (const chain of [undefined, 'solana:mainnet'] as const) {
      const e = await rejection(f['solana:signTransaction'].signTransaction({ account: account!, transaction: bytes, ...(chain ? { chain } : {}) }));
      expect([e.code, (e.data as { reason: string }).reason]).toEqual([4100, 'mainnet_not_allowed']);
    }
    expect(vault.seen('solana_signTransaction').map((c) => c.params)).toEqual([
      { network: 'mainnet', transaction: base64Encode(bytes) },
      { network: 'mainnet', transaction: base64Encode(bytes) },
    ]);
  });

  it('in the staff demo (the vault allows it): signed for mainnet', async () => {
    const { f, vault } = mainnet();
    vault.mainnetAllowed = true;
    const [account] = (await f['standard:connect'].connect()).accounts;
    const bytes = unsignedLegacy(legacy([transfer()]));
    const [out] = await f['solana:signTransaction'].signTransaction({ account: account!, transaction: bytes });
    expect(base64Encode(out!.signedTransaction)).toBe(signSolanaTransfer(SEED, decodeSolanaTransaction(bytes).messageBytes, 'mainnet').signedTransaction);
  });

  // D1185 point 1: advisory listing. The entry lists the account on mainnet only in the staff demo; the vault stays the gate.
  it('outside the staff demo lists no account, and follows the demo turning on and off', async () => {
    const { hana, wallet, f } = mainnet(new FakeHana(), false);
    hana.setDemo(false, false); // not known yet: sign-in goes on, no account listed
    const seen: number[] = [];
    f['standard:events'].on('change', ({ accounts }) => seen.push(accounts?.length ?? -1));
    expect((await f['standard:connect'].connect()).accounts).toEqual([]);
    expect(wallet.accounts).toEqual([]);
    hana.setDemo(true, false); // still not known: still none
    expect(wallet.accounts).toEqual([]);
    hana.setDemo(false); // known off: none
    expect(wallet.accounts).toEqual([]);
    hana.setDemo(true);
    expect(wallet.accounts.map((a) => a.address)).toEqual([SOLANA]);
    hana.setDemo(false);
    expect(wallet.accounts).toEqual([]);
    expect(seen).toEqual([1, 0]);
  });

  it('a client without the demo fields (an older one) lists no mainnet account; a devnet entry lists as before', async () => {
    const hana = new FakeHana();
    (hana as { mainnetDemoKnown?: boolean }).mainnetDemoKnown = undefined as never;
    hana.mainnetDemo = { evmChains: [8453] };
    page();
    const reg = registerSodaxSolanaWallet(hana.client, { network: 'mainnet' });
    expect((await reg.wallet.features['standard:connect'].connect()).accounts).toEqual([]);
    reg.unregister();
    const { wallet, f } = setup(new FakeHana());
    await f['standard:connect'].connect();
    expect(wallet.accounts.map((a) => a.address)).toEqual([SOLANA]);
  });

  it('connect outside the staff demo (known): refused before the sign-in window, in the vault’s words', async () => {
    const { hana, f } = mainnet(new FakeHana(), false);
    await expect(f['standard:connect'].connect()).rejects.toMatchObject({ code: 4100, message: 'Journear doesn’t sign on Solana mainnet yet.', data: { reason: 'mainnet_not_allowed', chain: 'solana', network: 'mainnet' }, userMessage: 'Journear doesn’t sign on Solana mainnet yet.' });
    expect(hana.login).not.toHaveBeenCalled();
    // In the demo, and on devnet with the demo off, connect signs in as before.
    hana.setDemo(true);
    expect((await f['standard:connect'].connect()).accounts.map((a) => a.address)).toEqual([SOLANA]);
    const dev = new FakeHana();
    dev.setDemo(false);
    const { f: df } = setup(dev);
    expect((await df['standard:connect'].connect()).accounts.map((a) => a.address)).toEqual([SOLANA]);
  });

  it('unregister stops following the demo', () => {
    const { hana, unregister } = mainnet();
    expect(hana.demoListeners.size).toBe(1);
    unregister();
    expect(hana.demoListeners.size).toBe(0);
  });

  it('refuses devnet’s chain before any request', async () => {
    const { f, vault } = mainnet();
    const [account] = (await f['standard:connect'].connect()).accounts;
    const e = await rejection(f['solana:signTransaction'].signTransaction({ account: account!, transaction: unsignedLegacy(legacy([transfer()])), chain: 'solana:devnet' }));
    expect([e.code, e.message]).toEqual([-32602, "network must be 'mainnet'"]);
    expect(vault.seen('solana_signTransaction')).toEqual([]);
  });
});

describe('solana:signTransaction', () => {
  it('signs a plain SOL send, legacy and v0: the same bytes reach the vault, the signed transaction comes back', async () => {
    const { f, vault, account } = await connected();
    for (const bytes of [unsignedLegacy(legacy([transfer()])), v0([transfer()]).serialize()]) {
      const [out, ...rest] = await f['solana:signTransaction'].signTransaction({ account, transaction: bytes });
      expect(rest).toEqual([]);
      expect(vault.seen('solana_signTransaction').at(-1)?.params).toEqual({ network: 'devnet', transaction: base64Encode(bytes) });
      const expected = signSolanaTransfer(SEED, decodeSolanaTransaction(bytes).messageBytes, 'devnet');
      expect(base64Encode(out!.signedTransaction)).toBe(expected.signedTransaction);
    }
    const signed = VersionedTransaction.deserialize((await f['solana:signTransaction'].signTransaction({ account, transaction: v0([transfer()]).serialize() }))[0]!.signedTransaction);
    expect(signed.signatures).toHaveLength(1);
  });

  it('asks the vault in the call (so a click opens the window), with chain absent or solana:devnet', async () => {
    const { f, vault, account } = await connected();
    const bytes = unsignedLegacy(legacy([transfer()]));
    const p = f['solana:signTransaction'].signTransaction({ account, transaction: bytes, chain: 'solana:devnet' });
    expect(vault.seen('solana_signTransaction')).toHaveLength(1); // synchronously
    await p;
  });

  it('signs a token send (spl-token’s pair, and hana.solana.tokenSend’s): the vault decides on the env’s token check', async () => {
    const { f, vault, account, hana } = await connected();
    const built = hana.solana.tokenSend({ mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', to: OTHER_SOLANA, amount: 1n, decimals: 6, recentBlockhash: BLOCKHASH });
    for (const bytes of [unsignedLegacy(legacy(tokenSendIxs())), built]) {
      await expect(f['solana:signTransaction'].signTransaction({ account, transaction: bytes })).resolves.toHaveLength(1);
    }
    vault.tokenSends = false;
    const e = await rejection(f['solana:signTransaction'].signTransaction({ account, transaction: built }));
    expect([e.code, e.message, e.data]).toEqual([4100, SOLANA_TRANSACTION_REFUSALS.solana_token_check_off, { reason: 'solana_token_check_off', chain: 'solana' }]);
  });

  describe('refused by core’s rule before any request (no window), in the vault’s words', () => {
    for (const fx of refusedFixtures()) {
      it(fx.name, async () => {
        const { f, vault, account } = await connected();
        const e = await rejection(f['solana:signTransaction'].signTransaction({ account, transaction: fx.bytes }));
        expect(e).toBeInstanceOf(HanaError);
        expect(e.code).toBe(4100);
        expect(e.data).toEqual({ reason: fx.reason, chain: 'solana' });
        // A Sodax deposit on this devnet entry: the rule's reason, in words that say deposits are mainnet's only.
        expect(e.message).toBe(fx.sodaxDeposit ? SODAX_DEPOSIT_NOT_ON_DEVNET : SOLANA_TRANSACTION_REFUSALS[fx.reason as keyof typeof SOLANA_TRANSACTION_REFUSALS]);
        expect(vault.calls).toEqual([]);
      });
    }
  });

  it('the early refusal is the vault’s and the signer’s for every refused fixture (rule drift)', async () => {
    const { vault } = await connected();
    for (const fx of refusedFixtures()) {
      const { message, messageBytes } = decodeSolanaTransaction(fx.bytes);
      const rule = solanaTransaction(message, SOLANA, 'devnet');
      expect(rule.ok ? null : rule.reason, fx.name).toBe(fx.reason);
      expect(() => signSolanaTransfer(SEED, messageBytes, 'devnet'), fx.name).toThrow(SOLANA_TRANSACTION_REFUSALS[fx.reason as keyof typeof SOLANA_TRANSACTION_REFUSALS]);
      const e = await rejection(vault.request('solana_signTransaction', { network: 'devnet', transaction: base64Encode(fx.bytes) }));
      expect((e.data as { reason: string }).reason, fx.name).toBe(fx.reason);
    }
  });

  it('bytes that don’t decode go to the vault, which refuses them in its own words', async () => {
    const { f, vault, account } = await connected();
    const e = await rejection(f['solana:signTransaction'].signTransaction({ account, transaction: Uint8Array.of(1, 2, 3) }));
    expect(vault.seen('solana_signTransaction')).toHaveLength(1);
    expect(e.code).toBe(-32602);
  });

  it('refuses another chain, another account, a disconnected list, not one transaction, and non-bytes, before any request', async () => {
    const { f, vault, account } = await connected();
    const bytes = unsignedLegacy(legacy([transfer()]));
    const sign = f['solana:signTransaction'].signTransaction;
    const cases: [Promise<unknown>, number, string][] = [
      [sign({ account, transaction: bytes, chain: 'solana:mainnet' }), -32602, "network must be 'devnet'"],
      [sign({ account, transaction: bytes, chain: 'sui:testnet' }), -32602, "network must be 'devnet'"],
      [sign({ account: { address: OTHER_SOLANA }, transaction: bytes }), 4100, NOT_OURS],
      [sign({ account: null as never, transaction: bytes }), 4100, NOT_OURS],
      [sign(), -32602, 'Journear signs one transaction per request'],
      [sign({ account, transaction: bytes }, { account, transaction: bytes }), -32602, 'Journear signs one transaction per request'],
      [sign({ account, transaction: base64Encode(bytes) as never }), -32602, 'transaction must be bytes (a Uint8Array)'],
    ];
    for (const [p, code, message] of cases) {
      const e = await rejection(p);
      expect([e.code, e.message]).toEqual([code, message]);
    }
    await f['standard:disconnect'].disconnect();
    const e = await rejection(sign({ account, transaction: bytes }));
    expect([e.code, e.message]).toEqual([4100, NOT_OURS]); // a disconnected list
    expect(vault.calls).toEqual([]);
  });

  it('logged out: 4100 in hana.solana’s words, before any request', async () => {
    const { f, vault, account, hana } = await connected();
    hana.set(null);
    const e = await rejection(f['solana:signTransaction'].signTransaction({ account, transaction: unsignedLegacy(legacy([transfer()])) }));
    expect([e.code, e.message]).toEqual([4100, OFF_WORDS]);
    expect(vault.calls).toEqual([]);
  });

  it('a rejection in the window is 4001', async () => {
    const { f, vault, account } = await connected();
    vault.reject = true;
    expect((await rejection(f['solana:signTransaction'].signTransaction({ account, transaction: unsignedLegacy(legacy([transfer()])) }))).code).toBe(4001);
  });
});

describe('solana:signMessage', () => {
  it('signs readable text exactly as given, as ed25519', async () => {
    const { f, vault, account } = await connected();
    const message = new TextEncoder().encode('Sign in to example.com');
    const p = f['solana:signMessage'].signMessage({ account, message });
    expect(vault.seen('solana_signMessage')).toHaveLength(1); // in the call
    const [out, ...rest] = await p;
    expect(rest).toEqual([]);
    expect(out?.signedMessage).toEqual(message);
    expect(out?.signature).toHaveLength(64);
    expect(out?.signatureType).toBe('ed25519');
    expect(vault.seen('solana_signMessage')[0]?.params).toEqual({ message: base64Encode(message) });
  });

  it('refuses a message the rule refuses before any request, in the vault’s words', async () => {
    const { f, vault, account } = await connected();
    const e = await rejection(f['solana:signMessage'].signMessage({ account, message: Uint8Array.of(0, 1, 2, 0xff) }));
    expect(e.code).toBe(4100);
    const reason = (e.data as { reason: keyof typeof SOLANA_MESSAGE_REFUSALS }).reason;
    expect(reason).toMatch(/^solana_message_/u);
    expect(e.message).toBe(SOLANA_MESSAGE_REFUSALS[reason]);
    expect(vault.calls).toEqual([]);
  });

  it('refuses another account, not one message, and non-bytes, before any request', async () => {
    const { f, vault, account } = await connected();
    const message = new TextEncoder().encode('hi');
    const sign = f['solana:signMessage'].signMessage;
    const cases: [Promise<unknown>, number, string][] = [
      [sign({ account: { address: OTHER_SOLANA }, message }), 4100, NOT_OURS],
      [sign(), -32602, 'Journear signs one message per request'],
      [sign({ account, message }, { account, message }), -32602, 'Journear signs one message per request'],
      [sign({ account, message: 'hi' as never }), -32602, 'signMessage takes { message }'],
    ];
    for (const [p, code, text] of cases) {
      const e = await rejection(p);
      expect([e.code, e.message]).toEqual([code, text]);
    }
    expect(vault.calls).toEqual([]);
  });

  it('a signature by another key (the user switched meanwhile) is not returned', async () => {
    const { f, vault, account } = await connected();
    vault.seed = OTHER_SEED;
    const e = await rejection(f['solana:signMessage'].signMessage({ account, message: new TextEncoder().encode('hi') }));
    expect([e.code, e.message]).toEqual([4100, NOT_OURS]);
  });
});

describe('after unregister', () => {
  it('every feature refuses (4900), accounts are empty, lists get change, and the client listener is gone', async () => {
    const { f, wallet, unregister, hana, vault, account } = await connected();
    const change = vi.fn();
    f['standard:events'].on('change', change);
    unregister();
    unregister(); // again: nothing
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith({ accounts: [] });
    expect(wallet.accounts).toEqual([]);
    expect(hana.listeners.size).toBe(0);
    const bytes = unsignedLegacy(legacy([transfer()]));
    for (const p of [
      f['standard:connect'].connect(),
      f['standard:connect'].connect({ silent: true }),
      f['standard:disconnect'].disconnect(),
      f['solana:signTransaction'].signTransaction({ account, transaction: bytes }),
      f['solana:signMessage'].signMessage({ account, message: new TextEncoder().encode('hi') }),
    ]) {
      const e = await rejection(p);
      expect([e.code, e.message]).toEqual([4900, UNREGISTERED]);
    }
    expect(f['standard:events'].on('change', vi.fn())).toBeTypeOf('function');
    hana.set(SIGNED_IN_OTHER);
    expect(change).toHaveBeenCalledTimes(1);
    expect(vault.calls).toEqual([]);
    expect(hana.login).toHaveBeenCalledTimes(1);
  });

  describe('while the window is open', { retry: 0 }, () => {
    const plain = () => unsignedLegacy(legacy([transfer()]));
    const text = () => new TextEncoder().encode('hi');

    it('unregister: signTransaction and signMessage return nothing; each is refused (4900) when the window answers', async () => {
      const { f, vault, account, unregister } = await connected();
      const gate = windowGate(vault);
      const tx = rejection(f['solana:signTransaction'].signTransaction({ account, transaction: plain() }));
      const msg = rejection(f['solana:signMessage'].signMessage({ account, message: text() }));
      expect(vault.calls.map((c) => c.method)).toEqual(['solana_signTransaction', 'solana_signMessage']);
      unregister();
      gate.answer();
      for (const e of [await tx, await msg]) expect([e.code, e.message]).toEqual([4900, UNREGISTERED]);
    });

    it('disconnect: both are refused (4100) when the window answers', async () => {
      const { f, vault, account } = await connected();
      const gate = windowGate(vault);
      const tx = rejection(f['solana:signTransaction'].signTransaction({ account, transaction: plain() }));
      const msg = rejection(f['solana:signMessage'].signMessage({ account, message: text() }));
      await f['standard:disconnect'].disconnect();
      gate.answer();
      for (const e of [await tx, await msg]) expect([e.code, e.message]).toEqual([4100, NOT_OURS]);
    });

    it('another user signs in: both are refused (4100) when the window answers', async () => {
      const { f, vault, account, hana } = await connected();
      const gate = windowGate(vault);
      const tx = rejection(f['solana:signTransaction'].signTransaction({ account, transaction: plain() }));
      const msg = rejection(f['solana:signMessage'].signMessage({ account, message: text() }));
      hana.set(SIGNED_IN_OTHER);
      gate.answer();
      for (const e of [await tx, await msg]) expect([e.code, e.message]).toEqual([4100, NOT_OURS]);
    });

    it('sign-out: both are refused (4100, hana.solana’s words) when the window answers', async () => {
      const { f, vault, account, hana } = await connected();
      const gate = windowGate(vault);
      const tx = rejection(f['solana:signTransaction'].signTransaction({ account, transaction: plain() }));
      const msg = rejection(f['solana:signMessage'].signMessage({ account, message: text() }));
      hana.set(null);
      gate.answer();
      for (const e of [await tx, await msg]) expect([e.code, e.message]).toEqual([4100, OFF_WORDS]);
    });

    it('nothing changes: both resolve', async () => {
      const { f, vault, account } = await connected();
      const gate = windowGate(vault);
      const tx = f['solana:signTransaction'].signTransaction({ account, transaction: plain() });
      const msg = f['solana:signMessage'].signMessage({ account, message: text() });
      gate.answer();
      expect(await tx).toHaveLength(1);
      expect(await msg).toHaveLength(1);
    });
  });

  it('a script that registered the wallet object elsewhere, and kept that unregister, still gets refusals', async () => {
    const win = page();
    let kept: ((api: unknown) => void) | undefined;
    win.addEventListener('wallet-standard:register-wallet', (e) => {
      kept = (e as unknown as { detail: (api: unknown) => void }).detail;
    });
    const hana = new FakeHana();
    const { wallet, unregister } = registerSodaxSolanaWallet(hana.client, { network: 'devnet' });
    // The script's own registry holds the wallet object; our unregister can't take it out of that one.
    const held: SodaxSolanaStandardWallet[] = [];
    const theirs = { register: (w: SodaxSolanaStandardWallet) => (held.push(w), () => {}) };
    kept?.(theirs);
    await wallet.features['standard:connect'].connect();
    unregister();
    expect(held).toEqual([wallet]);
    const e = await rejection(held[0]!.features['solana:signTransaction'].signTransaction({ account: { address: SOLANA }, transaction: unsignedLegacy(legacy([transfer()])) }));
    expect([e.code, e.message]).toEqual([4900, UNREGISTERED]);
    expect(held[0]!.accounts).toEqual([]);
    kept?.({ register: vi.fn() }); // and the kept callback registers nowhere now
    expect(hana.vault.calls).toEqual([]);
  });

  it('leaves every page app', async () => {
    page();
    const app = (await appCopy()).getWallets();
    const { unregister } = registerSodaxSolanaWallet(new FakeHana().client, { network: 'devnet' });
    expect(app.get()).toHaveLength(1);
    unregister();
    expect(app.get()).toEqual([]);
  });
});
