// The approval queue and popup (docs/batch-b-spec.md "Approval flow", "Consent"). Requests queue in order. The popup
// is one of:
// - partner-opened (D99): the SDK opened `{authOrigin}/approve?from=partner&v=<vault frame>` in the user's click and
//   flagged the request `popupOpened`. Its hello comes from a window whose opener is this vault's parent, with
//   `event.origin === authOrigin`; the vault adopts it (no launcher) unless it already has a popup in use, in which case
//   it tells the newcomer to close. While a flagged request waits for its popup's hello (up to POPUP_WAIT_MS), the
//   launcher stays hidden. A flagged request that ends without an approval screen (auto-approved, refused) tells a
//   popup that has shown nothing to close (hana:approve-close), or closes it on arrival if its hello comes later.
// - vault-opened: the launcher ("Review in Hana") opens `{authOrigin}/approve` from the vault; the fallback when the
//   page had no user activation or its window.open returned null.
// Either way, an approval popup active in the last 15 s is reused (focused, no launcher). The popup decodes each
// request's bytes itself and answers with a digest of exactly what it rendered; the vault signs only when that digest
// matches its own for the queued request.
//
// Accepted only from the popup in use (the one this vault opened, or the partner-opened one it adopted), with
// `event.origin === authOrigin`:
//   hana:approve-takes   → {own: 2}, immediately before a hello: that window takes the wide `ownAddresses` (sui,
//                          solana); {own: 3} (M6g): also a Solana-signed Sodax deposit's details (`sodaxData`). Only
//                          noted for the hello that follows from the same window. A request that needs the wide form
//                          (a Sui-signed Sodax deposit: 2 or more; a Solana-signed one: 3) is never sent to a window
//                          that didn't say so: it ends `reload` (4100 sui_reload / solana_reload); every other request
//                          goes to such a window as today
//   hana:approve-hello   → the popup is ready: send the head of the queue (also how a partner-opened popup is adopted)
//   hana:approve-result  → {id, approved, digest} for the request on show (pending, < 5 min old, digest matches)
//                          D1054: every result is answered hana:approve-answered {id, outcome} (`approved` only when
//                          taken as an approval); after a popup's first request it is told hana:approve-confirms
//   hana:consent-result  → {id, allowed, digest} for the consent screen on show (consentDigest). D1064: an Allow taken
//                          is answered only when the vault says how its save went (ConsentOutcome.saved): `approved`
//                          once the consent is recorded and stored, `not_recorded` otherwise
//   hana:approve-bye     → the popup closes itself after 15 s idle, or the user pressed its Close now (a request
//                          sent to it meanwhile, never seen, is queued again, not rejected)
//   hana:auto-approve-stop → "Stop auto-approving"
//   hana:email-revoke      → "Stop sharing" on the account line (D411, D442), answered hana:email-revoked
//   hana:approve-waiting → a window told to wait for a loading sign-in shows the wait (quiet sign-in, D1009)
//   hana:approve-cancel  → Cancel pressed in a waiting window's layout (only with the build's earlyLayout on)
//
// A message handed over while the wallet loads (hana_signEarly; the same `earlyLayout`): `holdMessage` keeps the one copy
// and shows it to the waiting window (hana:approve-early, the bytes and no account). It asks nothing. Once the wallet is
// ready the vault runs its usual signing path on that copy, and the hana:approve-request that comes out of it has the
// same id. While the window shows the message no other request is sent to it; if the message is refused, it closes.
//
// Quiet sign-in (D1009): a partner-opened window that says hello while a sign-in is loading the wallet, with nothing
// to show, is adopted and told to wait (hana:approve-wait `loading`, then `slow`, then `done`). The message carries
// nothing of a request, and no request can be queued before the session exists (the vault refuses to sign without
// one), so the window waits on words alone. A sign-in that fails closes it (hana:approve-close).
// The early layout (the build's `earlyLayout`; off: nothing of this runs): the waiting window is also told who is asking
// (hana:approve-app), so it shows its normal layout with a Cancel. An app that called prepareApproval() can't hear that
// its window was cancelled and goes on to ask. So once the window was cancelled, or closed before it was sent a
// request, every request the vault already has is refused when it comes to be asked (arrive), and the next request that needs the user and comes without a new click is refused, once (`rejected`), until
// AFTER_CANCEL_MS after the wallet is ready. A new click (a window's hello, a flagged request) ends that at once; a
// request approved automatically never gets here.
// Reject, a popup closed while a request is on show, or a request older than 5 min ends it unapproved (4001), each
// with its own outcome, the 4001's `data.reason` (D1156): `rejected` (Reject pressed), `window_closed` (the window seen
// closed with the request on show) and `timed_out` (its 5 min reached). The first of them the vault sees settles the
// request; nothing after it changes the outcome. A request past its 5 min is `timed_out` whatever ended it (a late
// timer: a Reject, an Approve or a close seen after them). The vault closing the window itself never makes a reason:
// it closes one only after the request on show was settled (an answer, its 5 min, a logout), and stops watching it
// first. An Approve whose digest doesn't match is `unmatched`: 4001 without a reason (none of the three is true). A
// closed popup is seen only by polling its `closed` (CLOSED_POLL_MS): the window sends nothing as it goes, since a
// reload goes the same way and a reloaded window gets its request again on its hello (D1155). The poll is a timer of
// the vault's frame, which browsers slow or pause in a background tab: on a phone the 4001 may come only once the
// app's tab is in front again. A request that reaches its 5 min on show, with nothing to show after it, also closes
// the window (hana:approve-close).
// A request is refused at once (4100) when MAX_PENDING_APPROVALS are already waiting or on show, or when the message
// the popup would get fails the popup's own validator (parseWindowMessage), which would otherwise drop it silently and
// leave the request hanging until its 5 min end.
//
// Partner labels (D896): a sign request's message carries the app's checked label documents for its chain only while
// the vault's read of them is fresh (`partnerLabels`). When they are stale at the moment the request goes to the popup,
// the request waits for one fresh read (at most the vault's PARTNER_LABELS_WAIT_MS), once, and then goes with what is
// fresh by then, or with none: never with a stale label, and never blocked or failed because of labels. D900: for a
// NEAR request to a contract a label describes, the same one wait also covers the vault's read of that contract's code
// hash (both providers agreeing), sent beside the texts as `partnerLabelFacts`.
import {
  type ApprovalSubject,
  type AutoApproveNote,
  type EarlyMessageKind,
  ErrorCode,
  approvalDigest,
  consentDigest,
  digestsEqual,
  newRequestId,
  type OtherApps,
  type OwnAddresses,
  parseWindowMessage,
  type FrameSite,
  type SodaxDataHex,
  type SodaxSuiWholeCoinAmount,
  suiWholeCoinField,
} from '@hana-id/core';
import type { MainnetDemoPriceBook } from '@hana-id/core/mainnet-demo-prices';
import type { AutoApprovePolicyV1 } from '@hana-id/core/policy';
import { VaultError } from './errors.ts';
import { windowOtherApps } from './other-apps.ts';
import type { Launcher, LauncherHandle } from './launcher.ts';
import { type Timers, type WindowMessageEvent, type WindowRef, randomHex128 } from './runtime.ts';

/**
 * How a request ended. Not approved: `rejected` (Reject pressed), `window_closed` (the window closed with it on show),
 * `timed_out` (its 5 min), `unmatched` (an Approve or Allow whose digest didn't match: none of the three) and
 * `cancelled` (logout, session end: 4900, not 4001). `reload`: a request that needs the wide `ownAddresses` (a
 * Sui-signed Sodax deposit) and a window that never said it takes them (hana:approve-takes): never shown, 4100.
 */
export type ApprovalOutcome = 'approved' | NotApproved | 'cancelled' | 'reload';
/** The outcomes that end a request 4001 (vault.ts `notApproved`). */
export type NotApproved = 'rejected' | 'window_closed' | 'timed_out' | 'unmatched';

/**
 * D1064: the consent screen's answer. For an Allow taken (`approved`) the window is told nothing until `saved` is
 * called: `saved(true)` once the consent is recorded and stored (the window says "Allowed"), `saved(false)` when that
 * failed or its outcome is unknown ("Not allowed"). Only the first call counts; for any other outcome it does nothing
 * (the window was already told).
 */
export interface ConsentOutcome {
  readonly outcome: ApprovalOutcome;
  saved(ok: boolean): void;
}

/** A request stays answerable this long. */
export const APPROVAL_TTL_MS = 5 * 60_000;
/** A popup active this recently is reused (focused) instead of showing the launcher. */
export const POPUP_REUSE_MS = 15_000;
/**
 * A request the SDK opened a popup for (`popupOpened`) hides the launcher this long while that popup loads; then the
 * launcher shows as usual (and hides again if the popup's hello arrives after all).
 */
export const POPUP_WAIT_MS = 3_000;
/**
 * After a flagged request ended before its popup's hello arrived, a partner-opened popup that arrives within this long
 * with nothing to show is told to close at once. The popup's own adopt timeout (auth/approve-page.ts ADOPT_TIMEOUT_MS)
 * is the same length.
 */
export const LATE_CLOSE_MS = 8_000;
const CLOSED_POLL_MS = 500;
/**
 * The early layout: after a waiting window was cancelled, a request that follows by itself is refused (once) until this
 * long after the wallet is ready. The window's own adopt timeout is the same length.
 */
export const AFTER_CANCEL_MS = 8_000;
/** No partner labels for a window (D896). */
const NO_LABELS: WindowLabelSet = Object.freeze({ texts: Object.freeze([]) as readonly string[] });
/** The launcher's label for a waiting approval (D765's names; a literal, so the vault bundle imports nothing of the brand's). */
export const APPROVE_LABEL = 'Review in Journear Passport';
export const APPROVE_FEATURES = 'popup,width=420,height=680';
/** Requests waiting or on show at once; more are refused (a script on the page can't queue without limit). */
export const MAX_PENDING_APPROVALS = 100;
/** The protocol's bound on `queued` (and so on `position`) in hana:approve-request and hana:consent-request. */
const QUEUED_MAX = 1000;

interface BaseItem {
  id: string;
  createdAt: number;
  timer: unknown;
  settle(outcome: ApprovalOutcome): void;
  /** D912: the vault had no answer about the other apps yet and a read was asked for (only once per request). */
  otherAppsRead?: true;
}

interface SignItem extends BaseItem {
  type: 'sign';
  subject: ApprovalSubject;
  note?: AutoApproveNote;
  /**
   * Whether the request is asked only because auto-approve is paused (the vault's word, never the popup's guess):
   * asked each time the message is built, so a request that waited in the queue says what is true when it is shown.
   */
  paused?: () => boolean;
  /** The mainnet demo's prices this request was decided with (the popup shows its value with the same book). */
  demoPrices?: MainnetDemoPriceBook;
  /**
   * The session's own addresses, only for a request the vault read itself as a Sodax swap or bridge (core
   * sodaxOwnAddresses): sent as `ownAddresses`, so every other request is the message older windows take.
   */
  ownAddresses?: OwnAddresses;
  /**
   * The wide form (`sui`, `solana`), only for a request that needs it: sent in place of `ownAddresses` only to a window
   * that said it takes it (hana:approve-takes); any other window gets `ownAddresses`, exactly today's message.
   */
  ownAddressesWide?: OwnAddresses;
  /**
   * What the window must have said it takes (hana:approve-takes `own`), else `reload`: 2 for a Sui-signed Sodax
   * deposit (the wide form), 3 for a Solana-signed one (the wide form and its details).
   */
  needsTakes?: 2 | 3;
  /** M6g: a Solana-signed Sodax deposit's details, sent only beside the wide form to a window that said `own: 3`. */
  sodaxData?: SodaxDataHex;
  /** M5g: a whole coin's amount as both providers gave it, sent only beside the wide form (WindowOwnAddresses). */
  suiWholeCoin?: SodaxSuiWholeCoinAmount;
  /** D896: its partner labels were stale once and a fresh read was asked for (only once per request). */
  labelsRead?: true;
  /** D1144: counted as shown (only once per request). */
  shownCounted?: true;
}

/**
 * What the vault tells the window about the user's own addresses beside one request (vault.ts): today's form for every
 * window, the wide form for a window that takes it, and whether the request can't be shown without it.
 */
export interface WindowOwnAddresses {
  /** Today's `{evm, stellar}` (null: no field), sent to a window that didn't say it takes the wide form. */
  readonly narrow: OwnAddresses | null;
  /** The wide form, only when the request needs it (null: `narrow` goes to every window). */
  readonly wide: OwnAddresses | null;
  /** A Sui-signed Sodax deposit: refused (`reload`) rather than sent to a window without the wide form. */
  readonly needsTakes: boolean;
  /**
   * M5g: a Sui deposit of whole coins, the amount the vault read for exactly its coins from both mainnet providers:
   * sent as `suiWholeCoin` only with the wide form, to a window that takes it (`needsTakes` keeps it from any other).
   */
  readonly suiWholeCoin?: SodaxSuiWholeCoinAmount;
  /**
   * M6g: a Solana-signed Sodax deposit's details (the request's own `sodaxData`), only beside the wide form: the request
   * then needs a window that said `own: 3`, and the details go to no other.
   */
  readonly sodaxData?: SodaxDataHex;
}

/**
 * What the window of a Sodax swap or bridge in the mainnet demo is told. `wide`: the call names someone on Solana or
 * Sui. Then both of the session's addresses there, as it may name someone on each.
 */
export function demoOwnAddresses(own: OwnAddresses, wide: boolean): WindowOwnAddresses {
  return { narrow: { evm: own.evm, stellar: own.stellar }, wide: wide && (own.sui !== undefined || own.solana !== undefined) ? copyOwn(own) : null, needsTakes: false };
}

const copyOwn = (o: OwnAddresses): OwnAddresses => ({ evm: o.evm, stellar: o.stellar, ...(o.sui !== undefined ? { sui: o.sui } : {}), ...(o.solana !== undefined ? { solana: o.solana } : {}) });

/** `item.paused()`, as a plain boolean: a check that throws shows no line. */
function pausedNow(item: SignItem): boolean {
  try {
    return item.paused?.() === true;
  } catch {
    return false;
  }
}

interface ConsentItem extends BaseItem {
  type: 'consent';
  policy: AutoApprovePolicyV1;
  policyId: string;
  expiresAtMs: number;
  /** D1064: the window whose Allow was taken, told how the save went (ConsentOutcome.saved). */
  allowedIn?: WindowRef;
}

type Item = SignItem | ConsentItem;

/**
 * D896, D900: the vault's partner labels for a request's window. `forRequest` answers the checked documents' texts for
 * the request's chain while the read they came from is fresh (with a NEAR receiver's agreed code hash, when a document
 * describes it and that read is fresh too), `'stale'` when there are documents but a read is too old, and none
 * otherwise; `refresh` reads what is due again (settling within the vault's wait, whatever the reads do).
 */
/**
 * What one approval window gets for a request (D896, D900): the texts, and for a NEAR request to an account a document
 * describes, that account's code hash as both of the vault's providers agreed on it, when they did.
 */
export interface WindowLabelSet {
  readonly texts: readonly string[];
  readonly nearCode?: { readonly account: string; readonly codeHash: string };
}

export interface WindowLabels {
  forRequest(subject: ApprovalSubject): WindowLabelSet | 'stale';
  refresh(subject: ApprovalSubject): Promise<void>;
}

/**
 * D912: the other apps that use this wallet, for the windows' shared-wallet line. `current` is what the vault last read
 * (count 0: the app is alone), or 'unknown' before any answer; `refresh` reads again (settling within the vault's wait,
 * whatever the read does).
 */
export interface WindowOtherApps {
  current(): OtherApps | 'unknown';
  refresh(): Promise<void>;
}

/** A request flagged `popupOpened`, from its arrival until it ends (vault.ts). */
export interface PopupClaim {
  /** The request ended (signed, auto-approved, refused or failed). Idempotent. */
  release(): void;
}

/** The early layout: a request in the vault, from its arrival until it ends, asked about or not (vault.ts). */
export interface Arrival {
  /** The waiting window was cancelled while the request was here: it is refused instead of asked. */
  readonly cancelled: boolean;
  /** The id its approval request takes: the held message's (holdMessage), which its window already shows. */
  messageId?: string;
  /** The request ended. Idempotent. */
  release(): void;
}

export interface ApprovalDeps {
  authOrigin: string;
  /** window.parent: a partner-opened popup's opener must be this window. */
  parentWindow: unknown;
  appName: string;
  /**
   * Batch C11: the app's logo as the vault's latest GET /v1/app served it (already checked against the build's files
   * origin), or null; read for each message so a logo change reaches the next request.
   */
  logoUrl?: () => string | null;
  /**
   * Batch C15: the session's Support ID (`HANA-XXXX-XXXX`, from the API), or null; read for each message and shown on
   * the request screen's account line. Sent only when there is one, so a session without it sends exactly the message
   * older pages take.
   */
  supportId?: () => string | null;
  /**
   * D411, D442: whether the session's address is shared with this app (the vault's last known state), read for each
   * request: the account line then offers "Stop sharing". Absent or false: the message is exactly the older one.
   */
  emailShared?: () => boolean;
  /** "Stop sharing" was clicked: revoke every address of this app and account; resolves whether it worked. */
  onEmailRevoke?(): Promise<boolean>;
  parentOrigin: string;
  /** P11 (D934): where the page asking sits (frame.ts), only when it is framed: every window message carries it. */
  frame?: FrameSite;
  /** A pk_test_ app: every request and consent screen says Hana signs only for test networks (D39). */
  testApp?: boolean;
  /** Whether that test app has the mainnet demo on, as last read: the popup's note then says what the demo allows. */
  mainnetDemo?: () => boolean;
  /** Whether the vault's one Sonic switch is on too (only with `mainnetDemo`): the popup's lists then name Sonic. */
  mainnetDemoSonic?: () => boolean;
  open(url: string, name: string, features: string): WindowRef | null;
  launcher: Launcher;
  timers: Timers;
  /** Monotonic-enough device time for ages and reuse windows. */
  now(): number;
  /** "Stop auto-approving" was clicked in the popup. */
  onStop(): void;
  /** Whether an approval popup is open (reported to the SDK as the `approvalWindow` event); called on each change. */
  onWindow?(open: boolean): void;
  /** D896: the app's partner labels for a request's window (absent: none, as before). */
  partnerLabels?: WindowLabels;
  /** D912: the other apps that use this wallet (absent: none, as before). */
  otherApps?: WindowOtherApps;
  /**
   * Quiet sign-in (D1009): asked when a partner-opened window says hello with nothing for it to show. `loading` or
   * `slow` while a sign-in in this vault is loading the wallet (the window then waits for it), else null (as before).
   */
  signinWait?: () => 'loading' | 'slow' | null;
  /** The build's `earlyLayout`: a waiting window shows its normal layout. Absent or false: as before it. */
  earlyLayout?: boolean;
  /** The waiting window said it took the wait and shows it (hana:approve-waiting). */
  onWaiting?(): void;
  /**
   * D1144: a sign request was sent to its window (once per request), for the approval counter. Absent: nothing, as
   * before. What it throws is ignored.
   */
  onShown?(subject: ApprovalSubject): void;
}

/** A message the vault holds until the wallet is ready (holdMessage). */
export interface HeldMessage {
  /** `ready`: ask for it now, as usual. Otherwise it ends unasked: the person said no, or the sign-in ended. */
  readonly outcome: Promise<'ready' | 'ended' | NotApproved>;
  /** The sign-in it was handed over under finished, or ended without a wallet. */
  signin(to: 'ready' | 'ended'): void;
  /** The vault is done with it, asked or not. A window left showing it unasked closes. */
  release(): void;
}

interface Held {
  readonly id: string;
  readonly kind: EarlyMessageKind;
  readonly bytes: Uint8Array;
  settle(outcome: 'ready' | 'ended' | NotApproved): void;
  /** The window in use was sent it. */
  shown: boolean;
}

export class Approvals {
  private readonly queue: Item[] = [];
  private current: Item | null = null;
  private popup: WindowRef | null = null;
  private connected = false;
  private lastActivity = 0;
  private batchDone = 0;
  private launcherHandle: LauncherHandle | null = null;
  private closedPoll: unknown = null;
  /** The popup is partner-opened and has not been sent anything yet. */
  private fresh = false;
  /** Flagged requests in flight; `waiting` while their popup hasn't said hello and POPUP_WAIT_MS hasn't passed. */
  private readonly claims = new Set<{ waiting: boolean; timer: unknown; cancelled?: true }>();
  /** The early layout: the requests in the vault now (arrive). Empty with it off. */
  private readonly arrivals = new Set<{ cancelled: boolean }>();
  /** Until when a partner-opened popup arriving with nothing to show is closed at once (LATE_CLOSE_MS). */
  private lateCloseUntil = 0;
  private windowOpen = false;
  /**
   * D896: the request at the head of the queue waiting for a fresh read of its labels before it is sent (D912: or for
   * the vault's first answer about the other apps that use the wallet).
   */
  private labelWait: Item | null = null;
  /**
   * Quiet sign-in (D1009): the popup is a partner-opened one adopted while a sign-in loads the wallet. It has been told
   * to wait (hana:approve-wait) and nothing of a request has been sent to it. Ends with signinChanged, a request, or
   * the window going.
   */
  private waiting = false;
  /** The early layout: the popup in use waited for a sign-in and has been sent no request yet. Always false with it off. */
  private unfilled = false;
  /** The early layout: when the wallet the last waiting window was opened for was ready (null: still loading). */
  private readyAt: number | null = null;
  /** The early layout: a waiting window was cancelled; the request that follows by itself is refused, until then. */
  private cancelled: { until: number | null } | null = null;
  /** The message handed over before the wallet was there, until its request is sent to a window or it ends. */
  private held: Held | null = null;
  /** D1054: the popup in use was told this vault answers every result (hana:approve-confirms). */
  private confirmsTold = false;
  /** The window whose hana:approve-takes came last, until its hello (messages from one window arrive in order). */
  private takesFrom: unknown = null;
  /** What the popup in use said it takes, right before its last hello (hana:approve-takes `own`); 0: nothing. */
  private takes: 0 | 2 | 3 = 0;
  /** What the window whose hana:approve-takes came last said it takes, until its hello. */
  private takesOwn: 0 | 2 | 3 = 0;

  constructor(private readonly d: ApprovalDeps) {}

  /** Queues a sign request for approval. */
  requestApproval(subject: ApprovalSubject, note?: AutoApproveNote, demoPrices?: MainnetDemoPriceBook, paused?: () => boolean, ownAddresses?: OwnAddresses | WindowOwnAddresses | null, arrival?: Arrival | null): Promise<ApprovalOutcome> {
    // A bare OwnAddresses is today's form only (its two keys), for every window.
    const own: WindowOwnAddresses | null = !ownAddresses ? null : 'needsTakes' in ownAddresses ? ownAddresses : { narrow: ownAddresses, wide: null, needsTakes: false };
    const narrow = own?.narrow ? { evm: own.narrow.evm, stellar: own.narrow.stellar } : null;
    return this.enqueue((base) => ({
      ...base,
      type: 'sign',
      subject,
      ...(note ? { note } : {}),
      ...(demoPrices ? { demoPrices } : {}),
      ...(paused && !note ? { paused } : {}),
      ...(narrow ? { ownAddresses: narrow } : {}),
      ...(own?.wide ? { ownAddressesWide: copyOwn(own.wide) } : {}),
      ...(own?.wide && own.sodaxData !== undefined ? { needsTakes: 3 as const, sodaxData: own.sodaxData } : own?.needsTakes ? { needsTakes: 2 as const } : {}),
      ...(own?.needsTakes && own.wide && own.suiWholeCoin ? { suiWholeCoin: own.suiWholeCoin } : {}),
    }), arrival);
  }

  /**
   * Queues the consent screen for a policy, ending at `expiresAtMs`. D1064: for an Allow taken, the window waits for
   * the caller's `saved` (see ConsentOutcome).
   */
  async requestConsent(policy: AutoApprovePolicyV1, policyId: string, expiresAtMs: number, arrival?: Arrival | null): Promise<ConsentOutcome> {
    const made: { item: ConsentItem | null } = { item: null };
    const outcome = await this.enqueue((base) => (made.item = { ...base, type: 'consent', policy, policyId, expiresAtMs }), arrival);
    let told = false;
    return {
      outcome,
      saved: (ok) => {
        const item = made.item;
        if (told || outcome !== 'approved' || !item?.allowedIn) return;
        told = true;
        tellAnswered(item.allowedIn, this.d.authOrigin, item.id, ok ? 'approved' : 'not_recorded');
      },
    };
  }

  /**
   * The early layout: a request arrived (before its `claim`, when it has one). Until its release, a Cancel of the waiting
   * window marks it, however long the vault's own checks take before it would be asked. Null with the layout off.
   */
  arrive(): Arrival | null {
    if (!this.d.earlyLayout) return null;
    this.noticeClosed(); // What came after the window closed wasn't here when it did.
    const a = { cancelled: false };
    this.arrivals.add(a);
    return {
      get cancelled() {
        return a.cancelled;
      },
      release: () => void this.arrivals.delete(a),
    };
  }

  /**
   * A message handed over while a sign-in loads the wallet: held, and shown to the window that waits for that sign-in
   * (now, or when it says hello), never to any other. `bytes` are copied: nothing the page does later reaches them.
   * `arrival`: its request (requestApproval) then has the message's id. Null when one is held already.
   */
  holdMessage(kind: EarlyMessageKind, bytes: Uint8Array, arrival: Arrival): HeldMessage | null {
    if (!this.d.earlyLayout || this.held) return null;
    let settle: Held['settle'] = () => undefined;
    const outcome = new Promise<'ready' | 'ended' | NotApproved>((r) => (settle = r));
    const held: Held = { id: newRequestId(), kind, bytes: Uint8Array.from(bytes), settle, shown: false };
    this.held = held;
    arrival.messageId = held.id;
    const claims: PopupClaim[] = [];
    this.showHeld();
    return {
      outcome,
      signin: (to) => {
        // Its window may still be on its way: no button for it meanwhile, as for a request flagged in the click. After a
        // Cancel there is none on its way, and a claim would lift the refusal.
        if (to === 'ready' && this.held === held && !this.cancelled) claims.push(this.claim());
        settle(to);
      },
      release: () => {
        if (this.held === held) {
          this.held = null;
          if (held.shown) this.dropPopup(true);
        }
        for (const c of claims) c.release();
        this.pump();
      },
    };
  }

  /** Shows the held message to the waiting window in use, once per window (and again to one that reloaded). */
  private showHeld(): void {
    const held = this.held;
    if (!held || !this.popup || !this.waiting || !this.connected) return;
    held.shown = true;
    try {
      this.popup.postMessage({ v: 1, t: 'hana:approve-early', id: held.id, kind: held.kind, bytes: Uint8Array.from(held.bytes) }, this.d.authOrigin);
    } catch {
      // Closed or navigated away.
    }
  }

  /**
   * A request flagged `popupOpened` arrived: the SDK opened an approval popup for it in the user's click. Until that
   * popup's hello (or POPUP_WAIT_MS) the launcher stays hidden. Release the claim when the request ends.
   */
  claim(): PopupClaim {
    // A flagged request is a new click: what an earlier Cancel would have refused is asked again.
    this.noticeClosed();
    this.cancelled = null;
    const c: { waiting: boolean; timer: unknown; cancelled?: true } = { waiting: true, timer: null };
    c.timer = this.d.timers.setTimeout(() => {
      c.waiting = false;
      this.syncLauncher();
    }, POPUP_WAIT_MS);
    this.claims.add(c);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.d.timers.clearTimeout(c.timer);
        this.claims.delete(c);
        this.claimEnded(c.cancelled === true);
      },
    };
  }

  /** A flagged request ended: a partner-opened popup that nothing used is told to close (now, or when it arrives). */
  private claimEnded(cancelled = false): void {
    if (this.claims.size === 0 && this.queue.length === 0 && !this.current) {
      // A window waiting for a sign-in (D1009) is not this request's to close: the sign-in's end decides.
      if (this.popup && this.fresh && !this.waiting) this.dropPopup(true);
      // Its window came and was cancelled (the early layout): no late one to close, only a new click's.
      else if (!this.popup && !cancelled) this.lateCloseUntil = this.d.now() + LATE_CLOSE_MS;
    }
    this.syncLauncher();
  }

  /**
   * Quiet sign-in (D1009): the sign-in a window waits for moved on. `slow`: the window says so. `done`: the wallet is
   * ready; the window is told, and from now it is an adopted window like any other (the SDK's request reaches it, or
   * it closes itself after its adopt timeout). `failed`: the window closes. Nothing happens when no window waits.
   */
  signinChanged(to: 'slow' | 'done' | 'failed'): void {
    if (this.d.earlyLayout && to === 'done') {
      this.readyAt = this.d.now();
      if (this.cancelled) this.cancelled.until = this.readyAt + AFTER_CANCEL_MS;
    }
    if (to === 'failed') this.cancelled = null;
    else this.noticeClosed();
    if (!this.waiting) return;
    if (to === 'failed' || !this.popup || !this.popupUsable()) {
      this.dropPopup(true);
      this.syncLauncher();
      return;
    }
    if (to === 'done') {
      this.waiting = false;
      this.lastActivity = this.d.now();
    }
    tellWait(this.popup, this.d.authOrigin, to);
  }

  /** Whether a partner-opened window is waiting for a sign-in (signinChanged ends it). */
  get windowWaiting(): boolean {
    return this.waiting;
  }

  /** Number of requests waiting or on show. */
  get pending(): number {
    return this.queue.length + (this.current ? 1 : 0);
  }

  /** Settles every request with `outcome` (logout, expiry) and closes the popup. */
  cancelAll(outcome: ApprovalOutcome = 'cancelled'): void {
    const items = [...(this.current ? [this.current] : []), ...this.queue];
    this.current = null;
    this.queue.length = 0;
    this.labelWait = null;
    this.cancelled = null;
    this.held?.settle('ended');
    this.held = null;
    for (const item of items) this.finish(item, outcome);
    this.dropPopup(true);
    this.syncLauncher();
  }

  /**
   * The early layout: the waiting window was cancelled, or closed before it was sent a request. Every request already here
   * is refused: those asked about now (sent while the Cancel was on its way, or waiting for a read), those still in the
   * vault's checks when they come to be asked (arrive). So is the next one that comes by itself (refusedByCancel), unless
   * the window showed a message: that "no" was to the message and what was here behind it, not to one that comes later.
   */
  private windowCancelled(how: 'rejected' | 'window_closed'): void {
    const message = this.held?.shown ? this.held : null;
    if (message) {
      message.settle(how);
      this.held = null;
    }
    const items = [...(this.current ? [this.current] : []), ...this.queue];
    this.unfilled = false;
    for (const c of this.claims) c.cancelled = true;
    for (const a of this.arrivals) a.cancelled = true;
    if (!message) this.cancelled = { until: this.readyAt === null ? null : this.readyAt + AFTER_CANCEL_MS };
    this.current = null;
    this.queue.length = 0;
    this.labelWait = null;
    for (const item of items) this.finish(item, 'rejected');
  }

  /** The early layout: a waiting window closed a moment ago, before the 0.5 s poll saw it, is taken as closed now. */
  private noticeClosed(): void {
    if (this.unfilled && this.popup && !this.popupUsable()) this.popupGone(true);
  }

  /** The early layout: whether a request arriving now is the one refused after a Cancel (once). */
  private refusedByCancel(): boolean {
    const c = this.cancelled;
    this.cancelled = null;
    return c !== null && (c.until === null || this.d.now() < c.until);
  }

  private enqueue(make: (base: BaseItem) => Item, arrival?: Arrival | null): Promise<ApprovalOutcome> {
    this.noticeClosed();
    // One that was here at the Cancel doesn't use up the refusal of the next new one.
    if (arrival?.cancelled || this.refusedByCancel()) return Promise.resolve('rejected');
    if (this.pending >= MAX_PENDING_APPROVALS) {
      return Promise.reject(new VaultError(ErrorCode.unauthorized, 'Too many requests are waiting for approval', { reason: 'too_many_pending' }));
    }
    let resolve: (o: ApprovalOutcome) => void = () => undefined;
    const done = new Promise<ApprovalOutcome>((r) => {
      resolve = r;
    });
    let settled = false;
    const item = make({
      id: arrival?.messageId ?? newRequestId(),
      createdAt: this.d.now(),
      timer: null,
      settle: (o) => {
        if (settled) return;
        settled = true;
        resolve(o);
      },
    });
    // position and queued are numbers of a fixed size, so this probe stands for every message the item can produce.
    // Without the shared-wallet line (D912): it never costs a request (send drops it should the popup refuse it).
    const probe = this.message(item, 1, 1, false, NO_LABELS, false);
    // The wide form too, when there is one: a window that takes it gets that message instead.
    const wideProbe = item.type === 'sign' && item.ownAddressesWide ? this.message(item, 1, 1, false, NO_LABELS, false, 3) : null;
    if (!parseWindowMessage(probe, [probe.t]) || (wideProbe && !parseWindowMessage(wideProbe, [wideProbe.t]))) {
      return Promise.reject(new VaultError(ErrorCode.unauthorized, 'The request is too large or malformed to show', { reason: 'invalid_request' }));
    }
    item.timer = this.d.timers.setTimeout(() => this.expire(item), APPROVAL_TTL_MS);
    // The message on show in its window is asked for first (pump).
    if (arrival?.messageId !== undefined) this.queue.unshift(item);
    else this.queue.push(item);
    this.pump();
    return done;
  }

  /**
   * A request reached its 5 min: `timed_out` (4001). If it was on show and nothing came on show in its place, the window
   * is told to close (hana:approve-close, as at logout): it still shows the request, and an Approve pressed there could
   * answer nothing, yet the window would say it went ahead.
   */
  private expire(item: Item, closeWindow = true): void {
    const onShow = this.current === item;
    if (onShow) {
      this.current = null;
      this.batchDone += 1;
    } else {
      const i = this.queue.indexOf(item);
      if (i < 0) return;
      this.queue.splice(i, 1);
      if (this.labelWait === item) this.labelWait = null;
    }
    this.finish(item, 'timed_out');
    this.pump();
    if (closeWindow && onShow && !this.current && this.popup) {
      this.dropPopup(true);
      this.syncLauncher();
    }
  }

  private finish(item: Item, outcome: ApprovalOutcome): void {
    this.d.timers.clearTimeout(item.timer);
    item.settle(outcome);
  }

  private popupUsable(): boolean {
    return this.popup !== null && !isClosed(this.popup);
  }

  /** Sends the next request to a connected popup, or shows the launcher. */
  private pump(): void {
    if (this.current) return;
    // A request waiting for its labels' read is sent when the read settles (labelsFor); the launcher still follows the popup.
    if (this.labelWait) {
      this.syncLauncher();
      return;
    }
    const next = this.queue[0];
    // A window showing a message not asked for yet is sent nothing else: no other request takes its place under the reader.
    if (!next || (this.held?.shown && next.id !== this.held.id)) {
      this.syncLauncher();
      return;
    }
    if (this.waiting) {
      // A request while a window waits (a session was there all along): the wait is over, the window takes it.
      this.waiting = false;
      this.lastActivity = this.d.now();
    }
    if (this.popupUsable() && this.connected && this.d.now() - this.lastActivity <= POPUP_REUSE_MS) {
      this.send(next);
      try {
        this.popup?.focus();
      } catch {
        // A cross-origin focus() can throw in some browsers; the request is on show either way.
      }
    } else if (this.popupUsable() && !this.connected) {
      // Opened from the launcher and not ready yet: its hello sends the request.
    } else {
      if (this.popupUsable()) this.dropPopup(true);
    }
    this.syncLauncher();
  }

  private awaitingPopup(): boolean {
    for (const c of this.claims) if (c.waiting) return true;
    return false;
  }

  private syncLauncher(): void {
    const open = this.popupUsable();
    if (open !== this.windowOpen) {
      this.windowOpen = open;
      this.d.onWindow?.(open);
    }
    const wanted = this.queue.length > 0 && !this.current && !open && !this.awaitingPopup();
    if (wanted && !this.launcherHandle) this.launcherHandle = this.d.launcher.push(APPROVE_LABEL, () => this.openPopup());
    if (!wanted && this.launcherHandle) {
      this.launcherHandle.remove();
      this.launcherHandle = null;
    }
  }

  /** The launcher click: opens the approval popup (synchronously, inside the click). */
  private openPopup(): void {
    if (this.popupUsable()) return;
    const popup = this.d.open(`${this.d.authOrigin}/approve`, `hana-approve-${randomHex128()}`, APPROVE_FEATURES);
    if (!popup) return; // Blocked: the launcher stays.
    this.popup = popup;
    this.connected = false;
    this.fresh = false;
    this.confirmsTold = false;
    this.takes = 0;
    this.batchDone = 0;
    this.lastActivity = this.d.now();
    this.startClosedPoll();
    this.syncLauncher();
  }

  /** The popup is open and busy: a request on show, still loading, or active in the last POPUP_REUSE_MS. */
  private popupInUse(): boolean {
    return this.popupUsable() && (this.waiting || this.current !== null || !this.connected || this.d.now() - this.lastActivity <= POPUP_REUSE_MS);
  }

  /**
   * A hello from a window other than the popup in use: a popup the partner page opened in the user's click (D99). It
   * is authenticated by origin (checked by the caller) and by its opener being this vault's parent, as a partner-mode
   * login popup is (login.ts acceptHello).
   */
  private partnerHello(source: unknown, takes: 0 | 2 | 3): void {
    if (!isOpenedBy(source, this.d.parentWindow)) return;
    const popup = source as WindowRef;
    if (this.popupInUse()) {
      // One approval window at a time: the one in use keeps the queue, the newcomer closes.
      tell(popup, this.d.authOrigin);
      try {
        this.popup?.focus();
      } catch {
        // See pump().
      }
      return;
    }
    this.noticeClosed();
    // A window that closed before the 0.5 s poll saw it: its request on show ends as the poll would have ended it.
    const shown = this.popup && !this.popupUsable() ? this.current : null;
    if (shown) {
      this.current = null;
      this.finish(shown, this.goneOutcome(shown));
    }
    if (this.popup) this.dropPopup(true); // A stale, idle window.
    this.cancelled = null; // A new click opened this one.
    for (const c of this.claims) c.waiting = false;
    // Quiet sign-in (D1009): nothing to show it, and a sign-in is loading the wallet: it waits for that sign-in.
    const wait = this.queue.length === 0 && this.claims.size === 0 && !this.current ? (this.d.signinWait?.() ?? null) : null;
    if (wait === null && this.queue.length === 0 && this.claims.size === 0 && !this.current && this.d.now() < this.lateCloseUntil) {
      // The request it was opened for already ended (auto-approved or refused) before it loaded.
      this.lateCloseUntil = 0;
      tell(popup, this.d.authOrigin);
      this.syncLauncher();
      return;
    }
    this.lateCloseUntil = 0;
    this.popup = popup;
    this.connected = true;
    this.fresh = true;
    this.confirmsTold = false;
    this.takes = takes;
    this.batchDone = 0;
    this.lastActivity = this.d.now();
    this.startClosedPoll();
    if (wait !== null) {
      this.waiting = true;
      this.unfilled = this.d.earlyLayout === true;
      this.readyAt = null;
      this.tellApp(popup);
      tellWait(popup, this.d.authOrigin, wait);
      this.showHeld();
    }
    this.pump();
  }

  private startClosedPoll(): void {
    if (this.closedPoll !== null) return;
    const tick = () => {
      this.closedPoll = null;
      if (!this.popup) return;
      if (isClosed(this.popup)) {
        this.popupGone(true);
        return;
      }
      this.closedPoll = this.d.timers.setTimeout(tick, CLOSED_POLL_MS);
    };
    this.closedPoll = this.d.timers.setTimeout(tick, CLOSED_POLL_MS);
  }

  private dropPopup(close: boolean): void {
    const popup = this.popup;
    this.popup = null;
    this.connected = false;
    this.fresh = false;
    this.waiting = false;
    this.unfilled = false;
    if (this.held) this.held.shown = false;
    this.confirmsTold = false;
    this.takes = 0;
    this.takesFrom = null;
    this.takesOwn = 0;
    if (this.closedPoll !== null) {
      this.d.timers.clearTimeout(this.closedPoll);
      this.closedPoll = null;
    }
    if (close && popup) {
      // A window the partner page opened may not be closable from this frame: it is also told to close itself.
      tell(popup, this.d.authOrigin);
      try {
        popup.close();
      } catch {
        // Already gone.
      }
    }
  }

  /**
   * The popup closed (or said bye): the request on show ends `window_closed`, or `timed_out` when its 5 min had
   * already passed (a late timer, as for a late answer); the rest wait for the launcher. `closed`: seen closed, so by the
   * person (its own idle close says bye first): before it was sent a request, that is a Cancel (the early layout).
   */
  private popupGone(closed = false): void {
    if (closed && this.unfilled) this.windowCancelled('window_closed');
    // A window that gave up on its own while it showed the message: the SDK takes it as closed too.
    else if (this.held?.shown) {
      this.held.settle('window_closed');
      this.held = null;
    }
    this.dropPopup(false);
    const shown = this.current;
    this.current = null;
    if (shown) this.finish(shown, this.goneOutcome(shown));
    this.pump();
  }

  /** A request on show whose window went away without an answer: `window_closed`, or `timed_out` past its 5 min. */
  private goneOutcome(item: Item): NotApproved {
    return this.d.now() - item.createdAt >= APPROVAL_TTL_MS ? 'timed_out' : 'window_closed';
  }

  private send(item: Item): void {
    const popup = this.popup;
    if (!popup) return;
    // A request that needs the wide form, and a window that never said it takes it (an older page, still cached): it
    // is never shown there. Refused (`reload`); a window left with nothing to show is closed.
    if (item.type === 'sign' && item.needsTakes !== undefined && this.takes < item.needsTakes) {
      this.queue.shift();
      this.finish(item, 'reload');
      if (this.queue.length === 0) this.dropPopup(true);
      this.pump();
      return;
    }
    if (this.otherAppsWait(item)) return;
    const labels = this.labelsFor(item);
    if (labels === 'wait') return;
    this.queue.shift();
    if (this.held?.id === item.id) this.held = null; // Asked for now: a request like any other.
    this.current = item;
    this.fresh = false;
    this.unfilled = false;
    // A popup reused for a long batch could count past the protocol's bound: clamp (the popup shows "1000 of 1000").
    const queued = Math.min(QUEUED_MAX, this.batchDone + 1 + this.queue.length);
    const position = Math.min(this.batchDone + 1, queued);
    let m = this.message(item, position, queued, true, labels);
    // The labels never cost the request: should the popup's validator refuse the message with them, it goes without.
    // Nor does the shared-wallet line (D912): last, without it too.
    if (labels.texts.length > 0 && !parseWindowMessage(m, [m.t])) m = this.message(item, position, queued, true);
    if ((m.otherApps !== undefined || m.otherAppsUnknown !== undefined) && !parseWindowMessage(m, [m.t])) m = this.message(item, position, queued, true, NO_LABELS, false);
    popup.postMessage(m, this.d.authOrigin);
    if (item.type === 'sign' && !item.shownCounted) {
      item.shownCounted = true;
      try {
        this.d.onShown?.(item.subject);
      } catch {
        // The counter never costs the request.
      }
    }
    if (!this.confirmsTold) {
      // D1054: once per popup, after its first request: this vault answers every result (an older page drops it).
      this.confirmsTold = true;
      tellConfirms(popup, this.d.authOrigin);
    }
  }

  /**
   * D912: whether `item` waits for the vault's first answer about the other apps that use the wallet: only before any
   * answer had them, and only once per request; it is sent when the read settles (with the line, or without it).
   */
  private otherAppsWait(item: Item): boolean {
    const source = this.d.otherApps;
    if (!source || item.otherAppsRead) return false;
    let known: OtherApps | 'unknown';
    try {
      known = source.current();
    } catch {
      return false;
    }
    if (known !== 'unknown') return false;
    item.otherAppsRead = true;
    this.labelWait = item;
    void Promise.resolve()
      .then(() => source.refresh())
      .catch(() => undefined)
      .then(() => {
        if (this.labelWait !== item) return;
        this.labelWait = null;
        this.pump();
      });
    return true;
  }

  /**
   * D912: the message's `otherApps` when the vault knows of other apps on the wallet, `otherAppsUnknown` when it has no
   * answer at all (after the one wait), nothing when it knows the app is alone (other-apps.ts `windowOtherApps`).
   */
  private otherAppsField(): { otherApps?: OtherApps; otherAppsUnknown?: true } {
    const source = this.d.otherApps;
    if (!source) return {};
    try {
      return windowOtherApps(source.current());
    } catch {
      return { otherAppsUnknown: true };
    }
  }

  /**
   * D896: the partner label texts `item`'s message carries, or `'wait'` when they are stale and this is the first time:
   * one fresh read is asked for, and the request is sent when it settles (with what is fresh then, or none).
   */
  private labelsFor(item: Item): WindowLabelSet | 'wait' {
    const source = this.d.partnerLabels;
    if (item.type !== 'sign' || !source) return NO_LABELS;
    let l: WindowLabelSet | 'stale';
    try {
      l = source.forRequest(item.subject);
    } catch {
      return NO_LABELS;
    }
    if (l !== 'stale') return l;
    if (item.labelsRead) return NO_LABELS;
    item.labelsRead = true;
    this.labelWait = item;
    const subject = item.subject;
    void Promise.resolve()
      .then(() => source.refresh(subject))
      .catch(() => undefined)
      .then(() => {
        if (this.labelWait !== item) return;
        this.labelWait = null;
        this.pump();
      });
    return 'wait';
  }

  /** The hana:approve-request or hana:consent-request for `item`; `copy` gives the popup its own bytes and policy. */
  private message(item: Item, position: number, queued: number, copy: boolean, labels: WindowLabelSet = NO_LABELS, others = true, takes: 0 | 2 | 3 = this.takes): { t: 'hana:approve-request' | 'hana:consent-request' } & Record<string, unknown> {
    const logoUrl = this.d.logoUrl?.() ?? null;
    const common = {
      v: 1,
      id: item.id,
      appName: this.d.appName,
      parentOrigin: this.d.parentOrigin,
      ...(this.d.frame ? { frame: this.d.frame } : {}),
      position,
      queued,
      ...(this.d.testApp ? { testApp: true } : {}),
      ...(this.d.testApp && this.d.mainnetDemo?.() ? { mainnetDemo: true, ...(this.d.mainnetDemoSonic?.() ? { mainnetDemoSonic: true } : {}) } : {}),
      ...(logoUrl ? { logoUrl } : {}),
      // D912: the shared-wallet line's apps, only when there are some, so every other message is the older one.
      ...(others ? this.otherAppsField() : {}),
    } as const;
    if (item.type === 'consent') {
      return { ...common, t: 'hana:consent-request', policy: structuredPolicy(item.policy), policyId: item.policyId, expiresAtMs: item.expiresAtMs };
    }
    const supportId = this.d.supportId?.() ?? null;
    const wide = takes >= 2;
    const own = wide && item.ownAddressesWide ? item.ownAddressesWide : item.ownAddresses;
    return {
      ...common,
      t: 'hana:approve-request',
      kind: item.subject.kind,
      chain: item.subject.chain,
      address: item.subject.address,
      bytes: copy ? Uint8Array.from(item.subject.bytes) : item.subject.bytes,
      context: { ...item.subject.context },
      ...(item.note ? { autoApprove: { ...item.note } } : {}),
      // The "auto-approve is paused" line: only while the vault says it is still so (it can't fail the request).
      ...(pausedNow(item) ? { autoApprovePaused: true } : {}),
      ...(supportId ? { supportId } : {}),
      ...(this.d.emailShared?.() ? { emailShared: true } : {}),
      ...(item.demoPrices ? { demoPrices: item.demoPrices } : {}),
      // Sodax rows piece B: the session's own addresses, only beside a Sodax swap or bridge the vault read itself; the
      // wide form only to a window that said it takes it (hana:approve-takes).
      ...(own ? { ownAddresses: copyOwn(own) } : {}),
      // M5g: a whole coin's amount, only with the wide form (the window reads the deposit with it, bound to its coins).
      ...(wide && item.ownAddressesWide && item.suiWholeCoin ? { suiWholeCoin: suiWholeCoinField(item.suiWholeCoin) } : {}),
      // M6g: a Solana-signed Sodax deposit's details, only with the wide form, to a window that said `own: 3`.
      ...(takes >= 3 && item.ownAddressesWide && item.sodaxData !== undefined ? { sodaxData: item.sodaxData } : {}),
      // D896: only when there are fresh labels for this request's chain, so every other request is the older message.
      ...(labels.texts.length > 0 ? { partnerLabels: [...labels.texts] } : {}),
      // D900: a NEAR receiver's code hash as both of the vault's providers agreed on it, only beside its labels.
      ...(labels.texts.length > 0 && labels.nearCode ? { partnerLabelFacts: { near: { account: labels.nearCode.account, codeHash: labels.nearCode.codeHash } } } : {}),
    };
  }

  /** The early layout: tells a waiting window who is asking (hana:approve-app), as a request's header says it. */
  private tellApp(w: WindowRef): void {
    if (!this.d.earlyLayout) return;
    const logoUrl = this.d.logoUrl?.() ?? null;
    try {
      w.postMessage(
        {
          v: 1,
          t: 'hana:approve-app',
          appName: this.d.appName,
          parentOrigin: this.d.parentOrigin,
          ...(this.d.testApp ? { testApp: true } : {}),
          ...(this.d.testApp && this.d.mainnetDemo?.() ? { mainnetDemo: true } : {}),
          ...(logoUrl ? { logoUrl } : {}),
          ...(this.d.frame ? { frame: this.d.frame } : {}),
        },
        this.d.authOrigin,
      );
    } catch {
      // Closed or navigated away.
    }
  }

  /** Handles a window message meant for the approval popup protocol; true if it was one (accepted or not). */
  handleMessage(e: WindowMessageEvent): boolean {
    const m = parseWindowMessage(e.data, ['hana:approve-takes', 'hana:approve-hello', 'hana:approve-result', 'hana:consent-result', 'hana:approve-bye', 'hana:approve-waiting', 'hana:auto-approve-stop', 'hana:email-revoke', ...(this.d.earlyLayout ? (['hana:approve-cancel'] as const) : [])]);
    if (!m) return false;
    if (e.origin !== this.d.authOrigin) return true;
    // Only noted: it counts for the hello that follows it from the same window, and nothing else.
    if (m.t === 'hana:approve-takes') {
      this.takesFrom = e.source;
      this.takesOwn = m.own;
      return true;
    }
    if (m.t === 'hana:approve-hello') {
      const takes = this.takesFrom !== null && this.takesFrom === e.source ? this.takesOwn : 0;
      this.takesFrom = null;
      this.takesOwn = 0;
      if (e.source !== this.popup) {
        this.partnerHello(e.source, takes);
        return true;
      }
      this.takes = takes;
    }
    if (!this.popup || e.source !== this.popup) return true;
    switch (m.t) {
      case 'hana:approve-hello':
        this.connected = true;
        this.confirmsTold = false; // a reloaded page is told again
        this.lastActivity = this.d.now();
        // A reloaded popup lost what it showed: show it again.
        if (this.current) {
          const again = this.current;
          this.current = null;
          this.queue.unshift(again);
        }
        if (this.waiting) {
          // A reloaded waiting window lost its words: told again, or let go if the sign-in is no longer loading.
          const wait = this.d.signinWait?.() ?? null;
          if (wait === null) this.waiting = false;
          else {
            this.tellApp(this.popup);
            tellWait(this.popup, this.d.authOrigin, wait);
            this.showHeld();
          }
        }
        this.pump();
        break;
      case 'hana:approve-waiting':
        // Only from the window that was told to wait, and only while it waits.
        if (this.waiting) this.d.onWaiting?.();
        break;
      case 'hana:approve-cancel':
        // Its bye follows: the window goes there.
        this.windowCancelled('rejected');
        break;
      case 'hana:approve-result':
      case 'hana:consent-result': {
        const item = this.current;
        // D1054: every result from the popup in use is answered; anything not taken below is `rejected` for it.
        const popup = this.popup;
        if (!item || item.id !== m.id || !this.connected) {
          tellAnswered(popup, this.d.authOrigin, m.id, 'rejected');
          break;
        }
        // Past its 5 min (a late, throttled timer): ended here as the timer would end it. The window is told it was
        // not approved and stays to say so (it closes itself after its countdown, or shows what comes next).
        if (this.d.now() - item.createdAt >= APPROVAL_TTL_MS) {
          tellAnswered(popup, this.d.authOrigin, m.id, 'rejected');
          this.expire(item, false);
          break;
        }
        // A Reject (or Don't allow) is `rejected` whatever its digest; an Approve (Allow) is taken only when its digest
        // matches, and one that doesn't is `unmatched` (4001 without a reason: the person pressed no Reject).
        let outcome: ApprovalOutcome;
        if (m.t === 'hana:approve-result' && item.type === 'sign') {
          outcome = !m.approved ? 'rejected' : digestsEqual(m.digest, approvalDigest({ ...item.subject, id: item.id, parentOrigin: this.d.parentOrigin })) ? 'approved' : 'unmatched';
        } else if (m.t === 'hana:consent-result' && item.type === 'consent') {
          const expected = consentDigest({ id: item.id, policyId: item.policyId, parentOrigin: this.d.parentOrigin, expiresAtMs: item.expiresAtMs });
          outcome = !m.allowed ? 'rejected' : digestsEqual(m.digest, expected) ? 'approved' : 'unmatched';
        } else {
          // An approval answer to a consent screen or the reverse: ignored (the request stays), not approved.
          tellAnswered(popup, this.d.authOrigin, m.id, 'rejected');
          break;
        }
        // D1064: a consent's Allow taken is answered when the vault has saved it (requestConsent's `saved`), not now.
        if (item.type === 'consent' && outcome === 'approved') item.allowedIn = popup;
        else tellAnswered(popup, this.d.authOrigin, m.id, outcome === 'approved' ? 'approved' : 'rejected');
        this.current = null;
        this.batchDone += 1;
        this.lastActivity = this.d.now();
        this.finish(item, outcome);
        this.pump();
        break;
      }
      case 'hana:approve-bye': {
        // The window says bye only from a screen with no request on it (Close now on an end screen or on "Still
        // checking", its own idle close). A request on show here was sent while that bye was on its way (the next of
        // a queue crossing a Close now): the person never saw it, so it goes back to the head of the queue, for the
        // launcher, rather than being rejected. A window closed any other way still rejects what it shows.
        const unseen = this.current;
        if (unseen) {
          this.current = null;
          this.queue.unshift(unseen);
        }
        this.popupGone();
        break;
      }
      case 'hana:auto-approve-stop':
        this.d.onStop();
        break;
      case 'hana:email-revoke': {
        const popup = this.popup;
        const revoke = this.d.onEmailRevoke;
        if (!revoke) break;
        void revoke()
          .catch(() => false)
          .then((ok) => {
            try {
              popup.postMessage({ v: 1, t: 'hana:email-revoked', ok }, this.d.authOrigin);
            } catch {
              // The popup is gone: nothing to tell.
            }
          });
        break;
      }
    }
    return true;
  }
}

/** Whether `w`'s opener is `parent` (a cross-origin `opener` read is allowed; anything odd is false). */
function isOpenedBy(w: unknown, parent: unknown): boolean {
  if (w === null || w === undefined || parent === null || parent === undefined) return false;
  try {
    return (w as { opener?: unknown }).opener === parent;
  } catch {
    return false;
  }
}

/** D1054: tells the popup what the vault made of its answer for `id` (hana:approve-answered); a window that is gone is ignored. */
function tellAnswered(w: WindowRef, authOrigin: string, id: string, outcome: 'approved' | 'rejected' | 'not_recorded'): void {
  try {
    w.postMessage({ v: 1, t: 'hana:approve-answered', id, outcome }, authOrigin);
  } catch {
    // Closed or navigated away.
  }
}

/** D1054: tells the popup this vault answers every result (hana:approve-confirms); a window that is gone is ignored. */
function tellConfirms(w: WindowRef, authOrigin: string): void {
  try {
    w.postMessage({ v: 1, t: 'hana:approve-confirms' }, authOrigin);
  } catch {
    // Closed or navigated away.
  }
}

/** Tells a popup on authOrigin to close itself (hana:approve-close); a window that is gone is ignored. */
function tell(w: WindowRef, authOrigin: string): void {
  try {
    w.postMessage({ v: 1, t: 'hana:approve-close' }, authOrigin);
  } catch {
    // Closed or navigated away.
  }
}

function isClosed(w: WindowRef): boolean {
  try {
    return w.closed;
  } catch {
    return true;
  }
}

/** A plain-object copy of the policy (frozen objects clone fine, but a copy keeps the queue's value private). */
const structuredPolicy = (policy: AutoApprovePolicyV1): Record<string, unknown> => JSON.parse(JSON.stringify(policy)) as Record<string, unknown>;

/** Quiet sign-in (D1009): tells a waiting popup how its sign-in stands (hana:approve-wait); a window that is gone is ignored. */
function tellWait(w: WindowRef, authOrigin: string, state: 'loading' | 'slow' | 'done'): void {
  try {
    w.postMessage({ v: 1, t: 'hana:approve-wait', state }, authOrigin);
  } catch {
    // Closed or navigated away.
  }
}
