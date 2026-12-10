### D997. Instant sign-in step 3: the card offers the wallet's whole address for copying before the key, only where this browser's saved copy and the on-chain check agree exactly; an address offered and not confirmed is warned about, and staff are told
- Date 2026-12-09 · Status: **superseded by D1009 (quiet sign-in piece 3, 2026-12-10; see the last line)**; before that: **asked for by the coordinator, 2026-12-09** (with the Tech Lead's confirmation of the
  saved copy, D992: "the card shows full, copyable addresses before the key exists only when two independent sources
  agree exactly"); built on branch `feat/instant-signin-full-when-agree` (stacked on D992 and D996; not merged, not
  deployed). **Decided by the Tech Lead on 2026-12-10: option A, ship on testnet and decide again before mainnet;
  the five wordings and "copied, not shown" approved as built** (the last paragraph of this entry has it in full);
  the wording table, with a screenshot of each state, is in the pull request · Relates to D992 (the saved copy; its choice 5, "not
  copyable from the saved copy alone", stands), D990 (the card), D982 decision 15 (a mismatch after display),
  D988 (the opt-in for a page), D962 (which path a sign-in can open), D985 (never retried) · Docs: `security.md`
  "The card's copy", `architecture.md` "Instant sign-in step 3", `operations.md` "Instant sign-in step 3",
  `api.md` (the discard report), `instant-signin-spec.md` "2026-12-09: the card's copy" · Migration: none · Playbook
  `early-addresses-discarded`.
- **The rule, per chain.** The card's line for a chain offers the copy only while all of this holds: the environment's
  instant sign-in switch is on; this browser's saved copy is up for the identity whose token was just checked (D992's
  one rule) and has a line for the chain; the on-chain check ended `found` for the same path, with the chain
  verified on both NEAR providers, its record `confirmed` by a key earlier, and displayable (`windowAddresses`);
  and the saved copy's salted hash of the whole address is exactly the check's address (`copy.matches`). No copy, a
  record only `on_chain`, a provider that failed or differed, a check that did not end, a copy that came down, the
  switch off: the line is as before D997 (shortened, "Still loading", not copyable). `EarlySignIn.tellAgreed`
  (`packages/web/src/vault/early-signin.ts`) names the agreeing chains; `EarlyDisplay` checks each address again
  (canonical form, the short form on show equal to the address's own) and fails closed.
- **What an attacker now needs.** To put a wrong whole address on a user's clipboard: write this browser profile's
  vault storage (a planted copy, which needs the victim's account id) **and** make Journear's lookup and both NEAR
  providers agree on the same wrong address for a record a key had confirmed (a wrong record on chain, or the
  database and both providers controlled together). Either alone changes nothing: a planted copy alone is D992's
  case (short, "Still loading"), a wrong record alone is decision 15's (short, and it disagrees with the copy, which
  takes the copy's lines down).
- **Different from what was asked: the whole address is not drawn.** The line keeps its shortened form and gains the
  word "Copy"; a tap puts the whole address on the clipboard. Why: the vault frame is 320 × 72 px in every released
  SDK (the SDK sets the size, the vault cannot), and a Stellar address is 56 characters, a NEAR one 64: three whole
  addresses do not fit, and a wrapped or scrolled address is harder to check than its two ends. The whole address
  is in the frame's document only for the moment of the copy (an off-screen, read-only field, removed at once):
  never drawn, never in a label, an attribute or a message to the page.
- **The control.** While a card has a line that offers the copy, a transparent zone lies over the frame; a trusted
  tap is given to the line under it, found from where the lines are at that moment (nothing is positioned ahead of
  time, so a hidden or resized frame cannot make a tap copy another line's address); a tap anywhere else is the
  launcher's own. Each such line also has its own real button, visually hidden, named "Copy your <chain> address",
  for a keyboard and a screen reader; the line is outlined while it has the focus. Only a trusted click copies
  (`isTrusted`): the partner's page cannot script the frame, and a script in the frame is not a tap. After a copy
  the line says "Copied" for 2 s (`CARD_COPIED_MS`) and a screen reader hears "<chain> address copied".
- **Clipboard: found by test, in a cross-site frame as the SDKs make it** (Chromium, Firefox, WebKit; the frame has
  no `allow` attribute in any released SDK). `navigator.clipboard.writeText` is refused in Chromium there
  (`NotAllowedError`: the Clipboard API is blocked by permissions policy) and works in Firefox and WebKit;
  `document.execCommand('copy')` inside a trusted click works in all three. So `copyText` (`launcher.ts`) uses
  `execCommand` and falls back to the async clipboard only where `execCommand` says no. **No SDK change is needed.**
  Where neither works, nothing is claimed (the line does not say "Copied").
- **"Offered and not confirmed": one rule for every end.** From the moment the card draws a line's copy control the
  user may have that address on the clipboard. The key confirms it only if the sign-in ends on the same path with
  exactly that address. Every other end is told to the user, and all but the user's own act to staff:

  | How the sign-in ends | The sign-in | The card | Staff |
  |---|---|---|---|
  | The key, the same path, every offered address equal | carries on | "Your wallet is ready", the key's own lines | nothing |
  | The key, the same path, an offered address differs | **stopped** (`wallet_check_failed`), signed out; `login()`'s error ends with the notice's sentence | "Sign-in stopped. Don’t use an address you copied just now." and "Sign in again" | the record is withdrawn (the mismatch alert) and `copy_mismatch`; both waited for, at most 3 s |
  | The key, on another path than the one shown | **stopped**, the same way | the same card | `copy_path_moved`; nothing is compared or withdrawn |
  | A failure before the key (a refusal, the pairing, an unchecked identity, any error) | fails as it would | "Sign-in didn’t finish. Don’t use an address you copied just now." and "Sign in again" | `copy_pairing_failed`, `copy_identity_unchecked` or `copy_other` |
  | The sign-in times out | fails as it would | the same failure card | `copy_timeout` |
  | The user's own act: a cancel, the window closed, a blocked window dismissed, a newer sign-in, a sign-out here or in another tab | ends as it would | the notice "If you copied an address just now, don’t use it." until it is tapped (a tap only dismisses it; nothing else takes it away, no clock either) | nothing |
  | The tab is closed, the page reloaded or the frame destroyed while the copy is on offer | ends with its document | **at the next vault start in this browser for the app (within 24 h): the notice, until it is tapped** (see "the warning is owed across reloads" below; before 2026-12-09's re-check: nothing) | `copy_page_closed`: counted, never alerted alone |
  | Any of the warning rows above, and the page is reloaded (or the tab closed) before the user taps the warning | | at the next vault start for the app (within 24 h): the notice, until it is tapped | nothing more |
  | The key was equal, and something fails afterwards | fails as it would | the ordinary failure card | nothing: the address was confirmed |

  The stop on another path is new: before D997 a moved path only hid the lines. A path can move only to another
  path of the same identity (D962), so the wallet that opens is still the user's; but the address on the clipboard
  is then not the address of the wallet this sign-in opened, and nothing later would say so.
- **The reviewer's alternative, "offer the copy only once the path can no longer change": looked at, not built.** In
  the default flow the path is fixed inside the one `POST /v1/login`, the same answer that brings the key: there is
  no earlier point to wait for. An earlier point exists only by reading the session on chain while the MPC is
  still working, which costs a poll and would take away only the moved-path row of the table. The rule above covers
  every row instead.
- **Staff are told, and what that needs.** Yes: an address offered for copying and contradicted means both sources
  were wrong at once, which is the two-sided attack above or a serious fault. The vault sends the existing discard
  report with `copy_` before the reason (core `EARLY_COPY_DISCARD_PREFIX`; the same signed message, limits and
  rating). The API takes it from **any** app (the card is Journear's, shown for every app; a page's report still
  needs the app's opt-in, D988) and writes the same `early_addresses_discarded` alert with `sentToPage: false,
  offeredForCopy: true` and the plain reason. Where the page was also sent the addresses (an opted-in app), the one
  report is the page's (`sentToPage: true`). It needs: **the API deployed with or before the vault** (an older API
  answers `400` to a `copy_` reason; the vault drops that, the user is still warned and the sign-in still stopped,
  but staff hear nothing), and playbook `early-addresses-discarded`, which now starts with "a row with
  `offeredForCopy`". No migration, no new secret, no new alert kind.
- **What the partner's page can learn.** Nothing of the address, in any form, before the key: no early event, no
  `loginProgress` stage, no change of the frame's size, and the `ui` words are the same with and without the copy
  (tested against SDKs 0.0.0, 0.3.1, 0.5.3 and 0.6.0). It can learn that a warning was shown: the notice's label is
  its fixed sentence, and the stop's error message ends with it. A page that covers or moves the frame to win a tap
  gets the user's own agreed address onto the user's clipboard and is told nothing; reading the clipboard needs the
  browser's own permission, and what it would read is what the key gives that page seconds later.
- **No switch of its own.** The environment's instant sign-in switch stops it with everything early; a release with
  `EARLY_COPY_WHEN_AGREE` false stops only this.
- **Marks.** `hana-early:agreed` (both sources named at least one chain) and `hana-early:card-copy` (the card first
  drew a copy control), beside the others in the vault frame.
- **Tests.** Unit: `early-saved.test.ts` and `early-saved-copy.test.ts` (the rule's every part, each end of the
  table, the SDK comparison), `signin-card.test.ts` (the card's states), `dom.test.ts` "D997" (the zone, the
  buttons, the trusted click, the clipboard's two ways), `apps/api/test/instant-signin.test.ts` (the `copy_`
  reports). End to end, never retried, Chromium: `instant-signin-saved-copy.spec.ts` "D997" (a real tap and a real
  paste give the wallet's whole address; the keyboard; a failure; a sign-out; a planted copy with a wrong record on
  chain is offered, stopped at the key and reported). Mutation checks are listed in the pull request.
- **Changed after PR 286's security review, 2026-12-09** (ready after changes; the agreement rule, the copied address
  and the stop logic held up):
  1. *A warning about a copied address has no clock.* The stop card, the failure card and the notice ran on a 30 s
     wall clock, in a hidden tab too. Someone who taps "Copy" usually goes elsewhere to paste, so the warning could
     show and go unseen with the unconfirmed address still on the clipboard. Now each of the three stays until the
     user taps it. The price, accepted: until then it holds the launcher, so a later sign-in's card or an approval's
     button waits under it (one tap). A failure card with **no** copy warning keeps its 30 s, counted only while
     the document is on show (1 s steps; a step counts only if the document was on show at its start and its end;
     one step per timer at most, so a frozen page's late timers cannot use it up). The table above says "until it
     is tapped".
  2. *The key confirms by the whole address, not the shortened line.* The card took the key's own line as the
     confirmation when its shortened form equalled the one drawn. The early part's own comparison already stopped
     the sign-in on any difference, so this was the second check only, but a second check that two addresses with
     the same ends would pass. Now `EarlyDisplay` holds the whole address of each chain whose control the card drew
     and, at the key, tells the card which chains the key's whole address confirms.
  3. *`mismatch` and `path_moved` reports have an hourly budget of their own* (20 per app, `DISCARD_STOP_ALERTS_PER_HOUR`;
     past it a `burst` row of their own). Since `copy_` reports come from any app, the shared 20 an hour could be
     spent by ordinary failures and leave a real one counted in the burst row.
  4. *"Copied" cannot be verified, and is not checked on real phones.* `execCommand('copy')` can answer true
     without copying on some mobile browsers; the frame cannot read the clipboard back. Stated in `security.md`
     (residual 5) and `mainnet-readiness.md` 7.19: real-device checks on iOS Safari, Android Chrome and in-app
     webviews before mainnet, and with them a fresh look at whether "Copy" should wait for the key. The end-to-end
     tests now also assert that each warning card's heading and button fit unclipped in the 72 px frame.
- **Changed after PR 286's re-check, 2026-12-09: the warning is owed across reloads.** The re-check found one Low
  left: the warning lived only in the vault document's memory, so a reload (common after a `login()` that was
  refused), a closed tab or a destroyed frame lost it, while the docs said "nothing else takes it away". The
  coordinator asked for the stronger of the reviewer's two options. Built (`packages/web/src/vault/copy-warning.ts`,
  record.ts `CopyWarningRecord`):
  - **What is kept.** One entry in the vault's own record store per sign-in whose card drew a copy control:
    `{ v, t: 'copy-warning', sinceMs }` under `copy|<signer>|<appId>|<scopeId>|<random id>`. A time, and nothing
    else: no address (whole or short), no chain, no path, no identity, no session, no page.
  - **Written** when the card is about to draw its first copy control (the store is asked before the control is
    drawn). **Deleted** when the key confirms every offered address, or when the user taps the warning: the stop
    or failure card that carries it (its "Sign in again"), or the notice. Nothing else deletes it but its age.
  - **Shown** at the next vault start in this browser for the same app (signer, app, scope), after `ready`: the
    existing notice, "If you copied an address just now, don’t use it.", until tapped. No new words.
  - **Age limit, decided: 24 hours** (the coordinator's suggestion, taken). Why: the words say "just now", and
    past a day they are no longer true and the clipboard has almost always been written over; shorter (an hour)
    would miss a laptop closed overnight, which is the case the entry is for. Older entries are deleted unseen at
    the next vault start (of any app: the limit is a deletion limit); so is one dated more than 10 minutes ahead of
    the vault's server-corrected clock.
  - **A second tab, decided.** While the sign-in that wrote the entry is still running in a live tab, that tab
    holds a Web Lock named after the entry (the key may still confirm it). A vault that starts meanwhile waits
    behind the lock and shows nothing; when the sign-in ends, or its document goes away, it reads the entry again
    and shows the notice if it is still there. So: confirmed in the first tab, the second shows nothing; failed
    or stopped there, both warn; the first tab closed, the second warns. A start while another tab shows its
    warning untapped shows the notice too (the clipboard is the device's, not the tab's). A tap deletes the entry
    for later starts; a notice already on show in another tab stays until tapped there. A tab that was open before
    the entry existed shows nothing until its next start. Without Web Locks, a start during another tab's sign-in
    shows the notice at once (towards the warning).
  - **Storage unavailable, decided: today's behaviour.** No store, a write that fails, a store that cannot be read
    at the start: nothing is written or shown, nothing throws, and the warning is the card's alone (a reload loses
    it; a closed tab is only counted). A delete that fails twice leaves the entry: one warning too many.
  - **The partner's page** cannot read or write the entry (the vault origin's IndexedDB, partitioned by site), and
    cannot make one except by a sign-in whose card really offers a copy. It learns what it learns from the notice
    today: the launcher's label is the notice's fixed sentence.
  - **Another app** never sees it: the key names the signer, the app and the scope, and a vault lists only its own.
  - **A sign-out does not clear it, decided** (the coordinator's view, taken): the warning is about the clipboard,
    not the session. The saved copies are forgotten at a sign-out as before; the debt is not.
  - **Cost.** A returning user who reloads without tapping sees the notice again at every start for up to 24 h,
    over whatever the launcher would show (one tap). In a browser that clears site storage, the entry goes with it.
  - **Tests.** `copy-warning.test.ts` (the entry, the limit, another app, values that are not entries, the second
    tab, storage failures), `signin-card.test.ts` "owed across reloads" (what the card tells the store, and when),
    `early-saved-copy.test.ts` (through the whole vault: a reload after a stop and after a failure, a tab closed
    mid sign-in, confirmed then reload, tapped then reload, the age limit, another app, a sign-out, second tabs, a
    refusing store), e2e `instant-signin-saved-copy.spec.ts` "D997" (a real reload after a stop and in the middle
    of a sign-in shows the notice; after a confirmed sign-in, and after the tap, nothing).
- **Decided by the Tech Lead, 2026-12-10** (PR 286, "Copy before the key arrives"; relayed by the coordinator):
  - **Option A: ship on testnet, decide again before mainnet.** The feature is no longer waiting for an approval to
    merge. It is not approved for mainnet: whether a card may offer "Copy" before the key at all is decided again
    before mainnet, with the real-device clipboard results (`mainnet-readiness.md` 7.19).
  - **All five wordings approved as built:** "Copy"; "Copied"; "Sign-in stopped. Don’t use an address you copied
    just now."; "Sign-in didn’t finish. Don’t use an address you copied just now."; "If you copied an address just
    now, don’t use it."
  - **The two screen-reader labels approved as written** (the Tech Lead, 2026-12-10): "Copy your <chain> address"
    and "<chain> address copied".
  - **"Copied, not shown" approved:** the line keeps the shortened address and the tap copies the whole one; the
    whole address is never drawn ("Different from what was asked" above).
  - Nothing in the code changed with this decision.
- **Address impact: none.** Nothing derives a key or a path. No contract change, no SDK change, no migration.

