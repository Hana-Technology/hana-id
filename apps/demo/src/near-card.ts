// The NEAR card: the user's implicit account, a gasless write to the demo guestbook (activate, sign a NEP-366 delegate
// action, relay), the guestbook's latest messages, and NEP-413 and transaction signing. Written the way
// docs/integration.md section 8 tells partners to do it.
//
// The popup rule (section 8, "Call the SDK directly in your click handler"): a signing call opens Hana's approval
// window only while the click's user activation lasts, so the click must reach `signDelegateAction` before any await.
// Everything the request needs from NEAR (the account's existence, the key's nonce, the latest final block) is
// therefore read before the click: when the card appears, again when the user focuses or types in the message box
// (which also activates a new account), and every REFRESH_MS while they're interested. A click with a fresh read
// (PREP_MAX_AGE_MS) builds the bytes and signs synchronously. Without one (the first seconds, a slow RPC, an expired
// read), the click calls `hana.prepareApproval()` first, which opens the window inside the click, then reads, then
// signs into that window; if reading fails, the ticket is cancelled.
import type { ApprovalTicket, NearActivateResult } from '@hana-id/web';
import type { DemoConfig } from './config.ts';
import { type DemoAction, SignedOutMeanwhile, activationFailure, errorInfo, relayTransaction } from './errors.ts';
import {
  type AccessKeyState,
  type FetchLike,
  GUESTBOOK_LIST_LIMIT,
  GUESTBOOK_MAX_CHARS,
  NearRpc,
  SETTLING_HINT_MS,
  TX_FEE_RESERVE,
  addMessageDelegate,
  addMessageTransaction,
  checkGuestbookText,
  delegateNonce,
  displayText,
  formatNear,
  nearPageError,
  parseMessages,
  scalarCount,
  shortAccount,
  transactionNonce,
  trimLikeRust,
} from './near.ts';
import type { DemoClient, RunOptions } from './page.ts';
import { shorten } from './requests.ts';
import { type ResultFact, resultItem } from './result.ts';
import type { ToastTone } from './toast.ts';

/** Every NEAR action asks in Journear's window (D1029). */
const WINDOW: RunOptions = Object.freeze({ window: true });

/** How old a read of the key and block may be for a click to sign at once. */
export const PREP_MAX_AGE_MS = 60_000;
/** How often the reads are renewed while the user is interested (focused or typed within INTEREST_MS). */
export const REFRESH_MS = 30_000;
const INTEREST_MS = 5 * 60_000;
const BACKGROUND_GAP_MS = 5_000;
/** How long activate and relay are retried while the account isn't in Hana's wallet directory yet. */
export const UNRECORDED_WAIT_MS = 20_000;
/**
 * The API's answer (HTTP 409, `retryable`) while the vault hasn't recorded the user's NEAR account in the wallet directory
 * yet. The only one: the API never sends the `near_account_unknown` an earlier draft named (D788).
 */
const UNRECORDED_REASON = 'near_account_unrecorded';
/** Refusals that mean the card's last read of the key or the height is behind (the vault's and the relayer's). */
const STALE_READ_REASONS: ReadonlySet<string> = new Set(['near_delegate_nonce_used', 'near_delegate_nonce_stale', 'near_delegate_nonce_too_large', 'near_delegate_expiry', 'delegate_nonce_used', 'delegate_nonce_too_large', 'delegate_expired', 'block_height_too_far']);
/** How many times activate and relay are retried while the relayer answers `relayer_busy` (503). */
const BUSY_RETRIES = 2;
/** How long the card waits for a new account to show its key after activation (1 s per try). */
const ACTIVATION_TRIES = 10;

/** NEP-413's demo message: harmless to sign, proves the account only to whoever checks the nonce. */
export const NEAR_TEST_MESSAGE = 'Journear Passport demo (test networks): signing in with NEAR. This signature moves nothing.';
/** The text "Sign a transaction" uses when the message box holds no valid message. */
export const DEFAULT_TX_TEXT = 'Hello from Journear Passport (a signed NEAR transaction)';

/**
 * D889: the network's name on a label, as the approval window names it ("NEAR test network"); in a sentence the demo
 * says "NEAR’s test network", as the stamps site does.
 */
export const NEAR_NETWORK_LABEL = 'NEAR test network';

/**
 * D889: before the one automatic second approval after `delegate_nonce_used`, the card reads the guestbook: this
 * account's message with the same text is already there (another tab, a reload), so nothing more is asked.
 */
export const ALREADY_IN_GUESTBOOK = 'Your message is already in the guestbook.';

export const STAGES = {
  reading: 'Reading your NEAR account…',
  activating: 'Setting up your account… this takes a few seconds the first time.',
  /** D941: the first write right after this page created the account (the approval shows once it is set up). */
  settling: 'Setting up your account… this takes a few seconds the first time. Then approve your message in the Journear Passport window.',
  approving: 'Waiting for your approval in the Journear Passport window…',
  relaying: 'Sending it. Journear pays the network fee…',
  retrying: 'Another request took this one’s place. The demo is preparing a new one: approve it once more in the Journear Passport window…',
} as const;

/**
 * D881 (decided by the Tech Lead 2026-11-19: "change the guestbook one to match the check in card"): a written guestbook
 * message, in the gas-free check-in card's words. Journear's NEAR relay sent it and paid the fee; the first write after
 * this page created the account says so too.
 */
export const guestbookDone = (created: boolean): string =>
  `Written to the guestbook on NEAR’s test network.${created ? ' Your NEAR account was created for it.' : ''} Journear paid the network fee, so it cost you nothing.`;

export interface NearCardDeps {
  config: DemoConfig;
  client: Pick<DemoClient, 'near' | 'prepareApproval'>;
  fetch: FetchLike;
  /** Wall-clock ms. */
  clock: () => number;
  copy: (text: string) => Promise<void>;
  random: (n: number) => Uint8Array;
  /** NEP-413's recipient: this page's host. */
  recipient: string;
  sleep: (ms: number) => Promise<void>;
  /**
   * The page's one-request-at-a-time runner (synchronous up to the task's first await); errors go to `box`. Every NEAR
   * action asks in Journear's window (`window: true`): *Sign out* stays clickable until it has answered (D1029).
   */
  run: (action: DemoAction, task: () => Promise<void>, box?: string, options?: RunOptions) => void;
  /**
   * The window has answered (the signature is back): throws when the page's own sign-out started meanwhile (nothing
   * is sent or shown), else *Sign out* waits for the rest of the request (the send).
   */
  answered: () => void;
  /** The request asks in the window again (a second approval): *Sign out* is clickable again. */
  asking: () => void;
  /** The request's send has returned (only reads are left): *Sign out* is clickable again. */
  sent: () => void;
  /** Whether the page's own sign-out started while the running request ran: it ends with no words in the card. */
  endedBySignOut: () => boolean;
  /**
   * Resolves once the wallet that is loading is there (`hana.walletReady()`), with "Almost ready…" on the button
   * `buttonId` meanwhile; rejects when that sign-in ends without a wallet (the page says why).
   */
  whenWallet: (buttonId: string) => Promise<void>;
  /** Whether the sign-in window has closed and the wallet is on its way (the page looks signed in). */
  loading: () => boolean;
  /** A transient result (the page's toasts). */
  toast: (tone: ToastTone, title: string, body?: string) => void;
  showError: (action: DemoAction, e: unknown, box?: string) => void;
  plainMessage: (e: unknown, action: DemoAction) => string;
}

export interface NearCard {
  /**
   * Shows or hides the card. `in`: for the session's NEAR account. `loading`: the wallet is on its way: the guestbook
   * is read and the form and buttons work (an action waits for the wallet), with no account to show yet. `out`:
   * hidden. `pending`: a request is running.
   */
  render(state: 'in' | 'loading' | 'out', pending: boolean): void;
}

/** What the card read from NEAR for one account. */
interface Prep {
  accountId: string;
  /** null: the account (or its key) isn't on testnet yet. */
  key: AccessKeyState | null;
  height: bigint;
  hash: string;
  balance: bigint;
  at: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}


export function startNearCard(deps: NearCardDeps): NearCard {
  const { config, client: c, clock } = deps;
  const guestbook = config.near.guestbook;
  const explorer = config.near.explorer;
  const rpc = new NearRpc([config.near.rpcUrl, ...(config.near.rpcFallbackUrl ? [config.near.rpcFallbackUrl] : [])], deps.fetch);

  let shownFor: string | null = null;
  /** The card is on show for a wallet that is still loading (the guestbook was read for it). */
  let shownEarly = false;
  let prep: Prep | null = null;
  let reading: { accountId: string; promise: Promise<Prep> } | null = null;
  /** Accounts known to exist on testnet this session (a key was read, or activate answered). */
  const activated = new Set<string>();
  const activating = new Map<string, Promise<NearActivateResult>>();
  /** D889: errors of `hana.near.activate`, so the write tells them apart from the relay's (nothing was signed yet). */
  const activationErrors = new WeakSet<object>();
  /** Accounts this page's activation created, until their first write says so. */
  const justCreated = new Set<string>();
  /** When this page's activation created each account (D941's settling line, for SETTLING_HINT_MS). */
  const createdAt = new Map<string, number>();
  /** The highest nonce this page signed per account, so a second write before the next read still goes up. */
  const lastNonce = new Map<string, bigint>();
  let interestAt = -Infinity;
  let listToken = 0;

  const input = el<HTMLInputElement>('near-text');

  // ---- reads ----

  async function read(accountId: string): Promise<Prep> {
    const publicKey = c.near.publicKey;
    if (publicKey === null) throw nearPageError('near_page_rpc_failed', 'No NEAR key');
    const [key, block, balance] = await Promise.all([rpc.accessKey(accountId, publicKey), rpc.finalBlock(), rpc.balance(accountId)]);
    const p: Prep = { accountId, key, height: block.height, hash: block.hash, balance, at: clock() };
    if (key) activated.add(accountId);
    if (c.near.accountId === accountId) {
      prep = p;
      renderBalance();
    }
    return p;
  }

  /** One read at a time per account. */
  function refresh(accountId: string): Promise<Prep> {
    if (reading?.accountId === accountId) return reading.promise;
    const promise = read(accountId).finally(() => {
      if (reading?.promise === promise) reading = null;
    });
    reading = { accountId, promise };
    return promise;
  }

  const fresh = (accountId: string): Prep | null => (prep !== null && prep.accountId === accountId && clock() - prep.at < PREP_MAX_AGE_MS ? prep : null);

  /**
   * Retries `call` while Hana's API answers `near_account_unrecorded` (HTTP 409: the vault records the user's NEAR
   * account in Hana's wallet directory in the background after login, within about 15 s), for UNRECORDED_WAIT_MS
   * with a growing pause, and up to BUSY_RETRIES times while it answers `relayer_busy` (503); then the last refusal
   * stands. Safe for relay too: a refused relay sent nothing.
   */
  async function whileUnrecorded<T>(call: () => Promise<T>): Promise<T> {
    let waited = 0;
    let busy = 0;
    for (let pause = 500; ; pause = Math.min(pause * 2, 4000)) {
      try {
        return await call();
      } catch (e) {
        const reason = errorInfo(e).reason;
        const retry = reason === 'relayer_busy' ? busy++ < BUSY_RETRIES : reason === UNRECORDED_REASON && waited + pause <= UNRECORDED_WAIT_MS;
        if (!retry) throw e;
        waited += pause;
        await deps.sleep(pause);
      }
    }
  }

  /** hana.near.activate once per account and session (a failure is forgotten, so the next try asks again). */
  function activateOnce(): Promise<NearActivateResult> {
    const accountId = c.near.accountId!;
    let p = activating.get(accountId);
    if (!p) {
      p = whileUnrecorded(() => c.near.activate()).then(
        (r) => {
          activated.add(accountId);
          if (r.created) {
            justCreated.add(accountId);
            createdAt.set(accountId, clock());
          }
          return r;
        },
        (e: unknown) => {
          activating.delete(accountId);
          if (isObj(e)) activationErrors.add(e);
          throw e;
        },
      );
      activating.set(accountId, p);
    }
    return p;
  }

  /**
   * A read showing the account's key: activates a new account first. The relayer's answer carries the key's nonce and
   * the height it read them at, which serve as the read (the RPC may lag a block behind the new account); without
   * them, the card reads the RPC until the key shows.
   */
  async function ensureReady(accountId: string, stage: (text: string) => void): Promise<{ prep: Prep }> {
    let p = fresh(accountId) ?? (await refresh(accountId));
    if (p.key) return { prep: p };
    stage(STAGES.activating);
    const a = await activateOnce();
    if (typeof a.accessKeyNonce === 'string' && a.blockHeight !== undefined) {
      const height = BigInt(a.blockHeight);
      p = { ...p, key: { nonce: BigInt(a.accessKeyNonce), blockHeight: height, blockHash: p.hash }, height: height > p.height ? height : p.height, at: clock() };
      if (c.near.accountId === accountId) {
        prep = p;
        renderBalance();
      }
      return { prep: p };
    }
    for (let i = 0; i < ACTIVATION_TRIES && !p.key; i++) {
      if (i > 0 || !a.created) await deps.sleep(1000);
      p = await refresh(accountId);
    }
    if (!p.key) throw nearPageError('near_account_pending', 'The account has no key on testnet yet');
    return { prep: p };
  }

  /**
   * Background preparation (focus, typing, the timer): failures are left for the click to report. At most one start
   * per BACKGROUND_GAP_MS, so typing into a failing state doesn't call the RPC or the relayer on every key.
   */
  let backgroundAt = -Infinity;
  function prepareInBackground(activate: boolean): void {
    const accountId = c.near.accountId;
    if (accountId === null || shownFor !== accountId || clock() - backgroundAt < BACKGROUND_GAP_MS) return;
    backgroundAt = clock();
    const task = activate && guestbook !== null ? ensureReady(accountId, () => {}) : refresh(accountId);
    task.catch(() => {});
  }

  // ---- rendering ----

  function stage(text: string | null): void {
    const s = el('near-stage');
    s.textContent = text ?? '';
    s.hidden = text === null;
  }

  function done(text: string | null, txHash?: string): void {
    el('near-done').hidden = text === null;
    el('near-done-text').textContent = text ?? '';
    const link = el<HTMLAnchorElement>('near-tx-link');
    link.hidden = !txHash || explorer === null;
    if (txHash && explorer) link.href = `${explorer}/txns/${encodeURIComponent(txHash)}`;
  }

  /**
   * A relay that timed out with its transaction sent (D788): not an error, it may still land. Text nodes only; the link
   * is the explorer's, with the hash (base58, checked by relayTransaction) encoded. null hides it.
   */
  function sentPending(txHash: string | null): void {
    const linked = txHash !== null && explorer !== null;
    el('near-pending').hidden = txHash === null;
    el('near-pending-text').textContent = txHash === null ? '' : linked ? 'Sent, still confirming:' : 'Sent, still confirming. The guestbook list shows it once it lands.';
    const link = el<HTMLAnchorElement>('near-pending-link');
    link.hidden = !linked;
    if (txHash !== null && explorer !== null) link.href = `${explorer}/txns/${encodeURIComponent(txHash)}`;
    else link.removeAttribute('href');
  }

  /** The message field's error (the design system's invalid field: red border, the error in place of the hint). */
  function hint(text: string | null): void {
    el('near-hint').textContent = text ?? '';
    el('near-hint').hidden = text === null;
    el('near-field').classList.toggle('is-invalid', text !== null);
    if (text === null) input.removeAttribute('aria-invalid');
    else input.setAttribute('aria-invalid', 'true');
  }

  /** What's wrong with the message box's text, in words, or null when the guestbook takes it. */
  function textProblem(): string | null {
    const check = checkGuestbookText(input.value);
    if (check.ok) return null;
    return check.reason === 'empty'
      ? 'Write a message first (1 to 200 characters).'
      : check.reason === 'too_long'
        ? `That is ${check.chars} characters: the guestbook takes at most 200.`
        : 'That text has a broken character the guestbook can’t store. Retype it.';
  }

  function clearCardError(): void {
    el('near-error').hidden = true;
    el('near-error-text').textContent = '';
  }

  function renderCount(): void {
    const n = scalarCount(trimLikeRust(input.value));
    const count = el('near-count');
    count.textContent = `${n} / ${GUESTBOOK_MAX_CHARS}`;
    count.classList.toggle('over', n > GUESTBOOK_MAX_CHARS);
  }

  function renderBalance(): void {
    const b = el('near-balance');
    const p = prep;
    if (!p || p.accountId !== c.near.accountId) {
      b.hidden = true;
      return;
    }
    b.hidden = false;
    b.textContent = p.key
      ? `Balance: ${formatNear(p.balance)} NEAR${p.balance < TX_FEE_RESERVE ? '. The guestbook write needs none.' : '.'}`
      : 'Not on NEAR’s test network yet: your first guestbook write creates it, at no cost to you.';
  }

  /** A signing result, newest first (result.ts): the facts as mono rows, then the explorer link when it was sent. */
  function result(label: string, facts: ResultFact[], note: string | null, ok: boolean, txHash?: string): void {
    const rows = [...facts];
    if (txHash && explorer) rows.push({ label: 'Explorer', value: 'View the transaction ↗', href: `${explorer}/txns/${encodeURIComponent(txHash)}` });
    el('near-results').prepend(resultItem({ title: label, ok, chain: { kind: 'near', name: NEAR_NETWORK_LABEL }, facts: rows, note }));
  }

  function renderMessages(list: ReturnType<typeof parseMessages>): void {
    const me = c.near.accountId;
    el('near-messages').replaceChildren(
      ...list.map((m) => {
        const mine = m.accountId === me;
        const meta = h('div', { class: 'meta' }, h('span', { class: 'author', title: m.accountId }, shortAccount(m.accountId)));
        if (mine) meta.append(h('span', { class: 'you' }, 'you'));
        meta.append(h('time', { datetime: new Date(m.timestampMs).toISOString() }, new Date(m.timestampMs).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })));
        return h('li', mine ? { class: 'mine' } : {}, meta, h('p', { class: 'text', dir: 'auto' }, displayText(m.text)));
      }),
    );
    el('near-book-status').textContent = list.length === 0 ? 'No messages yet. Be the first.' : '';
  }

  /** Reads the latest messages; with `expect`, retries a few times until that message shows (a fresh write). */
  async function loadList(expect?: { accountId: string; text: string }): Promise<void> {
    if (guestbook === null) return;
    const token = ++listToken;
    el('near-book-status').textContent = 'Reading the guestbook…';
    for (let attempt = 0; ; attempt++) {
      try {
        const list = parseMessages(await rpc.view(guestbook, 'get_messages', { limit: GUESTBOOK_LIST_LIMIT }));
        if (token !== listToken) return;
        const found = !expect || list.some((m) => m.accountId === expect.accountId && m.text === expect.text);
        if (found || attempt >= 3) {
          renderMessages(list);
          return;
        }
      } catch (e) {
        if (token !== listToken) return;
        if (!expect || attempt >= 3) {
          el('near-book-status').textContent = `Couldn’t read the guestbook. ${deps.plainMessage(e, 'near')}`;
          return;
        }
      }
      await deps.sleep(1500);
    }
  }

  // ---- actions ----

  /**
   * Runs `task` for the NEAR account. Signed in: at once, synchronously in the click (`held` is null). While the
   * wallet loads: the click opens Journear's approval window at once (`prepareApproval()`: it says "Almost ready…",
   * then shows the request), the card waits for the wallet with "Almost ready…" on the button, and the task goes on
   * with that window as `held`.
   */
  function begin(action: DemoAction, buttonId: string, task: (accountId: string, held: ApprovalTicket | null) => Promise<void>, box?: string): void {
    const now = c.near.accountId;
    if (now !== null) return deps.run(action, () => task(now, null), box, WINDOW);
    if (!deps.loading()) return;
    deps.run(
      action,
      async () => {
        const held = c.prepareApproval();
        try {
          await deps.whenWallet(buttonId);
          const accountId = c.near.accountId;
          if (accountId !== null) await task(accountId, held);
          else held.cancel();
        } catch (e) {
          // Closes the window if no request used it (nothing once one did).
          held.cancel();
          throw e;
        }
      },
      box,
      WINDOW,
    );
  }

  /** The gasless write. Synchronous up to signDelegateAction when the reads are fresh; else prepareApproval first. */
  function write(): void {
    if (guestbook === null) return;
    const check = checkGuestbookText(input.value);
    if (!check.ok) {
      hint(textProblem());
      input.focus();
      return;
    }
    hint(null);
    begin(
      'near',
      'near-write-button',
      async (accountId, held) => {
        done(null);
        sentPending(null);
        clearCardError();
        // D889: set once the relay is asked: before it, nothing of the message can have been sent.
        let relayStarted = false;
        try {
          let ready = fresh(accountId);
          if (ready === null || ready.key === null) {
            // Not prepared: Journear's window opens now, in the click, and the next signing call uses it.
            const ticket: ApprovalTicket = held ?? c.prepareApproval();
            try {
              stage(STAGES.reading);
              ({ prep: ready } = await ensureReady(accountId, stage));
              // D1029: signed out meanwhile: the window opened for this closes, nothing is asked of the vault.
              if (deps.endedBySignOut()) throw new SignedOutMeanwhile();
            } catch (e) {
              ticket.cancel();
              throw e;
            }
          }
          /** Builds, signs (the approval window) and relays one delegate action from `r`. */
          const signAndRelay = async (r: Prep, retry = false): Promise<string> => {
            const nonce = delegateNonce({ keyNonce: r.key!.nonce, blockHeight: r.height, lastSigned: lastNonce.get(accountId) });
            const delegateAction = addMessageDelegate({ accountId, guestbook, text: check.text, nonce, blockHeight: r.height });
            // D941: just created by this page: the approval shows once the new account is set up (a few seconds).
            const created = createdAt.get(accountId);
            // A retry keeps its own line through the second approval (never the settling line).
            stage(retry ? STAGES.retrying : created !== undefined && clock() - created < SETTLING_HINT_MS ? STAGES.settling : STAGES.approving);
            if (retry) deps.asking();
            // D1029: signed out before this approval (a second one, after the guestbook's read): nothing is asked.
            if (deps.endedBySignOut()) throw new SignedOutMeanwhile();
            const signing = c.near.signDelegateAction({ network: 'testnet', delegateAction });
            const { signedDelegateAction } = await signing;
            // D1029: signed out meanwhile: the signed action is dropped, never relayed. Else Sign out waits for the relay.
            deps.answered();
            lastNonce.set(accountId, nonce);
            stage(STAGES.relaying);
            relayStarted = true;
            return (await whileUnrecorded(() => c.near.relay({ network: 'testnet', signedDelegateAction }))).transactionHash;
          };
          let transactionHash: string;
          try {
            transactionHash = await signAndRelay(ready);
          } catch (e) {
            // The relayer holds the key at a higher nonce than this page read (another tab, or a chain read it hadn't
            // seen): read again, build above the relayer's nonce, and ask once more. NEAR requests are never signed
            // without the user's Approve, so this second request needs their click in Hana's window; at most once.
            const info = errorInfo(e);
            if (info.reason !== 'delegate_nonce_used') throw e;
            const held = isObj(e) && isObj(e.data) && typeof e.data.accessKeyNonce === 'string' ? BigInt(e.data.accessKeyNonce) : null;
            if (held !== null && held > (lastNonce.get(accountId) ?? 0n)) lastNonce.set(accountId, held);
            // D889: the request that took this one's place may have been this message (another tab, a reload): read the
            // guestbook once first. There: say so, no second approval. Not readable: no automatic retry (the error's
            // sentence says to check). Not there: one more approval, as before.
            let list: ReturnType<typeof parseMessages>;
            try {
              list = parseMessages(await rpc.view(guestbook, 'get_messages', { limit: GUESTBOOK_LIST_LIMIT }));
            } catch {
              throw e;
            }
            if (list.some((m) => m.accountId === accountId && m.text === check.text)) {
              stage(null);
              renderMessages(list);
              done(ALREADY_IN_GUESTBOOK);
              input.value = '';
              renderCount();
              prep = null;
              refresh(accountId).catch(() => {});
              return;
            }
            relayStarted = false;
            stage(STAGES.retrying);
            transactionHash = await signAndRelay(await refresh(accountId), true);
          }
          stage(null);
          // The first write after this page's activation (in the click or in the background) says so.
          const created = justCreated.delete(accountId);
          createdAt.delete(accountId);
          // D1029: signed out while it was relayed (Sign out is clickable again after SEND_WAIT_MS): it went through,
          // said after the sign-out in the card's own words (the card is gone).
          if (deps.endedBySignOut()) {
            deps.toast('success', guestbookDone(created));
            return;
          }
          // D881: the check-in card's words (gas-free-card.ts `GAS_FREE_TEXT.done`): Journear's NEAR relay paid the fee.
          done(guestbookDone(created), transactionHash);
          input.value = '';
          renderCount();
          refresh(accountId).catch(() => {});
          // Sent: only the list's read is left, and Sign out need not wait for it.
          deps.sent();
          await loadList({ accountId, text: check.text });
        } catch (e) {
          stage(null);
          // D1029: ended by the page's own sign-out: no words in the card (it is gone). Before the relay nothing was
          // sent: no words at all. After it, the message may be on NEAR: the card's sentence, in the page's box.
          if (e instanceof SignedOutMeanwhile) throw e;
          if (deps.endedBySignOut()) {
            if (!relayStarted) throw e;
            deps.showError('near', e);
            throw new SignedOutMeanwhile(true);
          }
          // D889: the activation failed (before any approval): words about the account, never "Sent, still confirming".
          if (!relayStarted && isObj(e) && activationErrors.has(e)) throw activationFailure(e);
          // The relayer gave up waiting (504 `timeout`, the transaction pending): it may still land, so look again. With
          // the transaction's hash that's no error: the card says it was sent and links to it.
          const reason = errorInfo(e).reason;
          if (reason === 'timeout' && relayStarted) {
            loadList({ accountId, text: check.text }).catch(() => {});
            const sent = relayTransaction(e);
            if (sent !== null) {
              sentPending(sent);
              return;
            }
          }
          // A nonce or expiry refusal: the read this page holds is behind, so the next click must not reuse it.
          if (reason !== null && STALE_READ_REASONS.has(reason)) {
            prep = null;
            refresh(accountId).catch(() => {});
          }
          throw e;
        }
      },
      'near-error',
    );
  }

  /** A real add_message transaction, signed; sent only when the account holds NEAR for its fee. */
  function signTransaction(): void {
    if (guestbook === null) return;
    const check = checkGuestbookText(input.value);
    const text = check.ok ? check.text : DEFAULT_TX_TEXT;
    const label = 'NEAR transaction (a message to the guestbook)';
    begin('sign', 'sign-near-tx', async (accountId, held) => {
      // D889: whether the approval came back, so a failure after it says "signed" (it was), not "not signed".
      let signed = false;
      try {
        let ready = fresh(accountId);
        if (ready === null) {
          const ticket = held ?? c.prepareApproval();
          try {
            ready = await refresh(accountId);
            // D1029: signed out meanwhile: the window opened for this closes, nothing is asked of the vault.
            if (deps.endedBySignOut()) throw new SignedOutMeanwhile();
          } catch (e) {
            ticket.cancel();
            throw e;
          }
        }
        const nonce = transactionNonce({ keyNonce: ready.key?.nonce ?? null, lastSigned: lastNonce.get(accountId) });
        const transaction = addMessageTransaction({ accountId, guestbook, text, nonce, blockHash: ready.hash });
        const r = await c.near.signTransaction({ network: 'testnet', transaction });
        // D1029: signed out meanwhile: the signed transaction is dropped, never sent. Else Sign out waits for the send.
        deps.answered();
        signed = true;
        if (ready.key !== null && ready.balance >= TX_FEE_RESERVE) {
          await rpc.sendTx(r.signedTransaction);
          lastNonce.set(accountId, nonce);
          // D1029: signed out while it was sent (after SEND_WAIT_MS): it went through, said after the sign-out.
          if (deps.endedBySignOut()) {
            deps.toast('success', `${label}: signed and sent`);
            return;
          }
          result(`${label}: signed and sent`, [{ label: 'Transaction hash', value: r.hash }], 'Your account paid the network fee.', true, r.hash);
          refresh(accountId).catch(() => {});
          deps.sent();
          await loadList();
          return;
        }
        result(
          `${label}: signed, not sent`,
          [
            { label: 'Signed transaction', value: shorten(r.signedTransaction, 24, 16) },
            { label: 'Transaction hash', value: r.hash },
          ],
          'Not sent: your NEAR account has no NEAR to pay the network fee. Use “Write to the guestbook (no NEAR needed)” above, where Journear pays the network fee.',
          true,
        );
      } catch (e) {
        // D1029: ended by the page's own sign-out: no entry (the card is gone). Before the send nothing was sent: no
        // words. After it (Sign out is clickable again after SEND_WAIT_MS) the card's sentence, in the page's box.
        if (e instanceof SignedOutMeanwhile) throw e;
        if (deps.endedBySignOut()) {
          if (!signed) throw e;
          deps.showError('sign', e);
          throw new SignedOutMeanwhile(true);
        }
        // After signing, only the send can fail (near.ts sendTx): definitely not run (`near_send_failed`), or unknown
        // (`near_send_unconfirmed`, also anything unexpected after the approval).
        const title = !signed ? 'not signed' : errorInfo(e).code === 'near_send_failed' ? 'signed, didn’t go through' : 'signed, not confirmed';
        result(`${label}: ${title}`, [], deps.plainMessage(e, 'sign'), false);
        throw e;
      }
    });
  }

  function signMessage(): void {
    const label = 'NEAR message (NEP-413)';
    begin('sign', 'sign-near-message', async () => {
      try {
        if (deps.endedBySignOut()) throw new SignedOutMeanwhile();
        const r = await c.near.signMessage({ message: NEAR_TEST_MESSAGE, recipient: deps.recipient, nonce: deps.random(32) });
        deps.answered();
        result(
          `${label}: signed`,
          [
            { label: 'Signature', value: r.signature },
            { label: 'Recipient', value: deps.recipient },
            { label: 'Account', value: shortAccount(r.accountId) },
            { label: 'Public key', value: shorten(r.publicKey, 16, 6) },
          ],
          null,
          true,
        );
      } catch (e) {
        if (!deps.endedBySignOut()) result(`${label}: not signed`, [], deps.plainMessage(e, 'sign'), false);
        throw e;
      }
    });
  }

  // ---- wiring ----

  el('near-write-button').addEventListener('click', write);
  el('sign-near-tx').addEventListener('click', signTransaction);
  el('sign-near-message').addEventListener('click', signMessage);
  el('near-refresh').addEventListener('click', () => {
    loadList().catch(() => {});
  });
  el('copy-near').addEventListener('click', () => {
    const id = c.near.accountId;
    if (!id) return;
    deps.copy(id).then(
      () => deps.toast('success', 'NEAR account copied'),
      (e: unknown) => deps.showError('copy', e),
    );
  });
  const interested = (): void => {
    const first = clock() - interestAt > INTEREST_MS;
    interestAt = clock();
    // Activate (if new) and read on the first sign of interest, and whenever the last read is getting old.
    const accountId = c.near.accountId;
    if (accountId !== null && (first || fresh(accountId) === null || !activated.has(accountId))) prepareInBackground(true);
  };
  input.addEventListener('focus', interested);
  // Validated on blur, not on each key (the design system's forms): leaving the box with text the guestbook won't take
  // says so; an empty box left alone says nothing until a write is tried. While it shows, typing that fixes the text
  // clears it.
  input.addEventListener('blur', () => {
    if (input.value !== '') hint(textProblem());
  });
  input.addEventListener('input', () => {
    renderCount();
    if (!el('near-hint').hidden && textProblem() === null) hint(null);
    interested();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) write();
  });
  setInterval(() => {
    if (shownFor === null || clock() - interestAt > INTEREST_MS || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
    prepareInBackground(false);
  }, REFRESH_MS);

  if (guestbook !== null) el('near-guestbook').textContent = guestbook;

  return {
    render(state: 'in' | 'loading' | 'out', pending: boolean): void {
      const id = state === 'in' ? c.near.accountId : null;
      // The wallet is on its way: everything that needs no key works now (the guestbook is read, the form takes
      // text), and the buttons are live (an action waits for the wallet). No account to show yet, and no word of it.
      const early = state === 'loading' && id === null;
      el('near').hidden = id === null && !early;
      el('near-account-row').hidden = id === null;
      if (early) {
        el('near-write').hidden = guestbook === null;
        el('near-book').hidden = guestbook === null;
        el('near-unavailable').hidden = true;
        for (const b of ['near-write-button', 'sign-near-message']) el<HTMLButtonElement>(b).disabled = pending;
        el<HTMLButtonElement>('sign-near-tx').disabled = pending || guestbook === null;
        if (!shownEarly) {
          shownEarly = true;
          renderCount();
          loadList().catch(() => {});
        }
        return;
      }
      if (id === null) {
        const wasEarly = shownEarly;
        shownEarly = false;
        if (shownFor !== null || wasEarly) {
          shownFor = null;
          prep = null;
          interestAt = -Infinity;
          backgroundAt = -Infinity;
          stage(null);
          done(null);
          sentPending(null);
          hint(null);
          clearCardError();
          el('near-results').replaceChildren();
          el('near-messages').replaceChildren();
          el('near-book-status').textContent = '';
          renderBalance();
        }
        return;
      }
      el('near-account').textContent = shortAccount(id);
      el('near-account-full').textContent = id;
      const link = el<HTMLAnchorElement>('near-link');
      link.hidden = explorer === null;
      if (explorer) link.href = `${explorer}/address/${encodeURIComponent(id)}`;
      el('near-write').hidden = guestbook === null;
      el('near-book').hidden = guestbook === null;
      const unavailable = el('near-unavailable');
      unavailable.hidden = guestbook !== null;
      unavailable.textContent = guestbook === null ? 'This environment has no demo guestbook (manifest near.demoGuestbook), so there is nothing to write to.' : '';
      for (const b of ['near-write-button', 'sign-near-message']) el<HTMLButtonElement>(b).disabled = pending;
      el<HTMLButtonElement>('sign-near-tx').disabled = pending || guestbook === null;
      if (shownFor !== id) {
        shownFor = id;
        prep = null;
        renderBalance();
        renderCount();
        refresh(id).catch(() => {});
        // Already read while the wallet loaded: not read twice.
        if (!shownEarly) loadList().catch(() => {});
      }
      shownEarly = false;
    },
  };
}
