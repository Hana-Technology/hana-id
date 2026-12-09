// D994 (cut 10), the vault's half: the sign-in window now writes the access token to follow-up slot 1 beside Google's
// tokeninfo, so slot 1 can hold a token tokeninfo then refused or couldn't check (auth/callback-side-by-side.test.ts).
// Nothing reads that value: the vault reads slot 1 only after an ID token relayed with `access: 'follow'`, and the
// window relays none in those two cases (a stop: an error in the login's slot; a record-only fallback: the ID token
// without `access`). So the token reaches neither google-match nor google-record.
import { type RelayPayload, encryptRelayPayload, followSlot } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type ApiCall, Browser, EMAIL_ENV, type EmailIssuer, type Google, type LoginRun, type Tab, emailIssuer, enableEmail, google, isRelayCall, popupHello, readyTab, tokenClaims } from './harness.ts';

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

const ACCESS = 'ya29.refused-by-tokeninfo';

async function tab(browser: Browser): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env: EMAIL_ENV, options: { googleEmailFlow: 'token_first' } });
  tabs.push(t);
  return t;
}

/** Slot 1 as the window left it beside tokeninfo: the access token, encrypted under the login's relay key. */
async function fillSlot1(t: Tab, run: LoginRun): Promise<string> {
  const { id } = followSlot(run.params.followKey as Uint8Array, 1);
  t.browser.backend.writeRelayRaw(id, await encryptRelayPayload(run.params.relayKey as Uint8Array, id, { accessToken: ACCESS }));
  return id;
}
const reads = (b: Browser, slot: string): ApiCall[] => b.backend.calls.filter((c) => isRelayCall(c, slot, 'GET'));
const quiet = () => new Promise((r) => setTimeout(r, 150));

// A slot read on one try and not on the next is a regression, never flakiness (D985).
describe('slot 1’s value for an access token tokeninfo refused is never read', { retry: 0 }, () => {
  it.each(['tokeninfo_unavailable', 'tokeninfo_client_mismatch', 'tokeninfo_invalid'])('an app with email login, the window’s stop (%s): the sign-in ends, slot 1 is never asked for, nothing goes to the issuer', async (code) => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const slot1 = await fillSlot1(t, run);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { error: code } as RelayPayload);
    expect((await pending).error).toMatchObject({ code: 'google_error', data: { error: code } });
    await quiet();
    expect(reads(b, slot1)).toEqual([]);
    expect(b.backend.matchCalls).toEqual([]);
    expect(b.backend.recordCalls).toEqual([]);
    expect(JSON.stringify(b.backend.calls.map((c) => c.body ?? null))).not.toContain(ACCESS);
  });

  it('a record-only login’s fallback (the ID token relayed without `access: follow`): the wallet opens, slot 1 is never asked for, nothing is recorded', async () => {
    const b = new Browser();
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    expect(run.params.emailRecord).toBe(true);
    const slot1 = await fillSlot1(t, run);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token } as RelayPayload);
    expect((await pending).error).toBeUndefined();
    await quiet();
    expect(reads(b, slot1)).toEqual([]);
    expect(b.backend.recordCalls).toEqual([]);
    expect(b.backend.matchCalls).toEqual([]);
  });

  it('only `access: follow` beside a checked ID token makes the vault read it (the case that was always there)', async () => {
    const b = new Browser();
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const slot1 = await fillSlot1(t, run);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, access: 'follow' } as RelayPayload);
    expect((await pending).error).toBeUndefined();
    await t.waitUntil(() => b.backend.recordCalls.length === 1, 'google-record');
    expect(reads(b, slot1).length).toBeGreaterThan(0);
    expect(b.backend.recordCalls[0]).toMatchObject({ accessToken: ACCESS, googleIdToken: token });
  });
});
