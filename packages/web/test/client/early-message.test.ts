// @vitest-environment happy-dom
// A message to sign while the wallet loads (D1245, the second part): the SDK hands it to the vault in the click
// (hana_signEarly) and settles with the vault's answer; with a vault that doesn't take it, or predates it, the call is
// the one it was before (wallet-wait.test.ts runs every call against such a vault). hana.evm.signMessage: the signed-in
// account's signature, with no address asked for.
//
// Never retried: the order of the messages is what is tested.
import { base64Encode, toHex, utf8 } from '@hana-id/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { HanaError } from '../../src/client/errors.ts';
import { EVM, LOGGED_IN, ORIGINS, STELLAR, type Setup, flush, setup } from './harness.ts';

const NEAR = 'ab'.repeat(32);
const ADDRESSES = { stellar: STELLAR, evm: EVM, near: NEAR };
const SIG64 = btoa(String.fromCharCode(...new Uint8Array(64).fill(1)));
const SIG65 = `0x${'11'.repeat(64)}1b`;
const NONCE = new Uint8Array(32).fill(2);
const HELLO = `0x${toHex(utf8('hello'))}`;

let s: Setup;
afterEach(() => {
  s?.client.destroy();
  delete (navigator as unknown as Record<string, unknown>).userActivation;
  document.body.replaceChildren();
});

/** The wallet is loading; `early` is how the vault answers hana_signEarly. */
async function loading(early: () => unknown = () => 'manual', activation = true): Promise<void> {
  s = setup();
  for (const [m, h] of Object.entries<() => unknown>({
    hana_login: (): unknown => 'manual',
    hana_logout: () => ({ result: null }),
    hana_signinNudge: () => ({ result: { loading: true } }),
    hana_signEarly: early,
    stellar_signMessage: () => ({ result: { signedMessage: SIG64, signerAddress: STELLAR } }),
    near_signMessage: () => ({ result: { accountId: NEAR, publicKey: `ed25519:${'1'.repeat(32)}`, signature: SIG64 } }),
    personal_sign: () => ({ result: SIG65 }),
    stellar_signTransaction: () => ({ result: { signedTxXdr: 'AAAAAgAAAAA=', signerAddress: STELLAR } }),
  }))
    s.vault.handle(m as never, h as never);
  await s.vault.connect({ status: 'logged_out', persistence: 'session' } as never);
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: true, hasBeenActive: true } });
  s.client.login().catch(() => {});
  await flush();
  s.vault.emit('loginProgress', { stage: 'popup_connected' });
  s.vault.emit('loginProgress', { stage: 'chain' });
  await flush();
  s.popups[0]!.closed = true;
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: activation, hasBeenActive: true } });
}
async function succeed(): Promise<void> {
  s.vault.emit('loginProgress', { stage: 'done' });
  s.vault.emit('accountsChanged', { addresses: ADDRESSES } as never);
  s.vault.reply(s.vault.last('hana_login').id, { addresses: ADDRESSES, expiresAtMs: 1_900_000_000_000, persistence: 'session' });
  await flush();
}
const rejection = (p: Promise<unknown>): Promise<HanaError> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: HanaError) => e,
  );
const approveWindows = () => s.open.mock.calls.filter((c) => String(c[0]).startsWith(`${ORIGINS.authOrigin}/approve`)).length;
const early = () => s.vault.seen('hana_signEarly');

const CALLS = [
  ['hana.evm.signMessage', (x: Setup) => x.client.evm.signMessage('hello'), 'personal_sign', [HELLO], SIG65, [HELLO, EVM]],
  ['hana.stellar.signMessage', (x: Setup) => x.client.stellar.signMessage('hello'), 'stellar_signMessage', { message: 'hello' }, { signedMessage: SIG64, signerAddress: STELLAR }, { message: 'hello' }],
  [
    'hana.near.signMessage',
    (x: Setup) => x.client.near.signMessage({ message: 'hello', recipient: 'app.example', nonce: NONCE }),
    'near_signMessage',
    { message: 'hello', recipient: 'app.example', nonce: base64Encode(NONCE) },
    { accountId: NEAR, publicKey: `ed25519:${'1'.repeat(32)}`, signature: SIG64 },
    { message: 'hello', recipient: 'app.example', nonce: base64Encode(NONCE) },
  ],
] as const;

describe.each(CALLS)('%s while the wallet loads', { retry: 0 }, (_, call, method, params, result, request) => {
  it('hands the message over in the click, with no address and no window flag, and settles with the vault’s answer: nothing is sent twice', async () => {
    await loading();
    const p = call(s);
    expect(approveWindows()).toBe(1);
    await flush();
    expect(early()).toHaveLength(1);
    expect(early()[0]!.raw).toMatchObject({ method: 'hana_signEarly', params: { method, params } });
    expect(early()[0]!.raw).not.toHaveProperty('popupOpened');
    await succeed();
    expect(s.vault.seen(method)).toHaveLength(0);
    s.vault.reply(early()[0]!.id, { method, result });
    expect(await p).toEqual(result);
    expect(s.vault.seen(method)).toHaveLength(0);
    expect(s.popups[1]!.close).not.toHaveBeenCalled();
  });

  it.each([
    ['says wait', () => ({ result: { wait: true } })],
    ['predates it (4200)', () => ({ error: { code: 4200, message: 'Unsupported method' } })],
  ])('a vault that %s: nothing more until the wallet is there, then the usual request, flagged for the window', async (_how, answer) => {
    await loading(answer);
    const p = call(s);
    await flush();
    expect(s.vault.seen(method)).toHaveLength(0);
    await succeed();
    expect(await p).toEqual(result);
    expect(s.vault.seen(method)).toHaveLength(1);
    expect(s.vault.last(method).raw).toMatchObject({ params: request, popupOpened: true });
    expect(approveWindows()).toBe(1);
  });

  it('an answer that comes after the wallet is there changes nothing: `wait` sends the usual request, still flagged', async () => {
    await loading();
    const p = call(s);
    await flush();
    await succeed();
    expect(s.vault.seen(method)).toHaveLength(0);
    s.vault.reply(early()[0]!.id, { wait: true });
    expect(await p).toEqual(result);
    expect(s.vault.last(method).raw.popupOpened).toBe(true);
  });

  it('the person says no while the wallet loads: 4001 at once, and nothing is sent later', async () => {
    await loading();
    const p = rejection(call(s));
    await flush();
    s.vault.replyError(early()[0]!.id, 4001, 'no', { reason: 'rejected' });
    expect(await p).toMatchObject({ code: 4001, data: { reason: 'rejected' } });
    await succeed();
    expect(s.vault.seen(method)).toHaveLength(0);
  });

  it('the sign-in fails: 4100 with its reason, as every waiting call, whichever word comes first', async () => {
    for (const first of ['login', 'message'] as const) {
      await loading();
      const p = rejection(call(s));
      await flush();
      const ended = () => s.vault.replyError(early()[0]!.id, 4100, 'ended', { reason: 'signin_ended' });
      if (first === 'message') ended();
      await flush();
      s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable' as never);
      if (first === 'login') ended();
      expect(await p).toMatchObject({ code: 4100, data: { reason: 'signin_ended', signin: 'api_unavailable' } });
      expect(s.vault.seen(method)).toHaveLength(0);
      s.client.destroy();
      document.body.replaceChildren();
    }
  });

  it('with no window (blocked, or no click) nothing is handed over; the usual request goes once the wallet is there', async () => {
    await loading(() => 'manual', false);
    const p = call(s);
    await flush();
    expect(early()).toHaveLength(0);
    await succeed();
    expect(await p).toEqual(result);
    expect(approveWindows()).toBe(0);
  });

  it('signed in already: exactly the usual request', async () => {
    s = setup();
    s.vault.handle(method, () => ({ result }) as never);
    await s.vault.connect({ ...LOGGED_IN, addresses: ADDRESSES } as never);
    expect(await call(s)).toEqual(result);
    expect(s.vault.last(method).raw.params).toEqual(request);
    expect(early()).toHaveLength(0);
  });
});

describe('what is handed over', { retry: 0 }, () => {
  it('only the first call of the wait: a message never goes ahead of a call made before it', async () => {
    await loading();
    const tx = s.client.stellar.signTransaction('AAAAAgAAAAA=', { networkPassphrase: 'Test SDF Network ; September 2015' });
    const m = s.client.stellar.signMessage('after');
    await flush();
    expect(early()).toHaveLength(0);
    await succeed();
    await Promise.all([tx, m]);
    expect(s.vault.requests.map((r) => r.method).filter((x) => x.startsWith('stellar_'))).toEqual(['stellar_signTransaction', 'stellar_signMessage']);
  });

  it('a second message waits its turn: one is handed over', async () => {
    await loading();
    const first = s.client.evm.signMessage('one');
    const second = s.client.evm.signMessage('two');
    await flush();
    expect(early()).toHaveLength(1);
    await succeed();
    expect(s.vault.last('personal_sign').raw).not.toHaveProperty('popupOpened'); // the window is the first one's
    s.vault.reply(early()[0]!.id, { method: 'personal_sign', result: SIG65 });
    await Promise.all([first, second]);
    expect(s.vault.seen('personal_sign')).toHaveLength(1);
  });

  it('a message too long for the port’s ordinary limit is not handed over (an older vault would not answer it)', async () => {
    await loading();
    const p = s.client.evm.signMessage('x'.repeat(5000));
    await flush();
    expect(early()).toHaveLength(0);
    await succeed();
    expect(await p).toBe(SIG65);
  });

  it('logout() ends it 4100 at once', async () => {
    await loading();
    const p = rejection(s.client.evm.signMessage('hello'));
    await flush();
    void s.client.logout();
    expect(await p).toMatchObject({ code: 4100, data: { reason: 'signin_ended', signin: 'logout' } });
  });
});

describe('hana.evm.signMessage', { retry: 0 }, () => {
  it('a string is always text, "0x…" included; bytes are signed as they are', async () => {
    s = setup();
    s.vault.handle('personal_sign', () => ({ result: SIG65 }) as never);
    await s.vault.connect({ ...LOGGED_IN, addresses: ADDRESSES } as never);
    await s.client.evm.signMessage('0xabcd');
    expect(s.vault.last('personal_sign').raw.params).toEqual([`0x${toHex(utf8('0xabcd'))}`, EVM]);
    await s.client.evm.signMessage(new Uint8Array([1, 2, 255]));
    expect(s.vault.last('personal_sign').raw.params).toEqual(['0x0102ff', EVM]);
  });

  it('refuses anything else, a signed-out page (4100), and a test app’s blind hash, before any window or message', async () => {
    s = setup();
    await s.vault.connect({ status: 'logged_out', persistence: 'session' } as never);
    expect(await rejection(s.client.evm.signMessage(5 as never))).toMatchObject({ code: -32602 });
    expect(await rejection(s.client.evm.signMessage('hello'))).toMatchObject({ code: 4100 });
    expect(await rejection(s.client.evm.signMessage('ab'.repeat(32)))).toMatchObject({ code: 4100, data: { reason: 'hash_message_not_allowed_for_test_apps' } });
    expect(approveWindows()).toBe(0);
    expect(s.vault.requests.filter((r) => r.method === 'personal_sign' || r.method === 'hana_signEarly')).toHaveLength(0);
  });
});
