// @vitest-environment happy-dom
// A request that ends while its window shows it (expiry at 5 min, the partner page gone): the REAL vault (Approvals
// inside Vault, test/vault/harness) joined to the REAL approval window page (startApprovePage), every message between
// them carried over unchanged. Before the fix the vault told the window nothing at expiry, so Approve stayed live and a
// press said "Approved" ("Allowed") although nothing was signed or allowed. Now the vault sends hana:approve-close and
// the window closes (D1053), and the window says "Approved" only on the vault's word (D1054): a late answer, or one no
// vault can take, says "Not approved".
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { base64Encode, encodeNearTransaction, nearHashString, nearImplicitPublicKey, sha256, utf8 } from '@hana-id/core';
import { functionSelector } from '@hana-id/core/decode';
import { ANSWER_WAIT_MS, NOT_ALLOWED_TEXT, NOT_APPROVED_TEXT, STILL_CHECKING_TEXT, VAULT_CHECK_MS, startApprovePage } from '../../src/auth/approve-page.ts';
import { FakeWindow as PageWin, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from '../auth/helpers.ts';
import { Browser, ENV, RPC_FALLBACK, type FakeWindow, type Google, type Tab, apiError, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { CONSENT_REGISTER_TIMEOUT_MS } from '../../src/vault/vault.ts';
import { CHAIN, EVM_VAULT, PASSPHRASE, evmTx, payment, stellarTx, typedData } from './chains.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const ENV2 = Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK });
const BLOCK = sha256(utf8('a testnet block'));
const HOUR = 3_600_000;
const POLICY = () => ({
  v: 1,
  label: 'Swaps on Example',
  maxConsentMs: 6 * HOUR,
  limits: { perDayCount: 5 },
  evm: { chains: [{ chainId: CHAIN, maxValueWei: '101000', maxValueWeiPerDay: '900000', maxFeeWei: '100000', contracts: [{ address: EVM_VAULT, name: 'Example vault', selectors: [{ selector: functionSelector('deposit(uint256)'), signature: 'deposit(uint256)' }] }] }] },
});

interface A {
  stellar: string;
  evm: string;
  near: string;
}
async function session(consent = false): Promise<{ t: Tab; a: A }> {
  const browser = new Browser();
  if (consent) browser.backend.serverNow = () => browser.timers.now;
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: '0.4.0', env: ENV2, ...(consent ? { config: makeConfig({ settings: { autoApprovePolicy: POLICY() } }) } : {}) });
  tabs.push(t);
  const { reply } = await login(t, g);
  t.browser.backend.nearBlocks.add(nearHashString(BLOCK));
  return { t, a: (reply.result as { addresses: A }).addresses };
}

/** The real page, wired to the vault's popup handle. */
function realWindow(t: Tab, popup: FakeWindow, rejectMainOnRed = false) {
  resetDom();
  let nowMs = 1_800_000_000_000;
  const win = new PageWin('/approve');
  const vaultSide = remoteWindow();
  win.opener = asWindow(vaultSide);
  const page = startApprovePage({ win, env: { ...ENV2, ...(rejectMainOnRed ? { rejectMainOnRed: true as const } : {}) }, isGesture: () => true, now: () => nowMs });
  win.dispatch('focus');
  let fromVault = 0;
  let toVault = 0;
  /** Carries every message both ways until neither side has more (the page's hello makes the vault send again). */
  const pump = () => {
    while (fromVault < popup.posted.length || toVault < vaultSide.received.length) {
      // vault → window
      for (; fromVault < popup.posted.length; fromVault++) win.message(popup.posted[fromVault]!.message, ENV.vaultOrigin, vaultSide);
      // window → vault
      for (; toVault < vaultSide.received.length; toVault++) t.dispatch({ data: vaultSide.received[toVault], origin: ENV.authOrigin, source: popup });
    }
  };
  return {
    page,
    win,
    vaultSide,
    pump,
    pressPrimary() {
      nowMs += 1500;
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
      const b = document.querySelector<HTMLButtonElement>('button.primary')!;
      win.dispatch('pointerdown', { pointerType: 'mouse' });
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    },
    heading: () => document.querySelector('h1')?.textContent ?? '',
    /** Every heading the window drew, in order (a MutationObserver: a screen shown for an instant counts too). */
    drawn: watchHeadings(),
    sentToVault: () => vaultSide.received.slice(1) as Record<string, unknown>[], // [0] is the page's own hello
  };
}

const nearTx = (a: A) =>
  base64Encode(encodeNearTransaction({ signerId: a.near, publicKey: { type: 'ed25519', bytes: nearImplicitPublicKey(a.near) }, nonce: 9n, receiverId: 'guestbook.testnet', blockHash: Uint8Array.from(BLOCK), actions: [{ type: 'transfer', deposit: 1n }] }));

const CASES: [string, string, (a: A) => unknown, boolean][] = [
  ['EVM transaction', 'eth_signTransaction', () => ({ tx: evmTx() }), false],
  ['EVM message (personal_sign)', 'personal_sign', (a) => ['0x68656c6c6f', a.evm], false],
  ['EVM typed data', 'eth_signTypedData_v4', (a) => [a.evm, typedData(EVM_VAULT, 'Order', { owner: a.evm, amount: '5' }, [{ name: 'owner', type: 'address' }, { name: 'amount', type: 'uint256' }])], false],
  ['Stellar transaction', 'stellar_signTransaction', (a) => ({ xdr: stellarTx(a.stellar, [payment()]), networkPassphrase: PASSPHRASE }), false],
  ['Stellar message', 'stellar_signMessage', () => ({ message: 'Sign in to Partner' }), false],
  ['NEAR transaction', 'near_signTransaction', (a) => ({ network: 'testnet', transaction: nearTx(a) }), false],
  ['NEAR message', 'near_signMessage', () => ({ message: 'Sign in', recipient: 'guestbook.example', nonce: base64Encode(new Uint8Array(32).fill(1)) }), false],
  ['automatic-approvals consent', 'hana_requestAutoApprove', () => undefined, true],
];


/** Records every h1 text the page draws from now on. */
function watchHeadings(): string[] {
  const seen: string[] = [];
  const note = (records: MutationRecord[]) => {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (!(n instanceof Element)) continue;
        for (const h of [...(n.matches('h1') ? [n] : []), ...n.querySelectorAll('h1')]) if (h.textContent) seen.push(h.textContent);
      }
    }
  };
  new MutationObserver(note).observe(document.body, { subtree: true, childList: true });
  return seen;
}

/** The words that say an answer went ahead. */
const WENT_AHEAD = ['Approved', 'Allowed'];
const goBack = (text: string) => /(Go back to|You can go back to)/u.test(text);

describe('a request that ends while its window shows it: the window closes or says Not approved, never that it went ahead', () => {
  for (const rejectMainOnRed of [false, true]) {
    it.each(CASES)(`expired (5 min), nothing after it, reject-first ${rejectMainOnRed ? 'on' : 'off'}: %s`, async (_name, method, params, consent) => {
      const { t, a } = await session(consent);
      const repliesBefore = t.replies.length;
      const reply = t.request(method, params(a));
      await waitLauncher(t, 'Review in Journear Passport');
      const popup = openApproval(t);
      await popup.next(consent ? 'hana:consent-request' : 'hana:approve-request');
      const w = realWindow(t, popup, rejectMainOnRed);
      w.pump();
      expect(document.querySelector('button.primary')).not.toBeNull();
      const postedBefore = popup.posted.length;

      // 5 minutes pass with the window on show.
      t.browser.timers.advance(5 * 60_000);
      const r = await reply;
      w.pump();
      // The partner's answer is what it was: 4001, or granted: false for the consent.
      if (consent) expect(r.result).toEqual({ granted: false });
      else expect(r.error).toMatchObject({ code: 4001, message: 'The user rejected the request' });
      // The vault told the window to close, and it did.
      expect(popup.posted.slice(postedBefore).map((p) => p.message.t)).toEqual(['hana:approve-close']);
      expect(w.page.state).toBe('closed');
      expect(w.win.closed).toBe(true);

      // A press that still reached the stale button (a browser that kept the window) answers nothing and says nothing.
      w.pressPrimary();
      w.pump();
      await sleepReal(40);
      for (const word of WENT_AHEAD) expect(w.drawn).not.toContain(word);
      expect(goBack(pageText())).toBe(false);
      const granted = t.replies.slice(repliesBefore).filter((x) => x.result !== undefined && (x.result as { granted?: boolean }).granted !== false);
      expect(granted).toHaveLength(0); // nothing signed, nothing granted
      w.page.stop();
    });
  }

  it.each([
    ['EVM message', false],
    ['automatic-approvals consent', true],
  ] as const)('a late vault timer (the clock is past 5 min, the timer has not fired): the press is rejected (4001) and the window says Not approved, never Approved even for an instant: %s', async (_name, consent) => {
    const { t, a } = await session(consent);
    const repliesBefore = t.replies.length;
    const reply = consent ? t.request('hana_requestAutoApprove') : t.request('personal_sign', ['0x68656c6c6f', a.evm]);
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t);
    await popup.next(consent ? 'hana:consent-request' : 'hana:approve-request');
    const w = realWindow(t, popup);
    w.pump();
    t.browser.timers.now += 5 * 60_000; // the device clock only: no timer fires
    w.pressPrimary();
    // The window waits for the vault's word (D1054): nothing drawn yet.
    expect(w.page.state).toBe('answering');
    w.pump();
    const r = await reply;
    if (consent) expect(r.result).toEqual({ granted: false });
    else expect(r.error?.code).toBe(4001);
    w.pump();
    expect(popup.posted.map((p) => p.message.t)).toContain('hana:approve-answered');
    expect(popup.posted.find((p) => p.message.t === 'hana:approve-answered')!.message.outcome).toBe('rejected');
    expect(w.heading()).toBe(NOT_APPROVED_TEXT.heading);
    expect(pageText()).toContain(NOT_APPROVED_TEXT.line);
    await sleepReal(40);
    for (const word of WENT_AHEAD) expect(w.drawn).not.toContain(word);
    expect(w.page.state).toBe('waiting');
    const granted = t.replies.slice(repliesBefore).filter((x) => x.result !== undefined && (x.result as { granted?: boolean }).granted !== false);
    expect(granted).toHaveLength(0);
    w.page.stop();
  });

  it.each([
    ['the vault window closed (the partner page closed)', (side: RemoteWindow): void => {
        side.closed = true;
      }],
    [
      'posting to the vault throws',
      (side: RemoteWindow): void => {
        side.postMessage.mockImplementation(() => {
          throw new Error('gone');
        });
      },
    ],
  ] as const)('the partner page is gone while the window shows a request (%s): the press says Not approved, never "Approved"', async (_name, gone) => {
    const { t, a } = await session();
    const reply = t.request('personal_sign', ['0x68656c6c6f', a.evm]);
    reply.catch(() => undefined);
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t);
    await popup.next('hana:approve-request');
    const w = realWindow(t, popup);
    w.pump();
    gone(w.vaultSide);
    w.pressPrimary();
    await sleepReal(0);
    for (const word of WENT_AHEAD) expect(w.drawn).not.toContain(word);
    expect(goBack(pageText())).toBe(false);
    expect(w.heading()).toBe(NOT_APPROVED_TEXT.heading);
    expect(pageText()).toContain(NOT_APPROVED_TEXT.line);
    w.page.stop();
  });

  // Its own limit: it waits out the real 3 s answer wait, so most of vitest’s default 5 s is gone before a slow
  // machine has done any of the work around it. The wait is what is tested; there is nothing to split.
  it.each([
    ['EVM message', false],
    ['automatic-approvals consent', true],
  ] as const)('the vault silent past 3 s (its tab suspended), then it takes the answer and signs: "Still checking", then "Approved"; never "Nothing was sent" (D1055): %s', async (_name, consent) => {
    const { t, a } = await session(consent);
    const reply = consent ? t.request('hana_requestAutoApprove') : t.request('personal_sign', ['0x68656c6c6f', a.evm]);
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t);
    await popup.next(consent ? 'hana:consent-request' : 'hana:approve-request');
    const w = realWindow(t, popup);
    w.pump();
    w.pressPrimary();
    // The result is posted, but the vault does not get it (nothing is pumped to it) for longer than ANSWER_WAIT_MS.
    await sleepReal(ANSWER_WAIT_MS + 200);
    expect(w.heading()).toBe(STILL_CHECKING_TEXT.heading);
    expect(pageText()).toBe('Still checkingSee Partner.Close now');
    expect(w.page.state).toBe('answering');
    // The vault wakes: it takes the answer and signs (or grants).
    w.pump();
    const r = await reply;
    if (consent) expect(r.result).toMatchObject({ granted: true });
    else expect(typeof r.result).toBe('string');
    w.pump();
    expect(w.heading()).toBe(consent ? 'Allowed' : 'Approved');
    await sleepReal(0);
    expect(w.drawn).not.toContain(NOT_APPROVED_TEXT.heading);
    expect(w.drawn).toContain(STILL_CHECKING_TEXT.heading);
    expect(pageText()).not.toContain('Nothing was sent');
    w.page.stop();
  }, 15_000);

  it('the answer delivered and taken, then the vault disappears before its "approved" reaches the window: never "Nothing was sent"; the late "approved" → Approved (D1055)', async () => {
    const { t, a } = await session();
    const reply = t.request('personal_sign', ['0x68656c6c6f', a.evm]);
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t);
    await popup.next('hana:approve-request');
    const w = realWindow(t, popup);
    w.pump();
    w.pressPrimary();
    expect(w.page.state).toBe('answering');
    // Window -> vault only: the vault takes the answer and signs, its word not yet delivered.
    const before = popup.posted.length;
    t.dispatch({ data: w.vaultSide.received.at(-1), origin: ENV.authOrigin, source: popup });
    expect(typeof (await reply).result).toBe('string');
    const word = popup.posted.slice(before).find((p) => p.message.t === 'hana:approve-answered')!.message;
    expect(word.outcome).toBe('approved');
    // The vault's window is gone before its word arrives.
    w.vaultSide.closed = true;
    await sleepReal(VAULT_CHECK_MS + 200);
    expect(w.heading()).toBe(STILL_CHECKING_TEXT.heading);
    expect(pageText()).not.toContain('Nothing was sent');
    // The word arrives late after all.
    w.vaultSide.closed = false;
    w.win.message(word, ENV.vaultOrigin, w.vaultSide);
    expect(w.heading()).toBe('Approved');
    await sleepReal(0);
    expect(w.drawn).not.toContain(NOT_APPROVED_TEXT.heading);
    w.page.stop();
  });

  it('with the vault there, Approve signs and says "Approved" once the vault confirms it', async () => {
    const { t, a } = await session();
    const reply = t.request('personal_sign', ['0x68656c6c6f', a.evm]);
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t);
    await popup.next('hana:approve-request');
    const w = realWindow(t, popup);
    w.pump();
    w.pressPrimary();
    expect(w.page.state).toBe('answering');
    expect(w.heading()).not.toBe('Approved');
    w.pump();
    expect(popup.posted.find((p) => p.message.t === 'hana:approve-answered')!.message.outcome).toBe('approved');
    expect(typeof (await reply).result).toBe('string');
    expect(w.heading()).toBe('Approved');
    expect(w.page.state).toBe('waiting');
    await sleepReal(0);
    expect(w.drawn).toContain('Approved'); // the heading watch sees what the window draws
    w.page.stop();
  });

  it('partner signs the user out while the window shows a request: the vault tells the window to close (unchanged)', async () => {
    const { t, a } = await session();
    const reply = t.request('personal_sign', ['0x68656c6c6f', a.evm]);
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t);
    await popup.next('hana:approve-request');
    const w = realWindow(t, popup);
    w.pump();
    t.request('hana_logout').catch(() => undefined);
    expect((await reply).error?.code).toBe(4900);
    w.pump();
    expect(w.page.state).toBe('closed');
    w.page.stop();
  });

  it('expired with another request waiting, last activity over 15 s ago: the window closes and the launcher returns (unchanged)', async () => {
    const { t, a } = await session();
    const first = t.request('personal_sign', ['0x68656c6c6f', a.evm]);
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t);
    await popup.next('hana:approve-request');
    const w = realWindow(t, popup);
    w.pump();
    t.browser.timers.advance(60_000);
    const second = t.request('personal_sign', ['0x6869', a.evm]);
    second.catch(() => undefined);
    await sleepReal(40);
    t.browser.timers.advance(4 * 60_000);
    expect((await first).error?.code).toBe(4001);
    w.pump();
    // Only the first request ever reached the window (the page's hello had it sent again), then the close.
    const sent = popup.posted.map((p) => p.message);
    expect(sent.at(-1)!.t).toBe('hana:approve-close');
    expect(new Set(sent.filter((m) => m.t === 'hana:approve-request').map((m) => m.id)).size).toBe(1);
    expect(w.page.state).toBe('closed');
    await waitLauncher(t, 'Review in Journear Passport');
    w.page.stop();
  });
});

describe('D1064: the real vault and the real window: "Allowed" only once the consent is saved', () => {
  /** Pumps both ways until `check` holds (the vault answers after async work). */
  const until = async (w: { pump(): void }, check: () => boolean, what: string) => {
    for (let i = 0; i < 300 && !check(); i++) {
      w.pump();
      await sleepReal(5);
    }
    expect(check(), what).toBe(true);
  };
  async function allowIn(t: Tab) {
    const reply = t.request('hana_requestAutoApprove');
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t);
    await popup.next('hana:consent-request');
    const w = realWindow(t, popup);
    w.pump();
    w.pressPrimary();
    w.pump();
    return { reply, w };
  }

  it('the register fails: the window says "Not allowed. Automatic approvals weren’t turned on.", never Allowed; the app gets granted: false as before', async () => {
    const { t } = await session(true);
    t.browser.backend.overrides.set('/v1/vault/consents', () => apiError(503, 'config_unavailable'));
    const { reply, w } = await allowIn(t);
    const r = await reply;
    expect(r.error).toMatchObject({ code: 'api_unavailable', data: { granted: false, reason: 'consent_not_recorded' } });
    await until(w, () => w.heading() === NOT_ALLOWED_TEXT.heading, 'Not allowed shown');
    expect(pageText()).toContain(NOT_ALLOWED_TEXT.line);
    expect(w.drawn).not.toContain('Allowed');
    expect(goBack(pageText())).toBe(false);
    w.page.stop();
  });

  // Its own limit: it waits out the real 3 s answer wait, so most of vitest’s default 5 s is gone before a slow
  // machine has done any of the work around it. The wait is what is tested; there is nothing to split.
  it('a slow save: "Still checking" after 3 s, then "Allowed" once it is recorded and stored', async () => {
    const { t } = await session(true);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    t.browser.backend.overrides.set('/v1/vault/consents', async () => {
      await held;
      return undefined;
    });
    const { reply, w } = await allowIn(t);
    await sleepReal(ANSWER_WAIT_MS + 200);
    w.pump();
    expect(w.heading()).toBe(STILL_CHECKING_TEXT.heading);
    t.browser.backend.overrides.delete('/v1/vault/consents');
    release();
    expect((await reply).result).toMatchObject({ granted: true });
    await until(w, () => w.heading() === 'Allowed', 'Allowed shown');
    expect(w.drawn).not.toContain(NOT_ALLOWED_TEXT.heading);
    w.page.stop();
  }, 15_000);

  it('the register times out: the window says Not allowed, the consent is revoked, the app gets granted: false', async () => {
    const { t } = await session(true);
    t.browser.backend.overrides.set('/v1/vault/consents', (call) => new Promise<undefined>((_, reject) => call.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    const { reply, w } = await allowIn(t);
    for (let i = 0; i < 200 && t.browser.backend.count('/v1/vault/consents') === 0; i++) await sleepReal(5);
    t.browser.timers.advance(CONSENT_REGISTER_TIMEOUT_MS);
    expect((await reply).error).toMatchObject({ code: 'api_unavailable', data: { granted: false } });
    await until(w, () => w.heading() === NOT_ALLOWED_TEXT.heading, 'Not allowed shown');
    await until(w, () => t.browser.backend.count('/v1/vault/consents/revoke') >= 1, 'revoked');
    expect(w.drawn).not.toContain('Allowed');
    w.page.stop();
  });
});
