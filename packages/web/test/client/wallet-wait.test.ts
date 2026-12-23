// @vitest-environment happy-dom
// Quiet sign-in piece 2 (D1009, docs/quiet-signin-spec.md section 4): a signing call or prepareApproval() made while a
// sign-in is LOADING the wallet waits for that wallet instead of failing with 4100. The approval window opens in the
// click; nothing reaches the vault before the sign-in ends; the request sent then is the one a signed-in call sends.
// Every waiting call is bound to the sign-in it began under.
//
// Never retried: most tests here start calls before a sign-in ends and settle them out of order.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalWindows, CLAIM_MS } from '../../src/client/approval-window.ts';
import { MAX_WAITING_CALLS, WAITING_WINDOW_POLL_MS } from '../../src/client/client.ts';
import type { HanaError } from '../../src/client/errors.ts';
import { EVM, EVM_2, LOGGED_IN, ORIGINS, STELLAR, STELLAR_2, type Setup, type SetupOptions, flush, rpcFetch, setup } from './harness.ts';

const TESTNET = 'Test SDF Network ; September 2015';
const XDR = 'AAAAAgAAAAA=';
const SIG64 = btoa(String.fromCharCode(...new Uint8Array(64).fill(1)));
const SIG65 = `0x${'11'.repeat(64)}1b`;
const SEPOLIA = 11155111;
const OTHER_CHAIN = 84532;
const EVM_CONFIG = {
  chains: [
    { id: SEPOLIA, rpcUrl: 'https://sepolia.rpc.test' },
    { id: OTHER_CHAIN, rpcUrl: 'https://base-sepolia.rpc.test' },
  ],
  defaultChainId: SEPOLIA,
};
const TO = '0x00000000000000000000000000000000000000bb';
const CHAIN = { eth_getTransactionCount: '0x3', eth_estimateGas: '0x5208', eth_getBlockByNumber: { baseFeePerGas: '0x3b9aca00' }, eth_maxPriorityFeePerGas: '0x59682f00', eth_sendRawTransaction: `0x${'ab'.repeat(32)}` };
const NEAR = 'ab'.repeat(32);
const ADDRESSES = { stellar: STELLAR, evm: EVM, near: NEAR };
const LOGIN_RESULT = { addresses: ADDRESSES, expiresAtMs: 1_900_000_000_000, persistence: 'session' as const };
const TYPED = JSON.stringify({ types: { EIP712Domain: [] }, primaryType: 'EIP712Domain', domain: {}, message: {} });
const SPONSORED_CALLS = [{ to: TO, data: '0x12345678' }];

let s: Setup;
let now = 0;
/** Added to the clock on every reading (a page whose main thread is far behind). */
let slowClock = 0;
/** The client's timers, run by hand (the close watch). */
let timers: Map<number, { fn: () => void; ms: number }>;
let nextTimer = 0;

afterEach(() => {
  s?.client.destroy();
  vi.unstubAllGlobals();
  setActivation('missing');
  document.body.replaceChildren();
});

function setActivation(state: boolean | 'missing'): void {
  if (state === 'missing') {
    delete (navigator as unknown as Record<string, unknown>).userActivation;
    return;
  }
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: state, hasBeenActive: true } });
}

/** Runs the close watch's pending tick (there is at most one). */
async function tick(): Promise<void> {
  const due = [...timers.entries()].filter(([, t]) => t.ms === WAITING_WINDOW_POLL_MS);
  for (const [id, t] of due) {
    timers.delete(id);
    t.fn();
  }
  await flush();
}
const watching = () => [...timers.values()].filter((t) => t.ms === WAITING_WINDOW_POLL_MS).length;

async function rejection(p: Promise<unknown>): Promise<HanaError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  if (e === null) throw new Error('expected a rejection');
  return e as HanaError;
}

function handlers(x: Setup): void {
  x.vault.handle('hana_login', () => 'manual');
  x.vault.handle('hana_cancelLogin', () => ({ result: null }));
  x.vault.handle('hana_logout', () => ({ result: null }));
  x.vault.handle('hana_signinNudge', () => ({ result: { loading: true } }));
  // A vault that predates it; early-message.test.ts has one that takes it.
  x.vault.handle('hana_signEarly', () => ({ error: { code: 4200, message: 'Unsupported method' } }));
  x.vault.handle('stellar_signTransaction', () => ({ result: { signedTxXdr: XDR, signerAddress: STELLAR } }));
  x.vault.handle('stellar_signAuthEntry', () => ({ result: { signedAuthEntry: SIG64, signerAddress: STELLAR } }));
  x.vault.handle('stellar_signMessage', () => ({ result: { signedMessage: SIG64, signerAddress: STELLAR } }));
  x.vault.handle('personal_sign', () => ({ result: SIG65 }));
  x.vault.handle('eth_signTypedData_v4', () => ({ result: SIG65 }));
  x.vault.handle('eth_signTransaction', () => ({ result: '0x02f8aa' }));
  x.vault.handle('hana_signRaw', () => ({ result: { signature: new Uint8Array(64) } }));
  x.vault.handle('hana_requestAutoApprove', () => ({ result: { granted: false } }));
  x.vault.handle('near_signMessage', () => ({ result: { accountId: NEAR, publicKey: `ed25519:${'1'.repeat(32)}`, signature: SIG64 } }));
  x.vault.handle('evm_sendSponsored', () => ({ result: { transactionHash: `0x${'cd'.repeat(32)}`, status: 'executed' } }));
}

function make(o: SetupOptions = {}): Setup {
  now = 1000;
  slowClock = 0;
  timers = new Map();
  nextTimer = 0;
  s = setup({
    config: { stellar: { networkPassphrase: TESTNET }, evm: EVM_CONFIG },
    fetch: rpcFetch(CHAIN),
    now: () => (now += slowClock),
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        timers.set(++nextTimer, { fn, ms });
        return nextTimer;
      },
      clearTimeout: (h: unknown) => void timers.delete(h as number),
    },
    ...o,
  });
  handlers(s);
  return s;
}

/** A sign-in sent to the vault (unanswered), its window connected: the person is still in the sign-in window. */
async function inWindow(o: SetupOptions = {}): Promise<{ login: Promise<unknown> }> {
  make(o);
  await s.vault.connect({ status: 'logged_out', persistence: 'session', sponsoredChains: [SEPOLIA] } as never);
  setActivation(true);
  const login = s.client.login();
  login.catch(() => {});
  await flush();
  s.vault.emit('loginProgress', { stage: 'popup_connected' });
  await flush();
  return { login };
}

/** The sign-in window closed itself and the wallet is loading (`chain` seen). */
async function loading(o: SetupOptions = {}): Promise<{ login: Promise<unknown> }> {
  const r = await inWindow(o);
  s.vault.emit('loginProgress', { stage: 'chain' });
  await flush();
  s.popups[0]!.closed = true;
  return r;
}

/** The sign-in succeeds: the vault's events, then its answer. */
async function succeed(addresses: typeof ADDRESSES | { stellar: string; evm: string } = ADDRESSES): Promise<void> {
  s.vault.emit('loginProgress', { stage: 'done' });
  s.vault.emit('accountsChanged', { addresses });
  s.vault.reply(s.vault.last('hana_login').id, { ...LOGIN_RESULT, addresses });
  await flush();
}

async function fail(code = 'api_unavailable'): Promise<void> {
  s.vault.replyError(s.vault.last('hana_login').id, code as never);
  await flush();
}

const approvalOpens = () => s.open.mock.calls.filter((c) => String(c[0]).startsWith(`${ORIGINS.authOrigin}/approve`)) as [string, string, string][];
/** The approval window this page opened (the sign-in window is popups[0]). */
const approvalWindow = () => s.popups[1]!;
const SIGN_METHODS = [
  'stellar_signTransaction',
  'stellar_signAuthEntry',
  'stellar_signMessage',
  'personal_sign',
  'eth_signTypedData_v4',
  'eth_signTransaction',
  'hana_signRaw',
  'hana_requestAutoApprove',
  'near_signMessage',
  'evm_sendSponsored',
] as const;
/** Every signing request the vault has seen. */
const signRequests = () => SIGN_METHODS.flatMap((m) => s.vault.seen(m));

type Method = (typeof SIGN_METHODS)[number];
const ENTRY_POINTS: [string, (x: Setup) => Promise<unknown>, Method][] = [
  ['hana.stellar.signTransaction', (x) => x.client.stellar.signTransaction(XDR), 'stellar_signTransaction'],
  ['hana.stellar.signAuthEntry', (x) => x.client.stellar.signAuthEntry(XDR), 'stellar_signAuthEntry'],
  ['hana.stellar.signMessage', (x) => x.client.stellar.signMessage('hi'), 'stellar_signMessage'],
  ['personal_sign', (x) => x.client.ethereum.request({ method: 'personal_sign', params: ['0x6869', EVM] }), 'personal_sign'],
  ['eth_signTypedData_v4', (x) => x.client.ethereum.request({ method: 'eth_signTypedData_v4', params: [EVM, TYPED] }), 'eth_signTypedData_v4'],
  ['eth_signTransaction', (x) => x.client.ethereum.request({ method: 'eth_signTransaction', params: [{ from: EVM, to: TO, value: '0x1' }] }), 'eth_signTransaction'],
  ['eth_sendTransaction', (x) => x.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: EVM, to: TO, value: '0x1' }] }), 'eth_signTransaction'],
  ['hana.signRaw', (x) => x.client.signRaw({ chain: 'evm', digest: new Uint8Array(32).fill(5) }), 'hana_signRaw'],
  ['hana.requestAutoApprove', (x) => x.client.requestAutoApprove(), 'hana_requestAutoApprove'],
  ['hana.near.signMessage', (x) => x.client.near.signMessage({ message: 'm', recipient: 'r', nonce: new Uint8Array(32).fill(2) }), 'near_signMessage'],
  ['hana.evm.sendSponsored', (x) => x.client.evm.sendSponsored({ chainId: SEPOLIA, calls: SPONSORED_CALLS as never }), 'evm_sendSponsored'],
];

describe('quiet sign-in piece 2: signing while the wallet loads waits for the wallet (D1009)', { retry: 0 }, () => {
  describe.each(ENTRY_POINTS)('%s', (_, call, method) => {
    it('opens the approval window in the click, sends nothing until the sign-in ends, then sends the request flagged for that window', async () => {
      await loading();
      const p = call(s);
      // Synchronously in the call: the window opens in the click.
      expect(approvalOpens()).toHaveLength(1);
      expect(approvalOpens()[0]![0]).toBe(`${ORIGINS.authOrigin}/approve?from=partner&v=${s.frame.name}`);
      await flush();
      await tick();
      now += 30_000; // The load takes as long as it takes: the wait has no clock of its own.
      await tick();
      expect(signRequests()).toHaveLength(0);
      await succeed();
      await p;
      expect(s.vault.seen(method)).toHaveLength(1);
      expect(s.vault.last(method).raw.popupOpened).toBe(true);
      expect(approvalOpens()).toHaveLength(1);
      expect(approvalWindow().close).not.toHaveBeenCalled();
    });

    it('sends exactly the request a signed-in call sends (what is signed is the same, byte for byte)', async () => {
      await loading();
      const p = call(s);
      await flush();
      await succeed();
      await p;
      const { id: _a, ...waited } = s.vault.last(method).raw;
      s.client.destroy();
      document.body.replaceChildren();
      // The same call from a page that is signed in already.
      make();
      await s.vault.connect({ ...LOGGED_IN, addresses: ADDRESSES, sponsoredChains: [SEPOLIA] } as never);
      setActivation(true);
      await call(s);
      const { id: _b, ...direct } = s.vault.last(method).raw;
      expect(waited).toEqual(direct);
    });

    it('rejects 4100 with the sign-in’s reason when the sign-in fails, sends nothing, and closes its window', async () => {
      await loading();
      const p = rejection(call(s));
      await flush();
      await fail('api_unavailable');
      const e = await p;
      expect(e.code).toBe(4100);
      // hana.evm's errors carry only their own data fields: the reason, not the sign-in's code.
      expect(e.data).toMatchObject(method === 'evm_sendSponsored' ? { reason: 'signin_ended' } : { reason: 'signin_ended', signin: 'api_unavailable' });
      expect(signRequests()).toHaveLength(0);
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
    });

    it('before the load (the person is still in the sign-in window) is unchanged: no window, no wait', async () => {
      await inWindow();
      const p = call(s).then(
        () => 'sent',
        (e: HanaError) => e.code,
      );
      expect(approvalOpens()).toHaveLength(0);
      await flush();
      // The adapters that check the address refuse at once (4100); the rest go to the vault, which refuses (as before).
      const out = await Promise.race([p, Promise.resolve('sent')]);
      expect(out === 4100 || s.vault.seen(method).length === 1).toBe(true);
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(0);
      expect(watching()).toBe(0);
    });
  });

  it('a signed-out page with no sign-in running is unchanged (another tab is loading, this one is not): 4100, no window', async () => {
    make();
    await s.vault.connect();
    setActivation(true);
    expect((await rejection(s.client.ethereum.request({ method: 'personal_sign', params: ['0x6869', EVM] }))).code).toBe(4100);
    expect((await rejection(s.client.near.signMessage({ message: 'm', recipient: 'r', nonce: new Uint8Array(32) }))).code).toBe(4100);
    expect(s.client.prepareApproval().cancel).toBeTypeOf('function');
    expect(approvalOpens()).toHaveLength(0);
    expect(s.vault.seen('hana_signinNudge')).toHaveLength(0);
  });

  describe('bound to its sign-in', () => {
    it('a sign-in that replaces it rejects the waiting call 4100 and closes its window; nothing carries over to the new sign-in', async () => {
      await loading();
      const p = rejection(s.client.stellar.signTransaction(XDR));
      await flush();
      const second = s.client.login({ method: 'email' }); // another method: replaces
      second.catch(() => {});
      const e = await p;
      expect(e.code).toBe(4100);
      expect(e.data).toMatchObject({ reason: 'signin_ended', signin: 'login_cancelled' });
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
      // The new sign-in finishes: the old call's request is never sent.
      await flush();
      s.vault.emit('loginProgress', { stage: 'popup_connected' });
      await succeed({ stellar: STELLAR_2, evm: EVM_2 });
      await second;
      expect(signRequests()).toHaveLength(0);
    });

    it('an address that is not the finished wallet’s is refused 4100 as #own does, nothing is sent, and the window closes', async () => {
      await loading();
      const p = rejection(s.client.ethereum.request({ method: 'personal_sign', params: ['0x6869', EVM_2] }));
      await flush();
      await succeed();
      const e = await p;
      expect(e.code).toBe(4100);
      expect(e.message).toBe('The address is not the Journear Passport account');
      expect(signRequests()).toHaveLength(0);
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
    });

    it('a foreign address does not take the window from another waiting call', async () => {
      await loading();
      const good = s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: EVM, to: TO, value: '0x1' }] });
      const bad = rejection(s.client.ethereum.request({ method: 'eth_signTypedData_v4', params: [EVM_2, TYPED] }));
      await flush();
      await succeed();
      expect((await bad).code).toBe(4100);
      await good;
      expect(approvalWindow().close).not.toHaveBeenCalled();
      expect(s.vault.last('eth_signTransaction').raw.popupOpened).toBe(true);
    });

    it('a transaction is for the chain current at the call: a switch during the wait refuses it', async () => {
      await loading();
      const p = rejection(s.client.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: EVM, to: TO, value: '0x1' }] }));
      await s.client.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${OTHER_CHAIN.toString(16)}` }] });
      await succeed();
      const e = await p;
      expect(e.code).toBe(-32602);
      expect(signRequests()).toHaveLength(0);
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
    });
  });

  describe('cancel, sign-out, time-out, a vault that is gone', () => {
    it('cancelLogin() rejects the waiting calls 4100 and closes the window', async () => {
      const { login } = await loading();
      const p = rejection(s.client.stellar.signMessage('hi'));
      await flush();
      s.client.cancelLogin();
      const e = await p;
      expect(e.code).toBe(4100);
      expect(e.data).toMatchObject({ signin: 'login_cancelled' });
      expect((await rejection(login)).code).toBe('login_cancelled');
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
      expect(signRequests()).toHaveLength(0);
    });

    it('logout() rejects the waiting calls 4100 at once and closes the window', async () => {
      await loading();
      const p = rejection(s.client.stellar.signMessage('hi'));
      await flush();
      void s.client.logout().catch(() => {});
      const e = await p;
      expect(e.code).toBe(4100);
      expect(e.data).toMatchObject({ signin: 'logout' });
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
      expect(signRequests()).toHaveLength(0);
    });

    it('a sign-in that times out (the vault’s own limit) ends the wait the same way: the wait has no clock of its own', async () => {
      await loading();
      const p = rejection(s.client.signRaw({ chain: 'evm', digest: new Uint8Array(32) }));
      await flush();
      await fail('login_timeout');
      const e = await p;
      expect(e.code).toBe(4100);
      expect(e.data).toMatchObject({ signin: 'login_timeout' });
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
    });

    it('a safety stop (wallet_check_failed) rejects 4100 with that reason and closes the window', async () => {
      await loading();
      const p = rejection(s.client.stellar.signTransaction(XDR));
      await flush();
      await fail('wallet_check_failed');
      expect((await p).data).toMatchObject({ signin: 'wallet_check_failed' });
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
    });

    it('destroy() rejects the waiting calls 4900 and closes the window', async () => {
      await loading();
      const p = rejection(s.client.stellar.signTransaction(XDR));
      await flush();
      s.client.destroy();
      expect((await p).code).toBe(4900);
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
      expect(watching()).toBe(0);
    });
  });

  describe('the waiting window is closed', () => {
    it('after the vault’s approvalWaiting: the person said no. 4001, the sign-in carries on, nothing is sent later', async () => {
      const { login } = await loading();
      const a = rejection(s.client.stellar.signTransaction(XDR));
      const b = rejection(s.client.ethereum.request({ method: 'personal_sign', params: ['0x6869', EVM] }));
      await flush();
      s.vault.emit('approvalWaiting', null);
      await flush();
      await tick();
      expect(watching()).toBe(1); // still open: still watched
      approvalWindow().closed = true;
      await tick();
      expect((await a).code).toBe(4001);
      expect((await b).code).toBe(4001);
      // D1156: the waiting window the person closed is window_closed.
      expect((await a).data).toEqual({ reason: 'window_closed' });
      expect((await b).data).toEqual({ reason: 'window_closed' });
      await succeed();
      await login;
      expect(s.client.status).toBe('logged_in');
      expect(signRequests()).toHaveLength(0);
    });

    it('without that word (an older approval page or vault closed it itself): the call keeps waiting, the card is nudged, and the request goes unflagged to the card’s button', async () => {
      await loading();
      const p = s.client.stellar.signTransaction(XDR);
      await flush();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(0); // a window is open: the card stays as it is
      approvalWindow().closed = true;
      await tick();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
      expect(watching()).toBe(0);
      setActivation(false); // long after the click
      await succeed();
      await p;
      expect(s.vault.last('stellar_signTransaction').raw.popupOpened).toBeUndefined();
      expect(approvalOpens()).toHaveLength(1);
    });

    it('an approvalWaiting with no waiting window of this page’s changes nothing', async () => {
      await loading({ popup: 'open' });
      s.vault.emit('approvalWaiting', null);
      await flush();
      const p = s.client.stellar.signTransaction(XDR);
      await flush();
      approvalWindow().closed = true; // closed with no word for THIS window
      await tick();
      await succeed();
      await p; // it kept waiting
    });
  });

  describe('no window can open', () => {
    it('without user activation: the call still waits, the card is asked to say "Almost ready…", and the request goes unflagged', async () => {
      await loading();
      setActivation(false);
      const p = s.client.stellar.signTransaction(XDR);
      expect(approvalOpens()).toHaveLength(0);
      await flush();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
      expect(signRequests()).toHaveLength(0);
      await succeed();
      await p;
      expect(s.vault.last('stellar_signTransaction').raw.popupOpened).toBeUndefined();
    });

    it('with a popup blocker (window.open gives null): the same', async () => {
      make();
      await s.vault.connect();
      s.vault.handle('hana_login', () => 'manual');
      const login = s.client.login();
      login.catch(() => {});
      await flush();
      s.vault.emit('loginProgress', { stage: 'popup_connected' });
      s.vault.emit('loginProgress', { stage: 'chain' });
      await flush();
      s.popups[0]!.closed = true;
      s.open.mockImplementation(() => null);
      const p = s.client.ethereum.request({ method: 'personal_sign', params: ['0x6869', EVM] });
      await flush();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
      await succeed();
      await p;
      expect(s.vault.last('personal_sign').raw.popupOpened).toBeUndefined();
    });

    it('an older vault that refuses the nudge (4200) changes nothing: the call waits and is sent', async () => {
      await loading();
      s.vault.handle('hana_signinNudge', () => ({ error: { code: 4200, message: 'unsupported' } }));
      setActivation(false);
      const p = s.client.stellar.signMessage('hi');
      await flush();
      await succeed();
      await p;
      expect(s.vault.seen('stellar_signMessage')).toHaveLength(1);
    });
  });

  describe('several calls', () => {
    it('share one window, wait in order, and are sent in the order they were made; the first claims the window', async () => {
      await loading();
      const a = s.client.stellar.signTransaction(XDR);
      const b = s.client.stellar.signMessage('hi');
      const c = s.client.signRaw({ chain: 'evm', digest: new Uint8Array(32) });
      expect(approvalOpens()).toHaveLength(1);
      await flush();
      await succeed();
      await Promise.all([a, b, c]);
      const order = signRequests()
        .sort((x, y) => s.vault.requests.indexOf(x) - s.vault.requests.indexOf(y))
        .map((r) => r.method);
      expect(order).toEqual(['stellar_signTransaction', 'stellar_signMessage', 'hana_signRaw']);
      expect(s.vault.last('stellar_signTransaction').raw.popupOpened).toBe(true);
      expect(s.vault.last('stellar_signMessage').raw.popupOpened).toBeUndefined();
    });

    it(`at most ${MAX_WAITING_CALLS} wait; one more rejects 4100 while the rest keep waiting`, async () => {
      await loading();
      const calls = Array.from({ length: MAX_WAITING_CALLS }, () => s.client.stellar.signMessage('hi'));
      const over = await rejection(s.client.stellar.signMessage('hi'));
      expect(over.code).toBe(4100);
      expect(over.data).toMatchObject({ reason: 'too_many_waiting' });
      await succeed();
      await Promise.all(calls);
      expect(s.vault.seen('stellar_signMessage')).toHaveLength(MAX_WAITING_CALLS);
    });
  });

  describe('a waited request that fails lets go of the window (PR 317 review)', () => {
    it('refused by the vault after it claimed the window: the SDK does not close it (the vault closes a window it showed nothing in)', async () => {
      await loading();
      s.vault.handle('stellar_signTransaction', () => ({ error: { code: 4100, message: 'refused' } }));
      const p = rejection(s.client.stellar.signTransaction(XDR));
      await flush();
      await succeed();
      expect((await p).code).toBe(4100);
      expect(s.vault.last('stellar_signTransaction').raw.popupOpened).toBe(true);
      expect(approvalWindow().close).not.toHaveBeenCalled();
    });

    it('refused without having claimed the window (the claim time had passed when it was sent): the window closes at once', async () => {
      await loading();
      s.vault.handle('stellar_signTransaction', () => ({ error: { code: 4100, message: 'refused' } }));
      const p = rejection(s.client.stellar.signTransaction(XDR));
      await flush();
      // The page was frozen between the wallet arriving and the call going on: every reading of the clock is later.
      slowClock = CLAIM_MS + 1;
      await succeed();
      expect((await p).code).toBe(4100);
      expect(s.vault.last('stellar_signTransaction').raw.popupOpened).toBeUndefined();
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
    });

    it('of two waiting calls, the one that fails does not close the window the other still holds', async () => {
      await loading();
      s.vault.handle('stellar_signMessage', () => ({ error: { code: 4100, message: 'refused' } }));
      slowClock = CLAIM_MS + 1; // neither claims: only the holds decide
      const bad = rejection(s.client.stellar.signMessage('hi'));
      s.vault.handle('stellar_signTransaction', () => 'manual');
      const good = s.client.stellar.signTransaction(XDR);
      good.catch(() => {});
      await flush();
      await succeed();
      expect((await bad).code).toBe(4100);
      expect(approvalWindow().close).not.toHaveBeenCalled();
    });
  });

  describe('prepareApproval() while the wallet loads', () => {
    it('opens the waiting window in the click; a signing call after an await joins it and claims it when the wallet is ready', async () => {
      await loading();
      s.client.prepareApproval();
      expect(approvalOpens()).toHaveLength(1);
      await flush(); // the app awaits a quote
      const p = s.client.stellar.signTransaction(XDR);
      expect(approvalOpens()).toHaveLength(1);
      await succeed();
      await p;
      expect(s.vault.last('stellar_signTransaction').raw.popupOpened).toBe(true);
    });

    it('the window stays claimable for the claim time after the wallet is ready, counted from then, and not after', async () => {
      await loading();
      s.client.prepareApproval();
      now += 60_000; // a slow load: the window's clock has not started
      await succeed();
      now += CLAIM_MS - 1;
      await s.client.stellar.signTransaction(XDR);
      expect(s.vault.last('stellar_signTransaction').raw.popupOpened).toBe(true);
    });

    it('a call made later than the claim time after the wallet is ready does not claim it', async () => {
      await loading();
      s.client.prepareApproval();
      await succeed();
      now += CLAIM_MS + 1;
      setActivation(false);
      await s.client.stellar.signTransaction(XDR);
      expect(s.vault.last('stellar_signTransaction').raw.popupOpened).toBeUndefined();
    });

    it('its window closes when the sign-in fails', async () => {
      await loading();
      s.client.prepareApproval();
      await fail();
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
    });

    it('cancel() closes a window nothing used', async () => {
      await loading();
      const ticket = s.client.prepareApproval();
      ticket.cancel();
      expect(approvalWindow().close).toHaveBeenCalledTimes(1);
    });

    it('before the load it opens nothing, as before', async () => {
      await inWindow();
      s.client.prepareApproval();
      expect(approvalOpens()).toHaveLength(0);
    });
  });

  it('ApprovalWindows: a waiting window is never claimed; after walletReady() it is, once, within the claim time', () => {
    let t = 0;
    const opened: { closed: boolean; close(): void; focus(): void }[] = [];
    const win = {
      navigator: {},
      open: () => {
        const w = { closed: false, close: () => void (w.closed = true), focus: () => {} };
        opened.push(w);
        return w;
      },
    } as unknown as Window;
    const windows = new ApprovalWindows(win, ORIGINS.authOrigin, 'hana-vault-x', () => t);
    windows.prepare(true);
    expect(opened).toHaveLength(1);
    expect(windows.waitingWindow()).toBe('open');
    expect(windows.claim()).toBe(false);
    t += 60_000;
    expect(windows.claim()).toBe(false);
    windows.walletReady();
    expect(windows.waitingWindow()).toBe('none');
    t += CLAIM_MS;
    expect(windows.claim()).toBe(true);
    expect(windows.claim()).toBe(false);
    // A hold let go after the claim closes nothing; closeWaiting() no longer applies either.
    windows.closeWaiting();
    expect(opened[0]!.closed).toBe(false);
  });

  it('ApprovalWindows: holds. The window closes when the last hold lets go and nothing claimed it; the closed state is told once', () => {
    const opened: { closed: boolean; close(): void; focus(): void }[] = [];
    const win = {
      navigator: {},
      open: () => {
        const w = { closed: false, close: () => void (w.closed = true), focus: () => {} };
        opened.push(w);
        return w;
      },
    } as unknown as Window;
    const windows = new ApprovalWindows(win, ORIGINS.authOrigin, 'hana-vault-x', () => 0);
    windows.prepare(true);
    const a = windows.hold();
    const b = windows.hold();
    a.cancel();
    a.cancel(); // twice is once
    expect(opened[0]!.closed).toBe(false);
    b.cancel();
    expect(opened[0]!.closed).toBe(true);
    expect(windows.waitingWindow()).toBe('none');

    windows.prepare(true);
    windows.waitingAcked();
    opened[1]!.closed = true;
    expect(windows.waitingWindow()).toBe('closed_acked');
    expect(windows.waitingWindow()).toBe('none');
    windows.prepare(true);
    opened[2]!.closed = true;
    expect(windows.waitingWindow()).toBe('closed_unacked');
  });
});
