// A message handed over while the wallet loads (hana_signEarly, D1245), the vault's side:
// - the vault keeps one copy, shows it to the window waiting for that sign-in (the bytes, and no account), and asks for
//   and signs that same copy once the wallet is there, through its usual path with every check;
// - what isn't readable text, or names an account, is a hash, a second one, one with no sign-in loading, or any of them
//   with the switch off is answered `wait`, and the usual request works after it as ever;
// - it ends with its sign-in; Cancel or closing the window is the person's no; a refused one closes its window; nothing
//   else is shown in the window while the message is on show.
import { base64Encode, bytesEqual, parseWindowMessage, toHex, utf8 } from '@hana-id/core';
import { decodeEarlyMessage } from '@hana-id/core/decode';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { APPROVE_LABEL, POPUP_WAIT_MS } from '../../src/vault/approvals.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { EMAIL_ENV, ENV, type EmailIssuer, type FakeWindow, type Google, type Tab, answer, emailIssuer, google, partnerApproval, popupHello, sleepReal, tokenClaims, waitLauncher } from './harness.ts';
import { walletLoading } from './wallet-loading.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});
const ON: HanaEnv = Object.freeze({ ...EMAIL_ENV, earlyLayout: true as const });
const loading = (env: HanaEnv = ON) => walletLoading({ g, issuer, tabs }, env);

const TEXT = 'Confirm my quote: 25 USDC for about 98 XLM.';
const hex = (text: string) => `0x${toHex(utf8(text))}` as const;
const evm = (text = TEXT) => ({ method: 'personal_sign' as const, params: [hex(text)] as [`0x${string}`] });
const stellar = (message: string | Uint8Array = TEXT, address?: string) => ({ method: 'stellar_signMessage' as const, params: { message, ...(address ? { address } : {}) } });
const near = (message = TEXT) => ({ method: 'near_signMessage' as const, params: { message, recipient: 'app.example', nonce: base64Encode(new Uint8Array(32).fill(9)) } });

type Reply = { result?: unknown; error?: { code: unknown; data?: unknown } };
const early = (t: Tab, p: unknown): Promise<Reply> => t.request('hana_signEarly', p as never) as Promise<Reply>;
const kinds = (w: FakeWindow) => w.posted.map((p) => (p.message.t === 'hana:approve-wait' ? `wait:${p.message.state as string}` : (p.message.t as string)));
const sent = (w: FakeWindow, t: string) => w.posted.map((p) => p.message).filter((m) => m.t === t);
const say = (t: Tab, w: FakeWindow, m: string) => t.dispatch({ data: { v: 1, t: m }, origin: ENV.authOrigin, source: w });
/** The window that waits for the wallet, once it has been sent the message. */
const showing = async (t: Tab): Promise<FakeWindow> => {
  const w = partnerApproval(t);
  await w.next('hana:approve-early');
  return w;
};
const cancel = (t: Tab, w: FakeWindow) => {
  say(t, w, 'hana:approve-cancel');
  say(t, w, 'hana:approve-bye');
  w.closed = true;
};
const closedByVault = (w: FakeWindow) => sent(w, 'hana:approve-close').length > 0;
/** Whether `p` has an answer by the time the vault has done everything it can without more input. */
const settled = async (p: Promise<unknown>) => {
  let done = false;
  void p.then(() => (done = true));
  await sleepReal(20);
  return done;
};
/** The signature the same wallet gives an ordinary request for the same text. */
async function ordinary(t: Tab, w: FakeWindow, method: string, params: unknown): Promise<unknown> {
  const p = t.request(method as never, params as never) as Promise<Reply>;
  answer(t, w, (await w.next('hana:approve-request', 1)) as never, true);
  return (await p).result;
}

describe('a message handed over while the wallet loads', { retry: 0 }, () => {
  it.each([
    ['personal_sign', evm(), 'personal_sign', 'evm'],
    ['stellar_signMessage', stellar(), 'stellar_message', 'stellar'],
    ['stellar_signMessage, bytes', stellar(utf8(TEXT)), 'stellar_message', 'stellar'],
    ['near_signMessage', near(), 'near_message', 'near'],
  ] as const)('%s: shown at once with no account; then asked with the same id and bytes and the confirmed account; signed as an ordinary one', async (_, p, kind, chain) => {
    const { t, ready } = await loading();
    const reply = early(t, p);
    const w = await showing(t);
    expect(kinds(w)).toEqual(['hana:approve-app', 'wait:loading', 'hana:approve-early']);
    const shown = w.posted[2]!;
    expect(shown.targetOrigin).toBe(ENV.authOrigin);
    expect(Object.keys(shown.message).sort()).toEqual(['bytes', 'id', 'kind', 't', 'v']);
    expect(shown.message.kind).toBe(kind);
    expect(parseWindowMessage(shown.message, ['hana:approve-early'])).not.toBeNull();
    expect(decodeEarlyMessage(kind, shown.message.bytes as Uint8Array)?.message.text).toBe(TEXT);
    // Nothing is asked, and nothing signed, before the wallet is there.
    expect(await settled(reply)).toBe(false);
    expect(sent(w, 'hana:approve-request')).toHaveLength(0);
    await ready();
    const m = await w.next('hana:approve-request');
    expect(m).toMatchObject({ id: shown.message.id, kind, chain, context: {} });
    expect(bytesEqual(m.bytes as Uint8Array, shown.message.bytes as Uint8Array)).toBe(true);
    const own = (await t.request('hana_status')) as { result: { addresses: Record<string, string> } };
    expect((m.address as string).toLowerCase()).toBe(own.result.addresses[chain]!.toLowerCase());
    expect(await settled(reply)).toBe(false);
    answer(t, w, m as never, true);
    const r = await reply;
    expect(r.error).toBeUndefined();
    expect(r.result).toMatchObject({ method: p.method });
    const params = p.method === 'personal_sign' ? [p.params[0], own.result.addresses.evm] : p.params;
    expect((r.result as { result: unknown }).result).toEqual(await ordinary(t, w, p.method, params));
    expect(t.launcher.history).not.toContain(APPROVE_LABEL);
  });

  it('a window that says hello first gets it when it comes; a reloaded one gets it again, the same id', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    const reply = early(t, evm());
    await w.next('hana:approve-early');
    say(t, w, 'hana:approve-hello');
    expect(kinds(w)).toEqual(['hana:approve-app', 'wait:loading', 'hana:approve-early', 'hana:approve-app', 'wait:loading', 'hana:approve-early']);
    const ids = sent(w, 'hana:approve-early').map((m) => m.id);
    expect(ids[1]).toBe(ids[0]);
    await ready();
    const m = await w.next('hana:approve-request');
    expect(m.id).toBe(ids[0]);
    answer(t, w, m as never, false);
    expect((await reply).error).toMatchObject({ code: 4001, data: { reason: 'rejected' } });
  });

  it('the page can’t change it later: bytes it still holds, or a second message, reach nothing', async () => {
    const { t, ready } = await loading();
    const mine = utf8(TEXT);
    const reply = early(t, stellar(mine));
    mine.fill(0x58);
    const w = await showing(t);
    expect((await early(t, stellar('Something else entirely'))).result).toEqual({ wait: true });
    expect(sent(w, 'hana:approve-early')).toHaveLength(1);
    await ready();
    const m = await w.next('hana:approve-request');
    expect(new TextDecoder().decode(m.bytes as Uint8Array)).toBe(TEXT);
    answer(t, w, m as never, true);
    expect((await reply).error).toBeUndefined();
  });

  it('a wrong digest signs nothing', async () => {
    const { t, ready } = await loading();
    const reply = early(t, evm());
    const w = await showing(t);
    await ready();
    answer(t, w, (await w.next('hana:approve-request')) as never, true, new Uint8Array(32));
    expect((await reply).error).toMatchObject({ code: 4001 });
  });

  it('with no window by the time the wallet is there, the button in the page asks, after the wait for a window', async () => {
    const { t, ready } = await loading();
    const reply = early(t, evm());
    await settled(reply);
    await ready();
    t.browser.timers.advance(POPUP_WAIT_MS);
    await waitLauncher(t, APPROVE_LABEL);
    await t.request('hana_logout');
    expect((await reply).error).toBeDefined();
  });
});

describe('not taken: `wait`, nothing shown, and the usual request works after it', { retry: 0 }, () => {
  it.each([
    ['a blind hash', evm('ab'.repeat(32))],
    ['32 bytes', stellar('a'.repeat(32))],
    ['a sign-in message', evm('app.example wants you to sign in with your Ethereum account:\n\nVersion: 1')],
    ['an address in the text', stellar('Pay 0x2c7536E3605D9C16a7a3D7b1898e529396a65c23')],
    ['unreadable bytes', stellar(new Uint8Array([255, 254, 253]))],
    ['an empty message', stellar('')],
  ])('%s', async (_, p) => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    expect((await early(t, p)).result).toEqual({ wait: true });
    expect(kinds(w)).toEqual(['hana:approve-app', 'wait:loading']);
    await ready();
  });

  it('one refused so doesn’t use up the sign-in’s one message', async () => {
    const { t, ready } = await loading();
    const w = partnerApproval(t);
    expect((await early(t, evm('ab'.repeat(32)))).result).toEqual({ wait: true });
    const reply = early(t, evm());
    await w.next('hana:approve-early');
    await ready();
    answer(t, w, (await w.next('hana:approve-request')) as never, true);
    expect((await reply).error).toBeUndefined();
    // Nor is there a second one after it.
    expect((await early(t, evm('again'))).result).toEqual({ wait: true });
  });

  it('the switch off, whatever the message', async () => {
    const { t, ready } = await loading(EMAIL_ENV);
    const w = partnerApproval(t);
    expect((await early(t, evm())).result).toEqual({ wait: true });
    expect(kinds(w)).toEqual(['wait:loading']);
    await ready();
    const p = t.request('stellar_signMessage', { message: TEXT }, { popupOpened: true });
    answer(t, w, await w.next('hana:approve-request'), true);
    expect((await p).error).toBeUndefined();
  });

  it('signed in, signed out, or a sign-in still in its window: no wallet is loading', async () => {
    const { t, ready } = await loading();
    await ready();
    expect((await early(t, evm())).result).toEqual({ wait: true });
    await t.request('hana_logout');
    expect((await early(t, evm())).result).toEqual({ wait: true });
    t.request('hana_login', { method: 'google' }).catch(() => undefined);
    await popupHello(t);
    expect((await early(t, evm())).result).toEqual({ wait: true });
  });
});

it('a sign-in loading over a live session: not taken, the live session signs as ever', { retry: 0 }, async () => {
  const { t, ready } = await loading();
  await ready();
  const { overrides } = t.browser.backend;
  let seen!: () => void;
  const asked = new Promise<void>((r) => (seen = r));
  let open!: () => void;
  const gate = new Promise<undefined>((r) => (open = () => r(undefined)));
  overrides.set('/v1/login', () => {
    seen();
    return gate;
  });
  const second = t.request('hana_login', { method: 'google' });
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
  await asked;
  const answered = await Promise.race([early(t, evm()), sleepReal(200).then(() => 'held')]);
  open();
  expect((await second).error).toBeUndefined();
  expect(answered).toMatchObject({ result: { wait: true } });
});

describe('how it ends', { retry: 0 }, () => {
  it('Cancel (or Reject) in the window: 4001 rejected at once; nothing is asked when the wallet comes', async () => {
    const { t, ready } = await loading();
    const reply = early(t, evm());
    const w = await showing(t);
    cancel(t, w);
    expect((await reply).error).toMatchObject({ code: 4001, data: { reason: 'rejected' } });
    await ready();
    await sleepReal(20);
    expect(sent(w, 'hana:approve-request')).toHaveLength(0);
    expect(t.launcher.history).not.toContain(APPROVE_LABEL);
  });

  it('one a sign-in: after a Reject the next message of the same sign-in is not taken', async () => {
    const { t, ready } = await loading();
    const reply = early(t, evm());
    cancel(t, await showing(t));
    expect((await reply).error).toMatchObject({ code: 4001 });
    const w2 = partnerApproval(t);
    expect((await early(t, evm('Another one'))).result).toEqual({ wait: true });
    expect(sent(w2, 'hana:approve-early')).toHaveLength(0);
    await ready();
  });

  it.each(['rejected', 'closed by hand'] as const)('that “no” (%s) is to the message alone: another request that follows by itself is asked, not refused unseen', async (how) => {
    const { t, ready } = await loading();
    const reply = early(t, evm());
    const w = await showing(t);
    if (how === 'rejected') cancel(t, w);
    else w.closed = true;
    expect((await reply).error).toMatchObject({ code: 4001 });
    await ready();
    const other = t.request('stellar_signMessage', { message: 'the other' });
    await waitLauncher(t, APPROVE_LABEL);
    expect(await settled(other)).toBe(false);
    await t.request('hana_logout');
    await other;
  });

  it('handed over after a Cancel with no new window: refused by that Cancel when the wallet is there, with no button', async () => {
    const { t, ready } = await loading();
    cancel(t, partnerApproval(t));
    const reply = early(t, evm());
    expect(await settled(reply)).toBe(false);
    await ready();
    expect((await reply).error).toMatchObject({ code: 4001, data: { reason: 'rejected' } });
    expect(t.launcher.history).not.toContain(APPROVE_LABEL);
  });

  it('the window closed by hand: 4001 window_closed; one that gives up on its own the same', async () => {
    for (const how of ['hand', 'itself'] as const) {
      const { t, ready } = await loading();
      const reply = early(t, evm());
      const w = await showing(t);
      if (how === 'itself') say(t, w, 'hana:approve-bye');
      w.closed = true;
      expect((await reply).error).toMatchObject({ code: 4001, data: { reason: 'window_closed' } });
      await ready();
      expect(sent(w, 'hana:approve-request')).toHaveLength(0);
    }
  });

  it('Cancel after the wallet is there, before the request reached the window: refused, not asked', async () => {
    const { t, ready } = await loading();
    const reply = early(t, evm());
    const w = await showing(t);
    // The vault's own checks are held once the wallet is there: the window still shows the message, unasked.
    const v = t.vault as unknown as { checkRecordKept(): Promise<void> };
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let held = false;
    v.checkRecordKept = () => {
      held = true;
      return gate;
    };
    await ready();
    while (!held) await sleepReal(2);
    cancel(t, w);
    open();
    expect((await reply).error).toMatchObject({ code: 4001, data: { reason: 'rejected' } });
    expect(sent(w, 'hana:approve-request')).toHaveLength(0);
    expect(t.launcher.history).not.toContain(APPROVE_LABEL);
  });

  it('the sign-in fails: 4100 signin_ended, its window closes, nothing is signed', async () => {
    const { t, fail } = await loading();
    const reply = early(t, evm());
    const w = await showing(t);
    await fail();
    expect((await reply).error).toMatchObject({ code: 4100, data: { reason: 'signin_ended' } });
    expect(closedByVault(w)).toBe(true);
  });

  it('another sign-in replaces it: it ends with its own, and the new one never asks for it', async () => {
    const { t, pending } = await loading();
    const reply = early(t, evm());
    const w = await showing(t);
    const again = t.request('hana_login', { method: 'google' });
    expect((await pending).error).toBeDefined();
    expect((await reply).error).toMatchObject({ code: 4100, data: { reason: 'signin_ended' } });
    expect(closedByVault(w)).toBe(true);
    t.browser.backend.overrides.delete('/v1/login');
    const run = await popupHello(t);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
    expect((await again).error).toBeUndefined();
    await sleepReal(20);
    expect(sent(w, 'hana:approve-request')).toHaveLength(0);
    expect(t.launcher.history).not.toContain(APPROVE_LABEL);
  });

  it('a sign-out ends it', async () => {
    const { t } = await loading();
    const reply = early(t, evm());
    const w = await showing(t);
    await t.request('hana_logout');
    expect((await reply).error).toMatchObject({ code: 4100, data: { reason: 'signin_ended' } });
    expect(closedByVault(w)).toBe(true);
  });

  it('the page named another account: refused by the usual check once the wallet is there, and the window closes', async () => {
    const { t, ready } = await loading();
    const reply = early(t, stellar(TEXT, 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ'));
    const w = await showing(t);
    expect(kinds(w)).toContain('hana:approve-early');
    await ready();
    expect((await reply).error).toMatchObject({ code: 4100 });
    expect(sent(w, 'hana:approve-request')).toHaveLength(0);
    expect(closedByVault(w)).toBe(true);
    expect(t.launcher.history).not.toContain(APPROVE_LABEL);
  });

  it('another request never takes the message’s place in its window: it comes after, or, if the message is refused, not in that window', async () => {
    for (const refused of [false, true]) {
      const { t, ready } = await loading();
      const reply = early(t, stellar(TEXT));
      const w = await showing(t);
      // The message's own checks are held once the wallet is there, and only its: the other request overtakes it.
      const v = t.vault as unknown as { sign(r: { params: unknown }): Promise<unknown> };
      const sign = v.sign.bind(t.vault);
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      v.sign = async (r) => {
        if ((r.params as { message: unknown }).message === TEXT) {
          await gate;
          if (refused) throw new Error('refused');
        }
        return sign(r);
      };
      await ready();
      const other = t.request('stellar_signMessage', { message: 'the other' }, { popupOpened: true });
      const { approvals } = t.vault as unknown as { approvals: { pending: number } };
      while (approvals.pending === 0) await sleepReal(2);
      expect(sent(w, 'hana:approve-request')).toHaveLength(0);
      open();
      if (refused) {
        expect((await reply).error).toBeDefined();
        expect(sent(w, 'hana:approve-request')).toHaveLength(0);
        expect(closedByVault(w)).toBe(true);
        await waitLauncher(t, APPROVE_LABEL);
        await t.request('hana_logout');
        await other;
        continue;
      }
      const first = await w.next('hana:approve-request');
      expect(new TextDecoder().decode(first.bytes as Uint8Array)).toBe(TEXT);
      answer(t, w, first, true);
      expect((await reply).error).toBeUndefined();
      const second = await w.next('hana:approve-request', 1);
      expect(new TextDecoder().decode(second.bytes as Uint8Array)).toBe('the other');
      answer(t, w, second, true);
      expect((await other).error).toBeUndefined();
    }
  });
});
