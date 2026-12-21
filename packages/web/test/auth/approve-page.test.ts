// @vitest-environment happy-dom
// /approve (docs/batch-b-spec.md "Approval flow", "Consent", "Tests → Web unit → Approval, Auto-approve, Raw signing"):
// sender checks, the popup's own decode, the digest over exactly what was rendered, the Approve guard, the queue
// position, Reject and close, keep-open reuse, raw requests never decoded, the consent screen and "Stop auto-approving".
import {
  type ApprovalDigestInput,
  approvalDigest,
  consentDigest,
  encodeNearDelegateAction,
  encodeNearTransaction,
  encodeNep413Message,
  evmTxSigningPayload,
  nearImplicitPublicKey,
  newRequestId,
  parseEvmTxRequest,
  parseWindowMessage,
  utf8,
} from '@hana-id/core';
import { SONIC_TESTNET_EXPLORER_NAME, STELLAR_MAINNET_PASSPHRASE, shortAddress } from '@hana-id/core';
import { policyId, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base58 } from '@scure/base';
import { suiSend } from '../sui-bytes.ts';
import { GUARD_DELAY_MS, KEYBOARD_DWELL_MS } from '../../src/auth/approve-guard.ts';
import { GuardHint } from '../../src/auth/guard-hint.ts';
import {
  ADOPT_TIMEOUT_MS,
  ANSWER_WAIT_MS,
  NOT_ALLOWED_TEXT,
  NOT_APPROVED_TEXT,
  STILL_CHECKING_TEXT,
  VAULT_CHECK_MS,
  WAIT_HOLD_MS,
  WAIT_TEXT,
  AUTO_APPROVE_PAUSED_TEXT,
  AUTO_APPROVE_REASON_TEXT,
  KEEP_OPEN_MS,
  LOADING_DELAY_MS,
  MAINNET_DEMO_BANNER,
  MAINNET_DEMO_WHY,
  COPIED_MS,
  COPY_ACCOUNT_TEXT,
  SUPPORT_ID_HINT,
  TEST_APP_BADGE,
  TEST_APP_DEMO_DETAILS,
  TEST_APP_DEMO_NOTE,
  TEST_APP_DEMO_NOT_ONLY_TEST_NOTE,
  TEST_APP_NOTE,
  TEST_APP_NOT_ONLY_TEST_NOTE,
  approveOpenerMode,
  type TestAppRequestKind,
  testAppMarks,
  testAppRequestKind,
  autoApproveReasonText,
  startApprovePage,
} from '../../src/auth/approve-page.ts';
import {
  MESSAGE_LABEL,
  NEAR_DELEGATE_NOTES,
  MESSAGE_AGREE_DEMO_NOTE,
  MESSAGE_AGREE_NOTE,
  MESSAGE_AGREE_TEST_APP_NOTE,
  RAW_NO_NETWORK_NOTE,
  RAW_NO_NETWORK_TEST_APP_NOTE,
  TYPED_DATA_NO_CHAIN,
  UNREADABLE_NO_NETWORK_NOTE,
  UNREADABLE_NO_NETWORK_TEST_APP_NOTE,
} from '../../src/auth/render-approval.ts';
import { formatEndTime, lingeringSignaturesNote } from '../../src/auth/render-consent.ts';
import { policyJson } from '../../../core/test/policy-fixtures.ts';
import { PASSPHRASE, POOL, USER, authPreimageBytes, invocation, paymentOp, sorobanData, sourceAuth, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { Address, Operation, xdr } from '@stellar/stellar-base';
import { decodeApprovalRequest, shortId, summaryString } from '@hana-id/core/decode';
import { sodaxHubWalletOf } from '@hana-id/core/mainnet-demo';
import { ENV, EVIL, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';
import { plainAboveFold } from './plain-words.ts';

/** A live app's note under a message Journear reads (D1007 piece 1), for the tests' app name. */
const AGREE_LIVE = summaryString(MESSAGE_AGREE_NOTE, 'Partner App');
import { OTHER, SODAX_ASSET_MANAGER_BASE, sodaxBridgeDeposit, sodaxEmptyDeposit, sodaxEvmSwapDeposit, sodaxStellarSwapCalls, sodaxSwapDeposit } from '../vault/chains.ts';

const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TX = { chainId: '0xaa36a7', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: EVM, value: '0xde0b6b3a7640000', data: '0x' };

type Req = Record<string, unknown> & { id: string };

function evmRequest(over: Record<string, unknown> = {}): Req {
  return {
    v: 1,
    t: 'hana:approve-request',
    id: newRequestId(),
    appName: 'Partner App',
    parentOrigin: PARTNER,
    kind: 'evm_tx',
    chain: 'evm',
    address: EVM,
    bytes: evmTxSigningPayload(parseEvmTxRequest(TX)),
    context: { chainId: 11155111 },
    position: 1,
    queued: 1,
    ...over,
  };
}

const stellarRequest = (over: Record<string, unknown> = {}): Req =>
  evmRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, bytes: txBytes([paymentOp()]), context: { networkPassphrase: PASSPHRASE }, ...over });

const digestInput = (r: Req): ApprovalDigestInput => ({
  id: r.id,
  kind: r.kind as never,
  chain: r.chain as never,
  address: r.address as string,
  parentOrigin: r.parentOrigin as string,
  context: r.context as never,
  bytes: r.bytes as Uint8Array,
});

const POLICY = validateAutoApprovePolicy(policyJson());
if (!POLICY.ok) throw new Error('fixture policy is invalid');
/** The normalized policy as a plain object, as the vault posts it. */
const POLICY_OBJECT = JSON.parse(JSON.stringify(POLICY.policy)) as Record<string, unknown>;
const POLICY_ID = policyId(POLICY.policy);
/** The fake clock's start; the consent ends 12 h after it (the fixture's maxConsentMs). */
const T0 = 1_800_000_000_000;
const CONSENT_END = T0 + 12 * 3_600_000;

const consentRequest = (over: Record<string, unknown> = {}): Req => ({
  v: 1,
  t: 'hana:consent-request',
  id: newRequestId(),
  appName: 'Partner App',
  parentOrigin: PARTNER,
  policy: POLICY_OBJECT,
  policyId: POLICY_ID,
  expiresAtMs: CONSENT_END,
  position: 1,
  queued: 1,
  ...over,
});

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;

const primary = () => document.querySelector<HTMLButtonElement>('button.primary');
const secondary = () => document.querySelector<HTMLButtonElement>('button.secondary');
/** A pointer click: its pointerdown reaches the window first, then the click (detail 1) fires on the button. */
const click = (b: Element | null, pointerType = 'mouse') => {
  if (!b) return;
  win.dispatch('pointerdown', { pointerType });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};
/** A stationary touch tap: pointerdown, pointerup, click; no pointermove. */
const tap = (b: Element | null) => {
  if (!b) return;
  win.dispatch('pointerdown', { pointerType: 'touch' });
  win.dispatch('pointerup', { pointerType: 'touch' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};
/** A click on the button with no pointerdown of its own (a pointer click whose press began earlier). */
const bareClick = (b: Element | null) => b?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
/** Enter on a focused button: focus held KEYBOARD_DWELL_MS (D113), keydown, then a click with detail 0. */
const keyClick = (b: Element | null, key = 'Enter') => {
  if (!b) return;
  if (document.activeElement !== b) {
    (b as HTMLElement).focus();
    vi.advanceTimersByTime(KEYBOARD_DWELL_MS);
  }
  win.dispatch('keydown', { key });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
};
const send = (m: unknown, origin = ENV.vaultOrigin, source: unknown = vault) => win.message(m, origin, source);
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t !== 'hana:approve-hello' && m.t !== 'hana:approve-takes');
/** Waits out the guard: 1 s, then a mouse move. */
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};

function start(env = ENV): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true });
  win.dispatch('focus');
}

/** Batch C11: the build's files origin and a logo on it. */
const FILES = 'https://files.hana.test';
const LOGO = `${FILES}/logos/app_abc/${'0d'.repeat(32)}.png`;

beforeEach(() => {
  resetDom();
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  start();
});
afterEach(() => {
  page.stop();
  vi.useRealTimers();
});

describe('/approve', () => {
  it('D765: one primary button in the decision row, beside one secondary, both the confirm pattern’s 48 px', () => {
    send(evmRequest());
    const row = document.querySelector('.actions.decide');
    expect(row?.querySelectorAll('.jp-btn-primary')).toHaveLength(1);
    expect(document.querySelectorAll('#app .jp-btn-primary')).toHaveLength(1);
    expect(primary()?.className).toBe('primary jp-btn jp-btn-primary jp-btn-lg');
    expect(secondary()?.className).toBe('secondary jp-btn jp-btn-secondary jp-btn-lg');
    // Approve is still the guard's: disabled until armed.
    expect(primary()?.disabled).toBe(true);
  });

  it('D765: a request the app’s rules didn’t cover is the out-of-policy case: a warning alert', () => {
    send(evmRequest({ autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } }));
    const note = document.querySelector('p.note.jp-alert');
    expect(note?.classList.contains('jp-alert-warning')).toBe(true);
    expect(note?.textContent).toBe('Auto-approve for Partner App didn’t cover this one, so check it yourself. Why: today’s limit of automatic approvals is reached.');
  });

  describe('D971: "Auto-approve is paused" (the vault’s flag `autoApprovePaused`; the Tech Lead’s wording of 2026-12-07)', () => {
    const paused = () => document.querySelector('.note.auto-approve-paused');

    it('shows the one line, as an information note, only on the flag: not on a plain request, an out-of-policy one or one with a consent that isn’t active', () => {
      send(evmRequest({ autoApprovePaused: true }));
      expect(AUTO_APPROVE_PAUSED_TEXT).toBe('Auto-approve is paused. Approving this turns it back on.');
      expect(paused()?.textContent).toBe('Auto-approve is paused. Approving this turns it back on.');
      expect(paused()?.classList.contains('jp-alert-info')).toBe(true);
      expect(document.querySelectorAll('.note.auto-approve-paused')).toHaveLength(1);
      // Nothing else of auto-approve is on this window: no out-of-policy line, no "is on" box with its Stop button.
      expect(document.querySelector('.note.out-of-policy')).toBeNull();
      expect(document.querySelector('.auto-approve')).toBeNull();
      expect(document.querySelector('button.link')).toBeNull();
      for (const other of [{}, { autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } }, { autoApprove: { label: 'Swaps', active: true } }, { autoApprove: { label: 'Swaps', active: false } }]) {
        send(evmRequest(other));
        expect(primary(), JSON.stringify(other)).not.toBeNull();
        expect(paused(), JSON.stringify(other)).toBeNull();
        expect(pageText(), JSON.stringify(other)).not.toContain('paused');
      }
    });

    it('the window never infers it: a flag that isn’t `true`, or one beside an auto-approve note, is a message it refuses whole', () => {
      const shown = evmRequest();
      send(shown);
      for (const bad of [{ autoApprovePaused: false }, { autoApprovePaused: 'yes' }, { autoApprovePaused: 1 }, { autoApprovePaused: true, autoApprove: { label: 'Swaps', active: true } }, { autoApprovePaused: true, autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } }]) {
        send(evmRequest(bad));
        expect(paused(), JSON.stringify(bad)).toBeNull();
      }
      // The request on screen is still the first one, unanswered.
      expect(results()).toEqual([]);
      arm();
      click(primary());
      expect(results()[0]).toMatchObject({ id: shown.id, approved: true });
    });

    it('changes nothing about what is approved: the same digest as without the line, Approve still behind the guard, and Reject answers as ever', () => {
      const r = evmRequest({ autoApprovePaused: true });
      send(r);
      // Approve is the guard's: disabled until armed, and a click before that answers nothing.
      expect(primary()?.disabled).toBe(true);
      click(primary());
      expect(results()).toEqual([]);
      arm();
      click(primary());
      const [approved] = results();
      expect(approved).toMatchObject({ t: 'hana:approve-result', id: r.id, approved: true });
      expect(approved?.digest).toEqual(approvalDigest(digestInput(r)));
      // The flag is no part of the digest's input: the same request without it has the same digest.
      const { autoApprovePaused: _flag, ...plain } = r;
      expect(approvalDigest(digestInput(plain as Req))).toEqual(approved?.digest);
      const declined = evmRequest({ autoApprovePaused: true });
      send(declined);
      click(secondary());
      expect(results().at(-1)).toMatchObject({ id: declined.id, approved: false });
    });

    it('sits among the page’s notes, after every warning and outside the folded details, so it pushes no warning down (D809)', () => {
      // A message Journear can't read has an amber box above it and an amber note about networks; a test app adds its note.
      send(evmRequest({ kind: 'personal_sign', context: {}, bytes: new Uint8Array(48).fill(0xff), testApp: true, autoApprovePaused: true }));
      const line = paused()!;
      expect(line.parentElement?.matches('.request')).toBe(true);
      expect(line.closest('details')).toBeNull();
      const warnings = [...document.querySelectorAll('.request .risk-box, .request .jp-alert-warning, .request .jp-alert-danger, .request .danger')];
      expect(warnings.length).toBeGreaterThanOrEqual(2);
      for (const w of warnings) expect(w.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING, w.className).toBeTruthy();
      // The last of the main view's boxes, right after the test-app note, and before the folded details.
      const boxes = [...document.querySelectorAll('.request > .jp-alert, .request > .risk-box')];
      expect(boxes.at(-1)).toBe(line);
      expect(boxes.at(-2)?.classList.contains('test-app')).toBe(true);
      const details = document.querySelector('.request details');
      expect(details && line.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('is not shown on a request the window can’t read: there is no Approve there for it to speak of', () => {
      send(evmRequest({ bytes: new Uint8Array([0x02, 0xc0]), autoApprovePaused: true }));
      expect(primary()).toBeNull();
      expect(pageText()).toContain('can’t read this request');
      expect(paused()).toBeNull();
      expect(pageText()).not.toContain('paused');
    });
  });

  it('says hello to its opener on vaultOrigin', () => {
    expect(vault.postMessage).toHaveBeenCalledWith({ v: 1, t: 'hana:approve-hello' }, ENV.vaultOrigin);
  });

  it('M5f and M6h: says it takes the wide ownAddresses (2), then also a Solana deposit’s details (3), immediately before its hello, and nothing else first', () => {
    const sent = vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>);
    const hello = sent.findIndex((m) => m.t === 'hana:approve-hello');
    expect(sent.slice(0, hello + 1)).toEqual([{ v: 1, t: 'hana:approve-takes', own: 2 }, { v: 1, t: 'hana:approve-takes', own: 3 }, { v: 1, t: 'hana:approve-hello' }]);
    expect(parseWindowMessage(sent[0], ['hana:approve-takes'])).not.toBeNull();
    expect(parseWindowMessage(sent[1], ['hana:approve-takes'])).not.toBeNull();
  });

  it('ignores requests from another origin or another window', () => {
    send(evmRequest(), EVIL);
    send(evmRequest(), ENV.authOrigin);
    send(evmRequest(), ENV.vaultOrigin, remoteWindow());
    send(evmRequest(), ENV.vaultOrigin, null);
    expect(page.state).toBe('connecting');
    expect(primary()).toBeNull();
  });

  it('ignores malformed requests (schema)', () => {
    send({ ...evmRequest(), extra: 1 });
    send({ ...evmRequest(), kind: 'stellar_tx' });
    expect(page.state).toBe('connecting');
  });

  it('decodes and shows an EVM transaction, with the queue position', () => {
    send(evmRequest({ position: 2, queued: 3 }));
    const text = pageText();
    // D974's second pass: "2 of 3" in a pill beside who is asking; screen readers hear "Request 2 of 3".
    expect(document.querySelector('header.app p.queue-pill')?.textContent).toBe('Request 2 of 3');
    expect(document.querySelector('header.app p.queue-pill .sr-only')?.textContent).toBe('Request ');
    expect(document.querySelector('header.app p.app-name')?.textContent).toBe('From Partner App');
    expect(text).toContain(PARTNER);
    expect(text).toContain('11155111');
    expect(text).toContain(EVM);
    expect(text).toContain('1 (1000000000000000000 wei)');
  });

  it('batch C11: shows the app’s logo beside its name on a request and a consent screen, from the files origin only', () => {
    page.stop();
    resetDom();
    start({ ...ENV, filesOrigin: FILES });
    const r = evmRequest({ logoUrl: LOGO });
    send(r);
    expect(document.querySelector('header.app img.app-logo')?.getAttribute('src')).toBe(LOGO);
    expect(pageText()).toContain('From Partner App');
    // The digest binds what the request is, not the decoration: the logo changes nothing there.
    arm();
    click(primary());
    expect(results()[0]?.digest).toEqual(approvalDigest(digestInput(r)));
    page.stop();
    resetDom();
    start({ ...ENV, filesOrigin: FILES });
    send(consentRequest({ logoUrl: LOGO }));
    expect(document.querySelector('header.app img.app-logo')?.getAttribute('src')).toBe(LOGO);
    // Another origin, or a build without a files origin: the name alone.
    for (const [env, logoUrl] of [[{ ...ENV, filesOrigin: FILES }, `https://cdn.partner.example/logos/app_abc/${'0d'.repeat(32)}.png`], [ENV, LOGO]] as const) {
      page.stop();
      resetDom();
      start(env);
      send(evmRequest({ logoUrl }));
      expect(pageText()).toContain('From Partner App');
      expect(document.querySelector('img')).toBeNull();
    }
  });

  describe('D974’s second pass: who is asking, on every request window', () => {
    const head = () => document.querySelector('section.panel.approve > header.app.app-head');
    const named = (name: string) => {
      const h = head();
      expect(h, 'the header is there').not.toBeNull();
      // First on the screen, inside the partner's neutral box: the tile, then the name and website, then the pill.
      expect(h?.parentElement?.firstElementChild).toBe(h);
      expect(h?.querySelector(':scope > .app-tile')?.getAttribute('aria-hidden')).toBe('true');
      expect(h?.querySelector(':scope > .who > p.app-name')?.textContent).toBe(`From ${name}`);
      expect(h?.querySelector(':scope > .who > p.app-name strong')?.textContent).toBe(name);
      expect(h?.querySelector(':scope > .who')?.textContent).toContain(PARTNER);
    };

    it('a request, one that is queued, out of policy or paused, and one it can’t read: the app named, with its website', () => {
      for (const r of [evmRequest(), evmRequest({ position: 2, queued: 3 }), evmRequest({ autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } }), evmRequest({ autoApprovePaused: true }), evmRequest({ bytes: new Uint8Array([0x02, 0xc0]) })]) {
        send(r);
        named('Partner App');
      }
      // The pill only while more are waiting.
      send(evmRequest());
      expect(head()?.querySelector('.queue-pill')).toBeNull();
      send(evmRequest({ position: 1, queued: 2 }));
      expect(head()?.querySelector('.queue-pill')?.textContent).toBe('Request 1 of 2');
    });

    it('the tile: the name’s first letter or digit, capitalised; a plain mark for "Unnamed app" or a name that starts otherwise', () => {
      const tile = () => head()?.querySelector('.app-tile');
      send(evmRequest({ appName: 'coffee Club' }));
      expect(tile()?.textContent).toBe('C');
      expect(tile()?.classList.contains('no-letter')).toBe(false);
      send(evmRequest({ appName: 'élan' }));
      expect(tile()?.textContent).toBe('É');
      send(evmRequest({ appName: '7 Seas' }));
      expect(tile()?.textContent).toBe('7');
      for (const appName of ['★ Stars', '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23']) {
        send(evmRequest({ appName }));
        expect(head()?.querySelector('p.app-name strong')?.textContent, appName).toBe(appName.startsWith('0x') ? 'Unnamed app' : appName);
        expect(tile()?.textContent, appName).toBe('');
        expect(tile()?.classList.contains('no-letter')).toBe(true);
        expect(tile()?.querySelector('svg')).not.toBeNull();
      }
      named('Unnamed app');
    });

    it('a logo sits inside the tile, inside the box, at the page’s fixed size; one that fails to load leaves the letter', () => {
      page.stop();
      resetDom();
      start({ ...ENV, filesOrigin: FILES });
      send(evmRequest({ logoUrl: LOGO }));
      const img = document.querySelector('img.app-logo')!;
      expect(img.parentElement?.matches('header.app.app-head > .app-tile')).toBe(true);
      expect([img.getAttribute('width'), img.getAttribute('height'), img.getAttribute('alt')]).toEqual(['32', '32', '']);
      expect(img.parentElement?.textContent).toBe('P');
      img.dispatchEvent(new Event('error'));
      expect(document.querySelector('img.app-logo')).toBeNull();
      expect(head()?.querySelector('.app-tile')?.textContent).toBe('P');
    });

    it('the consent window keeps its header (not in this pass)', () => {
      send(consentRequest());
      expect(document.querySelector('header.app.app-head')).toBeNull();
      expect(document.querySelector('header.app > p')?.textContent).toBe('From Partner App');
    });
  });

  it('batch C15: shows the session’s Support ID, as text, in the details right after the whole account (D808, D859); none without one', () => {
    const r = evmRequest({ supportId: 'HANA-2750-G5HM' });
    send(r);
    const line = document.querySelector('p.support-id');
    expect(line?.parentElement?.matches('details.request-details > .details-body')).toBe(true);
    // D859: the account line shows the short form; the whole account is the details' first row.
    const account = line?.parentElement?.firstElementChild;
    expect(account?.matches('dl.your-account')).toBe(true);
    // D876: the whole account in one piece, then its Copy.
    expect(account?.querySelector('dt')?.textContent).toBe('Your account');
    expect(account?.querySelector('dd > code.id-full')?.textContent).toBe(EVM);
    expect(account?.querySelector('dd button.copy-account')?.textContent).toBe('Copy');
    expect(account?.nextElementSibling).toBe(line);
    // D974: the account is a row among the facts, its short form and its chain; since the Tech Lead's decision of
    // 2026-12-09 (D976) with the network in their own block first, under the app's header.
    expect(document.querySelector('p.account')).toBeNull();
    const facts = document.querySelector('.request > dl.account-facts:first-child');
    expect(facts?.querySelector('dt')?.textContent).toBe('Your account');
    // D1007 piece 1: no "(Ethereum-style)" where the Network row under it names the network.
    expect(facts?.querySelector('dd')?.textContent).toBe(`${shortId(EVM)} ${EVM}`);
    expect(facts?.querySelector('dd code.short-id')?.getAttribute('aria-hidden')).toBe('true');
    expect(facts?.querySelector('dd .sr-only')?.textContent).toBe(` ${EVM}`);
    expect(line?.textContent).toBe(`Support ID HANA-2750-G5HM ${SUPPORT_ID_HINT}`);
    expect(line?.querySelector('code')?.textContent).toBe('HANA-2750-G5HM');
    // Decoration only: the digest binds the request, not the code.
    arm();
    click(primary());
    expect(results()[0]?.digest).toEqual(approvalDigest(digestInput(r)));
    page.stop();
    resetDom();
    start();
    send(evmRequest());
    expect(pageText()).toContain(EVM);
    expect(document.querySelector('p.support-id')).toBeNull();
    expect(pageText()).not.toContain('Support ID');
  });

  it('batch C15: a request whose supportId is not a Support ID is ignored (schema)', () => {
    for (const supportId of ['hana-2750-g5hm', 'HANA-ILOU-0000', '', 7]) send(evmRequest({ supportId }));
    expect(page.state).toBe('connecting');
  });

  it('decodes and shows a Stellar transaction', () => {
    send(stellarRequest());
    const text = pageText();
    expect(text).toContain(PASSPHRASE);
    expect(text).toContain('payment');
    expect(text).toContain(USER);
  });

  it('Approve sends the digest of exactly what was rendered, bound to the context', () => {
    const r = evmRequest();
    send(r);
    arm();
    click(primary());
    const [result] = results();
    expect(parseWindowMessage(result, ['hana:approve-result'])).not.toBeNull();
    expect(result).toMatchObject({ t: 'hana:approve-result', id: r.id, approved: true });
    expect(result?.digest).toEqual(approvalDigest(digestInput(r)));
    // A request that differs only in context (another chain) has another digest.
    expect(result?.digest).not.toEqual(approvalDigest({ ...digestInput(r), parentOrigin: EVIL }));
    const s = stellarRequest();
    expect(approvalDigest(digestInput(s))).not.toEqual(approvalDigest({ ...digestInput(s), context: { networkPassphrase: 'Public Global Stellar Network ; September 2015' } }));
    expect(vault.postMessage.mock.calls.every((c) => c[1] === ENV.vaultOrigin)).toBe(true);
  });

  describe('the Approve guard', () => {
    it('stays disabled before 1 s since render', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
      win.dispatch('pointermove');
      expect(primary()?.disabled).toBe(true);
      click(primary());
      expect(results()).toEqual([]);
    });

    it('stays disabled without a gesture after the marks, and the gesture that arms it never approves', () => {
      send(evmRequest());
      vi.advanceTimersByTime(10 * GUARD_DELAY_MS);
      expect(primary()?.disabled).toBe(true);
      // Tapping anyway (the disabled attribute removed) does nothing: the guard is checked on click. That tap's
      // pointerdown arms the guard, but the click it belongs to still can't act.
      const b = primary() as HTMLButtonElement;
      b.disabled = false;
      tap(b);
      expect(results()).toEqual([]);
      expect(primary()?.disabled).toBe(false);
    });

    it('mouse: clicks without a pointer move never arm it, however many (click-spam in place)', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      const b = primary() as HTMLButtonElement;
      for (let i = 0; i < 20; i++) {
        b.disabled = false; // as if the attribute were bypassed: the guard itself refuses
        click(b, 'mouse');
        vi.advanceTimersByTime(100);
      }
      expect(results()).toEqual([]);
      expect(page.guard.armed()).toBe(false);
    });

    it('mouse: a synthetic move with zero movement (a layout change under a still cursor) does not arm it', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 0, movementY: 0 });
      expect(primary()?.disabled).toBe(true);
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 0, movementY: 2 });
      expect(primary()?.disabled).toBe(false);
      click(primary(), 'mouse');
      expect(results()[0]).toMatchObject({ approved: true });
    });

    /** A zero-movement mouse event at client (x, y), whose screen position is the window's offset plus that. */
    const at = (x: number, y: number) => ({ pointerType: 'mouse', movementX: 0, movementY: 0, clientX: x, clientY: y, screenX: 300 + x, screenY: 200 + y });

    it('mouse: with zero movement (WebKit reports 0 on every move), only a real cursor move arms it', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      // The first move has nothing to compare with; repeats at the same spot (synthetic moves, a press) never arm.
      win.dispatch('pointermove', at(5, 5));
      win.dispatch('pointermove', at(5, 5));
      win.dispatch('pointerdown', at(5, 5));
      win.dispatch('pointermove', at(5, 5));
      expect(primary()?.disabled).toBe(true);
      // The cursor moved (client and screen positions both changed): armed. The arming move never approves.
      win.dispatch('pointermove', at(16, 16));
      expect(primary()?.disabled).toBe(false);
      click(primary(), 'mouse');
      expect(results()[0]).toMatchObject({ approved: true });
    });

    it('mouse: a synthetic move at the position of the last press never arms it (the press records the position)', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('pointermove', at(5, 5));
      win.dispatch('pointerdown', at(40, 40));
      win.dispatch('pointermove', at(40, 40));
      expect(primary()?.disabled).toBe(true);
    });

    it('mouse: a position from the previous request never arms the next one', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('pointermove', at(5, 5));
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      // Different from (5, 5), but that was recorded for the request before: nothing to compare with yet.
      win.dispatch('pointermove', at(40, 40));
      expect(primary()?.disabled).toBe(true);
      win.dispatch('pointermove', at(41, 41));
      expect(primary()?.disabled).toBe(false);
    });

    it('a click whose press began before the guard armed does not approve', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
      win.dispatch('pointerdown');
      vi.advanceTimersByTime(1);
      win.dispatch('pointermove'); // the drag of that press arms the guard
      expect(primary()?.disabled).toBe(false);
      bareClick(primary());
      expect(results()).toEqual([]);
      click(primary());
      expect(results()[0]).toMatchObject({ approved: true });
    });

    it.each(['touch', 'pen'])('%s: a tap without a move arms it, that tap does not approve, the next tap does', (pointerType) => {
      const r = evmRequest();
      send(r);
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      // A stationary tap: pointerdown/up and click, no pointermove (on the disabled button, which enables at once).
      win.dispatch('pointerdown', { pointerType });
      expect(primary()?.disabled).toBe(false);
      win.dispatch('pointerup', { pointerType });
      bareClick(primary());
      expect(results()).toEqual([]);
      click(primary(), pointerType);
      expect(results()[0]).toMatchObject({ t: 'hana:approve-result', id: r.id, approved: true });
    });

    it('touch: tap-tap on Approve after the marks approves (the residual risk of tap-spam), one tap never does', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      const b = primary() as HTMLButtonElement;
      b.disabled = false;
      tap(b);
      expect(results()).toEqual([]);
      tap(primary());
      expect(results()).toHaveLength(1);
      expect(results()[0]).toMatchObject({ approved: true });
    });

    it('a tap before the 1 s marks neither arms it nor approves', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
      click(primary());
      expect(primary()?.disabled).toBe(true);
      expect(results()).toEqual([]);
    });

    it('keyboard only: Tab after the marks arms it, and Enter on Approve (a later keydown) approves', () => {
      const r = evmRequest();
      send(r);
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('keydown', { key: 'Tab' });
      expect(primary()?.disabled).toBe(false);
      keyClick(primary());
      expect(results()[0]).toMatchObject({ id: r.id, approved: true });
    });

    it('keyboard: Tab, Tab, Enter in one go does nothing; Enter acts only once Approve held focus 500 ms (AUTH-3, D113)', () => {
      const r = evmRequest();
      send(r);
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      const b = primary() as HTMLButtonElement;
      const enter = () => {
        win.dispatch('keydown', { key: 'Enter' });
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      };
      // Tab to Reject, Tab to Approve, Enter at once: refused, and again a moment later.
      win.dispatch('keydown', { key: 'Tab' });
      secondary()?.focus();
      win.dispatch('keydown', { key: 'Tab' });
      b.focus();
      enter();
      vi.advanceTimersByTime(KEYBOARD_DWELL_MS - 100);
      enter();
      expect(results()).toEqual([]);
      // Focus that leaves Approve and comes back restarts the wait.
      b.blur();
      vi.advanceTimersByTime(200);
      b.focus();
      enter();
      expect(results()).toEqual([]);
      vi.advanceTimersByTime(KEYBOARD_DWELL_MS);
      enter();
      expect(results()[0]).toMatchObject({ id: r.id, approved: true });
    });

    it('keyboard: a new request resets the focus wait', () => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('keydown', { key: 'Tab' });
      (primary() as HTMLButtonElement).focus();
      vi.advanceTimersByTime(KEYBOARD_DWELL_MS);
      send(evmRequest({ position: 2, queued: 2 }));
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('keydown', { key: 'Tab' });
      // The new screen's Approve never had focus.
      win.dispatch('keydown', { key: 'Enter' });
      primary()?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      expect(results().filter((m) => m.approved === true)).toEqual([]);
    });

    it.each(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])('keyboard: %s arms it', (key) => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('keydown', { key, shiftKey: key === 'Tab' });
      expect(primary()?.disabled).toBe(false);
    });

    it.each(['Enter', ' ', 'Shift', 'a', 'Escape'])('keyboard: %j never arms it', (key) => {
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('keydown', { key });
      expect(primary()?.disabled).toBe(true);
    });

    it('a held Enter never approves (auto-repeat), even when the button is enabled by hand', () => {
      send(evmRequest());
      const b = primary() as HTMLButtonElement;
      win.dispatch('keydown', { key: 'Enter' });
      for (let i = 0; i < 40; i++) {
        vi.advanceTimersByTime(50);
        b.disabled = false;
        // Each auto-repeated keydown of a held Enter fires a keyboard click (detail 0) on a focused button.
        win.dispatch('keydown', { key: 'Enter', repeat: true });
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      }
      expect(results()).toEqual([]);
      expect(page.guard.armed()).toBe(false);
      // Nor after a Tab arms it while Enter is still held: only a fresh Enter press approves.
      win.dispatch('keydown', { key: 'Tab' });
      win.dispatch('keydown', { key: 'Enter', repeat: true });
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      expect(results()).toEqual([]);
      keyClick(b);
      expect(results()[0]).toMatchObject({ approved: true });
    });

    it('Approve is never focused by the page: not on render, not when it enables, not in a reused popup', () => {
      send(evmRequest());
      expect(document.activeElement).not.toBe(primary());
      arm();
      expect(primary()?.disabled).toBe(false);
      expect(document.activeElement).not.toBe(primary());
      expect(primary()?.hasAttribute('autofocus')).toBe(false);
      primary()?.focus();
      click(primary());
      send(evmRequest({ position: 2, queued: 2 }));
      expect(document.activeElement).not.toBe(primary());
      expect(primary()?.hasAttribute('autofocus')).toBe(false);
    });

    it('a keyboard click needs a keydown after arming; a pointer click needs a pointerdown after arming', () => {
      send(evmRequest());
      arm(); // pointermove
      // A keyboard click (detail 0) without a keydown of its own.
      primary()?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      expect(results()).toEqual([]);
      // A key pressed after arming does not let a pointer click without its own pointerdown through.
      win.dispatch('keydown', { key: 'Shift' });
      bareClick(primary());
      expect(results()).toEqual([]);
      keyClick(primary(), ' ');
      expect(results()[0]).toMatchObject({ approved: true });
    });

    it('gestures that are not trusted are ignored', () => {
      page.stop();
      resetDom();
      win = new FakeWindow('/approve');
      vault = remoteWindow();
      win.opener = asWindow(vault);
      page = startApprovePage({ win, env: ENV, isGesture: (e) => (e as { trusted?: boolean }).trusted === true });
      win.dispatch('focus');
      send(evmRequest());
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('pointermove');
      win.dispatch('pointerdown');
      win.dispatch('keydown', { key: 'Tab' });
      expect(primary()?.disabled).toBe(true);
      win.dispatch('pointermove', { trusted: true });
      expect(primary()?.disabled).toBe(false);
    });

    it('stays disabled before 1 s since the window last gained focus, and a blur disarms it', () => {
      send(evmRequest());
      arm();
      expect(primary()?.disabled).toBe(false);
      win.dispatch('blur');
      expect(primary()?.disabled).toBe(true);
      win.dispatch('focus');
      vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
      win.dispatch('pointermove');
      expect(primary()?.disabled).toBe(true);
      vi.advanceTimersByTime(1);
      win.dispatch('pointermove');
      expect(primary()?.disabled).toBe(false);
    });

    it('a pointer move from before the 1 s mark does not count', () => {
      send(evmRequest());
      vi.advanceTimersByTime(500);
      win.dispatch('pointermove');
      vi.advanceTimersByTime(600);
      expect(primary()?.disabled).toBe(true);
      win.dispatch('pointermove');
      expect(primary()?.disabled).toBe(false);
    });

    it('a hidden window is disarmed until visible again for 1 s', () => {
      send(evmRequest());
      arm();
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(primary()?.disabled).toBe(true);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      win.dispatch('pointermove');
      expect(primary()?.disabled).toBe(true);
      arm();
      expect(primary()?.disabled).toBe(false);
    });

    it('resets for a new request in a reused popup (a request slipped in at the moment of a click)', () => {
      const first = evmRequest();
      send(first);
      arm();
      expect(primary()?.disabled).toBe(false);
      const second = evmRequest({ position: 2, queued: 2 });
      send(second);
      expect(primary()?.disabled).toBe(true);
      click(primary());
      // The click meant for the first request approves nothing (the first is rejected as replaced).
      expect(results()).toEqual([expect.objectContaining({ id: first.id, approved: false })]);
      arm();
      click(primary());
      expect(results()[1]).toMatchObject({ id: second.id, approved: true });
    });

    it('a double-click carried across the popup opening approves nothing', () => {
      send(evmRequest());
      // The second click of a double-click on the launcher lands in the new popup within a few hundred ms.
      vi.advanceTimersByTime(200);
      click(primary());
      click(primary());
      expect(results()).toEqual([]);
      expect(primary()?.disabled).toBe(true);
    });
  });

  it('Reject answers approved: false', () => {
    const r = evmRequest();
    send(r);
    click(secondary());
    expect(results()[0]).toMatchObject({ t: 'hana:approve-result', id: r.id, approved: false });
    expect(results()[0]?.digest).toEqual(approvalDigest(digestInput(r)));
  });

  // D1155: `pagehide` fires for a reload as for a close; a Reject here ended a request the person only reloaded (in
  // WebKit, which delivers it). The vault rejects a closed window's request itself (its `closed` poll).
  it('the page going away with a request on screen answers nothing (a reload must not reject it)', () => {
    send(evmRequest());
    expect(primary()).toBeTruthy();
    win.dispatch('pagehide');
    expect(results()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    // What stays drawn (a page kept in the back/forward cache) can't be approved: Approve stays off.
    arm();
    click(primary());
    expect(primary()?.disabled).toBe(true);
    expect(results()).toEqual([]);
  });

  it('a guard armed before the page goes away approves nothing after it (the guard is cleared at pagehide)', () => {
    send(evmRequest());
    arm();
    expect(primary()?.disabled).toBe(false);
    // The press starts (its pointerdown reaches the page), then the page goes away before the click lands.
    win.dispatch('pointerdown', { pointerType: 'mouse' });
    win.dispatch('pagehide');
    bareClick(primary());
    expect(results()).toEqual([]);
    expect(primary()?.disabled).toBe(true);
  });

  // No test engine here (jsdom, nor Playwright's three browsers for a popup with an opener) produces a `pageshow` with
  // `persisted: true`, so the back/forward cache's return is checked with the fake window only.
  it('a page shown again from the back/forward cache reloads, once, so it says hello again', () => {
    send(evmRequest());
    win.dispatch('pagehide', { persisted: true });
    expect(win.location.reloads).toBe(0);
    win.dispatch('pageshow', { persisted: true });
    expect(win.location.reloads).toBe(1);
    win.dispatch('pageshow', { persisted: true });
    expect(win.location.reloads).toBe(1);
    expect(results()).toEqual([]);
  });

  it('a pageshow that is not from the back/forward cache, or before any pagehide, reloads nothing', () => {
    send(evmRequest());
    win.dispatch('pageshow', { persisted: true });
    expect(win.location.reloads).toBe(0);
    win.dispatch('pagehide');
    win.dispatch('pageshow', { persisted: false });
    expect(win.location.reloads).toBe(0);
  });

  it('the page going away with a consent screen on show answers nothing either', () => {
    send(consentRequest());
    win.dispatch('pagehide');
    expect(results()).toEqual([]);
  });

  it('waits up to 15 s for a follow-up request, shows it without another launcher click, then says bye and closes', () => {
    send(evmRequest());
    arm();
    click(primary());
    expect(page.state).toBe('waiting');
    expect(pageText()).toContain('Go back to Partner App.');
    vi.advanceTimersByTime(KEEP_OPEN_MS - 1000);
    const next = stellarRequest({ position: 1, queued: 1 });
    send(next);
    expect(page.state).toBe('request');
    vi.advanceTimersByTime(KEEP_OPEN_MS * 2);
    expect(win.closed).toBe(false);
    arm();
    click(primary());
    expect(results()[1]).toMatchObject({ id: next.id, approved: true });
    vi.advanceTimersByTime(KEEP_OPEN_MS - 1);
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(results().at(-1)).toEqual({ v: 1, t: 'hana:approve-bye' });
    expect(win.closed).toBe(true);
    expect(page.state).toBe('closed');
  });

  it('closes after 15 s if no request ever arrives', () => {
    vi.advanceTimersByTime(KEEP_OPEN_MS);
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-bye' }]);
    expect(win.closed).toBe(true);
  });

  it('refuses to approve a request it cannot decode: no Approve button, Reject only', () => {
    send(evmRequest({ bytes: new Uint8Array([0x02, 0xc0]) }));
    expect(primary()).toBeNull();
    expect(pageText()).toContain('can’t read this request');
    click(secondary());
    expect(results()[0]).toMatchObject({ approved: false });
  });

  it('reads a Sui plain send only in a build with the Sui switch on; without it, no Approve', () => {
    const me = `0x${'05'.repeat(32)}`;
    const sui = () => evmRequest({ kind: 'sui_tx', chain: 'sui', address: me, bytes: suiSend(me, { mist: 500_000_000n }), context: { suiNetwork: 'testnet' } });
    send(sui());
    expect(primary()).toBeNull();
    expect(pageText()).toContain('can’t read this request');
    expect(pageText()).toContain('Sui is off in this Journear Passport build');
    page.stop();
    resetDom();
    // The Solana switch alone doesn't read Sui.
    start({ ...ENV, solana: { network: 'devnet', rpc: 'https://api.devnet.solana.com' } });
    send(sui());
    expect(primary()).toBeNull();
    page.stop();
    resetDom();
    start({ ...ENV, sui: { network: 'testnet', graphql: 'https://graphql.testnet.sui.io/graphql' } });
    send(sui());
    expect(pageText()).not.toContain('can’t read this request');
    expect(pageText()).toContain('0.5 SUI');
    expect(primary()).not.toBeNull();
  });

  it('reads a Solana plain send only in a build with the Solana switch on; without it, no Approve', () => {
    const me = new Uint8Array(32).fill(5);
    const u64 = new Uint8Array(8);
    new DataView(u64.buffer).setBigUint64(0, 500_000_000n, true);
    const bytes = Uint8Array.from([1, 0, 1, 3, ...me, ...new Uint8Array(32).fill(6), ...new Uint8Array(32), ...new Uint8Array(32).fill(7), 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...u64]);
    const solana = () => evmRequest({ kind: 'solana_tx', chain: 'solana', address: base58.encode(me), bytes, context: { solanaNetwork: 'devnet' } });
    send(solana());
    expect(primary()).toBeNull();
    expect(pageText()).toContain('can’t read this request');
    expect(pageText()).toContain('Solana is off in this Journear Passport build');
    page.stop();
    resetDom();
    start({ ...ENV, solana: { network: 'devnet', rpc: 'https://api.devnet.solana.com' } });
    send(solana());
    expect(pageText()).not.toContain('can’t read this request');
    expect(pageText()).toContain('0.5 SOL');
    expect(primary()).not.toBeNull();
  });

  it('reads a Sui message only in a build with the Sui switch on, and never one the message rule refuses (D1112)', () => {
    const me = `0x${'05'.repeat(32)}`;
    const message = (bytes: Uint8Array) => evmRequest({ kind: 'sui_message', chain: 'sui', address: me, bytes, context: {} });
    const SUI_ON = { ...ENV, sui: { network: 'testnet' as const, graphql: 'https://graphql.testnet.sui.io/graphql' } };
    send(message(new TextEncoder().encode('Hello from Partner')));
    expect(primary()).toBeNull();
    expect(pageText()).toContain('Sui is off in this Journear Passport build');
    page.stop();
    resetDom();
    start(SUI_ON);
    send(message(new TextEncoder().encode('Hello from Partner')));
    expect(pageText()).not.toContain('can’t read this request');
    expect(pageText()).toContain('Hello from Partner');
    expect(primary()).not.toBeNull();
    // The window's own check: unreadable bytes, a blank-looking character, an inexact sign-in and a sign-in for another
    // address (D1120) get no Approve.
    for (const bytes of [
      Uint8Array.of(0xc3, 0x28),
      new TextEncoder().encode('Pay\u2800evil'),
      new TextEncoder().encode(`Hi\napp.example wants you to sign in with your Sui account:\n${me}`),
      new TextEncoder().encode(`app.example wants you to sign in with your Sui account:\n0x${'06'.repeat(32)}`),
      new TextEncoder().encode(`app.example wants you to sign in with your Sui account:\n${me} `),
    ]) {
      page.stop();
      resetDom();
      start(SUI_ON);
      send(message(bytes));
      expect(primary()).toBeNull();
      expect(pageText()).toContain('can’t read this request');
    }
  });

  it('reads a Solana message only in a build with the Solana switch on, and never one the message rule refuses', () => {
    const me = new Uint8Array(32).fill(5);
    const message = (bytes: Uint8Array) => evmRequest({ kind: 'solana_message', chain: 'solana', address: base58.encode(me), bytes, context: {} });
    send(message(new TextEncoder().encode('Hello from Partner')));
    expect(primary()).toBeNull();
    expect(pageText()).toContain('Solana is off in this Journear Passport build');
    page.stop();
    resetDom();
    start({ ...ENV, solana: { network: 'devnet', rpc: 'https://api.devnet.solana.com' } });
    send(message(new TextEncoder().encode('Hello from Partner')));
    expect(pageText()).not.toContain('can’t read this request');
    expect(pageText()).toContain('Hello from Partner');
    expect(primary()).not.toBeNull();
    page.stop();
    resetDom();
    start({ ...ENV, solana: { network: 'devnet', rpc: 'https://api.devnet.solana.com' } });
    // The window's own check: text holding the user's raw key is refused here too, with no Approve.
    send(message(Uint8Array.from([...new TextEncoder().encode('key '), ...me])));
    expect(primary()).toBeNull();
    expect(pageText()).toContain('can’t read this request');
  });

  it('refuses an EVM transaction whose bytes name another chain than its context', () => {
    send(evmRequest({ context: { chainId: 1 } }));
    expect(primary()).toBeNull();
  });

  it('shows a raw request as raw, with the warning, even when its bytes are a valid transaction', () => {
    const bytes = txBytes([paymentOp()]);
    const r = stellarRequest({ kind: 'raw', context: {}, bytes });
    send(r);
    const text = pageText();
    // D810: the red risk line is the summary's, in plain words.
    expect(text).toContain('Signing this could hand over your whole account and everything in it. Reject it unless you know exactly why you’re signing.');
    expect(text).toContain(`0x${Buffer.from(bytes).toString('hex')}`);
    expect(text).not.toContain('payment');
    arm();
    click(primary());
    expect(results()[0]).toMatchObject({ id: r.id, approved: true });
    expect(results()[0]?.digest).toEqual(approvalDigest(digestInput(r)));
  });

  it('shows message text, and hex for text with invisible characters', () => {
    send(evmRequest({ kind: 'personal_sign', context: {}, bytes: utf8('Sign in to Partner') }));
    expect(pageText()).toContain('Sign in to Partner');
    send(evmRequest({ kind: 'personal_sign', context: {}, bytes: utf8('pay‮evil') }));
    expect(pageText()).toContain('Journear can’t read this message, so it’s shown below in its raw form.');
    expect(pageText()).not.toContain('pay‮evil');
  });

  it('says a message or raw signature counts on every network (a message Journear reads: in the fold, D1007 piece 1); transactions and typed data name theirs', () => {
    const shown = (r: Req, note = RAW_NO_NETWORK_NOTE) => {
      send(r);
      return pageText().includes(note);
    };
    expect(shown(evmRequest({ kind: 'personal_sign', context: {}, bytes: utf8('Sign in to Partner') }))).toBe(true);
    expect(shown(stellarRequest({ kind: 'stellar_message', context: {}, bytes: utf8('Sign in to Partner') }))).toBe(true);
    expect(shown(stellarRequest({ kind: 'raw', context: {}, bytes: txBytes([paymentOp()]) }), RAW_NO_NETWORK_NOTE)).toBe(true);
    expect(shown(evmRequest({ kind: 'raw', context: {}, bytes: new Uint8Array(32).fill(7) }), RAW_NO_NETWORK_NOTE)).toBe(true);
    expect(shown(evmRequest())).toBe(false);
    expect(shown(stellarRequest())).toBe(false);
    const typed = JSON.stringify({
      types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }], Order: [{ name: 'amount', type: 'uint256' }] },
      primaryType: 'Order',
      domain: { chainId: 11155111 },
      message: { amount: '5' },
    });
    expect(shown(evmRequest({ kind: 'eip712', context: {}, bytes: utf8(typed) }))).toBe(false);
    expect(pageText()).toContain('Chain ID 11155111');
  });

  describe('D886: a message comes right after the headline; one note about networks, true for a test app and a live app', () => {
    const message = (over: Record<string, unknown> = {}) => evmRequest({ kind: 'personal_sign', context: {}, bytes: utf8('Sign in to Partner'), ...over });
    const stellarMessage = (over: Record<string, unknown> = {}) => stellarRequest({ kind: 'stellar_message', context: {}, bytes: utf8('Sign in to Partner'), ...over });
    const typed = (chainId: number | null, over: Record<string, unknown> = {}) =>
      evmRequest({
        kind: 'eip712',
        context: {},
        bytes: utf8(
          JSON.stringify({
            types: { EIP712Domain: chainId === null ? [{ name: 'name', type: 'string' }] : [{ name: 'chainId', type: 'uint256' }], Hello: [{ name: 'text', type: 'string' }] },
            primaryType: 'Hello',
            domain: chainId === null ? { name: 'Partner' } : { chainId },
            message: { text: 'hi' },
          }),
        ),
        ...over,
      });
    const blue = () => [...document.querySelectorAll('.request .jp-alert-info')].map((n) => n.textContent);
    /** The request's own words above the fold (plain-words.ts). */
    const aboveFold = () => plainAboveFold(document.querySelector('.request') as Element);
    /** The main view's blocks, in order: the headline, the message's label and box, and every box. */
    const order = () =>
      [...document.querySelectorAll('.request > h2.summary-headline, .request > p.message-label, .request > pre.message, .request > .jp-alert, .request > .risk-box')].map((n) =>
        n.matches('h2') ? 'headline' : n.matches('p.message-label') ? 'label' : n.matches('pre') ? 'message' : n.classList.contains('test-app') ? 'test-app' : n.matches('.risk-box') ? 'warning' : 'note',
      );

    it('a live app: headline, the message, then the note', () => {
      for (const r of [message(), stellarMessage()]) {
        send(r);
        expect(order()).toEqual(['headline', 'label', 'message', 'note']);
        expect(document.querySelector('.request > p.message-label')?.textContent).toBe(MESSAGE_LABEL);
        // D1007 piece 1 (decision 7): what signing means, in view; the network fact word for word in the fold.
        expect(blue()).toEqual([AGREE_LIVE]);
        expect(aboveFold()).not.toContain('every network');
        expect(document.querySelector('details.request-details p.no-network-detail')?.textContent).toBe(RAW_NO_NETWORK_NOTE);
      }
      // The Tech Lead's words (PR 300, 2026-12-10); the last sentence from the security review: not tied to this app.
      expect(AGREE_LIVE).toBe('Read all of this. Sign only if you agree. It counts everywhere, not only in Partner App.');
      expect(document.querySelector('.request .message-agree strong.app-name')?.textContent).toBe('Partner App');
      expect(RAW_NO_NETWORK_NOTE).toBe('Your signature counts on every network, real-money ones included.');
    });

    it('a live app’s note names the app as the window does: "this app" when no name is shown, a long name whole', () => {
      // A name shaped like a wallet address isn't shown (D967, D970).
      send(message({ appName: `0x${'9f1e'.repeat(10)}` }));
      expect(blue()).toEqual(['Read all of this. Sign only if you agree. It counts everywhere, not only in this app.']);
      const long = 'A Very Long Partner Application Name That Goes On And On';
      send(message({ appName: long }));
      expect(blue()).toEqual([`Read all of this. Sign only if you agree. It counts everywhere, not only in ${long}.`]);
      // The name is text in the window's own element for it (bold, its direction isolated by the page's CSS).
      expect(document.querySelector('.request .message-agree strong.app-name')?.textContent).toBe(long);
    });

    it('a test app: one note after the message, with the test app’s caution in view; the network fact in the fold (never "works only with test money")', () => {
      for (const r of [message({ testApp: true }), stellarMessage({ testApp: true })]) {
        send(r);
        expect(order()).toEqual(['headline', 'label', 'message', 'test-app']);
        expect(blue()).toEqual([MESSAGE_AGREE_TEST_APP_NOTE]);
        expect(aboveFold()).not.toContain('every network');
        expect(document.querySelector('details.request-details p.no-network-detail')?.textContent).toBe(RAW_NO_NETWORK_NOTE);
        expect(pageText()).not.toContain(TEST_APP_NOTE);
      }
      // The Tech Lead's words (PR 300, 2026-12-10): the caution in view, in the same box.
      expect(MESSAGE_AGREE_TEST_APP_NOTE).toBe('Read all of this. Sign only if you agree. This is a test app, but your signature counts with real money too. Don’t keep real money here.');
      expect(MESSAGE_AGREE_DEMO_NOTE).toBe('Read all of this. Sign only if you agree. This is a test app, but your signature counts with real money too. Keep only small amounts here.');
    });

    it('raw signing: the red line first (D809), then the note; a test app’s in one note', () => {
      send(evmRequest({ kind: 'raw', context: {}, bytes: new Uint8Array(32).fill(7) }));
      expect(order()).toEqual(['headline', 'warning', 'note']);
      expect(blue()).toEqual([RAW_NO_NETWORK_NOTE]);
      send(evmRequest({ kind: 'raw', context: {}, bytes: new Uint8Array(32).fill(7), testApp: true }));
      expect(order()).toEqual(['headline', 'warning', 'test-app']);
      expect(blue()).toEqual([RAW_NO_NETWORK_TEST_APP_NOTE]);
    });

    it('typed data: its content stays in the details; with no network, the amber line and a test app’s note that agrees with it', () => {
      send(typed(null, { testApp: true }));
      expect(document.querySelector('.warning-box')?.textContent).toContain(TYPED_DATA_NO_CHAIN);
      expect(TYPED_DATA_NO_CHAIN).toBe('This signature names no network, so it may work on any of them, real-money ones included.');
      expect(blue()).toEqual([TEST_APP_NOT_ONLY_TEST_NOTE]);
      send(typed(null));
      expect(blue()).toEqual([]);
      // With its network named, the plain note: the signature is bound to that network. Since the test-app badge
      // (2026-12-08) it is in the fold, word for word, and the badge is in view.
      send(typed(11155111, { testApp: true }));
      expect(blue()).toEqual([]);
      expect(document.querySelector('details p.test-app-details')?.textContent).toBe(TEST_APP_NOTE);
    });

    it('a message Journear can’t read: one amber box above it, then the label, the raw form and the amber note about networks (D886 note of 2026-11-23)', () => {
      const nep413 = (over: Record<string, unknown> = {}) =>
        evmRequest({ kind: 'near_message', chain: 'near', address: 'a'.repeat(64), context: {}, bytes: encodeNep413Message({ message: 'pay\u202eevil', nonce: new Uint8Array(32), recipient: 'localhost', callbackUrl: null }), ...over });
      const unreadable = {
        'personal_sign bytes': (o: Record<string, unknown>) => message({ bytes: new Uint8Array(48).fill(0xff), ...o }),
        'personal_sign hidden character': (o: Record<string, unknown>) => message({ bytes: utf8('pay\u202eevil'), ...o }),
        'stellar message': (o: Record<string, unknown>) => stellarMessage({ bytes: utf8('pay\u202eevil'), ...o }),
        'near message': nep413,
      };
      for (const [kind, make] of Object.entries(unreadable)) {
        for (const testApp of [false, true]) {
          send(make(testApp ? { testApp: true } : {}));
          const at = `${kind}, ${testApp ? 'test' : 'live'} app`;
          // The Tech Lead's decision (2026-11-23): the amber box's lead says it once, naming the app as the window does.
          const box = document.querySelector('.request > .risk-box.warning-box');
          const lead = box?.querySelector('p.risk-lead');
          expect(lead?.textContent, at).toBe('Journear can’t read this message, so it’s shown below in its raw form. Approve only if you expected this from Partner App.');
          expect(lead?.querySelector('strong.app-name')?.textContent, at).toBe('Partner App');
          expect(pageText().split('raw form').length - 1, at).toBe(1);
          expect(pageText(), at).not.toContain('isn’t readable text');
          // Then the label right above the raw form, then the note about networks; the box comes before all of them
          // (D809, D813: a warning before what it warns about).
          const order = [...document.querySelectorAll('.request > .risk-box, .request > p.message-label, .request > code.mono, .request > .jp-alert:not(.risk-box)')].map((n) =>
            n.matches('.risk-box') ? 'box' : n.matches('p.message-label') ? 'label' : n.matches('code') ? 'raw' : n.classList.contains('no-network') ? 'note' : n.textContent,
          );
          expect(order, at).toEqual(['box', 'label', 'raw', 'note']);
          expect(document.querySelector('.request > p.message-label')?.nextElementSibling?.matches('code.mono'), at).toBe(true);
          // Two amber boxes in all: the one above the message and the note about networks, kept word for word.
          expect(document.querySelectorAll('.request .jp-alert-warning').length, at).toBe(2);
          const note = document.querySelector('.request > .no-network');
          expect(note?.textContent, at).toBe(testApp ? UNREADABLE_NO_NETWORK_TEST_APP_NOTE : UNREADABLE_NO_NETWORK_NOTE);
          expect(note?.classList.contains('jp-alert-warning'), at).toBe(true);
          expect(pageText(), at).not.toContain('agree with what the message says');
          if (testApp) expect(pageText(), at).not.toContain(TEST_APP_NOTE);
        }
      }
      expect(UNREADABLE_NO_NETWORK_NOTE).toBe('Your signature counts on every network, real-money ones included. Sign only if you know why you’re signing it.');
      expect(UNREADABLE_NO_NETWORK_TEST_APP_NOTE).toBe('Test app, but your signature counts on every network, real-money ones included. Sign only if you know why you’re signing it, and don’t keep real money in this account.');
    });

    it('a readable message has no amber box and no raw form (unchanged)', () => {
      for (const testApp of [false, true]) {
        send(message(testApp ? { testApp: true } : {}));
        expect(document.querySelector('.request .jp-alert-warning')).toBeNull();
        expect(pageText()).not.toContain('raw form');
        expect([...document.querySelectorAll('.request > p.message-label, .request > pre.message')].map((n) => n.tagName)).toEqual(['P', 'PRE']);
      }
    });

    it('the real-money demo on: the live app’s note about networks, unchanged; the demo’s note in the fold (test-app badge, 2026-12-08)', () => {
      send(message({ testApp: true, mainnetDemo: true }));
      expect(blue()).toEqual([MESSAGE_AGREE_DEMO_NOTE]);
      expect(document.querySelector('details.request-details p.no-network-detail')?.textContent).toBe(RAW_NO_NETWORK_NOTE);
      expect(document.querySelector('details p.test-app-details')?.textContent).toBe(TEST_APP_DEMO_DETAILS);
    });
  });

  it('says a test app signs only for test networks (D39), on requests and the consent screen; nothing for a live app', () => {
    send(evmRequest({ testApp: true }));
    expect(pageText()).toContain(TEST_APP_NOTE);
    expect(TEST_APP_NOTE).toMatch(/test money only/u);
    send(evmRequest());
    expect(pageText()).not.toContain(TEST_APP_NOTE);
    send(consentRequest({ testApp: true }));
    expect(pageText()).toContain(TEST_APP_NOTE);
    send(consentRequest());
    expect(pageText()).not.toContain(TEST_APP_NOTE);
    // The flag is `true` or absent: anything else is not a valid request (the popup drops it).
    send(evmRequest({ testApp: false }));
    expect(pageText()).not.toContain(TEST_APP_NOTE);
  });

  it('a test app with the mainnet demo on gets words that are true for it, on requests and the consent screen (D428)', () => {
    const note = () => document.querySelector('p.note.test-app')?.textContent;
    const folded = () => document.querySelector('details p.test-app-details')?.textContent;
    expect(TEST_APP_DEMO_NOTE).toBe(
      'This app is a test version with Journear’s real-money demo on. Besides test money, Journear Passport approves real-money requests on Base, Arbitrum and Stellar here, up to $9.99 each. Those always ask you first and are never approved automatically. Other real networks are refused. The keys are test keys that can be reset or lost, so keep only small amounts in this account.',
    );
    // The consent window: the demo's note in view, as before (the test-app badge changes request windows only).
    send(consentRequest({ testApp: true, mainnetDemo: true }));
    expect(note()).toBe(TEST_APP_DEMO_NOTE);
    // A test-network request (test-app badge, 2026-12-08): the badge's demo name, and the demo's facts in the
    // fold; never "test money only", never "mainnets are refused".
    send(evmRequest({ testApp: true, mainnetDemo: true }));
    expect(note()).toBeUndefined();
    expect(document.querySelector('header .test-app-badge .sr-only')?.textContent).toBe(TEST_APP_BADGE.name.demo);
    expect(folded()).toBe(TEST_APP_DEMO_DETAILS);
    expect(pageText()).not.toContain('test money only');
    expect(pageText()).not.toContain('Requests for Stellar, NEAR or EVM mainnets are refused');
    // The demo off: the note as it was, in view on the consent window, in the fold on a request.
    send(consentRequest({ testApp: true }));
    expect(note()).toBe(TEST_APP_NOTE);
    send(evmRequest({ testApp: true }));
    expect(note()).toBeUndefined();
    expect(folded()).toBe(TEST_APP_NOTE);
    // The flag without `testApp` is not a valid message: nothing new is shown.
    const before = pageText();
    send(consentRequest({ mainnetDemo: true }));
    expect(pageText()).toBe(before);
  });

  it('outside a dev testnet build the demo flag changes nothing: the plain test-app note', () => {
    page.stop();
    resetDom();
    start({ ...ENV, devEnv: false });
    send(consentRequest({ testApp: true, mainnetDemo: true }));
    expect(document.querySelector('p.note.test-app')?.textContent).toBe(TEST_APP_NOTE);
    // A request: the plain badge and the plain note in the fold, never the demo's.
    send(evmRequest({ testApp: true, mainnetDemo: true }));
    expect(document.querySelector('header .test-app-badge .sr-only')?.textContent).toBe(TEST_APP_BADGE.name.testMoney);
    expect(document.querySelector('details p.test-app-details')?.textContent).toBe(TEST_APP_NOTE);
  });

  describe('the test-app badge (2026-12-08, the Tech Lead’s ok of that day)', () => {
    const badge = () => document.querySelector('section.panel.approve > header.app.app-head .test-app-badge');
    const badgeName = () => badge()?.querySelector('.sr-only')?.textContent;
    const foldLine = () => document.querySelector('p.test-app-details');
    /** The window outside the header and the fold: what the user sees without opening anything. */
    const inView = () => {
      const panel = document.querySelector('section.panel.approve')!;
      return [...panel.querySelectorAll('*')].filter((e) => !e.closest('details') && !e.closest('header'));
    };
    const viewText = () => inView().filter((e) => e.children.length === 0).map((e) => e.textContent).join(' ');
    const ALERT = '.jp-alert, .risk-box, [role="alert"]';
    /** Every box in view (the outermost only), as its colour and words. */
    const boxes = () =>
      inView()
        .filter((e) => e.matches(ALERT) && !e.parentElement?.closest(ALERT))
        .map((e) => {
          const tone = e.matches('.jp-alert-danger, .danger-box') ? 'red' : e.matches('.jp-alert-warning, .warning-box') ? 'amber' : e.matches('.jp-alert-info') ? 'blue' : 'other';
          return `${tone}: ${e.textContent}`;
        });
    const redAmber = () => boxes().filter((b) => b.startsWith('red') || b.startsWith('amber'));
    const blueBoxes = () => boxes().filter((b) => b.startsWith('blue'));

    const message = (over: Record<string, unknown> = {}) => evmRequest({ kind: 'personal_sign', context: {}, bytes: utf8('Sign in to Partner'), ...over });
    const typedData = (chainId: number | null, over: Record<string, unknown> = {}) =>
      evmRequest({
        kind: 'eip712',
        context: {},
        bytes: utf8(
          JSON.stringify({
            types: { EIP712Domain: chainId === null ? [{ name: 'name', type: 'string' }] : [{ name: 'chainId', type: 'uint256' }], Hello: [{ name: 'text', type: 'string' }] },
            primaryType: 'Hello',
            domain: chainId === null ? { name: 'Partner' } : { chainId },
            message: { text: 'hi' },
          }),
        ),
        ...over,
      });
    const approveAll = `0x095ea7b3${'0'.repeat(24)}${'33'.repeat(20)}${'f'.repeat(64)}`;
    /** A NEAR implicit account and its key (the vault's own shape for a NEAR request). */
    const NEAR_ME = 'a1'.repeat(32);
    const nearKey = { type: 'ed25519' as const, bytes: nearImplicitPublicKey(NEAR_ME) };
    const nearTx = (o: Record<string, unknown>) =>
      evmRequest({ kind: 'near_tx', chain: 'near', address: NEAR_ME, context: { nearNetwork: 'testnet' }, bytes: encodeNearTransaction({ signerId: NEAR_ME, publicKey: nearKey, nonce: 1n, receiverId: 'bob.testnet', blockHash: new Uint8Array(32).fill(1), actions: [{ type: 'transfer', deposit: 10n ** 24n }] }), ...o });
    /** A relayed NEAR call as the stamps demo sends it (D729: it could also run on the real network if the account exists there). */
    const nearDelegate = (o: Record<string, unknown>) =>
      evmRequest({
        kind: 'near_delegate',
        chain: 'near',
        address: NEAR_ME,
        context: { nearNetwork: 'testnet' },
        bytes: encodeNearDelegateAction({ senderId: NEAR_ME, receiverId: 'guestbook.testnet', actions: [{ type: 'functionCall', methodName: 'add_message', args: utf8('{"text":"hi"}'), gas: 30_000_000_000_000n, deposit: 0n }], nonce: 7n, maxBlockHeight: 277_000_600n, publicKey: nearKey }),
        ...o,
      });
    const stellarAuth = (o: Record<string, unknown>) => stellarRequest({ kind: 'stellar_auth_entry', context: { networkPassphrase: PASSPHRASE }, bytes: authPreimageBytes(invocation(POOL, 'deposit', [])), ...o });
    /** A token permission in typed data that names no network: a red box and an amber one with two items. */
    const permitNoNetwork = (o: Record<string, unknown>) =>
      evmRequest({
        kind: 'eip712',
        context: {},
        bytes: utf8(
          JSON.stringify({
            types: {
              EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'verifyingContract', type: 'address' }],
              Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }],
            },
            primaryType: 'Permit',
            domain: { name: 'USD Coin', verifyingContract: `0x${'44'.repeat(20)}` },
            message: { owner: EVM, spender: `0x${'33'.repeat(20)}`, value: '1000000', nonce: '0', deadline: '9999999999' },
          }),
        ),
        ...o,
      });
    /**
     * One of each kind of window the rule tells apart. The third column is origin/next @ 56e9aed2's
     * `testAppNoteKind` for it, frozen (the rule before the badge); the fourth, the kind the badge's rule reads
     * (`testAppRequestKind`).
     */
    const FIXTURES: readonly [string, (o: Record<string, unknown>) => Req, 'plain' | 'not_only_test' | 'here', TestAppRequestKind][] = [
      ['an EVM send', (o) => evmRequest(o), 'plain', 'plain'],
      ['an unlimited token permission (red)', (o) => evmRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest({ ...TX, value: '0x0', data: approveAll })), ...o }), 'plain', 'plain'],
      ['a call Journear can’t read (red)', (o) => evmRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest({ ...TX, value: '0x0', data: '0xdeadbeef00' })), ...o }), 'plain', 'plain'],
      ['a Stellar payment', (o) => stellarRequest(o), 'plain', 'plain'],
      ['a Stellar authorization entry', stellarAuth, 'plain', 'plain'],
      ['a NEAR transaction', nearTx, 'plain', 'plain'],
      ['a relayed NEAR call (amber)', nearDelegate, 'plain', 'near_delegate'],
      ['typed data naming its network', (o) => typedData(11155111, o), 'plain', 'plain'],
      ['typed data naming no network (red and amber)', (o) => typedData(null, o), 'not_only_test', 'not_only_test'],
      ['a token permission in typed data naming no network (red, two amber items)', permitNoNetwork, 'not_only_test', 'not_only_test'],
      ['a message', (o) => message(o), 'here', 'here'],
      ['a Stellar message', (o) => stellarRequest({ kind: 'stellar_message', context: {}, bytes: utf8('Sign in to Partner'), ...o }), 'here', 'here'],
      ['a message Journear can’t read (amber)', (o) => message({ bytes: new Uint8Array(48).fill(0xff), ...o }), 'here', 'here'],
      [
        'a NEAR message (amber)',
        (o) => evmRequest({ kind: 'near_message', chain: 'near', address: 'a'.repeat(64), context: {}, bytes: encodeNep413Message({ message: 'Sign in', nonce: new Uint8Array(32), recipient: 'localhost', callbackUrl: null }), ...o }),
        'here',
        'here',
      ],
      ['raw signing (red)', (o) => evmRequest({ kind: 'raw', context: {}, bytes: new Uint8Array(32).fill(7), ...o }), 'here', 'here'],
      ['a request the window can’t read', (o) => evmRequest({ bytes: new Uint8Array([0x02, 0xc0]), ...o }), 'plain', 'unreadable'],
    ];

    /**
     * The window before the badge, frozen: origin/next @ 56e9aed2's `testAppNote` (approve-page.ts), with its three
     * notes as they read then, word for word. What a test app's request window had in view besides the renderer's
     * boxes (the renderer, and what it is told, are unchanged).
     */
    const OLD_NOTES = Object.freeze({
      plain: 'Test app: test money only. Don’t keep real money in this account.',
      notOnlyTest: 'Test app, but this signature isn’t limited to test money. Don’t keep real money in this account.',
      demo: 'This app is a test version with Journear’s real-money demo on. Besides test money, Journear Passport approves real-money requests on Base, Arbitrum and Stellar here, up to $9.99 each. Those always ask you first and are never approved automatically. Other real networks are refused. The keys are test keys that can be reset or lost, so keep only small amounts in this account.',
    });
    const oldNoteInView = (demoOn: boolean, oldKind: 'plain' | 'not_only_test' | 'here'): string | null => {
      if (demoOn) return OLD_NOTES.demo;
      if (oldKind === 'here') return null;
      return oldKind === 'not_only_test' ? OLD_NOTES.notOnlyTest : OLD_NOTES.plain;
    };
    /**
     * Where the badge may take an old note out of the view, one case at a time (each reviewed: the security view in
     * docs/decisions.md D974): the note about the app, on a request limited to test money, to the fold word for word;
     * the demo's note, on any request but a relayed NEAR call, to the fold as `TEST_APP_DEMO_DETAILS`. Every other old
     * note stays in view word for word.
     */
    const movedTo = (note: string, kind: TestAppRequestKind): string | null => {
      if (note === OLD_NOTES.plain && (kind === 'plain' || kind === 'unreadable')) return TEST_APP_NOTE;
      if (note === OLD_NOTES.demo && kind !== 'near_delegate') return TEST_APP_DEMO_DETAILS;
      return null;
    };
    /** A live app's network notes in a test app's words (D886): what a test app's window has said since then. */
    const TEST_WORDS = new Map([
      // D1007 piece 1: a message's note says what signing means; a test app's keeps its caution in the same box.
      [AGREE_LIVE, MESSAGE_AGREE_TEST_APP_NOTE],
      [RAW_NO_NETWORK_NOTE, RAW_NO_NETWORK_TEST_APP_NOTE],
      [UNREADABLE_NO_NETWORK_NOTE, UNREADABLE_NO_NETWORK_TEST_APP_NOTE],
    ]);
    /** A whole box's words only, never a part (one note's words begin another's). */
    const asTestApp = (b: string) => {
      const at = b.indexOf(': ');
      const text = b.slice(at + 2);
      return `${b.slice(0, at)}: ${TEST_WORDS.get(text) ?? text}`;
    };
    /**
     * With the demo on a test app's window has the live app's notes, but a message's (D1007 piece 1): the live note no
     * longer says "real-money ones included" in view, so the demo's says the signature isn't limited to test money.
     */
    const asDemoApp = (b: string) => (b === `blue: ${AGREE_LIVE}` ? `blue: ${MESSAGE_AGREE_DEMO_NOTE}` : b);
    /**
     * A live app's relayed NEAR call has an amber line that it names no network; a test app's never had it (D726,
     * D729: the vault checks its key, nonce and expiry on the test network), the old note was its caution in view.
     */
    const LIVE_ONLY = NEAR_DELEGATE_NOTES.network('testnet');
    const withoutLiveOnly = (boxes: readonly string[]) => boxes.map((b) => b.replace(LIVE_ONLY, '')).filter((b) => b !== 'amber: ');

    it('the rule: the badge for every test app; a note in view about this request; the note about the app in the fold', () => {
      const N = TEST_APP_BADGE.name;
      expect(testAppMarks({ testApp: false, demoOn: true, demoRequest: true, kind: 'plain' })).toEqual({ badge: null, inView: null, inDetails: null });
      // The demo off.
      const off = (kind: TestAppRequestKind) => testAppMarks({ testApp: true, demoOn: false, demoRequest: false, kind });
      expect(off('plain')).toEqual({ badge: N.testMoney, inView: null, inDetails: TEST_APP_NOTE });
      expect(off('not_only_test')).toEqual({ badge: N.notOnlyTest, inView: TEST_APP_NOT_ONLY_TEST_NOTE, inDetails: null });
      expect(off('here')).toEqual({ badge: N.notOnlyTest, inView: null, inDetails: null });
      // After the security review of PR 232: a relayed NEAR call keeps the note in view, word for word (D729).
      expect(off('near_delegate')).toEqual({ badge: N.notOnlyTest, inView: TEST_APP_NOTE, inDetails: null });
      // A request the window can't read: nothing says it is limited to test money.
      expect(off('unreadable')).toEqual({ badge: N.notOnlyTest, inView: null, inDetails: TEST_APP_NOTE });
      // The demo on.
      const on = (kind: TestAppRequestKind) => testAppMarks({ testApp: true, demoOn: true, demoRequest: false, kind });
      for (const kind of ['plain', 'here', 'unreadable'] as const) expect(on(kind), kind).toEqual({ badge: N.demo, inView: null, inDetails: TEST_APP_DEMO_DETAILS });
      expect(on('not_only_test')).toEqual({ badge: N.demo, inView: TEST_APP_DEMO_NOT_ONLY_TEST_NOTE, inDetails: TEST_APP_DEMO_DETAILS });
      expect(on('near_delegate')).toEqual({ badge: N.demo, inView: TEST_APP_DEMO_NOTE, inDetails: null });
      // A request for a demo mainnet: the red banner says it; the badge names the demo only when it is on.
      for (const kind of ['plain', 'not_only_test', 'here', 'near_delegate', 'unreadable'] as const) {
        expect(testAppMarks({ testApp: true, demoOn: true, demoRequest: true, kind }), kind).toEqual({ badge: N.demo, inView: null, inDetails: null });
        expect(testAppMarks({ testApp: true, demoOn: false, demoRequest: true, kind }), kind).toEqual({ badge: N.notOnlyTest, inView: null, inDetails: null });
      }
      // "Test money only" is claimed only on a request limited to test money.
      expect(Object.values(N).filter((n) => n.includes('test money only'))).toEqual([N.testMoney]);
    });

    it('the kind the rule reads', () => {
      for (const [name, make, , kind] of FIXTURES) {
        send(make({}));
        const sent = make({});
        let decoded = null;
        try {
          decoded = decodeApprovalRequest({ kind: sent.kind as never, chain: sent.chain as never, address: sent.address as string, context: sent.context as never, bytes: sent.bytes as Uint8Array });
        } catch {
          decoded = null;
        }
        expect(testAppRequestKind(decoded), name).toBe(kind);
      }
    });

    it('the words', () => {
      expect(TEST_APP_BADGE).toEqual({
        // The Tech Lead's word, 2026-12-08: "Sandbox". Each name starts with it, names Journear Passport as the one
        // that put it there (after the security review of PR 232: an app's name can't say "Journear"), then says what
        // it means here.
        text: 'Sandbox',
        name: {
          testMoney: 'Sandbox, marked by Journear Passport: test app, test money only',
          notOnlyTest: 'Sandbox, marked by Journear Passport: test app, don’t keep real money in this account',
          demo: 'Sandbox, marked by Journear Passport: test app with Journear’s real-money demo',
        },
      });
      expect(TEST_APP_DEMO_DETAILS).toBe(
        'Test app with Journear’s real-money demo on: real-money requests on Base, Arbitrum and Stellar, up to $9.99 each, always ask you first. Other real networks are refused. Its keys are test keys, so keep only small amounts in this account.',
      );
      // After the security review of PR 232 (the Tech Lead's ok, 2026-12-08): true with the demo on (the account may hold small real amounts).
      expect(TEST_APP_DEMO_NOT_ONLY_TEST_NOTE).toBe('Test app, but this signature isn’t limited to test money. Keep only small amounts in this account.');
      // Unchanged, word for word.
      expect(TEST_APP_NOTE).toBe(OLD_NOTES.plain);
      expect(TEST_APP_NOT_ONLY_TEST_NOTE).toBe(OLD_NOTES.notOnlyTest);
      expect(TEST_APP_DEMO_NOTE).toBe(OLD_NOTES.demo);
    });

    it('the badge: right after the name, in words (never colour alone), outside the name’s paragraph, its meaning for screen readers; nothing for a live app', () => {
      send(evmRequest({ testApp: true }));
      const b = badge();
      // Its own element after the name's paragraph, on the name's line: screen readers hear the name, then the badge.
      const line = b?.parentElement;
      expect(line?.matches('div.app-line')).toBe(true);
      expect(b?.closest('p')).toBeNull();
      expect(line?.querySelector(':scope > p.app-name')?.textContent).toBe('From Partner App');
      expect(line?.querySelector(':scope > p.app-name strong')?.textContent).toBe('Partner App');
      expect(b?.querySelector('[aria-hidden="true"]')?.textContent).toBe('Sandbox');
      expect(badgeName()).toBe(TEST_APP_BADGE.name.testMoney);
      // Speech starts with the word shown, then names Journear Passport.
      for (const name of Object.values(TEST_APP_BADGE.name)) expect(name.startsWith(`${TEST_APP_BADGE.text}, marked by Journear Passport: `), name).toBe(true);
      expect(b?.className).toBe('jp-badge test-app-badge');
      // Shown at the header's right edge (the Tech Lead, 2026-12-08): the header says it has the badge (approval.css).
      expect(b?.closest('header')?.className).toBe('app app-head with-badge');
      send(evmRequest());
      expect(badge()).toBeNull();
      expect(document.querySelector('section.panel.approve > header')?.className).toBe('app app-head');
      // A live app's header is as before: the name's paragraph right in `.who`.
      expect(document.querySelector('header.app-head .who > p.app-name')?.textContent).toBe('From Partner App');
      expect(document.querySelector('header.app-head .app-line')).toBeNull();
      expect(pageText()).not.toContain('Sandbox');
      expect(pageText()).not.toContain('Test app');
    });

    it('on every request window of a test app: queued, out of policy, paused, unreadable, and the one that can’t be shown', () => {
      const atRightEdge = () => expect(badge()?.closest('header')?.classList.contains('with-badge')).toBe(true);
      for (const r of [evmRequest({ testApp: true, position: 2, queued: 3 }), evmRequest({ testApp: true, autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } }), evmRequest({ testApp: true, autoApprovePaused: true })]) {
        send(r);
        expect(badgeName()).toBe(TEST_APP_BADGE.name.testMoney);
        atRightEdge();
        expect(document.querySelector('p.note.test-app')).toBeNull();
        expect(foldLine()?.textContent).toBe(TEST_APP_NOTE);
      }
      // "2 of 3" stays its own pill, after the name's line, never inside it; under the badge (approval.css).
      send(evmRequest({ testApp: true, position: 2, queued: 3 }));
      expect(badge()?.closest('header')?.className).toBe('app app-head with-badge queued');
      expect(document.querySelector('header .queue-pill')?.contains(badge())).toBe(false);
      expect(badge()?.closest('.who')).not.toBeNull();
      // A request it can't read: the badge, never "test money only" (after the security review of PR 232), and the
      // note in the error's fold (no Approve: nothing to sign).
      send(evmRequest({ testApp: true, bytes: new Uint8Array([0x02, 0xc0]) }));
      expect(badgeName()).toBe(TEST_APP_BADGE.name.notOnlyTest);
      atRightEdge();
      expect(document.querySelector('p.note.test-app')).toBeNull();
      expect(foldLine()?.closest('details.unreadable-reason')).not.toBeNull();
      expect(foldLine()?.textContent).toBe(TEST_APP_NOTE);
      // The demo on: the demo's name, its facts in the fold.
      send(evmRequest({ testApp: true, mainnetDemo: true, bytes: new Uint8Array([0x02, 0xc0]) }));
      expect(badgeName()).toBe(TEST_APP_BADGE.name.demo);
      expect(foldLine()?.textContent).toBe(TEST_APP_DEMO_DETAILS);
    });

    it('a renderer that fails: the header keeps the badge, with words true for any request (the demo’s with the demo on)', () => {
      page.stop();
      resetDom();
      win = new FakeWindow('/approve');
      vault = remoteWindow();
      win.opener = asWindow(vault);
      page = startApprovePage({ win, env: ENV, isGesture: () => true, render: () => { throw new Error('boom'); } });
      win.dispatch('focus');
      send(evmRequest({ testApp: true }));
      expect(primary()).toBeNull();
      expect(badgeName()).toBe(TEST_APP_BADGE.name.notOnlyTest);
      expect(badge()?.closest('header')?.classList.contains('with-badge')).toBe(true);
      send(evmRequest({ testApp: true, mainnetDemo: true }));
      expect(primary()).toBeNull();
      expect(badgeName()).toBe(TEST_APP_BADGE.name.demo);
    });

    it('never moves Approve late: in the header from the first frame, and the header never changes after', () => {
      send(evmRequest({ testApp: true, position: 2, queued: 3 }));
      const header = document.querySelector('section.panel.approve > header')!;
      expect(header.querySelector('.test-app-badge')).not.toBeNull();
      const before = header.outerHTML;
      vi.advanceTimersByTime(5 * GUARD_DELAY_MS);
      arm();
      expect(header.isConnected).toBe(true);
      expect(header.outerHTML).toBe(before);
      // Its line is fixed: nothing in it loads, waits or moves.
      expect(header.querySelector('.test-app-badge img, .test-app-badge [role="status"]')).toBeNull();
    });

    it('a relayed NEAR call keeps the test-app note in view, word for word (D729; after the security review of PR 232)', () => {
      send(nearDelegate({ testApp: true }));
      expect(blueBoxes()).toEqual([`blue: ${TEST_APP_NOTE}`]);
      expect(badgeName()).toBe(TEST_APP_BADGE.name.notOnlyTest);
      expect(foldLine()).toBeNull();
      // The demo on: the demo's note, as before the badge.
      send(nearDelegate({ testApp: true, mainnetDemo: true }));
      expect(blueBoxes()).toEqual([`blue: ${TEST_APP_DEMO_NOTE}`]);
      expect(badgeName()).toBe(TEST_APP_BADGE.name.demo);
      expect(foldLine()).toBeNull();
      // A NEAR transaction is bound to the test network by its block hash: the plain rule.
      send(nearTx({ testApp: true }));
      expect(blueBoxes()).toEqual([]);
      expect(badgeName()).toBe(TEST_APP_BADGE.name.testMoney);
    });

    it('typed data naming no network, the demo on: a note in view that the signature isn’t limited to test money (after the security review of PR 232)', () => {
      for (const make of [(o: Record<string, unknown>) => typedData(null, o), permitNoNetwork]) {
        send(make({ testApp: true, mainnetDemo: true }));
        expect(blueBoxes()).toEqual([`blue: ${TEST_APP_DEMO_NOT_ONLY_TEST_NOTE}`]);
        expect(redAmber().some((b) => b.startsWith('amber') && (b.includes('Isn’t tied to one network') || b.includes(TYPED_DATA_NO_CHAIN)))).toBe(true);
        expect(foldLine()?.textContent).toBe(TEST_APP_DEMO_DETAILS);
      }
    });

    it('property: against the window before the badge (frozen), every box and note that was in view still is, but the notes the rule moves, each to its fold line', () => {
      for (const [name, make, oldKind, kind] of FIXTURES) {
        send(make({}));
        const live = { redAmber: redAmber(), blue: blueBoxes() };
        expect(badge(), name).toBeNull();
        for (const demo of [false, true]) {
          const at = `${name}, demo ${demo ? 'on' : 'off'}`;
          send(make(demo ? { testApp: true, mainnetDemo: true } : { testApp: true }));
          // The renderer's red and amber boxes, as it drew them for a test app before the badge: the live app's, in a
          // test app's words since D886, without the relayed NEAR call's amber line a test app never had.
          const renderer = withoutLiveOnly(demo ? live.redAmber : live.redAmber.map(asTestApp));
          if (kind === 'near_delegate') expect(live.redAmber.join(' '), at).toContain(LIVE_ONLY);
          expect(redAmber(), at).toEqual(renderer);
          // The old window's blue boxes: the renderer's, and the old test-app note.
          const old = oldNoteInView(demo, oldKind);
          const oldBlue = [...(demo ? live.blue.map(asDemoApp) : live.blue.map(asTestApp)), ...(old === null ? [] : [`blue: ${old}`])];
          const now = blueBoxes();
          for (const b of oldBlue) {
            const text = b.slice('blue: '.length);
            const moved = movedTo(text, kind);
            if (moved === null) expect(now, `${at}: ${text}`).toContain(b);
            else {
              expect(now, at).not.toContain(b);
              expect(foldLine()?.textContent, at).toBe(moved);
            }
          }
          // Nothing in view that wasn't, but the demo-on note for typed data naming no network.
          const added = now.filter((b) => !oldBlue.includes(b));
          expect(added, at).toEqual(demo && kind === 'not_only_test' ? [`blue: ${TEST_APP_DEMO_NOT_ONLY_TEST_NOTE}`] : []);
          // A request not limited to test money says so in view.
          if (kind !== 'plain' && kind !== 'unreadable') expect(viewText(), at).toMatch(/real-money ones included|isn’t limited to test money|Don’t keep real money|keep only small amounts|counts with real money too/u);
          // "Test money only" only in a note about a relayed NEAR call that was in view before (D729's advice with it).
          if (kind !== 'near_delegate') expect(viewText(), at).not.toContain('test money only');
          // The badge and the fold line, as the rule says.
          const marks = testAppMarks({ testApp: true, demoOn: demo, demoRequest: false, kind });
          expect(badgeName(), at).toBe(marks.badge);
          expect(foldLine()?.textContent ?? null, at).toBe(marks.inDetails);
        }
      }
    });
  });

  it('shows why a request was not auto-approved, and "Stop auto-approving" while a consent is active', () => {
    send(evmRequest({ autoApprove: { label: 'Swaps on Example', active: true, reason: 'contract_not_listed' } }));
    expect(pageText()).toContain('Auto-approve for Partner App didn’t cover this one, so check it yourself. Why: it uses a program you didn’t allow.');
    const stop = document.querySelector('button.link');
    expect(stop?.textContent).toBe('Stop auto-approving');
    click(stop);
    expect(results()).toEqual([{ v: 1, t: 'hana:auto-approve-stop' }]);
    expect(pageText()).toContain('Auto-approving stopped');
    // The request itself is still pending.
    arm();
    click(primary());
    expect(results()[1]).toMatchObject({ t: 'hana:approve-result', approved: true });
  });

  it('fuzz: mutated requests never throw, and nothing but answers to rendered requests is ever posted', () => {
    const values: unknown[] = [null, undefined, 0, -1, 2 ** 53, '', 'x', [], {}, new Uint8Array(0), new Uint8Array(32), true, EVM, USER, { chainId: 1 }];
    let seed = 99;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 400; i++) {
      const m: Record<string, unknown> = rand(2) ? evmRequest() : consentRequest();
      const keys = Object.keys(m);
      m[rand(4) === 0 ? `k${rand(3)}` : (keys[rand(keys.length)] as string)] = values[rand(values.length)];
      expect(() => send(m)).not.toThrow();
    }
    for (const r of results()) expect(['hana:approve-result', 'hana:consent-result']).toContain(r.t);
    const posted = JSON.stringify(results(), (_, v) => (v instanceof Uint8Array ? `bytes:${v.length}` : v));
    expect(posted).not.toMatch(/relayKey|prk|seed|idToken/iu);
  });

  it('offers no "Stop auto-approving" without an active consent, and no reason line without a reason', () => {
    send(evmRequest({ autoApprove: { label: 'Swaps', active: false } }));
    expect(document.querySelector('button.link')).toBeNull();
    expect(pageText()).not.toContain('Not signed automatically');
  });

  it('has words for every matcher reason, and a generic line for a code it does not know', () => {
    for (const [code, text] of Object.entries(AUTO_APPROVE_REASON_TEXT)) {
      expect(text.length).toBeGreaterThan(0);
      expect(autoApproveReasonText(code)).toBe(text);
    }
    expect(autoApproveReasonText('some_new_reason')).toBe('it doesn’t match what you allowed');
    expect(autoApproveReasonText('constructor')).toBe('it doesn’t match what you allowed');
    send(evmRequest({ autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } }));
    expect(pageText()).toContain('today’s limit of automatic approvals is reached');
  });

  describe('a new request while one is on screen and unanswered', () => {
    it('rejects the one on screen with its own digest; the new one needs its own guarded Approve', () => {
      const first = evmRequest();
      send(first);
      arm();
      const second = stellarRequest({ position: 2, queued: 2 });
      send(second);
      expect(results()).toEqual([{ v: 1, t: 'hana:approve-result', id: first.id, approved: false, digest: approvalDigest(digestInput(first)) }]);
      expect(pageText()).toContain('Request 2 of 2');
      expect(primary()?.disabled).toBe(true);
      click(primary());
      expect(results()).toHaveLength(1);
      arm();
      click(primary());
      expect(results()[1]).toMatchObject({ id: second.id, approved: true });
      expect(results()[1]?.digest).toEqual(approvalDigest(digestInput(second)));
    });

    it('a consent screen replaced by a request is answered allowed: false; a request replaced by a consent screen is rejected', () => {
      const consent = consentRequest();
      send(consent);
      const req = evmRequest();
      send(req);
      expect(results()[0]).toMatchObject({ t: 'hana:consent-result', id: consent.id, allowed: false });
      expect(results()[0]?.digest).toEqual(consentDigest({ id: consent.id, policyId: POLICY_ID, parentOrigin: PARTNER, expiresAtMs: CONSENT_END }));
      send(consentRequest());
      expect(results()[1]).toMatchObject({ t: 'hana:approve-result', id: req.id, approved: false });
      expect(page.state).toBe('consent');
    });

    it('the same id sent again is shown again, unanswered, with the guard reset', () => {
      const r = evmRequest();
      send(r);
      arm();
      send(r);
      expect(results()).toEqual([]);
      expect(primary()?.disabled).toBe(true);
      arm();
      click(primary());
      expect(results()).toEqual([expect.objectContaining({ id: r.id, approved: true })]);
    });

    it('a request after an answer is not a replacement: nothing more is sent', () => {
      const r = evmRequest();
      send(r);
      click(secondary());
      send(evmRequest());
      expect(results()).toHaveLength(1);
    });
  });
});

describe('/approve: the whole account and its Copy (D876)', () => {
  const NEAR_IMPLICIT = '6e5e4e2ad3b3c0f7ff6c7f3c8d1b5f2a9e0d4c3b2a1908f7e6d5c4b3a291f350';
  const writes: string[] = [];
  let refuse = false;
  const clipboard = { writeText: vi.fn(async (t: string) => { if (refuse) throw new Error('NotAllowedError'); writes.push(t); }) };
  const restart = (cb: typeof clipboard | null = clipboard) => {
    page.stop();
    resetDom();
    win = new FakeWindow('/approve');
    vault = remoteWindow();
    win.opener = asWindow(vault);
    page = startApprovePage({ win, env: ENV, isGesture: () => true, clipboard: cb });
    win.dispatch('focus');
  };
  beforeEach(() => {
    writes.length = 0;
    refuse = false;
    clipboard.writeText.mockClear();
    restart();
  });
  const nearRequest = (me: string): Req =>
    evmRequest({
      kind: 'near_tx',
      chain: 'near',
      address: me,
      context: { nearNetwork: 'testnet' },
      bytes: encodeNearTransaction({ signerId: me, publicKey: { type: 'ed25519', bytes: /^[0-9a-f]{64}$/u.test(me) ? nearImplicitPublicKey(me) : new Uint8Array(32).fill(7) }, nonce: 1n, receiverId: 'bob.testnet', blockHash: new Uint8Array(32).fill(1), actions: [{ type: 'transfer', deposit: 10n ** 24n }] }),
    });
  const accountRow = () => document.querySelector('details.request-details dl.your-account');
  const copy = () => document.querySelector<HTMLButtonElement>('button.copy-account');
  const status = () => document.querySelector('dl.your-account .account-copy-status');
  const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it('every chain: the account whole, in one piece (no spaces or groups), its text exact, first in the details', () => {
    const cases: [Req, string][] = [
      [evmRequest(), EVM],
      [stellarRequest(), USER],
      // The user's own NEAR account is always implicit (the protocol refuses any other as the request's address).
      [nearRequest(NEAR_IMPLICIT), NEAR_IMPLICIT],
    ];
    for (const [req, address] of cases) {
      restart();
      send(req);
      // Decoded and shown as a request (Approve on screen), not the unreadable screen.
      expect(primary(), `${address}: ${pageText()}`).not.toBeNull();
      const value = accountRow()?.querySelector('dd > code.id-full');
      expect(value?.textContent, address).toBe(address);
      expect(value?.textContent).not.toMatch(/\s/u);
      // Four-character spans, a line-break opportunity between them, never spaced (never grouped, D876).
      expect([...(value?.children ?? [])].every((c) => c.matches('span.grp, wbr'))).toBe(true);
      expect(value?.classList.contains('grouped')).toBe(false);
      expect(accountRow()?.parentElement?.firstElementChild).toBe(accountRow());
    }
  });

  it('Copy: a real button with a plain name, in the details, never in the decision row; Approve and Reject unchanged', () => {
    send(evmRequest());
    const b = copy()!;
    expect(b.tagName).toBe('BUTTON');
    expect(b.getAttribute('type')).toBe('button');
    expect(b.getAttribute('aria-label')).toBe('Copy your account');
    expect(b.textContent).toBe('Copy');
    expect(b.className).toBe('jp-btn jp-btn-secondary jp-btn-sm copy-account');
    expect(b.closest('details.request-details')).not.toBeNull();
    expect(b.closest('.actions.decide')).toBeNull();
    expect(document.querySelectorAll('.actions.decide button')).toHaveLength(2);
    expect(status()?.getAttribute('role')).toBe('status');
    expect(status()?.textContent).toBe('');
  });

  it('a press copies exactly the account, says “Copied”, and the words go after a moment', async () => {
    send(stellarRequest());
    click(copy());
    await flush();
    expect(writes).toEqual([USER]);
    expect(status()?.textContent).toBe(COPY_ACCOUNT_TEXT.copied);
    vi.advanceTimersByTime(COPIED_MS);
    expect(status()?.textContent).toBe('');
    // A keyboard press works the same.
    keyClick(copy());
    await flush();
    expect(writes).toEqual([USER, USER]);
  });

  it('a refused or missing clipboard: says so truthfully and stays; nothing written', async () => {
    send(evmRequest());
    refuse = true;
    click(copy());
    await flush();
    expect(writes).toEqual([]);
    expect(status()?.textContent).toBe('Couldn’t copy. Select your account above and copy it yourself.');
    vi.advanceTimersByTime(COPIED_MS * 2);
    expect(status()?.textContent).toBe(COPY_ACCOUNT_TEXT.failed);
    restart(null);
    send(evmRequest());
    click(copy());
    await flush();
    expect(status()?.textContent).toBe(COPY_ACCOUNT_TEXT.failed);
    // A clipboard that throws at once is the same.
    restart({ writeText: vi.fn(() => { throw new Error('no'); }) } as never);
    send(evmRequest());
    click(copy());
    expect(status()?.textContent).toBe(COPY_ACCOUNT_TEXT.failed);
  });

  it('an untrusted click copies nothing', async () => {
    page.stop();
    resetDom();
    win = new FakeWindow('/approve');
    vault = remoteWindow();
    win.opener = asWindow(vault);
    page = startApprovePage({ win, env: ENV, isGesture: () => false, clipboard });
    win.dispatch('focus');
    send(evmRequest());
    copy()?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flush();
    expect(writes).toEqual([]);
  });

  it('Copy never answers, and leaves the Approve guard as it was: it neither arms nor approves', async () => {
    send(evmRequest());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    // A mouse press on Copy (no move) doesn't arm, as a press anywhere doesn't.
    click(copy());
    await flush();
    expect(primary()?.disabled).toBe(true);
    expect(results()).toEqual([]);
    // Armed by a move as always; a press of Copy then still answers nothing.
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    expect(primary()?.disabled).toBe(false);
    click(copy());
    await flush();
    expect(results()).toEqual([]);
    // Approve still takes its own press.
    click(primary());
    expect(results()).toHaveLength(1);
    expect(results()[0]?.approved).toBe(true);
  });

  it('a touch tap on Copy is a tap like any other: it may arm (after 1 s), and only a later tap on Approve approves', async () => {
    send(evmRequest());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    tap(copy());
    await flush();
    expect(results()).toEqual([]);
    expect(writes).toEqual([EVM]);
    tap(primary());
    expect(results()[0]?.approved).toBe(true);
  });

  it('the unreadable screen has the same row and Copy', async () => {
    send(evmRequest({ bytes: new Uint8Array([0xff, 0x00]) }));
    expect(primary()).toBeNull();
    expect(accountRow()?.querySelector('code.id-full')?.textContent).toBe(EVM);
    click(copy());
    await flush();
    expect(writes).toEqual([EVM]);
  });
});

describe('/approve: the line under Approve while the guard holds it (D878)', () => {
  const hintEl = () => document.querySelector('p.guard-hint');
  const key = (k: string, target: EventTarget = win as unknown as EventTarget) => {
    win.dispatch('keydown', { key: k, target });
  };
  it('a request: under the decision row, named by Approve, “One moment…”, then the mouse line, gone when Approve turns on', () => {
    send(evmRequest());
    const h = hintEl()!;
    expect(h.closest('.guard-hint-box')?.previousElementSibling?.matches('.actions.decide')).toBe(true);
    expect(primary()?.getAttribute('aria-describedby')).toBe(h.id);
    expect(secondary()?.hasAttribute('aria-describedby')).toBe(false);
    expect(h.textContent).toBe('One moment…');
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(h.textContent).toBe('Approve turns on when you move your mouse.');
    expect(primary()?.disabled).toBe(true);
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    expect(primary()?.disabled).toBe(false);
    expect(h.textContent).toBe('');
    // A blur turns Approve off again; the line changes only if it lasts, then waits with the guard after focus.
    win.dispatch('blur');
    expect(primary()?.disabled).toBe(true);
    expect(h.textContent).toBe('');
    vi.advanceTimersByTime(500);
    expect(h.textContent).toBe('Approve is off while this window isn’t in front.');
    win.dispatch('focus');
    expect(h.textContent).toBe('One moment…');
  });

  it('touch: the tap line; the first tap turns Approve on and approves nothing, the next tap on Approve does', () => {
    send(evmRequest());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    win.dispatch('pointermove', { pointerType: 'touch', clientX: 1, clientY: 1 });
    // That touch move armed it (touch arms on any move or press), so the line is gone; a fresh request shows the words.
    send(evmRequest());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(hintEl()?.textContent).toBe('Approve turns on after one tap on the screen.');
    tap(primary());
    expect(results().filter((r) => r.approved === true)).toEqual([]);
    expect(primary()?.disabled).toBe(false);
    expect(hintEl()?.textContent).toBe('');
    tap(primary());
    expect(results().some((r) => r.approved === true)).toBe(true);
  });

  it('keyboard: real key events; letters typed don’t switch it; Tab arms; Enter too soon on Approve says why; the guard’s rules unchanged', () => {
    send(evmRequest());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    for (const k of ['a', 'Unidentified', 'Process']) key(k);
    expect(hintEl()?.textContent).toBe('Approve turns on when you move your mouse.');
    key('Enter');
    expect(hintEl()?.textContent).toBe('Approve turns on when you press Tab. Wait a moment on it before pressing Enter.');
    key('Tab');
    expect(primary()?.disabled).toBe(false);
    expect(hintEl()?.textContent).toBe('');
    // On Approve at once and Enter: the guard's dwell (D113) refuses it, and the line says so.
    primary()!.focus();
    key('Enter', primary()!);
    primary()!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(results()).toEqual([]);
    expect(hintEl()?.textContent).toBe('Enter works on Approve after a moment.');
    vi.advanceTimersByTime(KEYBOARD_DWELL_MS);
    key('Enter', primary()!);
    primary()!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(results()[0]?.approved).toBe(true);
  });

  it('the consent screen names Allow; a request that can’t be approved has no line (nothing the guard holds)', () => {
    send(consentRequest());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    key('Tab');
    send(consentRequest());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(hintEl()?.textContent).toBe('Allow turns on when you press Tab. Wait a moment on it before pressing Enter.');
    send(evmRequest({ bytes: new Uint8Array([0xff]) }));
    expect(primary()).toBeNull();
    expect(hintEl()).toBeNull();
  });

  it('after an answer: no line', () => {
    send(evmRequest());
    arm();
    click(primary());
    expect(page.state).toBe('waiting');
    expect(hintEl()).toBeNull();
  });

  it('a hint that throws changes nothing the guard does: same delays, arming, resets and approval', () => {
    const spies = (['rendered', 'focused', 'blurred', 'cleared', 'input', 'armed', 'describe'] as const).map((m) =>
      vi.spyOn(GuardHint.prototype, m).mockImplementation(() => {
        throw new Error('display bug');
      }),
    );
    try {
      page.stop();
      resetDom();
      start();
      send(evmRequest());
      expect(primary()?.disabled).toBe(true);
      // A move before the second has passed doesn't arm; one after it does.
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
      expect(primary()?.disabled).toBe(true);
      vi.advanceTimersByTime(GUARD_DELAY_MS);
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
      expect(primary()?.disabled).toBe(false);
      // A blur and a focus reset it.
      win.dispatch('blur');
      expect(primary()?.disabled).toBe(true);
      win.dispatch('focus');
      expect(primary()?.disabled).toBe(true);
      arm();
      expect(primary()?.disabled).toBe(false);
      // A click in place approves nothing without its own press after arming; a real one approves.
      bareClick(primary());
      expect(results()).toEqual([]);
      click(primary());
      expect(results()[0]?.approved).toBe(true);
      expect(spies.some((sp) => sp.mock.calls.length > 0)).toBe(true);
    } finally {
      for (const sp of spies) sp.mockRestore();
    }
  });
});

describe('/approve after an answer (D471)', () => {
  const heading = () => document.querySelector('h1')?.textContent;
  const mark = () => document.querySelector('h1 svg.outcome-mark');
  const countdown = () => document.querySelector('p.countdown')?.textContent;
  const closeNow = () => document.querySelector<HTMLButtonElement>('#approve-close');
  const BYE = { v: 1, t: 'hana:approve-bye' };
  const byes = () => results().filter((m) => m.t === 'hana:approve-bye');
  /** Answers with the primary button (Approve or Allow) after the guard. */
  const accept = () => {
    arm();
    click(primary());
  };

  it('a request approved: Approved with a check mark, back to the app, and that a follow-up appears here', () => {
    send(evmRequest());
    accept();
    expect(page.state).toBe('waiting');
    expect(heading()).toBe('Approved');
    expect(mark()).not.toBeNull();
    expect(mark()?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(mark()?.getAttribute('aria-hidden')).toBe('true');
    const text = pageText();
    expect(text).toContain('Go back to Partner App.');
    expect(text).toContain('If it needs another approval, it’ll appear here.');
    expect(text).toContain('Closing in 15 s');
    expect(text).not.toContain('Done');
    expect(text).not.toContain('Waiting for the next request');
    expect(results()[0]).toMatchObject({ t: 'hana:approve-result', approved: true });
  });

  it('a request rejected: Declined, nothing signed, no check mark, the same countdown and button', () => {
    send(evmRequest());
    click(secondary());
    expect(page.state).toBe('waiting');
    expect(heading()).toBe('Rejected');
    expect(mark()).toBeNull();
    const text = pageText();
    expect(text).toContain('Nothing was sent or approved.');
    expect(text).not.toContain('Go back to');
    expect(text).not.toContain('If it needs another approval');
    expect(countdown()).toBe('Closing in 15 s');
    expect(closeNow()?.textContent).toBe('Close now');
    expect(results()[0]).toMatchObject({ t: 'hana:approve-result', approved: false });
  });

  it('a consent allowed: Allowed, in its own words, with nothing said about a signature', () => {
    send(consentRequest());
    accept();
    expect(results()[0]).toMatchObject({ t: 'hana:consent-result', allowed: true });
    expect(heading()).toBe('Allowed');
    expect(mark()).not.toBeNull();
    const text = pageText();
    expect(text).toContain('You can go back to Partner App.');
    expect(text).toContain('If it needs another approval, it’ll appear here.');
    expect(text).not.toContain('Approved');
    expect(text).not.toContain('signed');
    expect(countdown()).toBe('Closing in 15 s');
  });

  it('a consent refused: Not allowed, that automatic signing stayed off, nothing said about a request', () => {
    send(consentRequest());
    click(secondary());
    expect(results()[0]).toMatchObject({ t: 'hana:consent-result', allowed: false });
    expect(heading()).toBe('Not allowed');
    expect(mark()).toBeNull();
    const text = pageText();
    expect(text).toContain('Automatic approvals weren’t turned on.');
    expect(text).not.toContain('Rejected');
    expect(text).not.toContain('Nothing was signed');
    expect(countdown()).toBe('Closing in 15 s');
  });

  it('a transaction on Sonic testnet (14601) names the network and counts in S', () => {
    send(evmRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest({ ...TX, chainId: '0x3909' })), context: { chainId: 14601 } }));
    expect(document.querySelector('h2.summary-headline')?.textContent).toBe('Send 1 S to your account');
    expect(pageText()).toContain('Sonic (test network)');
    expect(pageText()).not.toMatch(/\bETH\b|real money/u);
  });

  it('a request that can’t be approved says Declined, the same answer the vault was sent', () => {
    send(evmRequest({ bytes: new Uint8Array([0x02, 0xc0]) }));
    click(secondary());
    expect(results()[0]).toMatchObject({ approved: false });
    expect(heading()).toBe('Rejected');
  });

  it('D967 (2026-12-04): an app name shaped like a wallet address reads “Unnamed app” beside the website; the request is answered as before', () => {
    const name = 'Pay 0x9f1e4b7a0c3d5e6f8a1b2c3d4e5f6a7b8c9d0e1f';
    const r = evmRequest({ appName: name, autoApprove: { label: 'Swaps', active: true, reason: 'daily_count_reached' } });
    send(r);
    expect(pageText()).toContain('From Unnamed app');
    expect(document.querySelector('header.app')?.textContent).toContain(PARTNER);
    // D970 (2026-12-07): the header says "Unnamed app"; a sentence says "This app" or "this app", in plain words. D974:
    // the title doesn't name the app (the header does).
    expect(document.querySelector('h2.summary-headline')?.textContent).toBe('Send 1 ETH to your account');
    expect(document.querySelector('p.note.out-of-policy')?.textContent).toMatch(/^Auto-approve for this app didn’t cover this one/u);
    expect(document.querySelector('p.note.out-of-policy strong')).toBeNull();
    expect(document.body.innerHTML).not.toContain('9f1e');
    // Only the name shown changed: Approve answers with the digest of the request itself.
    arm();
    click(primary());
    expect(results()[0]).toMatchObject({ approved: true, digest: approvalDigest(digestInput(r)) });
    expect(pageText()).toContain('Go back to this app.');
    expect(pageText()).not.toContain('back to Unnamed app');
    expect(document.body.innerHTML).not.toContain('9f1e');
  });

  it('D967 (2026-12-04): the consent screen names such an app “Unnamed app” too, and Allow still answers', () => {
    send(consentRequest({ appName: '9f1e 4b7a 0c3d 5e6f 8a1b 2c3d 4e5f 6a7b 8c9d 0e1f' }));
    expect(pageText()).toContain('From Unnamed app');
    expect(pageText()).toContain('Unnamed app at ');
    expect(pageText()).toContain('Approvals made under these rules go to this app.');
    expect(document.querySelector('header.app')?.textContent).toContain(PARTNER);
    expect(document.body.innerHTML).not.toContain('9f1e');
    arm();
    click(primary());
    expect(results()[0]).toMatchObject({ allowed: true });
  });

  it('the app’s name is text only: markup in it is not parsed, and it is bidi-isolated in a <strong>', () => {
    const name = '<img src=x onerror="alert(1)"><b>App</b>';
    send(evmRequest({ appName: name }));
    accept();
    expect(pageText()).toContain(`Go back to ${name}.`);
    expect(document.querySelector('.answered img')).toBeNull();
    expect(document.querySelector('.answered b')).toBeNull();
    expect(document.querySelector('.answered strong')?.textContent).toBe(name);
  });

  it('counts down each second from the time really left, and closes as the last second ends', () => {
    send(evmRequest());
    accept();
    expect(countdown()).toBe('Closing in 15 s');
    vi.advanceTimersByTime(999);
    expect(countdown()).toBe('Closing in 15 s');
    vi.advanceTimersByTime(1);
    expect(countdown()).toBe('Closing in 14 s');
    vi.advanceTimersByTime(3000);
    expect(countdown()).toBe('Closing in 11 s');
    vi.advanceTimersByTime(10_000);
    expect(countdown()).toBe('Closing in 1 s');
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(999);
    expect(countdown()).toBe('Closing in 1 s');
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(win.closed).toBe(true);
    expect(byes()).toEqual([BYE]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reads the deadline, so a late timer (a throttled background window) shows the true time, not one less each tick', () => {
    send(evmRequest());
    accept();
    vi.setSystemTime(Date.now() + 6400); // the clock moved on with no timer run
    vi.advanceTimersByTime(1000);
    expect(countdown()).toBe('Closing in 8 s');
  });

  it('keeps one idle timer and one countdown timer, however long it waits', () => {
    send(evmRequest());
    accept();
    expect(vi.getTimerCount()).toBe(2);
    vi.advanceTimersByTime(7000);
    expect(vi.getTimerCount()).toBe(2);
  });

  it('a new request stops the countdown: no timer left for it, and no stale text on the new request', () => {
    send(evmRequest());
    accept();
    vi.advanceTimersByTime(3000);
    const next = stellarRequest();
    send(next);
    expect(page.state).toBe('request');
    // The only timer left is the guard hint's 1 s wait (D878), gone once it ends: none for the countdown.
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(KEEP_OPEN_MS * 2);
    expect(pageText()).not.toContain('Closing in');
    expect(closeNow()).toBeNull();
    expect(win.closed).toBe(false);
    expect(byes()).toEqual([]);
  });

  it('a consent request interrupts it the same way', () => {
    send(evmRequest());
    accept();
    vi.advanceTimersByTime(3000);
    send(consentRequest());
    expect(page.state).toBe('consent');
    // The only timer left is the guard hint's 1 s wait (D878), gone once it ends: none for the countdown.
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(vi.getTimerCount()).toBe(0);
    expect(pageText()).not.toContain('Closing in');
  });

  it('after an interrupting request is answered the countdown starts again from 15 s', () => {
    send(evmRequest());
    accept();
    vi.advanceTimersByTime(4000);
    send(stellarRequest());
    click(secondary());
    expect(heading()).toBe('Rejected');
    expect(countdown()).toBe('Closing in 15 s');
    expect(vi.getTimerCount()).toBe(2);
  });

  it('a message that isn’t a request leaves the countdown running', () => {
    send(evmRequest());
    accept();
    send({ v: 1, t: 'hana:nonsense' });
    send(evmRequest(), EVIL);
    vi.advanceTimersByTime(1000);
    expect(countdown()).toBe('Closing in 14 s');
    expect(page.state).toBe('waiting');
  });

  it('the vault’s hana:approve-close stops it without a bye', () => {
    send(evmRequest());
    accept();
    send({ v: 1, t: 'hana:approve-close' });
    expect(win.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(byes()).toEqual([]);
  });

  it('the window closing stops it', () => {
    send(evmRequest());
    accept();
    win.dispatch('pagehide');
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(KEEP_OPEN_MS);
    expect(byes()).toEqual([]);
  });

  it('closing with a request still on screen answers nothing and leaves no countdown running (D1155)', () => {
    send(evmRequest());
    win.dispatch('pagehide');
    expect(results()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(KEEP_OPEN_MS);
    expect(byes()).toEqual([]);
  });

  it('Close now says bye and closes, once, on the same path as the timer', () => {
    send(evmRequest());
    accept();
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    const button = closeNow();
    click(button);
    expect(win.closed).toBe(true);
    expect(page.state).toBe('closed');
    expect(byes()).toEqual([BYE]);
    expect(vault.postMessage).toHaveBeenLastCalledWith(BYE, ENV.vaultOrigin);
    expect(vi.getTimerCount()).toBe(0);
    click(button);
    expect(byes()).toEqual([BYE]);
  });

  it('Close now works after a rejection too', () => {
    send(evmRequest());
    click(secondary());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    click(closeNow());
    expect(win.closed).toBe(true);
    expect(byes()).toEqual([BYE]);
  });

  it('Close now takes one touch tap: it doesn’t need the Approve guard’s arming gesture', () => {
    send(evmRequest());
    click(secondary());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    tap(closeNow());
    expect(win.closed).toBe(true);
  });

  it('Close now ignores a click within 1 s of the screen: the rest of a double-click on Approve or Reject', () => {
    send(evmRequest());
    accept();
    click(closeNow());
    vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
    click(closeNow());
    expect(win.closed).toBe(false);
    expect(byes()).toEqual([]);
    expect(page.state).toBe('waiting');
    vi.advanceTimersByTime(1);
    click(closeNow());
    expect(win.closed).toBe(true);
  });

  it('Close now is never focused by the page, so a held Enter can’t reach it', () => {
    send(evmRequest());
    accept();
    expect(document.activeElement).not.toBe(closeNow());
  });

  it('Close now ignores an untrusted click', () => {
    win = new FakeWindow('/approve');
    vault = remoteWindow();
    win.opener = asWindow(vault);
    let trusted = true;
    page.stop();
    page = startApprovePage({ win, env: ENV, isGesture: () => trusted });
    send(evmRequest());
    click(secondary());
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    trusted = false;
    click(closeNow());
    expect(win.closed).toBe(false);
    expect(byes()).toEqual([]);
  });

  it('the countdown is not a live region, so it isn’t read out every second; the result is', () => {
    send(evmRequest());
    accept();
    const el = document.querySelector('p.countdown');
    expect(el?.closest('[role="status"],[role="alert"],[aria-live]')).toBeNull();
    expect(el?.hasAttribute('aria-live')).toBe(false);
    expect(document.querySelector('[role="status"] h1')?.textContent).toBe('Approved');
  });

  it('shows no countdown or Close now on the loading screen: that idle close isn’t the same promise', () => {
    expect(page.state).toBe('connecting');
    expect(pageText()).toContain('Loading the request');
    expect(pageText()).not.toContain('Closing in');
    expect(closeNow()).toBeNull();
    vi.advanceTimersByTime(KEEP_OPEN_MS - 1);
    expect(pageText()).not.toContain('Closing in');
    expect(win.closed).toBe(false);
  });

  it('shows no countdown on a partner-opened popup still waiting for its request (ADOPT_TIMEOUT_MS)', () => {
    page.stop();
    resetDom();
    win = new FakeWindow('/approve', `?from=partner&v=hana-vault-${'c'.repeat(32)}`);
    win.opener = asWindow(remoteWindow());
    page = startApprovePage({ win, env: ENV, isGesture: () => true });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(pageText()).toContain('Loading the request');
    vi.advanceTimersByTime(ADOPT_TIMEOUT_MS - LOADING_DELAY_MS - 1);
    expect(pageText()).not.toContain('Closing in');
    expect(closeNow()).toBeNull();
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(win.closed).toBe(true);
  });

  it('stop() clears the countdown', () => {
    send(evmRequest());
    accept();
    page.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('/approve consent screen', () => {
  it('shows the app, origin, label, every contract with name and address, the functions, the address rule, limits and duration', () => {
    send(consentRequest());
    const text = pageText();
    for (const s of ['Partner App', PARTNER, '“Swaps on Example”', 'Example pool', 'USDC', 'Router', 'swap', 'deposit', 'route', 'can send to anyone', 'at most 3', 'deposit(uint256)', 'network no. 8453', 'PermitSingle', 'Most it can send each time, fees included', 'Most it can send a day, fees included', 'Most network fee each time']) {
      expect(text).toContain(s);
    }
    for (const c of POLICY.ok ? POLICY.policy.stellar?.contracts ?? [] : []) expect(text).toContain(shortAddress(c.id));
    expect(text).toContain('Example pool · named by Partner App');
    expect(text).toContain('Some actions below can send your money or tokens to anyone');
  });

  it('names a known chain with its number beside it, and gives native amounts their unit', () => {
    send(consentRequest());
    const h2 = [...document.querySelectorAll('h2')].find((h) => h.textContent?.includes('8453'));
    expect(h2?.firstChild?.textContent).toBe('Base (real money)');
    expect(h2?.querySelector('span.chain-id')?.textContent).toBe('network no. 8453');
    const dds = [...document.querySelectorAll('dd')].map((x) => x.textContent);
    expect(dds).toEqual(expect.arrayContaining(['0.000000000000101 ETH (101000 wei)', '0.0000000000003015 ETH (301500 wei)', '0.0000000000001 ETH (100000 wei)']));
    // The address chip has its own class: the email sheet's block style (`p.address`) never applies to it.
    const chip = document.querySelector('p.contract code');
    expect(chip?.className).toBe('mono contract-address');
    expect(document.querySelector('code.address')).toBeNull();
  });

  it('says that stopping can’t take back signatures the app already has (CORE-3, D116)', () => {
    send(consentRequest());
    expect(document.querySelector('p.note.lingering')?.textContent).toBe(lingeringSignaturesNote('Partner App'));
    expect(pageText()).toContain('Each one stays usable until its own end time');
  });

  it('shows the actual end time the vault sent, not only the policy’s maximum', () => {
    const end = T0 + 90 * 60_000; // the session ends in 1 h 30 min, before the policy's 12 h
    send(consentRequest({ expiresAtMs: end }));
    expect(pageText()).toContain(`Until${formatEndTime(end)} (about 1 h 30 min from now)`);
    expect(pageText()).not.toContain('12 h');
  });

  it('Allow is guarded like Approve and sends the consent digest over the policyId it recomputed', () => {
    const r = consentRequest();
    send(r);
    vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
    win.dispatch('pointermove');
    click(primary());
    expect(results()).toEqual([]);
    arm();
    click(primary());
    const [result] = results();
    expect(parseWindowMessage(result, ['hana:consent-result'])).not.toBeNull();
    expect(result).toMatchObject({ t: 'hana:consent-result', id: r.id, allowed: true });
    expect(result?.digest).toEqual(consentDigest({ id: r.id, policyId: POLICY_ID, parentOrigin: PARTNER, expiresAtMs: CONSENT_END }));
    // The digest binds the end time the user saw.
    expect(result?.digest).not.toEqual(consentDigest({ id: r.id, policyId: POLICY_ID, parentOrigin: PARTNER, expiresAtMs: CONSENT_END + 1 }));
  });

  it('Don’t allow answers allowed: false', () => {
    const r = consentRequest();
    send(r);
    click(secondary());
    expect(results()[0]).toMatchObject({ t: 'hana:consent-result', id: r.id, allowed: false });
  });

  it('recomputes policyId from the normalized policy: key order and address case don’t matter', () => {
    const shuffled = Object.fromEntries(Object.entries(POLICY_OBJECT).reverse());
    send(consentRequest({ policy: shuffled }));
    expect(primary()).not.toBeNull();
  });

  it.each([
    ['a policyId that is not the policy’s', { policyId: 'f'.repeat(64) }],
    ['an invalid policy (raw entry smuggled in)', { policy: { ...POLICY_OBJECT, raw: true } }],
    ['a policy that does not validate (empty label)', { policy: { ...POLICY_OBJECT, label: '' } }],
    ['another valid policy than the one its id names', { policy: { ...POLICY_OBJECT, limits: { perDayCount: 500 } } }],
  ])('refuses %s: no Allow button', (_, over) => {
    send(consentRequest(over));
    expect(primary()).toBeNull();
    expect(pageText()).toContain('couldn’t check this app’s rules for automatic approvals');
    click(secondary());
    expect(results()[0]).toMatchObject({ allowed: false });
  });
});

describe('/approve consent screen: contract names (D44)', () => {
  // Sodax's Base asset manager and Stellar asset manager are on Hana's verified list; OTHER is not.
  const SODAX_BASE = '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3';
  const SODAX_STELLAR = 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3';
  const OTHER = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
  const DEPOSIT = { selector: '0xb6b55f25', signature: 'deposit(uint256)', addressArgs: 'self-or-listed' };

  type Contract = { address: string; name: string };
  function evmPolicy(chainId: number, contracts: Contract[], stellar?: { passphrases: string[]; contracts: { id: string; name: string }[] }) {
    const json: Record<string, unknown> = {
      v: 1,
      label: 'Swaps',
      maxConsentMs: 12 * 3_600_000,
      limits: { perDayCount: 3 },
      evm: { chains: [{ chainId, maxValueWei: '1000', maxValueWeiPerDay: '3000', maxFeeWei: '1000', contracts: contracts.map((c) => ({ ...c, selectors: [DEPOSIT] })) }] },
    };
    if (stellar) {
      json.stellar = { networkPassphrases: stellar.passphrases, maxFeeStroops: '100000', contracts: stellar.contracts.map((c) => ({ ...c, functions: [{ name: 'deposit' }] })) };
    }
    const r = validateAutoApprovePolicy(json);
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const policy = JSON.parse(JSON.stringify(r.policy)) as Record<string, unknown>;
    return { policy, policyId: policyId(r.policy) };
  }
  const lines = () => [...document.querySelectorAll<HTMLElement>('.contracts p.contract')];
  const line = (address: string) => {
    const l = lines().find((p) => p.querySelector('code')?.getAttribute('title') === address);
    if (!l) throw new Error(`no line for ${address}`);
    return l;
  };

  it('a verified contract shows ✓ and the verified name, not the partner’s name, with the short address and explorer link', () => {
    send(consentRequest(evmPolicy(8453, [{ address: SODAX_BASE, name: 'Totally my router' }])));
    expect(primary()).not.toBeNull();
    const l = line(SODAX_BASE);
    expect(l.querySelector('.verified')?.textContent).toBe('✓ Sodax Asset Manager');
    expect(l.textContent).not.toContain('Totally my router');
    expect(l.textContent).not.toContain('named by');
    expect(l.querySelector('code')?.textContent).toBe('0x348B…7Bc3');
    const a = l.querySelector('a');
    expect(a?.getAttribute('href')).toBe(`https://basescan.org/address/${SODAX_BASE}`);
    expect(a?.getAttribute('target')).toBe('_blank');
    expect(a?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a?.textContent).toBe('View on Basescan');
    expect(pageText()).not.toContain('look like verified ones');
  });

  it('a verified address is case-insensitive on EVM (the policy may list it lowercase)', () => {
    send(consentRequest(evmPolicy(8453, [{ address: SODAX_BASE.toLowerCase(), name: 'x' }])));
    expect(document.querySelector('.verified')?.textContent).toBe('✓ Sodax Asset Manager');
  });

  it('an unverified contract shows the partner’s name as “named by {app}”, unflagged', () => {
    send(consentRequest(evmPolicy(8453, [{ address: OTHER, name: 'Example vault' }])));
    const l = line(OTHER);
    expect(l.querySelector('.verified')).toBeNull();
    expect(l.textContent).toContain('Example vault · named by Partner App');
    expect(l.querySelector('.name-warning')).toBeNull();
    expect(l.querySelector('a')?.getAttribute('href')).toBe(`https://basescan.org/address/${OTHER}`);
    expect(pageText()).not.toContain('look like verified ones');
  });

  it('a partner name that imitates a verified name is flagged, inline and at the top', () => {
    send(consentRequest(evmPolicy(8453, [{ address: OTHER, name: 'Sodax Asset Manager' }])));
    const l = line(OTHER);
    expect(l.querySelector('.verified')).toBeNull();
    expect(l.textContent).toContain('Sodax Asset Manager · named by Partner App — not the Sodax Asset Manager Journear checked');
    expect(l.querySelector('.name-warning.danger')).not.toBeNull();
    expect(pageText()).toContain('Partner App gave some programs below names that look like ones Journear checked');
  });

  it('a partner name mentioning a verified protocol is flagged ("Sodax Router" on an unverified address)', () => {
    send(consentRequest(evmPolicy(8453, [{ address: OTHER, name: 'Sodax Router' }])));
    expect(line(OTHER).textContent).toContain('Sodax Router · named by Partner App — not a Sodax program Journear checked');
  });

  it('a verified name on the wrong chain is not verified: the same address on another chain is flagged', () => {
    send(consentRequest(evmPolicy(42220, [{ address: SODAX_BASE, name: 'Sodax Asset Manager' }])));
    const l = line(SODAX_BASE);
    expect(l.querySelector('.verified')).toBeNull();
    expect(l.textContent).toContain('— not the Sodax Asset Manager Journear checked');
  });

  it('check marks in a partner name are removed: only the verified mark shows one', () => {
    send(consentRequest(evmPolicy(8453, [{ address: OTHER, name: '✓ USDC ✔' }])));
    const l = line(OTHER);
    expect(l.textContent).toContain('USDC · named by Partner App');
    expect(l.textContent).not.toMatch(/[✓✔]/u);
  });

  it.each([
    [1, 'https://etherscan.io/address/', 'Etherscan'],
    [146, 'https://sonicscan.org/address/', 'SonicScan'],
    [14601, 'https://testnet.sonicscan.org/address/', SONIC_TESTNET_EXPLORER_NAME],
    [11155111, 'https://sepolia.etherscan.io/address/', 'Sepolia Etherscan'],
    [84532, 'https://sepolia.basescan.org/address/', 'Base Sepolia Basescan'],
  ])('EVM chain %i links to its explorer', (chainId, prefix, name) => {
    send(consentRequest(evmPolicy(chainId, [{ address: OTHER, name: 'Example vault' }])));
    const a = line(OTHER).querySelector('a');
    expect(a?.getAttribute('href')).toBe(`${prefix}${OTHER}`);
    expect(a?.textContent).toBe(`View on ${name}`);
  });

  it('Stellar contracts link to each listed network’s explorer; verified only on the network it is verified on', () => {
    send(consentRequest(evmPolicy(8453, [{ address: OTHER, name: 'Example vault' }], { passphrases: [STELLAR_MAINNET_PASSPHRASE], contracts: [{ id: SODAX_STELLAR, name: 'pool' }] })));
    let l = line(SODAX_STELLAR);
    expect(l.querySelector('.verified')?.textContent).toBe('✓ Sodax Asset Manager');
    expect(l.querySelector('code')?.textContent).toBe('CCGF…HCJ3');
    expect([...l.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([`https://stellar.expert/explorer/public/contract/${SODAX_STELLAR}`]);

    send(consentRequest(evmPolicy(8453, [{ address: OTHER, name: 'Example vault' }], { passphrases: [STELLAR_MAINNET_PASSPHRASE, PASSPHRASE], contracts: [{ id: SODAX_STELLAR, name: 'Sodax Asset Manager' }] })));
    l = line(SODAX_STELLAR);
    // Not verified on testnet, so not verified for this policy; its own name is no imitation.
    expect(l.querySelector('.verified')).toBeNull();
    expect(l.textContent).toContain('Sodax Asset Manager · named by Partner App');
    expect(l.querySelector('.name-warning')).toBeNull();
    expect([...l.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent])).toEqual([
      [`https://stellar.expert/explorer/public/contract/${SODAX_STELLAR}`, 'View on StellarExpert'],
      [`https://stellar.expert/explorer/testnet/contract/${SODAX_STELLAR}`, 'View on StellarExpert (testnet)'],
    ]);
  });

  it('Sonic testnet (14601) names its network and coin S on the consent screen; the retired Sonic Blaze testnet (57054) is unknown and has no link', () => {
    send(consentRequest(evmPolicy(14601, [{ address: OTHER, name: 'Example vault' }])));
    const h2 = [...document.querySelectorAll('h2')].find((h) => h.textContent?.includes('14601'));
    expect(h2?.firstChild?.textContent).toBe('Sonic (test network)');
    expect(h2?.querySelector('span.chain-id')?.textContent).toBe('network no. 14601');
    const dds = [...document.querySelectorAll('dd')].map((x) => x.textContent);
    expect(dds).toEqual(expect.arrayContaining(['0.000000000000001 S (1000 wei)', '0.000000000000003 S (3000 wei)']));
    expect(line(OTHER).querySelector('a')?.textContent).toBe('View on SonicScan (testnet)');

    send(consentRequest(evmPolicy(57054, [{ address: OTHER, name: 'Example vault' }])));
    const l = line(OTHER);
    expect(l.querySelector('a')).toBeNull();
    expect(l.querySelector('code')?.textContent).toBe('0x3fC9…7FAD');
  });

  it('an unknown chain shows the short address without a link', () => {
    send(consentRequest(evmPolicy(999_999, [{ address: OTHER, name: 'Example vault' }])));
    const l = line(OTHER);
    expect(l.querySelector('a')).toBeNull();
    expect(l.querySelector('code')?.textContent).toBe('0x3fC9…7FAD');
    expect(l.textContent).toContain('Example vault · named by Partner App');
    expect(primary()).not.toBeNull();
  });

  it('renders partner-controlled names and app names as text, never markup', () => {
    send(consentRequest({ ...evmPolicy(8453, [{ address: OTHER, name: '<img src=x onerror=alert(1)>' }]), appName: '<b>App</b>' }));
    const l = line(OTHER);
    expect(l.querySelector('img')).toBeNull();
    expect(l.querySelector('b')).toBeNull();
    expect(l.textContent).toContain('<img src=x onerror=alert(1)> · named by <b>App</b>');
  });
});

describe('/approve opened by the partner page in the click (D99)', () => {
  const FRAME = `hana-vault-${'c'.repeat(32)}`;
  let partner: RemoteWindow;
  let vaultFrame: RemoteWindow;

  /** /approve?from=partner&v=FRAME, opened by the partner page, whose child frame FRAME is the vault. */
  function startPartner(search = `?from=partner&v=${FRAME}`): void {
    page.stop();
    resetDom();
    win = new FakeWindow('/approve', search);
    partner = remoteWindow();
    vaultFrame = remoteWindow({ parent: partner });
    partner.frames[FRAME] = vaultFrame;
    win.opener = asWindow(partner);
    vault = vaultFrame;
    page = startApprovePage({ win, env: ENV, isGesture: () => true });
    win.dispatch('focus');
  }

  beforeEach(() => startPartner());

  it('parses only the two opener forms', () => {
    expect(approveOpenerMode('')).toEqual({ mode: 'vault' });
    expect(approveOpenerMode(`?from=partner&v=${FRAME}`)).toEqual({ mode: 'partner', vaultFrame: FRAME });
    expect(approveOpenerMode(`?v=${FRAME}&from=partner`)).toEqual({ mode: 'partner', vaultFrame: FRAME });
    for (const bad of [`?from=vault&v=${FRAME}`, '?from=partner', `?v=${FRAME}`, '?from=partner&v=hana-vault-x', `?from=partner&v=${FRAME}&v=${FRAME}`, `?from=partner&v=${FRAME}&x=1`, '?x=1']) {
      expect(approveOpenerMode(bad)).toBeNull();
    }
  });

  it('an approval link in neither form shows an error and says nothing', () => {
    startPartner('?from=partner&v=nope');
    expect(page.state).toBe('error');
    expect(pageText()).toContain('This approval link is not valid');
    expect(vaultFrame.postMessage).not.toHaveBeenCalled();
    expect(partner.postMessage).not.toHaveBeenCalled();
  });

  it('says hello to the vault frame (opener.frames[v]) on vaultOrigin, never to the partner page', () => {
    expect(vaultFrame.postMessage).toHaveBeenCalledWith({ v: 1, t: 'hana:approve-hello' }, ENV.vaultOrigin);
    expect(partner.postMessage).not.toHaveBeenCalled();
  });

  it('shows and answers a request from the authenticated vault frame exactly as when the vault opened it', () => {
    const r = evmRequest({ position: 2, queued: 3 });
    send(r, ENV.vaultOrigin, vaultFrame);
    expect(document.querySelector('header.app p.queue-pill')?.textContent).toBe('Request 2 of 3');
    arm();
    click(primary());
    const [result] = results();
    expect(result).toMatchObject({ t: 'hana:approve-result', id: r.id, approved: true });
    expect(result?.digest).toEqual(approvalDigest(digestInput(r)));
    expect(vaultFrame.postMessage.mock.calls.every((c) => c[1] === ENV.vaultOrigin)).toBe(true);
    expect(partner.postMessage).not.toHaveBeenCalled();
    // It waits for a follow-up, whose Approve is guarded again.
    expect(page.state).toBe('waiting');
    send(stellarRequest(), ENV.vaultOrigin, vaultFrame);
    click(primary());
    expect(results()).toHaveLength(1);
  });

  it('the partner page posting fake requests (or a close) to its own popup gets nothing shown, nothing answered', () => {
    // The partner page holds this window: its messages carry its own origin, and it is not the vault frame.
    send(evmRequest(), PARTNER, partner);
    send(evmRequest(), ENV.vaultOrigin, partner); // even if it could claim the vault's origin, the window is wrong
    send(evmRequest(), PARTNER, vaultFrame);
    send({ v: 1, t: 'hana:approve-close' }, PARTNER, partner);
    // A frame on vaultOrigin that is not opener.frames[v] (another vault frame on the page).
    send(evmRequest(), ENV.vaultOrigin, remoteWindow({ parent: partner }));
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(page.state).toBe('connecting');
    expect(primary()).toBeNull();
    expect(win.closed).toBe(false);
    expect(partner.postMessage).not.toHaveBeenCalled();
    expect(results()).toEqual([]);
  });

  it('Sodax rows piece B: the partner page can’t hand its own popup ownAddresses, whatever it claims', () => {
    const forged = evmRequest({ ownAddresses: { evm: EVM, stellar: USER } });
    send(forged, PARTNER, partner);
    send(forged, ENV.vaultOrigin, partner);
    send(forged, PARTNER, vaultFrame);
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(page.state).toBe('connecting');
    expect(page.ownAddresses).toBeNull();
    expect(results()).toEqual([]);
    // The vault frame itself can.
    send(forged, ENV.vaultOrigin, vaultFrame);
    expect(page.state).toBe('request');
    expect(page.ownAddresses).toEqual({ evm: EVM, stellar: USER });
  });

  it('a frame whose parent is not the opener is not the vault, even at opener.frames[v]', () => {
    vaultFrame.parent = remoteWindow();
    send(evmRequest(), ENV.vaultOrigin, vaultFrame);
    expect(primary()).toBeNull();
    expect(page.state).toBe('connecting');
  });

  it('auto-approved or refused: the vault’s close shuts it before it shows anything, and nothing can be approved there', () => {
    // Blank until LOADING_DELAY_MS: no text, no buttons.
    expect(pageText()).toBe('');
    expect(document.querySelectorAll('button')).toHaveLength(0);
    vi.advanceTimersByTime(LOADING_DELAY_MS - 1);
    send({ v: 1, t: 'hana:approve-close' }, ENV.vaultOrigin, vaultFrame);
    expect(win.closed).toBe(true);
    expect(page.state).toBe('closed');
    expect(pageText()).toBe('');
    // Closed: a request arriving after can't be shown or approved, and nothing more is posted.
    send(evmRequest(), ENV.vaultOrigin, vaultFrame);
    vi.advanceTimersByTime(ADOPT_TIMEOUT_MS * 2);
    expect(primary()).toBeNull();
    expect(results()).toEqual([]);
  });

  it(`says it is loading after ${LOADING_DELAY_MS} ms; with no request in ${ADOPT_TIMEOUT_MS} ms it says bye and closes`, () => {
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(pageText()).toContain('Loading the request');
    vi.advanceTimersByTime(ADOPT_TIMEOUT_MS - LOADING_DELAY_MS - 1);
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(results()).toEqual([{ v: 1, t: 'hana:approve-bye' }]);
    expect(win.closed).toBe(true);
  });

  it('a request on screen when the vault says close is not answered (the vault already settled it)', () => {
    send(evmRequest(), ENV.vaultOrigin, vaultFrame);
    send({ v: 1, t: 'hana:approve-close' }, ENV.vaultOrigin, vaultFrame);
    expect(win.closed).toBe(true);
    win.dispatch('pagehide');
    expect(results()).toEqual([]);
  });

  it('without an opener (the partner page cut it off) it shows an error', () => {
    page.stop();
    resetDom();
    win = new FakeWindow('/approve', `?from=partner&v=${FRAME}`);
    page = startApprovePage({ win, env: ENV, isGesture: () => true });
    expect(page.state).toBe('error');
  });

  describe('hana:approve-wait: a sign-in is still loading the wallet (quiet sign-in piece 2, D1009)', () => {
    const wait = (state: string, origin = ENV.vaultOrigin, source: unknown = vaultFrame) => send({ v: 1, t: 'hana:approve-wait', state }, origin, source);
    const acks = () => results().filter((m) => m.t === 'hana:approve-waiting');

    it('loading: says “Almost ready…” with no button and no request data, tells the vault, and holds the adopt timeout', () => {
      wait('loading');
      expect(page.state).toBe('signin-wait');
      expect(pageText()).toBe(WAIT_TEXT.loading);
      expect(document.querySelectorAll('button, a, input')).toHaveLength(0);
      expect(document.querySelector('[role="status"]')?.getAttribute('aria-busy')).toBe('true');
      expect(acks()).toEqual([{ v: 1, t: 'hana:approve-waiting' }]);
      expect(vaultFrame.postMessage.mock.calls.at(-1)![1]).toBe(ENV.vaultOrigin);
      // Long past the adopt timeout and the loading words' delay: still open, still the wait.
      vi.advanceTimersByTime(ADOPT_TIMEOUT_MS * 10);
      expect(win.closed).toBe(false);
      expect(pageText()).toBe(WAIT_TEXT.loading);
      expect(results().some((m) => m.t === 'hana:approve-bye')).toBe(false);
    });

    it('slow: says “Taking a bit longer…”, still nothing to press', () => {
      wait('loading');
      wait('slow');
      expect(pageText()).toBe(WAIT_TEXT.slow);
      expect(document.querySelectorAll('button, a, input')).toHaveLength(0);
      expect(win.closed).toBe(false);
    });

    it('done: the adopt timeout runs from that moment; with no request it says bye and closes', () => {
      wait('loading');
      vi.advanceTimersByTime(60_000);
      wait('done');
      vi.advanceTimersByTime(ADOPT_TIMEOUT_MS - 1);
      expect(win.closed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(results().at(-1)).toEqual({ v: 1, t: 'hana:approve-bye' });
      expect(win.closed).toBe(true);
    });

    it('done without a wait before it changes nothing (the adopt timeout is the one from the start)', () => {
      vi.advanceTimersByTime(ADOPT_TIMEOUT_MS - 10);
      wait('done');
      vi.advanceTimersByTime(10);
      expect(win.closed).toBe(true);
    });

    it('the guard’s delay starts when the request is drawn, not when the window opened or began to wait', () => {
      wait('loading');
      // The person moves the mouse and waits well over the guard's delay on the wait screen.
      vi.advanceTimersByTime(GUARD_DELAY_MS * 20);
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
      wait('done');
      send(evmRequest(), ENV.vaultOrigin, vaultFrame);
      expect(page.state).toBe('request');
      expect(primary()?.disabled).toBe(true);
      // A move and a click at once, and at any time short of the delay since the request was drawn: nothing.
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
      click(primary());
      vi.advanceTimersByTime(GUARD_DELAY_MS - 1);
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
      expect(primary()?.disabled).toBe(true);
      click(primary());
      expect(results().filter((m) => m.t === 'hana:approve-result')).toEqual([]);
      // The delay since the draw has passed, then a move, then a click: approved.
      vi.advanceTimersByTime(1);
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
      expect(primary()?.disabled).toBe(false);
      click(primary());
      expect(results().filter((m) => m.t === 'hana:approve-result')).toMatchObject([{ approved: true }]);
    });

    it('a request that arrives during the wait is drawn as usual, under the same guard', () => {
      wait('loading');
      send(evmRequest(), ENV.vaultOrigin, vaultFrame);
      expect(page.state).toBe('request');
      expect(pageText()).not.toContain(WAIT_TEXT.loading);
      expect(primary()?.disabled).toBe(true);
      // The held timeout is gone with the wait: the request stays on show.
      vi.advanceTimersByTime(WAIT_HOLD_MS + ADOPT_TIMEOUT_MS);
      expect(win.closed).toBe(false);
    });

    it('never over a request, and never after one: the wait message is ignored once anything was drawn', () => {
      send(evmRequest(), ENV.vaultOrigin, vaultFrame);
      const shown = pageText();
      wait('loading');
      wait('slow');
      expect(page.state).toBe('request');
      expect(pageText()).toBe(shown);
      expect(acks()).toEqual([]);
      arm();
      click(primary());
      expect(page.state).toBe('waiting');
      wait('loading');
      expect(page.state).toBe('waiting');
      expect(pageText()).not.toContain(WAIT_TEXT.loading);
      expect(acks()).toEqual([]);
    });

    it('only from the adopted vault: the partner page, another frame and another origin are ignored', () => {
      wait('loading', ENV.vaultOrigin, partner);
      wait('loading', ENV.vaultOrigin, remoteWindow());
      wait('loading', EVIL, vaultFrame);
      expect(page.state).toBe('connecting');
      expect(acks()).toEqual([]);
      vi.advanceTimersByTime(ADOPT_TIMEOUT_MS);
      expect(win.closed).toBe(true);
    });

    it('a malformed wait (an unknown state, extra fields such as request data) is ignored', () => {
      wait('failed');
      send({ v: 1, t: 'hana:approve-wait', state: 'loading', bytes: new Uint8Array(4), appName: 'x' }, ENV.vaultOrigin, vaultFrame);
      send({ v: 1, t: 'hana:approve-wait' }, ENV.vaultOrigin, vaultFrame);
      expect(page.state).toBe('connecting');
      expect(acks()).toEqual([]);
    });

    it('hana:approve-close during the wait (the sign-in failed) closes the window without a word', () => {
      wait('loading');
      const before = results().length;
      send({ v: 1, t: 'hana:approve-close' }, ENV.vaultOrigin, vaultFrame);
      expect(win.closed).toBe(true);
      expect(results()).toHaveLength(before);
    });

    it(`a vault that goes away without a word: the window closes itself after ${WAIT_HOLD_MS} ms at the latest`, () => {
      wait('loading');
      vi.advanceTimersByTime(WAIT_HOLD_MS - 1);
      expect(win.closed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(win.closed).toBe(true);
    });

    it('closing the window during the wait answers nothing (there is nothing to answer)', () => {
      wait('loading');
      const before = results().length;
      win.dispatch('pagehide');
      expect(results()).toHaveLength(before);
    });
  });
});

describe('/approve opened by the vault: hana:approve-wait is not for it (quiet sign-in piece 2, D1009)', () => {
  it('a window the vault’s own button opened ignores the wait message', () => {
    send({ v: 1, t: 'hana:approve-wait', state: 'loading' });
    expect(page.state).toBe('connecting');
    expect(results()).toEqual([]);
  });
});

describe('/approve opened by the vault: hana:approve-close', () => {
  it('closes at once on the vault’s close, and ignores one from anything else', () => {
    send({ v: 1, t: 'hana:approve-close' }, EVIL);
    send({ v: 1, t: 'hana:approve-close' }, ENV.vaultOrigin, remoteWindow());
    expect(win.closed).toBe(false);
    send({ v: 1, t: 'hana:approve-close' });
    expect(win.closed).toBe(true);
    expect(results()).toEqual([]);
  });
});

describe('/approve: "Approved" only on the vault’s word; "Not approved" only on its rejected or with no vault; "Still checking" on silence (D1054, D1055)', () => {
  const FRAME = `hana-vault-${'c'.repeat(32)}`;
  /** Starts the window in the given opener mode and build switch (D1049 reject-first, off and on). */
  function startIn(mode: 'vault' | 'partner', rejectMainOnRed: boolean): { opener: RemoteWindow } {
    page.stop();
    resetDom();
    const env = { ...ENV, ...(rejectMainOnRed ? { rejectMainOnRed: true as const } : {}) };
    if (mode === 'vault') {
      win = new FakeWindow('/approve');
      vault = remoteWindow();
      win.opener = asWindow(vault);
      page = startApprovePage({ win, env, isGesture: () => true });
      win.dispatch('focus');
      return { opener: vault };
    }
    win = new FakeWindow('/approve', `?from=partner&v=${FRAME}`);
    const partner = remoteWindow();
    vault = remoteWindow({ parent: partner });
    partner.frames[FRAME] = vault;
    win.opener = asWindow(partner);
    page = startApprovePage({ win, env, isGesture: () => true });
    win.dispatch('focus');
    return { opener: partner };
  }
  const heading = () => document.querySelector('h1')?.textContent ?? '';
  const NOT_APPROVED = `${NOT_APPROVED_TEXT.heading}${NOT_APPROVED_TEXT.line}`;
  const confirms = () => send({ v: 1, t: 'hana:approve-confirms' });
  const answered = (id: string, outcome: 'approved' | 'rejected' | 'not_recorded') => send({ v: 1, t: 'hana:approve-answered', id, outcome });
  const wentAhead = () => ['Approved', 'Allowed'].includes(heading()) || /go back to/iu.test(pageText());

  it('the words are the Tech Lead’s of 2026-12-14', () => {
    expect(NOT_APPROVED_TEXT).toEqual({ heading: 'Not approved', line: 'This request took too long. Nothing was sent or approved.' });
    expect(STILL_CHECKING_TEXT).toEqual({ heading: 'Still checking', line: ['See ', '.'] });
    // D1064 reuses the consent screen's own lines, unchanged.
    expect(NOT_ALLOWED_TEXT).toEqual({ heading: 'Not allowed', line: 'Automatic approvals weren’t turned on.' });
  });

  describe('D1064: an Allow the vault could not save (not_recorded)', () => {
    const NOT_ALLOWED = `${NOT_ALLOWED_TEXT.heading}${NOT_ALLOWED_TEXT.line}`;
    for (const mode of ['vault', 'partner'] as const) {
      it(`(${mode}-opened) at once → "Not allowed. Automatic approvals weren’t turned on.", the same screen as Don't allow, with its countdown and Close now`, () => {
        startIn(mode, false);
        const r = consentRequest();
        send(r);
        confirms();
        arm();
        click(primary());
        expect(page.state).toBe('answering');
        answered(r.id, 'not_recorded');
        expect(heading()).toBe(NOT_ALLOWED_TEXT.heading);
        expect(pageText()).toContain(NOT_ALLOWED);
        expect(pageText()).not.toContain(NOT_APPROVED_TEXT.line);
        expect(wentAhead()).toBe(false);
        expect(document.querySelector('.countdown')?.textContent).toBe('Closing in 15 s');
        expect(document.querySelector('#approve-close')?.textContent).toBe('Close now');
        const shown = document.querySelector('section.answered')!.textContent;
        // Don't allow on another consent screen draws the very same words.
        const r2 = consentRequest();
        send(r2);
        arm();
        click(secondary());
        expect(document.querySelector('section.answered')!.textContent!.replace(/Closing in \d+ s/u, '')).toBe(shown!.replace(/Closing in \d+ s/u, ''));
      });
    }

    it(`a slow save: "Still checking" after ${ANSWER_WAIT_MS} ms, then not_recorded → Not allowed (never Allowed)`, () => {
      startIn('vault', false);
      const r = consentRequest();
      send(r);
      confirms();
      arm();
      click(primary());
      vi.advanceTimersByTime(ANSWER_WAIT_MS);
      expect(heading()).toBe(STILL_CHECKING_TEXT.heading);
      answered(r.id, 'not_recorded');
      expect(heading()).toBe(NOT_ALLOWED_TEXT.heading);
      // A later word for it changes nothing.
      answered(r.id, 'approved');
      expect(heading()).toBe(NOT_ALLOWED_TEXT.heading);
      vi.advanceTimersByTime(KEEP_OPEN_MS);
      expect(win.closed).toBe(true);
    });

    it('not_recorded for a sign request (never sent for one) → Not approved, never Approved', () => {
      startIn('vault', false);
      const r = evmRequest();
      send(r);
      confirms();
      arm();
      click(primary());
      answered(r.id, 'not_recorded');
      expect(heading()).toBe(NOT_APPROVED_TEXT.heading);
      expect(wentAhead()).toBe(false);
    });
  });

  for (const rejectMainOnRed of [false, true]) {
    const sw = `reject-first ${rejectMainOnRed ? 'on' : 'off'}`;
    for (const [what, req, words] of [
      ['Approve', evmRequest, 'Approved'],
      ['Allow', consentRequest, 'Allowed'],
    ] as const) {
      describe(`${what}, ${sw}`, () => {
        for (const mode of ['vault', 'partner'] as const) {
          it(`(${mode}-opened) waits for the vault’s word: nothing said until it comes; "approved" → ${words}`, () => {
            startIn(mode, rejectMainOnRed);
            const r = req();
            send(r);
            confirms();
            arm();
            click(primary());
            expect(results().at(-1)).toMatchObject({ id: r.id });
            expect(page.state).toBe('answering');
            expect(wentAhead()).toBe(false);
            expect([...document.querySelectorAll<HTMLButtonElement>('.actions.decide button')].every((b) => b.disabled)).toBe(true);
            // Another id's word is not this window's.
            answered(newRequestId(), 'approved');
            expect(page.state).toBe('answering');
            answered(r.id, 'approved');
            expect(heading()).toBe(words);
            expect(page.state).toBe('waiting');
            vi.advanceTimersByTime(ANSWER_WAIT_MS * 2);
            expect(heading()).toBe(words);
          });
        }

        it('"rejected" (too late, a mismatch, no longer on show) → Not approved, with its countdown and Close now', () => {
          startIn('vault', rejectMainOnRed);
          const r = req();
          send(r);
          confirms();
          arm();
          click(primary());
          answered(r.id, 'rejected');
          expect(pageText()).toContain(NOT_APPROVED);
          expect(heading()).toBe('Not approved');
          expect(wentAhead()).toBe(false);
          expect(document.querySelector('.countdown')?.textContent).toBe('Closing in 15 s');
          expect(document.querySelector('#approve-close')?.textContent).toBe('Close now');
          // A late "approved" for it changes nothing.
          answered(r.id, 'approved');
          expect(heading()).toBe('Not approved');
          vi.advanceTimersByTime(KEEP_OPEN_MS);
          expect(win.closed).toBe(true);
          expect(results().at(-1)).toEqual({ v: 1, t: 'hana:approve-bye' });
        });

        it(`no word within ${ANSWER_WAIT_MS} ms → "Still checking. See {App}." and it keeps waiting, never Not approved (D1055)`, () => {
          startIn('vault', rejectMainOnRed);
          const r = req();
          send(r);
          confirms();
          arm();
          click(primary());
          vi.advanceTimersByTime(ANSWER_WAIT_MS - 1);
          expect(page.state).toBe('answering');
          expect(heading()).not.toBe(STILL_CHECKING_TEXT.heading);
          vi.advanceTimersByTime(1);
          expect(heading()).toBe('Still checking');
          expect(pageText()).toBe('Still checkingSee Partner App.Close now');
          expect(page.state).toBe('answering');
          // However long the vault stays silent: no negative, no close, no bye.
          vi.advanceTimersByTime(10 * 60_000);
          expect(heading()).toBe('Still checking');
          expect(pageText()).not.toContain('Nothing was sent');
          expect(win.closed).toBe(false);
          expect(results().some((m) => m.t === 'hana:approve-bye')).toBe(false);
          // The vault wakes and took it: Approved / Allowed.
          answered(r.id, 'approved');
          expect(heading()).toBe(words);
        });

        it('still checking, then the vault’s own rejected → Not approved', () => {
          startIn('partner', rejectMainOnRed);
          const r = req();
          send(r);
          confirms();
          arm();
          click(primary());
          vi.advanceTimersByTime(ANSWER_WAIT_MS);
          expect(heading()).toBe('Still checking');
          answered(r.id, 'rejected');
          expect(heading()).toBe('Not approved');
          expect(pageText()).toContain(NOT_APPROVED);
        });

        it('an app whose name isn’t shown: "See this app."', () => {
          startIn('vault', rejectMainOnRed);
          send(req({ appName: `0x${'ab'.repeat(20)}` }));
          confirms();
          arm();
          click(primary());
          vi.advanceTimersByTime(ANSWER_WAIT_MS);
          expect(pageText()).toBe('Still checkingSee this app.Close now');
        });

        it('still checking: Close now (after its 1 s) says bye and closes, as on the other end screens', () => {
          startIn('vault', rejectMainOnRed);
          send(req());
          confirms();
          arm();
          click(primary());
          vi.advanceTimersByTime(ANSWER_WAIT_MS);
          const closeNow = document.querySelector<HTMLButtonElement>('#approve-close');
          expect(closeNow?.className).toBe('secondary jp-btn jp-btn-secondary');
          expect(document.querySelector('.countdown')).toBeNull();
          click(closeNow);
          expect(win.closed).toBe(false); // Close now takes a press only 1 s after it is shown
          vi.advanceTimersByTime(GUARD_DELAY_MS);
          click(document.querySelector('#approve-close'));
          expect(win.closed).toBe(true);
          expect(results().at(-1)).toEqual({ v: 1, t: 'hana:approve-bye' });
        });

        for (const mode of ['vault', 'partner'] as const) {
          it(`(${mode}-opened) the answer delivered, then the vault goes: never "Nothing was sent" (it may have signed); a late "approved" → ${words}`, () => {
            const { opener } = startIn(mode, rejectMainOnRed);
            const r = req();
            send(r);
            confirms();
            arm();
            click(primary());
            vi.advanceTimersByTime(ANSWER_WAIT_MS + VAULT_CHECK_MS * 5);
            expect(heading()).toBe('Still checking');
            if (mode === 'vault') opener.closed = true;
            else delete opener.frames[FRAME];
            vi.advanceTimersByTime(VAULT_CHECK_MS * 20);
            expect(heading()).toBe('Still checking');
            expect(pageText()).not.toContain('Nothing was sent');
            expect(win.closed).toBe(false);
            // Its word arriving late (a vault taken for gone too soon) still counts.
            if (mode === 'vault') opener.closed = false;
            else opener.frames[FRAME] = vault;
            answered(r.id, 'approved');
            expect(heading()).toBe(words);
          });
        }

        it('the vault going before the 3 s are up (after the answer was delivered): "Still checking" at once, never "Nothing was sent"', () => {
          const { opener } = startIn('partner', rejectMainOnRed);
          send(req());
          confirms();
          arm();
          click(primary());
          opener.closed = true;
          vi.advanceTimersByTime(VAULT_CHECK_MS);
          expect(heading()).toBe('Still checking');
          expect(document.querySelector('#approve-close')).not.toBeNull();
          vi.advanceTimersByTime(ANSWER_WAIT_MS * 10);
          expect(heading()).toBe('Still checking');
          expect(pageText()).not.toContain('Nothing was sent');
        });

        it('no vault at the press (nothing delivered) → Not approved; a late "approved" for it would still redraw', () => {
          const { opener } = startIn('vault', rejectMainOnRed);
          const r = req();
          send(r);
          confirms();
          arm();
          opener.closed = true;
          click(primary());
          expect(heading()).toBe('Not approved');
          opener.closed = false;
          answered(r.id, 'rejected');
          expect(heading()).toBe('Not approved');
          answered(newRequestId(), 'approved');
          expect(heading()).toBe('Not approved');
          answered(r.id, 'approved');
          expect(heading()).toBe(words);
        });

        it('a vault that never said it answers (an older vault): the answered screen at once, as before', () => {
          startIn('vault', rejectMainOnRed);
          send(req());
          arm();
          click(primary());
          expect(page.state).toBe('waiting');
          expect(heading()).toBe(words);
        });

        it('the next request arriving while it waits replaces the wait (and needs its own guarded press)', () => {
          startIn('vault', rejectMainOnRed);
          send(req());
          confirms();
          arm();
          click(primary());
          send(stellarRequest());
          expect(page.state).toBe('request');
          vi.advanceTimersByTime(ANSWER_WAIT_MS);
          expect(page.state).toBe('request');
          expect(primary()?.disabled).toBe(true);
        });

        it('the vault’s close while it waits closes the window', () => {
          startIn('vault', rejectMainOnRed);
          send(req());
          confirms();
          arm();
          click(primary());
          send({ v: 1, t: 'hana:approve-close' });
          expect(win.closed).toBe(true);
        });
      });
    }

    it(`Reject, ${sw}: "Rejected" at once, whatever the vault says (nothing is ever signed for it)`, () => {
      startIn('vault', rejectMainOnRed);
      const r = stellarRequest();
      send(r);
      confirms();
      click(secondary());
      expect(heading()).toBe('Rejected');
      expect(page.state).toBe('waiting');
      answered(r.id, 'rejected');
      expect(heading()).toBe('Rejected');
    });

    const GONE: [string, 'vault' | 'partner', (o: RemoteWindow) => void][] = [
      ['the vault that opened it closed (the partner page closed)', 'vault', (o) => void (o.closed = true)],
      ['posting to the vault throws', 'vault', () => vault.postMessage.mockImplementation(() => { throw new Error('gone'); })],
      ['the partner page that opened it closed', 'partner', (o) => void (o.closed = true)],
      ['the partner page navigated away (its vault frame is gone)', 'partner', (o) => void delete o.frames[FRAME]],
    ];
    for (const [name, mode, gone] of GONE) {
      for (const told of [true, false]) {
        it(`${name}, ${sw}, ${told ? 'a vault that answers' : 'an older vault'}: Approve and Allow say Not approved at once; Reject still says Rejected`, () => {
          for (const [req, press, expected] of [
            [evmRequest, () => click(primary()), 'Not approved'],
            [consentRequest, () => click(primary()), 'Not approved'],
            [stellarRequest, () => click(secondary()), 'Rejected'],
          ] as const) {
            const { opener } = startIn(mode, rejectMainOnRed);
            send(req());
            if (told) confirms();
            arm();
            gone(opener);
            press();
            expect(heading()).toBe(expected);
            expect(page.state).toBe('waiting');
            expect(wentAhead()).toBe(false);
            if (expected === 'Not approved') expect(pageText()).toContain(NOT_APPROVED);
          }
        });
      }
    }
  }
});

describe('/approve: the mainnet demo banner (D428, D429)', () => {
  const DEMO_NOW = Date.UTC(2026, 10, 10);
  const BASE_TX = { ...TX, chainId: '0x2105', value: '0x38d7ea4c68000' }; // 0.001 ETH: $8 at the table's $8,000
  const baseRequest = (over: Record<string, unknown> = {}) => evmRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest(BASE_TX)), context: { chainId: 8453 }, testApp: true, ...over });
  const pubnetRequest = (over: Record<string, unknown> = {}) => stellarRequest({ context: { networkPassphrase: STELLAR_MAINNET_PASSPHRASE }, testApp: true, ...over });
  const rpcAnswer = (result: string) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });
  let calls: string[];

  function startDemo(fetchFn: (url: string, init: RequestInit) => Promise<Response>): void {
    page.stop();
    resetDom();
    calls = [];
    win = new FakeWindow('/approve');
    vault = remoteWindow();
    win.opener = asWindow(vault);
    page = startApprovePage({
      win,
      env: ENV,
      isGesture: () => true,
      now: () => Date.now() - T0 + DEMO_NOW,
      fetch: (url, init) => {
        calls.push(url);
        return fetchFn(url, init);
      },
    });
    win.dispatch('focus');
  }
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
  };

  it('says what a Sodax bridge does: the amount, 1:1, the destination and the recipient the bytes name (D476)', async () => {
    startDemo(async () => rpcAnswer('0x0'));
    send(baseRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest({ ...BASE_TX, to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxBridgeDeposit(OTHER, EVM) })) }));
    expect(document.querySelector('.demo-bridge')?.textContent).toBe(`Moves 1 USDC from Base to Stellar. The same amount arrives. Receiver on Stellar: ${OTHER}`);
    expect(pageText()).toContain('This can move about');
    expect(pageText()).not.toContain('Journear can’t read this request');
  });

  it('names no recipient when the spoke `to` isn’t the signing address’s own hub wallet (D476)', () => {
    startDemo(async () => rpcAnswer('0x0'));
    send(baseRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest({ ...BASE_TX, to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data: sodaxBridgeDeposit(OTHER, EVM, `0x${'22'.repeat(20)}`) })) }));
    expect(document.querySelector('.demo-bridge')).toBeNull();
    expect(pageText()).not.toContain('Recipient on');
    expect(pageText()).not.toContain('This can move about');
  });

  const sodaxRequest = (data: string) => send(baseRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest({ ...BASE_TX, to: SODAX_ASSET_MANAGER_BASE, value: '0x0', data })) }));
  const OTHER_HUB_WALLET = `0x${'22'.repeat(20)}`;

  it('names a swap’s recipient from its own decoding of the bytes (D492)', () => {
    startDemo(async () => rpcAnswer('0x0'));
    sodaxRequest(sodaxSwapDeposit(OTHER, EVM));
    expect(document.querySelector('.demo-swap')?.textContent).toBe(`Swaps on Sodax. Receiver on Stellar: ${OTHER}`);
    expect(pageText()).toContain('This can move about');
    expect(document.querySelector('.demo-bridge')).toBeNull();
  });

  // Stage A1: a swap paying out on Solana or Sui names the receiver there in that network's own spelling, read from the
  // bytes (the vault has bound it to the session's own address before this window opened).
  it.each([
    ['Solana', 'solana', new Uint8Array(32).fill(7), (b: Uint8Array) => base58.encode(b)],
    ['Sui', 'sui', new Uint8Array(32).fill(7), (b: Uint8Array) => `0x${Buffer.from(b).toString('hex')}`],
  ] as const)('names a swap’s receiver on %s from its own decoding of the bytes', (name, to, bytes, spell) => {
    startDemo(async () => rpcAnswer('0x0'));
    sodaxRequest(sodaxEvmSwapDeposit('base', to, EVM, `0x${Buffer.from(bytes).toString('hex')}`));
    expect(document.querySelector('.demo-swap')?.textContent).toBe(`Swaps on Sodax. Receiver on ${name}: ${spell(bytes)}`);
    expect(minimumLine()?.textContent).toBe('Minimum you receive: 0.9 USDC');
    expect(pageText()).toContain('This can move about');
  });

  it('names no receiver on Solana for one of the wrong length, and no value', () => {
    startDemo(async () => rpcAnswer('0x0'));
    sodaxRequest(sodaxEvmSwapDeposit('base', 'solana', EVM, `0x${'07'.repeat(31)}`));
    expect(document.querySelector('.demo-swap')).toBeNull();
    expect(pageText()).not.toContain('This can move about');
  });

  // The hub assets and decimals pinned by packages/core/test/mainnet-demo.test.ts.
  const HUB = {
    eth: '0x70178089842be7f8e4726b33f0d1569db8021faa',
    baseUsdc: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C',
    baseEurc: '0x228615a4e0cb4cb1a8931605301661db2782adb8',
    xlm: '0x8ac68af223907fb1b893086601a3d99e00f2fa9d',
    stellarUsdc: '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2',
    stellarEurc: '0x93d5d2382f302fa78350c18b4df3ee0bd09b3945',
  };
  const minimumLine = () => document.querySelector('.demo-swap-minimum');
  const STELLAR_AM = 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3';
  const STELLAR_USDC_SAC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
  const hexScVal = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex.replace(/^0x/u, ''), 'hex'));
  /** A Stellar → Base swap deposit of 1 USDC with the SDK's hub calls, to `to` (the signer's own hub wallet by default). */
  function stellarSwapRequest(over: { outputToken?: string; minOutput?: bigint }, to = sodaxHubWalletOf('stellar', USER)) {
    const u128 = (n: bigint) => xdr.ScVal.scvU128(new xdr.UInt128Parts({ hi: xdr.Uint64.fromString('0'), lo: xdr.Uint64.fromString(n.toString()) }));
    const i128 = (n: bigint) => xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: xdr.Int64.fromString('0'), lo: xdr.Uint64.fromString(n.toString()) }));
    const addr = (a: string) => new Address(a).toScVal();
    const args = [addr(USER), addr(STELLAR_USDC_SAC), u128(10_000_000n), hexScVal(to), hexScVal(sodaxStellarSwapCalls(over))];
    const auth = sourceAuth(invocation(STELLAR_AM, 'transfer', args, [invocation(STELLAR_USDC_SAC, 'transfer', [addr(USER), addr(STELLAR_AM), i128(10_000_000n)])]));
    return pubnetRequest({ bytes: txBytes([Operation.invokeContractFunction({ contract: STELLAR_AM, function: 'transfer', args, auth: [auth] })], { soroban: sorobanData(), fee: '100000' }) });
  }

  it.each([
    ['XLM', HUB.xlm, 12_340_000n, 'Minimum you receive: 1.234 XLM'],
    ['USDC', HUB.stellarUsdc, 12_340_000n, 'Minimum you receive: 1.234 USDC'],
    ['EURC', HUB.stellarEurc, 12_340_000n, 'Minimum you receive: 1.234 EURC'],
  ] as const)('Base → Stellar: shows the minimum in %s, in its own decimals', (_name, outputToken, minOutput, text) => {
    startDemo(async () => rpcAnswer('0x0'));
    sodaxRequest(sodaxSwapDeposit(OTHER, EVM, { outputToken, minOutput }));
    expect(minimumLine()?.textContent).toBe(text);
    expect(minimumLine()?.children).toHaveLength(0);
  });

  it.each([
    ['ETH', HUB.eth, 1_234_000_000_000_000_000n, 'Minimum you receive: 1.234 ETH'],
    ['USDC', HUB.baseUsdc, 1_234_000n, 'Minimum you receive: 1.234 USDC'],
    ['EURC', HUB.baseEurc, 1_234_000n, 'Minimum you receive: 1.234 EURC'],
  ] as const)('Stellar → Base: shows the minimum in %s, in its own decimals', (_name, outputToken, minOutput, text) => {
    startDemo(async () => rpcAnswer('0x0'));
    send(stellarSwapRequest({ outputToken, minOutput }));
    expect(document.querySelector('.demo-swap')?.textContent).toMatch(/^Swaps on Sodax\. Receiver on Base: 0x/u);
    expect(minimumLine()?.textContent).toBe(text);
  });

  it.each([
    ['one stroop of Stellar USDC', () => sodaxRequest(sodaxSwapDeposit(OTHER, EVM, { minOutput: 1n })), 'Minimum you receive: 0.0000001 USDC'],
    ['one unit of Base USDC', () => send(stellarSwapRequest({ minOutput: 1n })), 'Minimum you receive: 0.000001 USDC'],
    ['one wei of ETH', () => send(stellarSwapRequest({ outputToken: HUB.eth, minOutput: 1n })), 'Minimum you receive: 0.000000000000000001 ETH'],
    ['zero', () => sodaxRequest(sodaxSwapDeposit(OTHER, EVM, { minOutput: 0n })), 'Minimum you receive: 0 USDC'],
  ] as const)('shows a very small minimum in full: %s', (_name, request, text) => {
    startDemo(async () => rpcAnswer('0x0'));
    request();
    expect(minimumLine()?.textContent).toBe(text);
  });

  it('shows no minimum when the popup’s checks fail, or for a request that isn’t a swap', () => {
    for (const request of [
      () => sodaxRequest(sodaxSwapDeposit(OTHER, EVM, { to: OTHER_HUB_WALLET })),
      () => sodaxRequest(sodaxSwapDeposit(OTHER, EVM, { creator: OTHER_HUB_WALLET })),
      () => sodaxRequest(sodaxSwapDeposit(OTHER, EVM, { outputToken: `0x${'33'.repeat(20)}` })),
      () => sodaxRequest(sodaxSwapDeposit(OTHER, EVM, { deadline: 0n })),
      () => send(stellarSwapRequest({}, OTHER_HUB_WALLET)),
      () => sodaxRequest(sodaxEmptyDeposit(EVM)),
      () => sodaxRequest(sodaxBridgeDeposit(OTHER, EVM)),
    ]) {
      startDemo(async () => rpcAnswer('0x0'));
      request();
      expect(minimumLine()).toBeNull();
      expect(pageText()).not.toContain('Minimum you receive');
    }
  });

  it.each([
    ['its spoke `to` isn’t the signing address’s own hub wallet', { to: OTHER_HUB_WALLET }],
    ['it was created for another hub wallet', { creator: OTHER_HUB_WALLET }],
  ] as const)('names no recipient and no value when %s (D492)', (_name, over) => {
    startDemo(async () => rpcAnswer('0x0'));
    sodaxRequest(sodaxSwapDeposit(OTHER, EVM, over));
    expect(document.querySelector('.demo-swap')).toBeNull();
    expect(pageText()).not.toContain('Recipient on');
    expect(pageText()).not.toContain('This can move about');
  });

  it('values a plain deposit to the signing address’s own hub wallet, and names no recipient (D492)', () => {
    startDemo(async () => rpcAnswer('0x0'));
    sodaxRequest(sodaxEmptyDeposit(EVM));
    expect(pageText()).toContain('This can move about');
    expect(document.querySelector('.demo-swap')).toBeNull();
    expect(document.querySelector('.demo-bridge')).toBeNull();
  });

  it('shows no value for a plain deposit to another hub wallet (D492)', () => {
    startDemo(async () => rpcAnswer('0x0'));
    sodaxRequest(sodaxEmptyDeposit(EVM, OTHER_HUB_WALLET));
    expect(pageText()).not.toContain('This can move about');
  });

  it('shows no bridge line for a plain send', () => {
    startDemo(async () => rpcAnswer('0x0'));
    send(baseRequest());
    expect(document.querySelector('.demo-bridge')).toBeNull();
  });

  it('shows the red banner with the value and the cap, then the balance, read only from Hana’s pinned Base endpoint', async () => {
    // 0.0005 ETH, 3 USDC and no EURC: $4 + $3.15.
    startDemo(async (_url, init) => {
      const body = JSON.parse(init.body as string) as { method: string; params: [{ to?: string }] };
      if (body.method === 'eth_getBalance') return rpcAnswer('0x1c6bf52634000');
      return rpcAnswer(body.params[0].to === '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' ? '0x2dc6c0' : '0x0');
    });
    send(baseRequest());
    expect(pageText()).toContain(MAINNET_DEMO_BANNER);
    expect(pageText()).toContain('This can move about $8.01 with fees. Journear’s limit is $9.99 each time.');
    expect(pageText()).not.toContain(TEST_APP_NOTE);
    expect(document.querySelector('.mainnet-demo')?.getAttribute('role')).toBe('alert');
    await settle();
    expect(pageText()).toContain('This account holds about $7.15.');
    expect(new Set(calls)).toEqual(new Set(['https://mainnet.base.org']));
    // The request is still approvable as usual: the banner warns, it never blocks.
    arm();
    click(primary());
    expect(results().at(-1)).toMatchObject({ t: 'hana:approve-result', approved: true });
  });

  it('an Arbitrum request (piece F3, D1143) gets the banner, the value and the cap as on Base, the balance read only from Arbitrum’s pinned endpoint', async () => {
    startDemo(async () => rpcAnswer('0x0'));
    const arbitrum = { ...BASE_TX, chainId: '0xa4b1' };
    send(evmRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest(arbitrum)), context: { chainId: 42161 }, testApp: true, mainnetDemo: true }));
    expect(pageText()).toContain(MAINNET_DEMO_BANNER);
    expect(pageText()).toContain('This can move about $8.01 with fees. Journear’s limit is $9.99 each time.');
    await settle();
    expect(pageText()).toContain('This account holds about $0.00.');
    expect(new Set(calls)).toEqual(new Set(['https://arb1.arbitrum.io/rpc']));
  });

  it('the test-app badge (2026-12-08) never replaces the banner: a real-money request keeps it, its why line and every red and amber box, in view', async () => {
    startDemo(async () => rpcAnswer('0x0'));
    const inView = (sel: string) => [...document.querySelectorAll(sel)].filter((e) => !e.closest('details') && !e.closest('header'));
    const ALERT = '.jp-alert, .risk-box, [role="alert"]';
    const redAmber = () =>
      inView(ALERT)
        .filter((e) => !e.parentElement?.closest(ALERT) && !e.matches('.mainnet-demo') && e.matches('.jp-alert-danger, .danger-box, .jp-alert-warning, .warning-box'))
        .map((e) => e.textContent);
    // Base (EVM) and Stellar's public network, the demo flag on and off (the banner is the popup's own reading).
    const without = (r: Req, key: string): Req => Object.fromEntries(Object.entries(r).filter(([k]) => k !== key)) as Req;
    for (const make of [baseRequest, pubnetRequest]) {
      send(without(make(), 'testApp'));
      const live = redAmber();
      expect(document.querySelector('.mainnet-demo')).toBeNull();
      for (const demoFlag of [true, false]) {
        send(demoFlag ? make({ mainnetDemo: true }) : make());
        await settle();
        const banner = inView('.mainnet-demo');
        expect(banner).toHaveLength(1);
        expect(banner[0]?.getAttribute('role')).toBe('alert');
        expect(banner[0]?.classList.contains('jp-alert-danger')).toBe(true);
        expect(banner[0]?.querySelector('p.danger.takeover')?.textContent).toBe(MAINNET_DEMO_BANNER);
        expect([...banner[0]!.querySelectorAll('p.muted')].map((p) => p.textContent)).toContain(MAINNET_DEMO_WHY);
        // Every other red and amber box as for a live app, word for word.
        expect(redAmber()).toEqual(live);
        // The badge says what kind of app this is (the demo only when it is on: after the security review of PR 232);
        // nothing in the fold repeats the banner.
        expect(document.querySelector('header .test-app-badge .sr-only')?.textContent).toBe(demoFlag ? TEST_APP_BADGE.name.demo : TEST_APP_BADGE.name.notOnlyTest);
        expect(document.querySelector('p.test-app-details')).toBeNull();
        expect(pageText()).not.toContain('test money only');
      }
    }
  });

  it('warns strongly when the wallet holds more than $10, and says “Balance unknown” when it can’t read it', async () => {
    startDemo(async () => rpcAnswer('0x2386f26fc10000')); // 0.01 ETH = $80 (and the same for "USDC")
    send(baseRequest());
    await settle();
    const warning = document.querySelector('.demo-balance');
    expect(warning?.textContent).toMatch(/^This account holds about \$\d+\.\d\d\. Keep less than \$10\.00 here and move the rest out\.$/u);
    expect(warning?.className).toContain('danger');

    startDemo(async () => new Response('nope', { status: 500 }));
    send(baseRequest());
    await settle();
    expect(pageText()).toContain('Couldn’t read the balance.');
  });

  it('reads a Stellar balance from Horizon, counting XLM and Circle’s USDC only', async () => {
    startDemo(
      async () =>
        new Response(
          JSON.stringify({
            balances: [
              { asset_type: 'native', balance: '3.5000000' },
              { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', balance: '2.0000000' },
              { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USER, balance: '1000.0000000' },
            ],
          }),
          { status: 200 },
        ),
    );
    send(pubnetRequest());
    expect(pageText()).toContain(MAINNET_DEMO_BANNER);
    await settle();
    expect(pageText()).toContain('This account holds about $5.60.');
    expect(calls).toEqual([`https://horizon.stellar.org/accounts/${USER}`]);
  });

  describe('with the vault’s prices (D436)', () => {
    const LIVE_PRICES = {
      atMs: DEMO_NOW,
      assets: {
        ETH: { usdMicros: '2251798500', source: 'live' },
        XLM: { usdMicros: '155400', source: 'live' },
        USDC: { usdMicros: '1048950', source: 'live' },
        EURC: { usdMicros: '1165500', source: 'live' },
        SOL: { usdMicros: '56112000', source: 'live' },
        SUI: { usdMicros: '1617000', source: 'live' },
        S: { usdMicros: '25935', source: 'live' },
        USDT: { usdMicros: '1049790', source: 'live' },
      },
    };
    // 0.0005 ETH, 3 USDC, no EURC: the same wallet as above, at the market.
    const balances = async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { method: string; params: [{ to?: string }] };
      if (body.method === 'eth_getBalance') return rpcAnswer('0x1c6bf52634000');
      return rpcAnswer(body.params[0].to === '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' ? '0x2dc6c0' : '0x0');
    };

    it('shows the request’s value and the balance at those prices', async () => {
      startDemo(balances);
      send(baseRequest({ demoPrices: LIVE_PRICES }));
      // 0.001 ETH at $2,251.7985, plus the 100,000 wei fee: $2.2517985…
      expect(pageText()).toContain('This can move about $2.26 with fees. Journear’s limit is $9.99 each time.');
      await settle();
      expect(pageText()).toContain('This account holds about $4.28.');
    });

    it('warns about the balance at those prices, not the table’s', async () => {
      startDemo(async (_url, init) => {
        const body = JSON.parse(init.body as string) as { method: string };
        return rpcAnswer(body.method === 'eth_getBalance' ? '0x6a94d74f430000' : '0x0'); // 0.03 ETH: $67.55 at the market, $240 at the table
      });
      send(baseRequest({ demoPrices: LIVE_PRICES }));
      await settle();
      expect(document.querySelector('.demo-balance')?.textContent).toBe('This account holds about $67.56. Keep less than $10.00 here and move the rest out.');
    });

    it.each([
      ['a book outside the band', { ...LIVE_PRICES, assets: { ...LIVE_PRICES.assets, ETH: { usdMicros: '900000000', source: 'live' } } }],
      ['an old book that is malformed', { ...LIVE_PRICES, atMs: 'soon' }],
    ])('falls back to the fixed table for %s: the highest value it could show', async (_name, book) => {
      startDemo(balances);
      send(baseRequest({ demoPrices: book }));
      expect(pageText()).toContain('This can move about $8.01');
      await settle();
      expect(pageText()).toContain('This account holds about $7.15.');
    });

    it('takes a book older than the vault’s limit: the vault checks the age, this page’s clock may be off', () => {
      startDemo(balances);
      send(baseRequest({ demoPrices: { ...LIVE_PRICES, atMs: DEMO_NOW - 3_600_000 } }));
      expect(pageText()).toContain('This can move about $2.26');
    });
  });

  it('shows no banner (and reads nothing) for a test network or a live app', async () => {
    startDemo(async () => rpcAnswer('0x0'));
    send(evmRequest({ testApp: true }));
    send(baseRequest({ testApp: undefined }));
    await settle();
    expect(pageText()).not.toContain(MAINNET_DEMO_BANNER);
    expect(calls).toEqual([]);
  });
});

describe('/approve: the user’s own addresses from the vault (Sodax rows piece B)', () => {
  const OWN = { evm: EVM, stellar: USER };
  /** What the window shows, with the request's id (the only per-request text) taken out. */
  const shown = (r: Req) => {
    page.stop();
    resetDom();
    start();
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    send(r);
    return document.body.innerHTML.split(r.id).join('<id>');
  };

  it('takes them from the vault beside an EVM or Stellar transaction whose address is the signing chain’s own', () => {
    send(evmRequest({ ownAddresses: OWN }));
    expect(page.state).toBe('request');
    expect(page.ownAddresses).toEqual(OWN);
    send(stellarRequest({ ownAddresses: OWN }));
    expect(page.ownAddresses).toEqual(OWN);
  });

  it('changes nothing on screen yet: the same window with them or without them (the rows come with piece C)', () => {
    const id = newRequestId();
    const evmWith = shown(evmRequest({ id, ownAddresses: OWN }));
    expect(evmWith).toBe(shown(evmRequest({ id })));
    const stellarWith = shown(stellarRequest({ id, ownAddresses: OWN }));
    expect(stellarWith).toBe(shown(stellarRequest({ id })));
  });

  it('is no part of what is approved: Approve sends the same digest with them or without them', () => {
    const r = evmRequest({ ownAddresses: OWN });
    send(r);
    arm();
    click(primary());
    expect(results()[0]).toMatchObject({ t: 'hana:approve-result', id: r.id, approved: true, digest: approvalDigest(digestInput(r)) });
  });

  it.each([
    ['another EVM address than the request’s', { evm: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB', stellar: USER }, evmRequest],
    ['a Stellar contract in place of the account', { evm: EVM, stellar: POOL }, stellarRequest],
    ['another Stellar account than the request’s', { evm: EVM, stellar: OTHER }, stellarRequest],
    ['the EVM address in lowercase', { evm: EVM.toLowerCase(), stellar: USER }, evmRequest],
    ['an extra key', { ...OWN, near: 'a'.repeat(64) }, evmRequest],
  ] as const)('a mismatched or malformed pair (%s): the request isn’t shown, nothing is answered', (_, own, make) => {
    send(make({ ownAddresses: own }));
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(page.state).toBe('connecting');
    expect(primary()).toBeNull();
    expect(page.ownAddresses).toBeNull();
    expect(results()).toEqual([]);
  });

  it('on anything but an EVM or Stellar transaction: the request isn’t shown', () => {
    send(evmRequest({ kind: 'personal_sign', bytes: utf8('hello'), context: {}, ownAddresses: OWN }));
    expect(page.state).toBe('connecting');
  });

  it('from another origin or window than the vault: ignored', () => {
    const r = evmRequest({ ownAddresses: OWN });
    send(r, EVIL);
    send(r, ENV.authOrigin);
    send(r, ENV.vaultOrigin, remoteWindow());
    expect(page.state).toBe('connecting');
    expect(page.ownAddresses).toBeNull();
  });

  it('an older vault sends none: the request is shown as today and the window reads no addresses', () => {
    send(evmRequest());
    expect(page.state).toBe('request');
    expect(page.ownAddresses).toBeNull();
  });

  it('belongs to its request only: a next request without them has none', () => {
    send(evmRequest({ ownAddresses: OWN }));
    expect(page.ownAddresses).toEqual(OWN);
    send(evmRequest());
    expect(page.ownAddresses).toBeNull();
  });

  it('a newer vault field this window doesn’t know drops the request, as an older window drops ownAddresses (fail closed)', () => {
    send(evmRequest({ ownAddresses: OWN, somethingNewer: true }));
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(page.state).toBe('connecting');
    expect(results()).toEqual([]);
  });
});
