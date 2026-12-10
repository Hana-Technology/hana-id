# Instant sign-in spec (direction B: design approved by the Tech Lead on 2026-12-08; built piece by piece)

Last verified: 2026-12-10 (branch `feat/instant-signin-full-when-agree`, docs only: step 3's words and control approved for testnet (D997, 2026-12-10)); 2026-12-09 (branch `feat/instant-signin-full-when-agree`, after PR 286's re-check: the copy warning is kept across a reload or a closed tab); 2026-12-09 (branch `feat/instant-signin-full-when-agree`, not merged, not deployed: D997, step 3, the card's copy where both sources agree); 2026-12-09 (branch `perf/signin-cuts-2`, not merged, not deployed: the section on sign-in step 4 gains "The banners read for every sign-in" and the request count follows; a pointer to the pairing check's precompute, D994 item 11, and the retry of a failed banners read, D995 item 17); 2026-12-09 (branch `feat/signin-no-email-wait`, not merged, not deployed: sign-in step 4's migration renumbered 0044 to 0045, since D996's record of revoked shares takes 0044); 2026-12-09 (branch `feat/signin-no-email-wait`, PR 279's review, not merged, not deployed: the request count in the section on sign-in step 4); 2026-12-09 (branch `feat/signin-no-email-wait`, not merged, not deployed: the new section on sign-in step 4 (D995: the email match is not waited for; its two reads are the early check's) and Appendix B, seven speed questions for NEAR's MPC team, noted and not sent; a 2026-12-09 line in "The stay-unlocked limits": 7 days decided by raising the contract's ceiling, with the passkey upgrade, not built); 2026-12-09 (branch `feat/revoked-share-record`, not merged, not deployed: D996, the saved copy's sign-out line: the API's record and the vault's "ask again" entry); 2026-12-09 (branch `feat/instant-signin-saved-copy`, after PR 277's security review, not merged, not deployed: 90 days as a deletion limit, what a sign-out from Passport Home reaches); 2026-12-09 (branch `feat/instant-signin-saved-copy`, not merged, not deployed: the D992 section, this browser's saved copy, and the non-goal it replaces); 2026-12-09 (branch `perf/signin-api-cuts`, not merged, not deployed: "The read", a dated note after step 8 on how the lookup's steps overlap in the code); 2026-12-09 (branch `feat/instant-signin-leave-switch`, after PR 275's review: the switch reaches a page already open, a sign-in's background re-read of GET /v1/app, the chain step's newest answer); 2026-12-09 (branch `feat/instant-signin-leave-switch`, not merged, not deployed: the early close's own off switch, on by default, migration 0043); 2026-12-09 (branch `feat/instant-signin-window-leaves`, after PR 271's review: the D990 section's `leave` settling and the off-switch options); 2026-12-09 (branch `feat/instant-signin-window-leaves`, not merged, not deployed: the D990 section, the window leaving at the chain step and the card's lines; dated notes in "What the sign-in window shows meanwhile" and "Off switches"); 2026-12-09 (branch `fix/instant-signin-confirm-real-network`, not merged, not deployed: step 0: the early check's limits, the confirm's trigger and what it means, a late check compared); 2026-12-09 (branch `fix/instant-signin-review-api`: the status line only, pointing to the current-state docs and the generation raise's runbook); 2026-12-09 (branch `test/instant-signin-e2e-gaps`: the status line, piece 7's tests); 2026-12-09 (branch `feat/instant-signin-alerts`, after PR 254's review: the status line's alert wording); 2026-12-09 (branch `feat/instant-signin-alerts`, not merged: the status line, piece 6 built on the API side, the contract counter left for later); 2026-12-09 (branch `feat/instant-signin-write`, not merged: the status line, piece 4c); 2026-12-09 (branch `feat/instant-signin-home`, not merged: the status line, Home's withdrawal and the pin clearing built); 2026-12-09 (branch `feat/instant-signin-join`, not merged: the status line, pieces 4a and 4b joined); 2026-12-08 (branch `feat/instant-signin-window`, from `next` @ `cc4dbc58`, not merged: the build plan's dated status line for piece 4b); 2026-12-08 (branch `feat/instant-signin-vault`, after PR 249's review: the status line names the refusal and `page_closed`); 2026-12-08 (branch `feat/instant-signin-vault`, not merged: the status line and the build plan's piece
4 row: piece 4a, the vault's early check with no display, built); 2026-12-08 (branch `docs/instant-signin-decisions-1208`, from `next` @ `2833caf6`, docs only, not
merged: three design calls confirmed by the Tech Lead (D988: the window's shortened address for every app, kept
shortened after the key confirms, early addresses only from records a later sign-in confirmed); the confirm route's
rules 4 and 6 corrected after PR 246's review (a lookup within the last 10 minutes); the write's refusals checked
against the vectors' `refused_writes` (an all-zero entry, an entry not 32 bytes); dated pointers to D986 and D987;
the environment's switch (decision 17) corrected everywhere to an on switch, off by default, as D988's fourth point);
2026-12-08 (branch `docs/instant-signin-b-design`, fourth version, docs only, not merged: the Tech
Lead's answers of the evening recorded (design approved; 15, 13, 17, 19, 5, 6 and 3 as recommended; 16 built as a
staff switch per environment, off by default; 2 reversed: the sign-in window shows shortened addresses; Home unchanged
and a window-only mismatch counted as "nothing sent", both confirmed by them); the partner-facing "not yet verified"
design (each address's status, a shortened form, a type that is not a string); the consoles left as they are; the
entry's text gains a 0x00 terminator (the coordinator's change after PR 242's review); strings well formed; the
contract's refused-signature vectors; the estimate 38 to 48 days);
2026-12-08 (the same branch, third version: revised after
the re-review of `271153a5` (points 1 to 7 checked against the code on `next` @ `bd5c7796`: `get_session_opened`, the
`disputed` state and decision 19, the per-identity lookup budget, the pin's scope and clearing, three
contradictions, the salt secret, the view's finality, the window in words only); the estimate 35 to 44 days);
2026-12-08 (the same branch, second version: revised
after the independent security review of PR 240 (findings 1 to 11 checked against the code on `next` @ `bd5c7796`
and the design changed: the confirm route's rules, the record states, the member pin rule, the mismatch split, the
off switches, the withdrawal's address, the lookup's budget, privacy, the contract notes, A's leftovers) and the
Tech Lead's answers to decisions 1, 8, 10, 11 and 12; new decisions 15 to 18; the estimate 31 to 40 days);
2026-12-08 (the same branch, first version, from `next` @ `bd5c7796`: direction B chosen (D982); the measurements of 2026-12-08 after D979 and D980; option B designed; decision 8's two
providers checked against public sources; the two routes for the contract change; the build plan, "What the Tech
Lead does" and the decisions table rewritten). The parts written on 2026-12-08 were checked against the code on
`next` @ `bd5c7796`. The older parts were read on `origin/next` @ `39678870`, and their line numbers are as of that
commit (for example the vault's `chain` step, `login.ts:1040` there, is `login.ts:1152` now).

**Status: APPROVED, building piece by piece.** Direction B was chosen by the Tech Lead on 2026-12-08 (D982), and the
design, as revised after the security review and the re-review of PR 240, was **approved by the Tech Lead on the
evening of 2026-12-08** ("yes approve decisions 0"), with their answers to every decision that blocked code. Each piece
of the [build plan](#build-plan) is a PR reviewed on its own; piece 1 (`packages/core`) is under way (PR 242); piece 4
is split in two: 4a, the vault's early check with no display, is built on `feat/instant-signin-vault` (on top of
the API's PR 246, off, not merged; it also refuses a sign-in whose sent addresses differ, `wallet_check_failed`, and
reports the page going away as `page_closed`), and 4b, the display and the SDK, is built and joined to it on
`feat/instant-signin-join` (2026-12-09, not merged, not deployed); 4c, the vault's record write after a full sign-in
(never after an unlock: "After an unlock too, possibly" below is settled as no), is built on
`feat/instant-signin-write` with the API's write route of PR 248 (2026-12-09, not merged, not deployed). The two
test gaps before switching it on for partners are closed on `test/instant-signin-e2e-gaps` (piece 7, 2026-12-09, not
merged): a wrong record end to end (the stop, then a normal sign-in; Passport Home's withdrawal), and the whole-run
"no ordinary surface" sweep of [Tests for B](#tests-for-b) in a real browser (`security.md` lists what it covers and
what it does not). The whole-feature review's API-side fixes are on `fix/instant-signin-review-api` (2026-12-09, not
merged); this file is history from here: the current state is in `api.md`, `security.md` and `operations.md` (raising
the generation: operations.md "Instant sign-in: raising the generation"). What is still open is in [Decisions for the Tech Lead](#decisions-for-the-tech-lead): nothing in it blocks the code.

**What the Tech Lead's "yes" covered, and what it did not.** On 2026-12-08, after the measurements below, the main
session asked: "Shall I build option B (show read-only addresses early) on a branch for your review?" The Tech Lead
said "yes". That question described B only as "read-only addresses early, with a security review before merge". It
did not say again that B needs a change to the `hana-signer` contract, answers to this file's decisions 1 to 8, or
about 4 to 6 weeks of work (this file's estimate then, for A's pieces; for B it is now about 7 to 9 weeks of work, see the
[build plan](#build-plan)). So this file records the yes as: **direction B chosen; the design to be approved by the
Tech Lead before any code; the scope, the timing and the open decisions put to them here.** The yes is not yet an
approval of this design, of reversing D967 item 5's display-only rule, or of a contract change. Those are asked
below. *(2026-12-08, evening: all three were then approved by the Tech Lead with decision 0.)*

**B, in plain words.** When a returning user signs in on a partner's site that has asked for it, the partner's page
gets the wallet's addresses about 2.75 seconds after Google answers instead of about 9.9 seconds, marked "not yet
confirmed" and for reading only: showing balances, a greeting. Journear's own sign-in window meanwhile shows the
addresses shortened (`0x3623…fe72`), marked as still loading, with no way to copy them (decision 2, as the Tech Lead
chose). Copying an address, showing it as a deposit address
and signing still wait for the wallet's key, as today. When the key arrives the page is told "confirmed", or, if the
key disagrees, "throw these away", and the sign-in ends. The addresses are proven before they are sent: a fingerprint
of them, recorded once in the `hana-signer` contract and read through two NEAR providers, must match. The design is in
[Option B: the design](#option-b-the-design); the rest of this file is the machinery A and B share.

## The measurements behind the choice (2026-12-08)

Five fresh Google sign-ins by the Tech Lead, in Chrome, on sandbox-dev's deployed demo at `develop` @ `9820ea49`,
after the side-by-side reads of D979 and D980 went live that day [measured: the Tech Lead's runs, reported to the
main session; the per-stage numbers below are theirs]:

| Stage | Median | The five runs | Earlier the same day |
|---|---|---|---|
| From Google's token to the addresses (the whole sign-in after Google) | **9.88 s** | 8.20 to 10.94 s | 11.72 s after the dRPC swap (D977, D979); 14.3 s before it (D977) |
| From the token to our checks done (the vault's `verify` stage ends) | 2.40 s | 2.84, 2.69, 2.40, 1.06, 1.99 | 2.2 s (D977) |
| Our checks before the transaction is sent, in all (the vault's and the API's) | about 3.5 s | | about 5.6 s (D979's "Why") |
| NEAR and the MPC (transaction sent to its outcome) | about 5.6 s | 5.55, 5.59, 6.42, 6.05, 5.59 | 5.9 s (`loginServerWait`, D977) |
| After the outcome (decrypt, the window's last word) | about 0.5 s | | |

sandbox-dev's two NEAR providers are now FastNEAR (`test.rpc.fastnear.com`, about 227 ms a read) and dRPC
(`near-testnet.drpc.org`, about 251 ms) (D977). Safari has not been measured yet.

**When B could show the addresses [estimate, not measured].** Nothing may reach the page before the real sign-in has
chosen its wallet, at its `chain` step ([the one rule](#one-rule-for-showing-anything)). On these runs that step
comes just after our checks: 2.40 s, plus the scope wait and the path read, an estimated 2.7 s (not measured as a
number of its own). The early check starts when the token's signature has been checked, before google-match, and
needs two provider reads of about a quarter of a second each, side by side, and one round trip to our API: an
estimated 0.35 s, so at worst it is done about 0.35 s after the checks. **The addresses would reach an opted-in
partner's page about 2.75 s after the token** (the later of the `chain` step and the checks + 0.35 s), **against
9.88 s today**: about 7 seconds sooner for the partner's read-only screens. Piece 0 of the build measures it.

**A correction to this file's earlier numbers.** Earlier versions said the early display would come "about a second"
after the sign-in is recognised ([Summary](#summary), [Goals](#goals-and-non-goals)), or "≈ 0.5–1.5 s" ([What each
surface shows](#what-each-surface-shows-and-when)). That was too optimistic: it counted the early check alone and left
out that nothing may show before the real sign-in has chosen its wallet, which comes after our checks (2.4 s median
today). Likewise "the partner's own screens still take about 7 seconds" is about 9.9 s after the token, measured on
2026-12-08. The older text is kept as it was written, with dated notes where it leans on those numbers.

## History of the direction

Kept as written at the time. The newest is last.

**2026-12-04: parked (C).** Reviewed once independently (PR 198) and revised the same day; the corrections are listed
under [What the review changed](#what-the-review-changed). Why it was parked, in plain words: the design was safe,
but on a fresh sign-in it delivered little: a "your wallet is loading" message. The partner's own screens still took
about 7 seconds, and the sign-in window was on screen for that whole wait anyway. The change that removes the wait
for a returning user is the longer stay-unlocked window (since deployed). The fingerprint would ship inside the
passkey contract change, whose contract work was weeks away, so nothing was lost by waiting. The three options then:

- **A.** Build it as designed, with the early wallet shown in the sign-in window.
- **B.** A, and also give the partner's page the addresses marked "not yet confirmed", for reading only (balances, a
  greeting), through a separate opt-in event; copying, deposits and signing still wait for the key. This reverses
  D967 item 5's display-only rule.
- **C.** Stay as today: not built.

Inputs suggested for choosing again (the review's): the timings measured again on sandbox-dev, Safari included;
NEAR's answers to the three questions in [Appendix A](#appendix-a-three-questions-for-nears-mpc-team); and how much the
stay-unlocked change solved in practice.

**2026-12-08: A closed** (the Tech Lead, "let's close A"; D967's dated line). A brings no speed: it turns a blank wait
into the same wait with "Loading your wallet" and the addresses on screen, while adding contract code, a database
carrier and a new way to fail. What was left was B or nothing (C). B builds everything A would, so the design below
still applies. The [Words only](#words-only-with-no-fingerprint) note was not part of that decision.

**2026-12-08, later: the timings measured again (D977).** Five fresh Google sign-ins took a median **14.3 s** from the
token to the addresses, not the 7 s this file assumed: `verify` 2.2 s, then `chain` 12.3 s, of which 7.5 s was
`POST /v1/login` and about 4.7 s came before it. For a sign-in that opens a linked wallet (a member), that 4.7 s was
mostly one read of both NEAR providers side by side (`confirmPath`), which waited for sandbox-dev's slow second
provider, `rpc.testnet.near.org` (3.2 to 3.7 s a read). The second provider was then swapped to dRPC. B's early
result was then estimated at roughly 6.6 s after the token on that day's flow, and 3 to 4 s once the slow read was
gone (estimates from those stages, not measured).

**2026-12-08, later still: direction B chosen (D982).** After D979 and D980 went live and the measurements
[above](#the-measurements-behind-the-choice-2026-12-08) were taken, the Tech Lead said yes to building B on a branch
for their review. What that yes covered is in the status block. The earlier condition, "decided before the passkey
contract work reaches its piece 3", no longer decides anything: the direction is chosen. Whether B's contract part
waits for the passkey upgrade or goes in an upgrade of its own sooner is decision 10
([Sequencing](#sequencing-wait-for-the-passkey-upgrade-or-an-upgrade-of-its-own)).

**2026-12-08, later: an independent security review of PR 240, and the Tech Lead's first answers.** The review's
verdict: "not safe to approve as written; safe with findings 1 to 4 changed; fix 5 to 7 before build". Every finding
was checked against the code and the design changed ([What the review of PR 240 changed](#what-the-review-of-pr-240-changed)).
The Tech Lead answered decisions 10 (route ii), 8, 11, 12 and 1 as recommended; decision 0 waits for this revision.

If the design is approved, this file becomes the source of truth for the build. Reference docs (`architecture.md`,
`security.md`, `contract-interface.md`, `api.md`, `integration.md`, `operations.md`, `playbooks.md`) are updated in the
same branches as the code, not now.

## Decisions for the Tech Lead

Rewritten on 2026-12-08 for direction B, and again the same day after the independent security review of PR 240 and
the Tech Lead's answers. Each question in a sentence or two, with one recommendation and its reason; the longer reasons
are under the same number in [The decisions and their reasons](#the-decisions-and-their-reasons). Updated again on
the evening of 2026-12-08 with the Tech Lead's approval and answers: **nothing open blocks code.**

**Answered by the Tech Lead on 2026-12-08, evening** ("yes approve decisions 0"; D982):

| # | The question | Answer |
|---|---|---|
| 0 | Approve B as designed, as revised after the security review and the re-review | **Approved.** D967 item 5's display-only rule is reversed for partner pages that opt in; every other D967 rule is kept |
| 16 | A member's sign-in gets early addresses only where this browser already opened that wallet on the same site | **Built as a switch per environment that staff control, off by default on sandbox and production.** Off: a member's sign-in gets early addresses like any other. On: the pin rule applies. The pin clearing and the alerts stay in both cases. The Tech Lead's reason: two NEAR providers lying together is rare ("I think we're overthinking it"). What off means: [Threat model additions for B](#threat-model-additions-for-b), B2 |
| 2 | What Journear's own sign-in window shows during the wait | **Reversed from the recommendation: shortened addresses** (`0x3623…fe72`), not selectable, no copy, marked as still loading, replaced when the key confirms. The Tech Lead's reason: a user who can't obtain the full address can't send money to a poisoned one. The counter-argument (a look-alike matching both ends) is known and accepted for a wait of about 6 seconds. [What the sign-in window shows meanwhile](#what-the-sign-in-window-shows-meanwhile-decision-2) |
| 15 | When the key disagrees with the early record | **As recommended**: sent to a page, `discard` and end the sign-in; nothing sent, finish at once and withdraw in the background. **Confirmed by the Tech Lead:** a mismatch where only Journear's own window showed shortened addresses counts as nothing sent |
| 13 | Two wait messages for every partner on the new SDK | **As recommended** |
| 17 | One switch for a whole environment | **As recommended.** Its default is **off** (made plain later on 2026-12-08, D988): B does nothing in an environment until staff switch it on; staff can switch it off again at any time, the API may switch it off by itself (decision 19, D986), and the API never switches it on |
| 19 | Withdrawals held as "disputed" when too many arrive | **As recommended** |
| 5 | Salts rebuildable from a secret the API holds | **As recommended** |
| 6 | Salts for partners with their own Google client | **As recommended: allow** |
| 3 | No staff command restores a withdrawn record | **As recommended** |
| — | Passport Home: shortened addresses there too? | **No: confirmed by the Tech Lead.** Home stays as it is (D967 item 6, deployed: no shortened form of an address the key hasn't confirmed). The sign-in window and Home follow different rules on purpose |
| — | The display rule in a partner's own app, and the consoles | **Confirmed by the Tech Lead:** in a partner's own app, where its users are, an unconfirmed address is shown as unconfirmed, shortened, with no copy and never as a deposit address until confirmed ([What "not yet confirmed" obliges](#what-not-yet-confirmed-obliges-a-partner-to-do)). The partner console and the admin console are not changed by B |
| — | A partner's app must be told that an early address is not yet verified (a new requirement of the Tech Lead's) | Designed in [The event](#the-event): each address carries `status: 'unconfirmed'` and a ready-made shortened form, and its type is not a string |

**Confirmed by the Tech Lead later on 2026-12-08 (D988)**: three calls this design had made without asking them.
None changes the design. They rest on the evening's answers: for a partner, early addresses are off by default at
every layer, and a partner's app receives nothing early unless the environment's switch (staff), the app's own
setting (staff, `earlyAddresses`) and the partner's own code all ask for it.

| The call | Confirmed | The alternative, not chosen |
|---|---|---|
| The sign-in window shows the shortened, uncopyable address during the wait **for every app** in an environment where B is switched on, whether or not the partner opted in; the partner's app still gets nothing early without all three layers ([What the window shows](#what-each-surface-shows-and-when)) | **Yes** ("ok go with your recommendation") | The window's lines only for apps that opted in |
| The window **keeps the address shortened after the key confirms it**; the window closes a moment later, and the full address is in the partner's app and Passport Home | **Yes** ("OK on 2 and 3") | Swap to the full, copyable address once confirmed |
| Early addresses (the window's lines and a partner's page alike) come **only from records a different, later sign-in has confirmed**: the first sign-in writes, the second confirms, the third is the first that feels instant ([Only records a key has confirmed](#only-records-a-key-has-confirmed-decision-11)) | **Yes** ("OK on 2 and 3") | Use the record from the second sign-in (advised against: one stolen session could write a wrong first record and have it shown at once) |

**Answered earlier on 2026-12-08** ("yes agreed with recommendations"):

| # | The question | Answer |
|---|---|---|
| 10 | The contract change: its own governed upgrade soon, or wait for the passkey upgrade? | **Its own governed upgrade (route ii).** D967 item 2 is amended: the fingerprint's layout is v5, the passkey change becomes v6 |
| 8 | The two NEAR providers on testnet | **Accept FastNEAR and dRPC for testnet, and ask dRPC in writing who runs its nodes.** Production needs two operators named and confirmed in writing |
| 11 | Send partner pages only records a later sign-in's key has already confirmed? | **Yes.** (The confirm route was then tightened by the review, finding 1: [Only records a key has confirmed](#only-records-a-key-has-confirmed-decision-11)) |
| 12 | Opt-in in two layers (staff switch per app, page setting in the SDK)? | **Yes** |
| 1 | One fingerprint per chain, written once and never changed? | **Yes** |

**Still open** (none blocks code):

| # | The question | Recommended | Why | Needed |
|---|---|---|---|---|
| 18 | In production, the second NEAR provider would learn at every sign-in which Google account is signing in to which app, from the user's IP address (review finding 8). Accept, with a provider whose privacy terms allow it, or limit the early check? | Decide when choosing production's providers; on testnet it is accepted with decision 8 | A privacy question about a named company, best answered with its terms in hand. **With decision 16's switch off it also carries more weight:** the written confirmation that a different company runs the second provider is then what stands between two lying providers and a wrong linked wallet's addresses in a partner's app | Before B is switched on in production |
| 14 | The partner terms clause for unconfirmed addresses | Draft in [Partner docs and terms](#partner-docs-and-terms); the Tech Lead approves the wording | Journear can't enforce what a partner's app does with an address, so the rule must be in the partner's agreement | Before switching it on for any partner other than Journear's own demos |
| 9 | Send the three questions in Appendix A to NEAR's MPC team? | Yes, any time | Their answers decide whether a later, provider-free proof is possible; B doesn't wait for them | Not blocking |

**Design choices made, not asked** (after the re-review of PR 240): the confirm route reads when a session was opened
from a new contract view, `get_session_opened`, added in B's own upgrade, rather than from the API's own records
([Contract changes](#contract-changes-contractshana-signer)); the fingerprint view is read at optimistic finality,
like the vault's other views; the vault deletes a member's pin after "I didn't do this" or a link removal in its
notice. After the Tech Lead's answers of the evening: the window is sent only the already-shortened forms, never a
full unconfirmed address; and the vault's element in the partner's page keeps fixed words only, because its words
reach the partner's page ([What the sign-in window shows](#what-the-sign-in-window-shows-meanwhile-decision-2)). Three
more calls made here then (the window's lines only from records a key has confirmed, for every app whether or not the
partner's page opted in, and kept shortened after the key confirms) were **confirmed by the Tech Lead later on
2026-12-08 (D988)**, in the table above, and are no longer the author's calls.
The coordinator's change after PR 242's review: the entry's text gains a 0x00 terminator ([The fingerprint](#the-fingerprint)).

No longer asked: 4 (replaced by 15); 7 (bring the passkey contract to sandbox-dev early: it mattered only for route
(i), and route (ii) was chosen).

Settled and not asked again: A is closed (2026-12-08); Passport Home shows no recorded address until the wallet is
opened there (D967 item 6, deployed); the stay-unlocked limits (D967 item 3, deployed 2026-12-08); "addresses from the
database with no proof" stays rejected (D967 item 4); nothing shows before the linked-wallet notice (D967 item 5,
kept under B).

## Contents

- [The measurements behind the choice (2026-12-08)](#the-measurements-behind-the-choice-2026-12-08)
- [History of the direction](#history-of-the-direction)
- [Decisions for the Tech Lead](#decisions-for-the-tech-lead)
- [Summary](#summary)
- [What the review changed](#what-the-review-changed)
- [What the review of PR 240 changed](#what-the-review-of-pr-240-changed)
- [What the re-review changed](#what-the-re-review-changed)
- [The Tech Lead's answers of 2026-12-08 (evening), and what they change](#the-tech-leads-answers-of-2026-12-08-evening-and-what-they-change)
- [2026-12-09: the window leaves at the chain step, and Journear's card (D990, steps 1a and 1b)](#2026-12-09-the-window-leaves-at-the-chain-step-and-journears-card-d990-steps-1a-and-1b)
- [2026-12-09: this browser's saved copy (D992, step 2)](#2026-12-09-this-browsers-saved-copy-d992-step-2)
- [2026-12-09: sign-in step 4, the email match is not waited for (D995)](#2026-12-09-sign-in-step-4-the-email-match-is-not-waited-for-d995)
- [How to read the claims](#how-to-read-the-claims)
- [What D967 decided, and what the design found](#what-d967-decided-and-what-the-design-found)
- [Goals and non-goals](#goals-and-non-goals)
- [Address impact (read first)](#address-impact-read-first)
- [Current state and baseline](#current-state-and-baseline)
- [The fingerprint](#the-fingerprint)
- [What authorises a write](#what-authorises-a-write)
- [Contract changes](#contract-changes-contractshana-signer)
- [Gas, storage and size](#gas-storage-and-size)
- [The API and the database](#the-api-and-the-database)
- [Flows](#flows)
- [What each surface shows, and when](#what-each-surface-shows-and-when)
- [Option B: the design](#option-b-the-design)
- [Decision 8, checked: who runs the two providers](#decision-8-checked-who-runs-the-two-providers)
- [Sequencing: wait for the passkey upgrade, or an upgrade of its own](#sequencing-wait-for-the-passkey-upgrade-or-an-upgrade-of-its-own)
- [Words only, with no fingerprint](#words-only-with-no-fingerprint)
- [The stay-unlocked limits](#the-stay-unlocked-limits)
- [Threat model](#threat-model)
- [What changes where](#what-changes-where)
- [Tests](#tests)
- [Audit scope and timing](#audit-scope-and-timing)
- [Build plan](#build-plan)
- [What the Tech Lead does](#what-the-tech-lead-does)
- [The decisions and their reasons](#the-decisions-and-their-reasons)
- [A later option: a proof signed by the MPC](#a-later-option-a-proof-signed-by-the-mpc)
- [To confirm](#to-confirm)
- [Docs to update when built](#docs-to-update-when-built)
- [Sources](#sources)
- [Appendix A: three questions for NEAR's MPC team](#appendix-a-three-questions-for-nears-mpc-team)
- [Appendix B: seven speed questions for NEAR's MPC team](#appendix-b-seven-speed-questions-for-nears-mpc-team)

## Summary

*(2026-12-08: this summary describes option A as written on 2026-12-04, and its timings are that day's. A is closed
and direction B is chosen: B is this machinery plus the partner page's event, in [Option B: the
design](#option-b-the-design). Measured on 2026-12-08, a full sign-in takes about 9.9 s from Google's token, not 7 s,
and nothing can show before about 2.75 s after it, not "about a second"
([the measurements](#the-measurements-behind-the-choice-2026-12-08)). Under B the sign-in window shows shortened
addresses marked as still loading (decision 2, as the Tech Lead chose on 2026-12-08, evening), and the partner's page
receives the checked addresses if it opted in.)*

A full sign-in takes about 7 seconds because the wallet's key is derived through NEAR's MPC every time. The key can't
be made faster. What can be shown sooner is **which wallet this is**: its addresses. A wallet path's addresses never
change, so they can be recorded once and shown at the next sign-in, provided the browser can prove the record is one
that a session on that wallet wrote.

The design (option A), in seven lines:

1. **The fingerprint.** For each chain, a SHA-256 over a fixed text, a 32-byte salt, the signer account, the wallet
   path, the derivation version, the chain's name and the address. 32 bytes. It says nothing about the address to
   anyone who doesn't hold the salt.
2. **On chain, once per chain.** After a full sign-in has derived the key, the vault asks the `hana-signer` contract
   to record the fingerprints under the wallet's path. The contract accepts the write only with a signature by the
   key of a live session on that path that has already been used. An entry is written once and never changes.
3. **The database carries the rest.** The API keeps the address and the salt beside the wallet directory, and hands
   them only to a caller that presents the fresh sign-in token **and** a signature by the session key that token is
   bound to. A token copied from the chain is not enough.
4. **The check, in the browser.** At a later sign-in the vault reads the wallet's path and its fingerprints from two
   NEAR RPC providers separately, recomputes each fingerprint from what the API sent, and counts an address as
   checked only if both providers and the recomputed value agree.
5. **Shown only once the real sign-in has chosen its wallet.** The check runs beside the sign-in, but nothing is
   shown until the sign-in itself has decided which wallet it opens, with no link being made, and that wallet is the
   one the check looked at. Anything missing, late or different: today's wait, nothing shown.
6. **Display only, in the sign-in window.** The early wallet appears in the sign-in window, which is still on screen,
   in short form, with nothing to copy. The partner's page receives no address, and no part of one, until the key
   has been derived and has confirmed it, exactly as today.
7. **Confirmed by the key.** When the key arrives, the vault compares. Equal: the sign-in completes as today.
   Different: the sign-in is refused, the session ended, that chain's record withdrawn and staff alerted.

Addresses: none moves. Nothing here is an input to a path, a key or an address.

**What it changes for the user, and what it does not.** During a sign-in today the sign-in window stays open and
says "Finishing sign-in…" until the key is ready. With option A, about a second in, it would say "Loading your
wallet" with the wallet's short addresses (or "Creating your wallet" the first time). The wait is the same length.
The partner's own screens (balances, a deposit address) still appear when the key is ready. **That limit is why the
Tech Lead parked this**: it makes the wait a known wallet loading, not a shorter wait. The longer stay-unlocked
window ([below](#the-stay-unlocked-limits)) is what removes the wait for a user who returns to the same site within
about a day.

**One thing the Tech Lead's later decision for Passport Home changes.** On the same day they decided that Home shows
no short form of an address it can't yet prove. The reason given with the recommendation they agreed to: 6 and 4
characters protect nothing. Applied to the sign-in
window, option A would show words only, and words need no fingerprint: the contract already knows whether a wallet
exists. That smaller variant is under [Words only, with no fingerprint](#words-only-with-no-fingerprint). It is the
author's note, not a decision.

## What the review changed

An independent review of the first draft (PR 198, 2026-12-04) found the design safe and found these to correct. Each
was checked against the code before it was written in. "M" are the review's main points, "S" its smaller ones.

| # | What was wrong or missing | Where it is now |
|---|---|---|
| M1 | The draft said the sign-in window closes and the user waits on the partner's page. In an environment with an email issuer the window stays open on "Finishing sign-in…" until the vault's last word, which is sent after the key is derived | [Current state](#current-state-and-baseline), [What each surface shows](#what-each-surface-shows-and-when), decision 2 |
| M2 | The draft could show a wallet before the sign-in had decided which wallet it opens | [One rule for showing anything](#one-rule-for-showing-anything) |
| M3 | The panel's words reach the partner's page, so a short address in them would too | [What each surface shows](#what-each-surface-shows-and-when): fixed words, no address characters; the test covers short forms and fragments |
| M4 | Passport Home: the draft disagreed with what is being built now; "for a few seconds" is wrong for Home; Home can't use the vault's report route | [Passport Home](#passport-home), threat row 5 |
| M5 | The mismatch path: the report was not awaited; the check could run again on the same page; the report shared a limit that unauthenticated calls can use up; it withdrew the whole wallet; a staff restore that staff can't judge; alerts with no limit | [A mismatch](#a-mismatch), [the withdrawal](#the-withdrawal) |
| M6 | Three statements claimed too much: "written once limits poisoning", "every such party can already derive the key", and a salt leak being "what a directory leak already gives" | Finding 4, [the attacker with one session](#what-authorises-a-write), threat rows 6 and 9, decision 6 |
| S1 | `passkey-spec.md` did not say the fingerprint map may join v5; a root removed by `retire_root` was not covered | A pointer in `passkey-spec.md`; [the situations](#the-situations) |
| S2 | The signed payload named neither the signer nor the path, and a session key can be registered again after it expires | [What authorises a write](#what-authorises-a-write) |
| S3 | Any chain name was accepted; the derivation version was not in the map's key | [Contract changes](#contract-changes-contractshana-signer) |
| S4 | The API would relay for any `key_index`; the storage charge needs the map flushed first | [The write path](#the-write-path), [Contract changes](#contract-changes-contractshana-signer) |
| S5 | "One relay per session key" contradicted "can simply be sent again" | [The write path](#the-write-path) step 5 |
| S6 | "Are the two RPC providers separate operators" was left for before mainnet | Decision 8, [piece 0](#build-plan), [Current state](#current-state-and-baseline) |
| S7 | The lookup counted the app's quota before the caller had proved anything | [The read](#the-read-post-v1walletslookup) |
| S8 | The vault's sign-in path was placed in the review's "should" tier and behind a runtime switch | [Audit scope and timing](#audit-scope-and-timing) |
| S9 | Decision 7 asked D967 item 2 again | Decision 7 |
| Notes | A restore bringing back a withdrawn row; the wallet record after an unlock; Home's list and the directory; the directory's deletion rules; a rebuildable salt; whether a mismatch should refuse; an early "who is this" hint | Threat row 7, [the write path](#the-write-path), [Passport Home](#passport-home), decisions 4 and 5, [To confirm](#to-confirm) |

## What the review of PR 240 changed

2026-12-08. An independent security review of this branch's first version of option B. Verdict: "not safe to approve
as written; safe with findings 1 to 4 changed; fix 5 to 7 before build". Each finding was checked against the code on
`next` @ `bd5c7796` before the design was changed; each held.

| # | What was wrong or missing | Checked | Where it is now |
|---|---|---|---|
| 1 (high) | Decision 11 could be beaten with one session: the confirm route needed only a live session on the path, so the session that wrote a poisoned record could confirm it | Holds: the record route checks a live session on exactly the path and not that it was used (`apps/api/src/directory/record.ts`, `checkChainSession`, `session_mismatch`) | The row keeps its writing session's key; a confirm only from a different, used session opened after the row went on chain, which looked the row up in this sign-in (since PR 246's review: within the last 10 minutes), never from an unlock: [Only records a key has confirmed](#only-records-a-key-has-confirmed-decision-11); tests |
| 2 (high) | `confirmed` was not carried through: the withdrawal, the lookup, Home's list and the write named only `on_chain` | Holds (this spec's own text) | One table of states and of what each route reads: [Record states](#record-states); the withdrawal covers `confirmed`; a restore replays withdrawals over `confirmed` rows |
| 3 (high/medium) | Two cooperating RPC providers alone could deliver a real attacker wallet's addresses to a page, through a faked member link | Holds: the notice returns at once without a follow-up channel (`login.ts` `memberNotice`), the "silent" case reads the same providers, the API's lookup reads the path through the same first provider (`envs/sandbox-dev.json` `rpc`), and a later pairing failure moves back or refuses (`login.ts` `movedPath`) after the page had the addresses | A member's sign-in sends addresses only where this device's pin already names that root (decision 16); every exit after sending other than `confirmed` or a cancel raises an alert with the reason; threat rows B2 and 5 and the residual risk corrected |
| 4 (medium) | A mismatch refused the sign-in even when nothing had been sent | Holds | Decision 15 (replacing 4): refuse only if something was sent; otherwise finish with the derived addresses, withdraw, alert: [A mismatch under B](#a-mismatch-under-b) |
| 5 (medium) | The leak tests missed failure exits, vault-started sign-ins, a page already signed in, the tabs' channel, IndexedDB, `hana_status`, read methods, and the SDK's own `discard` | Holds (`vault.ts` `offerContinue` starts a sign-in itself) | [Tests for B](#tests-for-b); the already-signed-in rule in [The event](#the-event) |
| 6 (medium) | No fast way to switch it off | Holds; `mainnetDemo` is re-read within 10 s (`api-types.ts`) | [Off switches](#off-switches): the app setting re-read within 10 s, an environment switch (decision 17), a playbook step |
| 7 (medium/low) | A withdrawal could remove a true record when the reporter's address was the same | Holds | The withdrawal names the derived address and changes only a row whose address differs; Home compares with the fingerprint row |
| 8 | Privacy: the second provider sees the `sub` at every sign-in; a leaked salt secret matches accounts to addresses with proof; decision 6's stronger reason; a derived salt changes the write's step 2 | Holds | [Privacy under B](#privacy-under-b); decision 18; decisions 5 and 6; [the write path](#the-write-path) step 2 |
| 9 | The lookup could slow or 429 real sign-ins | Holds for the shared app quota | Its own budget, never the app's vault quota; `{known: false}` past it; a 1 s limit in the vault: [the read](#the-read-post-v1walletslookup) step 6 |
| 10 | Contract: the storage key's position, what stays if B is dropped, the view's finality | Holds | [Contract changes](#contract-changes-contractshana-signer) |
| 11 | Leftovers from A: short forms in "What changes where" and "Tests"; "rides in v5" | Holds | Rewritten |

The build grew by about 4 to 6 working days ([Build plan](#build-plan)).

## What the re-review changed

2026-12-08, a re-review of `271153a5`. Verdict: "safe to approve with named changes"; the first review's findings 2 to 7
and 9 closed. Each point was checked against the code on `next` @ `bd5c7796`; each held.

| # | What was wrong or missing | Checked | Where it is now |
|---|---|---|---|
| 1 (medium) | The confirm route's rule 3 needs when a session was opened, which no view gives | Holds: stored as `created_at_ms` (`sessions.rs:94`, set at `:468`), left out of `get_session`'s answer (`Session`, `:71-79`); the API reads sessions only through that view (`apps/api/src/views.ts`) | A new view `get_session_opened` in B's own upgrade (not a changed `get_session`); the alternative described: [Contract changes](#contract-changes-contractshana-signer); tests, gas and size |
| 2 (medium/low) | With decision 15, a faulty release could quietly withdraw every true record | Holds | A `disputed` state over a withdrawal threshold, the environment switched off, a playbook for both outcomes (decision 19); the no-send withdrawal runs in the background: [Withdrawals held](#withdrawals-held-when-too-many-arrive) |
| 3 (low) | The lookup's budget was per app only | Holds | Per identity too, with an alert when a budget runs out: [the read](#the-read-post-v1walletslookup) step 6 |
| 4 (low) | The pin is per browser and per partner site, not per device; private windows and Safari's short-lived frame storage have none | Holds (the vault frame's storage is partitioned by top-level site) | Condition 6's wording, decision 16's cost, threat B2, the residual risk |
| 5 (low) | Signing out keeps pins, and a pin naming a root the identity left stays | Holds (`vault.ts` `dropRecordAt`) | The pin is deleted after "I didn't do this" or a removal from the vault's notice: [Clearing a pin](#the-event); the residual risk names what is left |
| 6 | Contradictions: the withdrawal "records which address"; `writer_session_pk` defined two ways; an own-client partner can also confirm | Hold | No address recorded anywhere; `writer_session_pk` is the session whose payload is on chain, set once in step 5; the own-client partner named in "What it buys" |
| 7 | A leaked salt secret needs nothing else (paths are public); the view's finality was wrong (the vault reads at optimistic, `near.ts:68`); the window text still described short forms | Hold | [Privacy under B](#privacy-under-b); [Contract changes](#contract-changes-contractshana-signer) "Finality"; [What each surface shows](#what-each-surface-shows-and-when) rewritten to words only |

Settled the same day for the builders of piece 1 (PR 242, `feat/instant-signin-core`), so the contract can't choose
differently: the entries' fixed order `stellar`, `evm`, `near` ([What authorises a write](#what-authorises-a-write)
check 4); byte arguments as JSON number arrays, as every existing method ([Contract changes](#contract-changes-contractshana-signer));
generation and derivation version 0 never accepted, the generation the contract's own constant
([Versioning](#the-fingerprint)); piece 1's place in `@hana-id/core/wallet-fingerprint` and the domain text's scan test.

The build grew by about 3 to 4 more working days ([Build plan](#build-plan)).

## The Tech Lead's answers of 2026-12-08 (evening), and what they change

The design is **approved** (decision 0). Decisions 15, 13, 17, 19, 5, 6 and 3 are agreed as recommended. Two answers
differ from the recommendation, and one requirement is new:

| What the Tech Lead decided | What changes in the design |
|---|---|
| **16: a staff switch per environment, off by default** on sandbox and production ("two NEAR providers lying together is rare; I think we're overthinking it") | Condition 6 applies only while the switch is on; the lookup's answer carries it; a staff command sets it. The pin clearing and the alerts stay either way. With it off, two lying providers can put another genuine wallet's addresses in a partner's app for a member's sign-in: that protection now rests on the providers being run separately, so decision 18's written confirmation matters more before production. Staff switch it on per environment if the providers look doubtful ([B2](#threat-model-additions-for-b), [Off switches](#off-switches)) |
| **2: shortened addresses in Journear's sign-in window**, not copyable or selectable, marked as still loading, replaced when the key confirms (reversing the recommendation of words only) | The window is sent only the shortened strings; lengths per chain, accessibility and leak tests are set; the lines come only from `confirmed` records, under the one rule. The look-alike argument is known and accepted for a wait of about 6 seconds. **Confirmed by the Tech Lead the same evening:** Passport Home keeps its rule (D967 item 6), so the two differ on purpose ([What the window shows](#what-each-surface-shows-and-when)) |
| **15, and a window-only mismatch** (confirmed by the Tech Lead) | Counts as nothing sent: the sign-in finishes with the key's addresses, which replace the window's lines; withdrawn or `disputed`; staff alerted with `shownInWindow: true` ([A mismatch under B](#a-mismatch-under-b)) |
| **New: a partner's app must be told an early address is not yet verified** | Each address is an `UnconfirmedAddress` object with `status: 'unconfirmed'`, a `display` form and `readOnlyAddress`; not a string, so it can't be passed where an address is expected; its `toString()` and `toJSON()` give only the shortened form. Docs and the terms clause: until confirmed, shortened, no copy, never a deposit address. The app still receives the full address; that rule is in the terms, not enforced ([The event](#the-event)) |
| **The consoles: left as they are** (confirmed by the Tech Lead) | The partner console and the admin console get nothing from B (the earlier "console shows the setting" is dropped). The display rule is for the partner's own app, where its users are |

Also on 2026-12-08, from PR 242's review (piece 1), decided by the coordinator, not the Tech Lead: the entry's text
gains a **0x00 terminator**; every string must be well formed (lone surrogates refused); the vectors carry a
`refused_signatures` block for the contract; and how strict the TypeScript signature check is against NEAR's
`env::ed25519_verify` stays **open until piece 2's tests pin it** ([The fingerprint](#the-fingerprint)).

**Where these answers press on the reviews' safeguards**, said plainly:

- Decision 16 off reopens the review's finding 3 (rated high/medium) by choice, for member sign-ins, in every
  environment until staff switch it on. On testnet, where dRPC's operator is not yet confirmed in writing, the
  protection rests on an unconfirmed independence; there are no real funds there.
- Decision 2 makes the window a second place where a wrong record's look-alike could appear. Taking its lines only
  from `confirmed` records keeps the review's finding 1 protection in force for the window too; with decision 16 off,
  B2 (c) reaches the window as well as an opted-in page.
- The window's lines appear for every app, opted in or not (a design choice: the window is Journear's own page and
  nothing in it reaches the partner; confirmed by the Tech Lead later on 2026-12-08, D988). So once staff switch an
  environment on, B's display reaches every user of that environment, not only opted-in apps; switching the
  environment off stops it everywhere at once. *(Corrected 2026-12-08, D988: this said "from its first deploy"; the
  environment's switch is off by default, so a deploy alone shows nothing.)*

The build grew by about 3 to 4 working days ([Build plan](#build-plan)).

## 2026-12-09: the window leaves at the chain step, and Journear's card (D990, steps 1a and 1b)

Built on branch `feat/instant-signin-window-leaves` (not merged, not deployed), from the redesign "let the window
go, keep the proof" (option 2), on the Tech Lead's calls of 2026-12-09 (all quoted in D990): the popup may close
before the wallet is ready, by default; 1a and 1b together; the card's addresses from checked sources only, for
every supported chain; shortened and not copyable for now. What it changes in this spec, and what it doesn't:

- **The window's lifetime.** At the chain step, with no link attached, no `at_login` email sheet and a follow-up
  channel, the vault sends the window a `leave` notice carrying the wallet's banners (no actions). The window closes
  itself unless a banner is worth showing; then it stays and everything below about the window holds as written.
  After `leave`, closing the window no longer cancels the sign-in. Before the chain step nothing changes. (After PR
  271's review: `leave` is written only when the banners read answered within 1.5 s and the sign-in is still going
  without its key; otherwise the slot gets `early_discard` and the window stays to the last word or the stop. A
  failure once `leave` was written shows in the card even before the window says it left.)
- **Where the shortened lines are drawn.** When the window has left, the lines this spec gives the window
  ([What each surface shows](#what-each-surface-shows-and-when), decision 2) are drawn instead in Journear's card,
  the vault frame's 320×72 button in the partner's page, under the same one rule, from the same result, only between
  the check passing and the key arriving: one line per chain that passed, in the window's order, with its plain name
  and "· Still loading". They are DOM children of the vault frame (a cross-origin frame the page can't read), never in
  the label the page is told, and can't be selected or copied. This replaces "Where the window has already closed,
  the vault's element in the partner's page shows fixed words only" (the section on the window, below): the label the
  page receives is still fixed words; the frame draws more.
- **Decision 15's split** applies to a line only the card showed exactly as to one only the window showed
  (`shownInWindow: true`): the key's own lines replace it, the sign-in carries on, staff are alerted and the record is
  withdrawn. A line the page was sent still refuses the sign-in (`wallet_check_failed`); the card then says "Sign-in
  stopped" with "Sign in again", and `login()`'s error has the full words.
- **Unchanged:** the one rule, the two-provider check, the records (only those a later sign-in confirmed), the
  stages (`wallet_found`, `wallet_new` still come from the early check), the page's three layers, the mismatch
  handling, step 0's confirm. No contract, API or SDK change. Address impact: none.
- **Its own off switch** (the Tech Lead's option A, 2026-12-09): `early_close` per environment, on by default,
  turned off by staff without a deploy (`early-close:off`, migration 0043); off, the window stays to the last word.
  A page already open follows it from its next sign-in (a re-read of GET /v1/app as the sign-in starts, when the
  page's answer is 10 s old or more).
  The environment switch of decision 17 still stops the card's lines (the lookup answers `{known: false}`); the two
  switches are separate (`operations.md` "The sign-in window closes early").

## 2026-12-09: this browser's saved copy (D992, step 2)

Built on branch `feat/instant-signin-saved-copy` (not merged, not deployed), on the Tech Lead's call of 2026-12-09
("make it happen as well, tighten everything"). The detailed choices are built as the design recommended and were
confirmed by the Tech Lead the same day; D992 lists each with the constant that changes it. What it changes in this
spec, and what it doesn't:

- **A second source for the card's lines.** After a full sign-in finishes, the vault keeps the short forms of the
  wallet's addresses (and a salted hash of each full address, never the address) in its own storage, per identity,
  sealed. At the next full sign-in of the same identity from this browser it shows them with Journear's card from the
  `chain` step, "Still loading", with no network round trip. This is the non-goal "Reusing this browser's own saved
  record for an early display", now built, under the same one rule.
- **The one rule is unchanged, and the copy gets less than the on-chain source.** No link attached, the token's own
  identity, the path the entry was written for. The copy is shown in Journear's own drawing only (the card, and the
  window while it stays): it never reaches the partner's page, never feeds `unconfirmedAddresses`, sends no
  `loginProgress` stage and is never copyable on its own (D997, below: only where the on-chain check also names
  exactly the same address). Decisions 11 and 12 (what an opted-in page may get) are untouched: the
  page still gets only what two providers and Journear's record agree on, after a key has confirmed it.
- **The two sources must agree.** When the on-chain check answers before the key, a chain where it and the copy
  differ is withheld from both, the copy's lines come down and the entry is deleted. The key then decides, and a
  wrong on-chain record is handled as decision 15 says.
- **A copy the key contradicts** is decision 15's "nothing sent" case with nothing to report: only Journear's own
  drawing showed it. The entry is deleted and rewritten from the key; the sign-in carries on; no withdrawal, no staff
  alert, no mismatch mark.
- **Forgotten at a sign-out**, kept when the session merely ran out; 90 days (deleted the next time the vault runs on
  that site after 90 days); 5 identities per app per browser. A sign-out from Passport Home reaches a browser whose
  session had already run out the next time the site is opened in it, for 91 days after the sign-out (D996: the
  API's record of explicit revokes and the vault's "ask again" entry; `architecture.md` "What forgets it").
- **The off switch** is the environment's existing one ([Off switches](#off-switches)): off, nothing is read or
  written. Entries already stored stay, unread, until a sign-out; one past 90 days is deleted the next time the vault
  runs on that site (switch on or off).
- **Second by second**, a returning user on a browser that has a copy (times from the measurements above, the key at
  about 7 s): the window closes at the chain step as in step 1; the card shows "Loading your wallet…" with the three
  short addresses, each "Still loading", as soon as the window has left, where step 1 alone shows them only after
  Journear's lookup and both providers answered, and only for records a key has already confirmed; at the key the
  lines lose "Still loading" and the card says "Your wallet is ready".
- **Address impact: none.** Nothing derives a key or a path. No contract, API or SDK change.

Security and privacy: `security.md` "This browser's saved copy". How it is built: `architecture.md` "Instant sign-in
step 2". Measuring it: `operations.md` "Instant sign-in step 2".

## 2026-12-09: sign-in step 4, the email match is not waited for (D995)

Built on branch `feat/signin-no-email-wait` (not merged, not deployed), on the Tech Lead's answers of 2026-12-09
("for sign in speed decisions: OK on 1,2. Staff switch for 3.", quoted in full in D995). It is not part of instant
sign-in (it shows nothing early and needs neither of its switches), but it shares its reads, so it is recorded here:

- **What it does.** On an app with email login, a returning Google user's sign-in no longer waits for the email
  issuer's `google-match` (2.4 s median on sandbox-dev, 2026-12-08) when both NEAR providers, each asked alone, say
  the Google identity has its own opened wallet and this device's pin names no other root. The match still runs, in
  the background, with `link: false`. Everyone else waits as before. The rule, the late answer and the tests:
  `architecture.md` "Sign-in step 4" and `security.md` "Sign-in step 4: the email match is not waited for".
- **The reads are the early check's.** The two `get_identity` reads are the ones [the early
  check](#the-early-check) makes (`viaP`, `viaS`), shared through the same memo D980's path reads use
  ([The early check reuses reads already in flight](#the-early-check-reuses-reads-already-in-flight-d979-d980)): with
  instant sign-in on, step 4 sends no `get_identity` more. With it off, the sign-in makes the two reads itself. (Until
  2026-12-09 a sign-in that asked and then waited also read the banners once more; it now uses the read the token's
  arrival began: next bullet, and `security.md` "Sign-in step 4" has the table.) Shared
  answers are judged separately: the early check's verdict and step 4's are independent, and an early check that
  stops takes nothing from the sign-in.
- **With D990**, the window now leaves about 2 seconds sooner for these users, and the wallet's banners for the
  `leave` notice are read from the moment the token arrives. D990's rules are unchanged: `leave` only with an answered
  read, a banner worth showing keeps the window, a closed window after `leave` is never a cancel.
- **The banners read for every sign-in (2026-12-09, branch `perf/signin-cuts-2`, D995 item 16).** The read for the
  `leave` notice is now begun before the path read answers for every sign-in whose window can be let go, not only for
  the one that goes ahead: a sign-in that waited for the match keeps the read the token began, and every other
  sign-in begins one beside its path read. The conditions are the ones above, unchanged: the pin names no other root,
  and the answer is used only for the very path and identity the sign-in resolved, at most 5 s after the read began;
  anything else reads at the chain step as before. What decides the path and the identity is untouched. Expected: the
  window is let go one provider read sooner (about 0.2 s, estimated, not measured on a deployed env).
- **Also 2026-12-09:** a failed banners read is made once more for every sign-in, inside the same 1.5 s wait (D995
  item 17); and the left-hand side of the key's pairing check is computed during the NEAR wait (D994 item 11;
  `architecture.md` "Sign-in speed in the browser": about 10 ms on a laptop, more on a slow phone). Neither changes
  anything this spec decides.
- **Its own off switch**, built as D990's: `late_match` per environment, on by default, turned off by staff without
  a deploy (`late-match:off`, migration 0045); off, every sign-in waits for the match exactly as before
  (`operations.md` "Sign-in step 4: the email match in the background").
- **Unchanged in this spec:** the one rule for showing anything, the two-provider check, the records, the stages,
  the mismatch handling. No contract or SDK change. Address impact: none.
- **What is left of the sign-in's time** after this step is mostly NEAR and the MPC (about 5.6 s of about 7): the
  questions for its team are in [Appendix B](#appendix-b-seven-speed-questions-for-nears-mpc-team).

## 2026-12-09: the card's copy, where both sources agree (D997, step 3)

Built on branch `feat/instant-signin-full-when-agree` (stacked on steps 1 and 2; not merged, not deployed). Asked
for by the coordinator with the Tech Lead's confirmation of step 2. **Decided by the Tech Lead on 2026-12-10: ship
on testnet and decide again before mainnet; its five wordings and "copied, not shown" (the line stays shortened, the
tap copies the whole address) approved as built** (D997; `mainnet-readiness.md` 7.19). What it changes in this spec,
and what it doesn't:

- **Two sources, exactly equal, per chain.** A line of Journear's card offers the wallet's whole address for copying
  before the key only where this browser's saved copy (step 2) and the on-chain check (decision 11: both providers,
  a record a key has confirmed) name exactly the same address. Any other state of either source is the behaviour of
  steps 1 and 2: shortened, "Still loading", not copyable.
- **Decision 2 stands as amended, not reversed.** The line still shows the shortened address; "Copy" replaces "Still
  loading" on it. The whole address is never drawn (the frame is 320 × 72 px in every released SDK) and reaches only
  the clipboard, on the user's own tap.
- **Decision 12 is untouched.** Nothing of this reaches the partner's page: no event, no stage, no changed word. It
  needs no opt-in, because the page gets nothing.
- **Decision 15 gains a case: "offered for copying" counts as "sent".** A key that contradicts an address the card
  offered for copying refuses the sign-in, withdraws the record and alerts staff, as for an address a page was
  sent. A key on another path than the one shown also refuses it (before, a moved path only hid the lines). Every
  other end that leaves an offered address unconfirmed warns the user in the card; D997's table has each. The
  warning is kept across a reload or a closed tab (a time-only entry in the vault's store, 24 h): the next start
  for the app shows the notice until tapped.
- **The staff alert** is the existing `early_addresses_discarded`, with `offeredForCopy: true` and `sentToPage:
  false` ([The event](#the-event) is otherwise unchanged).
- **The off switch** is the environment's existing one. No switch of its own.
- **Address impact: none.** Nothing derives a key or a path. No contract, SDK or database change.

Security: `security.md` "The card's copy". How it is built: `architecture.md` "Instant sign-in step 3". Running it:
`operations.md` "Instant sign-in step 3".

## How to read the claims

- **[code]**: read in the code on `origin/next` @ `39678870` (file given).
- **[measured]**: read from the public NEAR testnet RPC (`EXPERIMENTAL_protocol_config`, final block) on 2026-12-04,
  or from a measurement the repo already records (the doc is named).
- **[documented]**: read in a doc of this repo or an outside primary source (named).
- **[estimate]**: this spec's estimate or design proposal.
- **[to confirm]**: not verified; collected under [To confirm](#to-confirm).

## What D967 decided, and what the design found

Decided by the Tech Lead on 2026-12-04 (D967):

| D967 | In this file |
|---|---|
| The direction: **C for now, parked**; A, B or C to be decided before passkey piece 3 (A closed on 2026-12-08: B or C is left; **B chosen later on 2026-12-08, D982**) | The status block, decision 0 |
| 1. If built: an on-chain fingerprint with the database as the carrier; written once, authorised by the live session; a salted hash; the browser recomputes it and reads the chain through two independent RPC providers; anything missing or different falls back to today's wait | [The fingerprint](#the-fingerprint), [What authorises a write](#what-authorises-a-write), [Flows](#flows). One refinement is proposed: one fingerprint per chain (decision 1) |
| 2. If built: in `hana-signer`, in the same upgrade and migration as the passkey contract change (v5) | [Contract changes](#contract-changes-contractshana-signer), [Audit scope and timing](#audit-scope-and-timing) |
| 3. The stay-unlocked window is lengthened, inside the on-chain session: 23 h 50 min absolute and idle (from 12 h and 2 h), for existing apps too; with it a fixed 2-hour limit on the key in memory (the build's own addition, told to the Tech Lead), and a stored last-use time per signed-in browser (D610 reopened) | [The stay-unlocked limits](#the-stay-unlocked-limits). Described only; built on its own branches |
| 4. Addresses from the database with no proof: rejected | No flow here shows a database address without the check |
| 5. Early addresses are display only; a mismatch signs the user out and alerts; nothing before the linked-wallet notice; a request before the key is ready waits behind "Loading wallet"; a first-ever sign-in says "creating your wallet"; no address or derivation change. (Option B would reverse the display-only rule) | [Flows](#flows), [What each surface shows, and when](#what-each-surface-shows-and-when) |
| 6. Passport Home's Addresses tab: fixed now, on its own branch (`fix/home-address-copy`, PR 201): a recorded address is not shown at all until the wallet is opened in Home (only the chain's name, "hidden until you open your wallet"); an "addresses only" way to open it; then addresses worked out in the browser; a mismatch there warns the user, shows the derived addresses and alerts staff | [Passport Home](#passport-home) |
| 7. Not built: the sign-in window remembering addresses across partners; a passkey-signed record (the 32 reserved bytes stay); handing the key across partners. An MPC-signed proof is a later option, pending three answers from NEAR | [Goals and non-goals](#goals-and-non-goals), [A later option](#a-later-option-a-proof-signed-by-the-mpc), [Appendix A](#appendix-a-three-questions-for-nears-mpc-team) |

What the design found. Each is a point for the Tech Lead or a reviewer, not something designed around silently.

1. **The gain is a known wallet, not an earlier app, and the sign-in window is already there to show it.** D967
   item 5 keeps early addresses from the partner's page, so the partner's balances and deposit screens still wait for
   the key. And the user is not looking at the partner's page during the wait: the sign-in window is still open
   (review M1).
2. **A sign-in token alone can't be the key to the record.** Every Google token used in a sign-in is public for good
   in the transaction's arguments [code: `architecture.md` "Data stores"], and stays valid for up to an hour. An
   endpoint that answered to "a fresh token" would hand any reader of the chain the salt and the addresses for that
   user. The read therefore also needs a signature by the session key the token's nonce commits to, which never
   leaves the vault ([The API and the database](#the-api-and-the-database)).
3. **The write can't spend a session use.** In the default mode a session has `max_uses = 1` [code:
   `packages/web/src/vault/login.ts:919`], and the server share is created only for a session that is used up
   (`used === max_uses`) [code: `apps/api/src/vault/endpoints.ts` `spentSession`]. Giving every session a second use
   for the write would also leave every session with a spare use that could derive the key a second time. So the
   write is authorised by a signature of its own that counts no use
   ([What authorises a write](#what-authorises-a-write)).
4. **The contract can't check that a fingerprint is true.** It can't derive an address. Whoever can sign with the
   key of a session on the path can write any 32 bytes. This is the same limit the wallet directory has today ("a
   row only proves that the session's holder also holds that key, not that Hana derived it") [code:
   `apps/api/src/directory/record.ts`, D762]. Such a party has usually been given the wallet's key by the MPC, **but
   not always**: a session's use counts as spent when the contract forwards the request, whether or not the MPC
   answers [code: `contracts/hana-signer/src/sessions.rs:349-358`], so a session with `used = 1` whose MPC call
   failed can write though nobody received a key through it. `used ≥ 1` proves an attempt, not a derivation. Writing
   once limits what such a party can do **per chain**: to chains that have no entry yet (review M6).
5. **A mismatch must not become a lock-out.** If the same wrong record were shown again at the next sign-in, the
   user could never get in. The design withdraws the chain's record at the first mismatch, awaits that report
   before it ends the sign-in, and stops checking on that page ([A mismatch](#a-mismatch)).
6. **Two apps on one scope can know different chains.** A partner on an SDK older than 0.4.0 has no NEAR address; a
   newer one has [code: `packages/core/src/wallet-record.ts`, D755]. One entry per chain removes the question of
   whose list wins. It also means that for such wallets the NEAR entry is still unwritten, and so is every wallet's
   entry for any chain added later: those are open to whoever writes first (finding 4).
7. **An "own" path is read from one RPC provider today.** Only a path that belongs to another identity (a linked
   sign-in) is confirmed on two [code: `packages/web/src/path-check.ts:1-12`, `vault/login.ts` `ownPath`]. The early
   check reads every path on both. The sign-in itself keeps today's rule.
8. **"Two providers" protects only if two operators run them, and sandbox-dev's are one today** by the repo's own
   notes (decision 8, [Current state](#current-state-and-baseline)).

## Goals and non-goals

Goals (of option A; 2026-12-08: B's goals add one, below):

- In every situation except a first-ever sign-in to a scope and a sign-in that makes a link, show which wallet is
  loading about a second after the vault has verified the sign-in token, while the key is derived in the background.
- A wrong address is never shown on the word of the database, the API, or one RPC provider.
- Nothing a partner page receives changes: addresses, and any part of one, reach it only after the key confirms
  them.
- A wallet without a fingerprint, or a failed check, signs in exactly as today, at today's speed.
- No address, path or derivation changes.

*(2026-12-08, for B: "about a second" was too optimistic; the estimate is now about 2.75 s after Google's token
([the measurements](#the-measurements-behind-the-choice-2026-12-08)). The third goal changes under B for an opted-in
partner page only: it receives the checked addresses through `unconfirmedAddresses`, and every ordinary address
surface stays as stated. B's own goal: an opted-in partner's read-only screens about 7 seconds sooner on a full
sign-in.)*

Non-goals (not in this design):

- **The sign-in window remembering addresses across partners** (D967 item 7): the fingerprint covers that case with
  no state in the browser.
- **A passkey-signed record.** The 32 reserved bytes in the passkey design stay all zero (`passkey-spec.md` "What
  the passkey signs"; D966 decision 5).
- **Handing the key from one partner's vault to another's.**
- **Giving partners unconfirmed addresses.** That is option B, which the Tech Lead had not chosen.
  *(2026-12-08: direction B chosen (D982): for a partner page that opts in, this moves from the non-goals to the goals;
  [Option B: the design](#option-b-the-design).)*
- **Reusing this browser's own saved record for an early display** after its stay-unlocked window has ended. One
  mechanism, one set of rules; it can be looked at later.
  *(2026-12-09, D992: built as step 2, for Journear's own card only, never for the partner's page:
  [this browser's saved copy](#2026-12-09-this-browsers-saved-copy-d992-step-2).)*
- **Early display in the export window's own sign-in.** It asks for a fresh sign-in on purpose.
- **Making the derivation itself faster.**
- **An MPC-signed proof** ([a later option](#a-later-option-a-proof-signed-by-the-mpc)).

## Address impact (read first)

- **No address moves, and nothing that decides an address changes.** The path format, `key_index` 0, the CKD
  request, derivation v1 and its labels are untouched [code: `packages/core/src/derivation.ts:13-19`].
- **The fingerprint is not an address input.** It is computed from an address after the key exists. Its layout, its
  text, the on-chain entries and every rule here can change by an upgrade without moving an address.
- **No new value is derived from the wallet's key.** The salt is made by the API, at random or from a secret of the
  API's own (decision 5).
- **Not part of the address freeze.** Nothing here joins the list of things frozen at the freeze
  (`architecture.md` "Key derivation").

## Current state and baseline

Verified against the code [code], `origin/next` @ `39678870`:

- **A session** is stored under its 32-byte Ed25519 public key with its path, scope, expiry, `max_uses`, `used`,
  a revoked mark and when it was opened; it lasts at most 24 hours and is deleted after it expires; `get_session`
  returns it while it is in force (`contracts/hana-signer/src/sessions.rs:43`, `:65-79`, `:325-327`, `:388`,
  `:484-504`). **A session key can be registered again once its earlier session has expired**
  (`sessions.rs:391-393`), so one key can belong to sessions on different paths at different times.
- **Using a session** needs the session key's signature over `"hana-id-session-v1:" ‖ counter u64le ‖
  sha256(payload)`, with `counter = used + 1`. Counter 0 is used only for the proof of possession of a bare
  `create_session`, whose payload starts `"hana-id-create-v1:"`; `derive_key` and `revoke_session` never accept it
  (`sessions.rs:32-41`, `:217-223`, `:470-480`). A use is counted, and the identity marked `opened`, before the
  request is forwarded to the MPC (`sessions.rs:349-358`).
- **`max_uses`** is 1 in `'session'` mode and 2 in `'none'` mode (`packages/web/src/vault/login.ts:5`, `:919`).
- **"Has a wallet"** is a durable mark per identity and scope: `opened`, set when a session on the identity's own
  path first asks to derive, never cleared (`lib.rs:251-252`, `links.rs:672-681`), and returned by `get_identity`
  (`links.rs:102-104`, `:394`). On sandbox-dev, wallets opened before contract v3 are not in it (`lib.rs:253-255`).
- **Two-provider reads exist.** `confirmPath` reads `get_identity` on the manifest's `rpc` and `rpcFallback`
  separately, waits for every answer, and refuses unless both agree (`packages/web/src/path-check.ts:73-101`;
  `packages/web/src/near-call.ts:68-70` `independentEndpoints`, `:85-89` `nearCallAt`).
- **The two providers on sandbox-dev are `https://test.rpc.fastnear.com` and `https://rpc.testnet.near.org`**
  (`envs/sandbox-dev.json:30-31`). *(2026-12-08, D977: the second becomes dRPC's `https://near-testnet.drpc.org`,
  about 0.25 s a read against 3.2 to 3.7 s; dRPC routes each request to one of several node providers, and whether
  any of them is FastNear's is not verified. The rest of this bullet describes the code as read.)* The repo's own notes say one operator runs both: the manifest schema's comment says
  "a different domain is no proof (rpc.testnet.near.org is run by FastNear)" (`packages/env/src/schema.ts:352-362`),
  and D900 records "sandbox-dev's are one operator today". The Tech Lead accepted one operator on testnet for the
  existing two-provider checks (D903); off testnet the schema requires two different named operators
  (`nearOperatorProblems`). This spec did not check who runs `rpc.testnet.near.org` against a primary source [to
  confirm, piece 0]. *(2026-12-08: checked. NEAR's notice says FastNear maintains the near.org endpoints, and
  `rpc.testnet.near.org` answered from one of FastNEAR's nodes; sandbox-dev's pair is now FastNEAR and dRPC, which
  answered from other nodes; dRPC's operator is not confirmed: [Decision 8,
  checked](#decision-8-checked-who-runs-the-two-providers).)*
- **How the sign-in decides its wallet** (`packages/web/src/vault/login.ts`): after the token is verified, a Google
  sign-in of an app with email login may be matched to an email wallet and get a link attached (`matchGoogle`,
  `:1003-1008`); with a link the path comes from the link judgement (`:1021-1025`); otherwise from `ownPath`
  (`:1027-1030`), then the linked-wallet notice for an active member (`memberNotice`, `:1033`, which returns without
  asking when there is no follow-up channel (`:1557`) or the link was made silently for the same person's hosted
  address (`:1564`); a device that remembered the answer is still asked, and the window answers at once), then the
  pinned root check (`checkPin`, `:1037`). Only then does the vault report `chain` (`:1040`) and send the transaction.
  After the MPC answers, a path that moved meanwhile may be re-read once and only a move back to the identity's own
  path is taken (`:1075-1092`).
- **The sign-in window stays open during the wait.** In an environment with an email issuer every sign-in gets a
  follow-up key: an app with email login because it offers email, and every other Google sign-in because the email
  scope is asked for in the sign-in's own request (`login.ts:884-890`, `:916`; `GOOGLE_EMAIL_FLOW` is
  `'token_first'`, `packages/web/src/auth/google.ts:51`). With a follow-up key the window does not close after
  Google's answer: it goes to the follow-up page (`packages/web/src/auth/callback-page.ts:548-580`: "Every login
  with the follow-up key reads the vault's last word"), which shows "Finishing sign-in…"
  (`packages/web/src/auth/email-page.ts:1188`, `:1222`) until the vault's last word. The vault sends that only
  after the key is derived and checked (`login.ts:1106`, `afterword`). The channel is end-to-end encrypted between
  the vault and the window, notice by notice (`login.ts:476-480` `notice`). sandbox-dev has an email issuer
  (`envs/sandbox-dev.json:34-36`). Where an environment has none, the window closes once the token is relayed.
  (A comment at `packages/core/src/protocol.ts:1017-1019` still says the window "closes once the ID token is
  relayed" for a record-only sign-in; the code no longer does that. A doc nit to fix when this is built.)
- **The vault's panel in the partner's page** (the launcher, 320×72 px) can show as a button or as a notice that
  needs nothing from the user. **Its words are sent to the partner's page**: the vault emits `ui` with the label
  (`packages/web/src/vault/vault.ts:752`) and the SDK passes it on as the `launcher` event's `label`
  (`packages/web/src/client/client.ts:859`, documented at `:101-107`).
- **The wallet record.** After a sign-in the vault sends the API the wallet's addresses, each signed by its own key,
  and the whole request signed by the session key; the API checks that the session is live on chain and on exactly
  that path, then keeps only the addresses (`packages/core/src/wallet-record.ts`,
  `apps/api/src/directory/record.ts:98-195`, migration `0011_wallet_directory.sql`). It is sent in the background
  and never awaited by the sign-in (`packages/web/src/vault/vault.ts` `recordWallets`). It is also sent once after
  an unlock, for a session whose record was missed (`vault.ts:2750-2751`, D756).
- **The vault's limits come before any proof.** `vaultLimits` counts the per-IP limit and then the app's shared
  vault quota before a vault endpoint has authenticated anything (`apps/api/src/vault/endpoints.ts:134-145`).
  `/v1/login` counts the app's quota only after every check has passed (`apps/api/src/login.ts:238-239`; the same
  order in `apps/api/src/handlers.ts:571-572`).
- **The API accepts any `key_index`** from 0 to 2^31 − 1 for a session (`apps/api/src/validate.ts:81`); the vault
  only ever uses 0.
- **The directory** is in D1 `DB`: one user per scope and account root, under an id that is an HMAC of the scope and
  the root's identity (`end_users`), with its addresses (`end_user_wallets`) and its sign-in methods
  (`end_user_identities`) (`0011_wallet_directory.sql`). Neon holds only the usage ledger (`architecture.md` "Data
  stores").
- **The path is public.** `scope#provider#sub#key_index` is in every MPC request, and the Google token is in every
  sign-in transaction's arguments (`architecture.md` "Data stores").
- **The vault's saved record** (addresses, and the key encrypted under a key the server holds) lives in IndexedDB,
  which browsers partition by the top-level site (`architecture.md` "Data stores", "Key persistence across
  reloads"). The same browser on another partner's site has none: that is the case the fingerprint is for.
- **What the partner sees during a sign-in:** `loginProgress` with one of `popup_connected`, `google`, `email_code`,
  `token`, `linking`, `chain`, `key_pending`, `done` (`packages/core/src/protocol.ts:853`). Addresses arrive with
  `login()`'s result and `accountsChanged`, after `done` (`vault.ts:2075-2076`). An SDK drops a port event it can't
  validate (`packages/web/src/client/vault-connection.ts:318-320`), and new fields are sent only to SDKs that know
  them, by the `sdk` version in the hello (`protocol.ts:570`, `:577`, `:705`).
- **Contract state** is layout version 4; a layout change ships a `migrate` that reads a copy of the previous struct
  and appends the new fields (`lib.rs:155-158`, `migrate.rs`). Storage a call adds is charged to the caller unless
  it is a sponsor (the relayer), and the charge is measured from the storage used, so the maps a call touched must
  be flushed before it (`lib.rs:501-518` `charge_storage`: "call after flushing the touched maps").

Timings. From Malaysia in late October 2026, the on-chain part of a sign-in had a median of 7.4 s and a reload
unlock took 0.87 s warm [measured: `context.md` "Login timings with stage breakdown"]. The split used in D967 (our
checks about 1.4 s, NEAR about 1.3 s, the MPC about 4.5 s) is the Tech Lead's study of 2026-12-04; this spec did not
re-measure it. Measuring again on sandbox-dev, Safari included, is one of the suggested inputs before
choosing a direction ([piece 0](#build-plan)). *(2026-12-08: measured again in Chrome on sandbox-dev, after D979 and
D980: a median 9.88 s from Google's token to the addresses, of which about 3.5 s our checks, about 5.6 s NEAR and the
MPC, about 0.5 s after; [the measurements](#the-measurements-behind-the-choice-2026-12-08). Safari is still to do.)*

## The fingerprint

One entry per chain. All bytes are fixed here so that the contract, the API and the vault can never disagree; the
build pins them in shared test vectors.

```
entry = SHA-256( "hana-id/wallet-fingerprint/v1"            29 ASCII bytes, no length prefix
               ‖ 0x00                                       1 byte: the text's terminator (2026-12-08)
               ‖ salt                                       32 bytes
               ‖ borsh(signer)                              the hana-signer account id
               ‖ borsh(path)                                scope#provider#sub#key_index, as the session stores it
               ‖ generation u32le                           1
               ‖ derivation_version u32le                   1
               ‖ borsh(chain)                               "stellar" | "evm" | "near"
               ‖ borsh(address) )                           the chain's canonical form
```

`borsh(s)` is the byte length as 4 little-endian bytes, then the UTF-8 bytes, as everywhere else in the contract
and in `wallet-record.ts`. **Every string must be well formed** (from PR 242's review): in TypeScript a string with a
lone surrogate (half of a UTF-16 pair) is refused, not encoded with a replacement character, so the two sides can
never hash different bytes for one string; Rust's `String` can't hold one, so the contract's JSON decoding refuses
it on its side.

| Part | Why it is there |
|---|---|
| The text and its 0x00 | Separates this hash from every other in the system. A changed layout gets `…/v2`. The 0x00 ends the text, so no other text in the system can be the start of an entry's input by extending it (added on 2026-12-08 by the coordinator after PR 242's review; no other domain text contains a 0x00, so none can run on past it) |
| `salt` | 32 bytes, one per entry, made by the API. Without it anyone could test "is this address the wallet of that Google account" against every address on a chain, because the path is public. With it the entry says nothing to a reader of the chain |
| `signer` | The deployment. An entry can't be carried to another deployment, as no nonce can |
| `path` | The wallet. For a linked sign-in it is the account root's path, the one the session stores |
| `generation` | A reset lever. If entries ever have to be written again (a flaw in this layout's use, lost salts, a spate of wrong entries), an upgrade raises it and every wallet records again at its next full sign-in. The old entries stay and are ignored |
| `derivation_version` | 1 today (`DERIVATION_V1.version`). A later opt-in derivation scheme would have other addresses for the same path, and must never match a v1 entry. It is also part of the on-chain map's key, so a v2 entry is a second record beside the v1 one, never a replacement |
| `chain` | The names the wallet record already uses [code: `wallet-record.ts`]. The contract accepts only the names in its own fixed list; a new chain is a new name added by a contract upgrade |
| `address` | Stellar: the `G…` StrKey. EVM: EIP-55. NEAR: the implicit account id, 64 lowercase hex characters. The same canonical forms as the wallet record (`canonicalWalletAddress`) |

Every variable-length part carries its length and every other part has a fixed size, so no two different inputs
give the same bytes.

**Who makes the salt: the API.** The salt hides the address from readers of the chain. The API and its database
hold the address anyway, so they are not who it hides from. Letting the API make it means the database decides
which salt is the wallet's before anything is signed, so two devices recording the same wallet at once agree by
construction ([the write path](#the-write-path)). Whether it is random and stored, or worked out from a secret the
API holds, is decision 5.

**What a salt is once it leaves the database.** A salt together with its address is a proof, for good, that this
Google account's wallet has this address: anyone can recompute the entry and find it on the public chain. That is
stronger than a leaked directory row, which is only a claim. Salts therefore deserve the care of a secret that can't
be rotated (review M6; threat row 9; decision 6).

**Chains added later.** A new chain is a new name in the contract's list, by upgrade, and a new entry under the same
path, written at the first full sign-in by a vault that derives that chain. Nothing existing is touched. A vault
shows early only the chains whose entries check; the others appear with the key.

**Versioning, in one place.** Three numbers, each with one job: the text's `v1` (the layout), `generation` (a
reset), `derivation_version` (which addresses). The contract accepts writes only for its current `generation` and
for a derivation version it knows (1). *(Settled on 2026-12-08 for the builders, PR 242:)* the generation is not an
argument: the contract puts its own constant, `FINGERPRINT_GENERATION = 1`, into the payload and the map's key, so a
write made for any other generation fails its signature check. `derivation_version` is an argument, and the contract
accepts only the values in its list, `[1]` today; **0 is never accepted, for either number** (0 is not a generation or
a derivation version anyone uses, and refusing it keeps a default-zero bug from writing anything). The builders in
`packages/core` take any u32 so the test vectors can show that every value gives a different entry; the contract is
what refuses.

**Where piece 1 lives** (built on `feat/instant-signin-core`, PR 242). The builders, constants and checks are in
`packages/core/src/wallet-fingerprint/`, exported only through the repo-only subpath `@hana-id/core/wallet-fingerprint`,
not from `layouts.ts` as [What changes where](#what-changes-where) first said, so they stay out of the published SDK
bundle until something there uses them. **The entry's domain text, `hana-id/wallet-fingerprint/v1`, is followed by a
0x00 terminator** (changed on 2026-12-08 by the coordinator after PR 242's review: the first layout had none, and only
a scan test kept other texts from extending it; piece 1 is being changed to match). The scan test stays as a second
guard: no other domain text or prefix in the code starts with the entry's text or the write's prefix, or extends
them (`wallet-fingerprint.test.ts`). A new domain text elsewhere must keep it passing.

**The signature check, TypeScript against the contract** (open until piece 2). The vectors are signed and checked in
TypeScript; the contract checks with NEAR's `env::ed25519_verify`. How strict each is (a non-canonical `S`, a
small-order public key) is not yet pinned. Piece 2's tests run every vector, including the
refused ones below, through `env::ed25519_verify` and fix the answer; until then no code may rely on the two agreeing
about a signature the vectors don't cover.

**Test vectors** (`packages/core/test/vectors/wallet-fingerprint-v1.json`, to be written; its SHA-256 pinned in a
test): the entry for each chain with fixed inputs; the signed payload and message of
[the write](#what-authorises-a-write); and the inputs that must give different entries (one byte of the salt, the
signer, the path, each number, the chain, the address; an EVM address in lowercase, which is not canonical and must
be refused, not hashed; a string with a lone surrogate, refused); a **`refused_writes` block**, the writes check 4 of
[What authorises a write](#what-authorises-a-write) refuses (entries out of order, none, four, a chain twice, a name
outside the list, an entry of 31 or 33 bytes, an all-zero entry alone or beside a valid one); and a **`refused_signatures` block** for the
contract (written by piece 1, PR 242): the same payload signed at counter 1 (what `derive_key` would take), a
create proof's signature at counter 0, the right message signed by another key, a non-canonical `S` (`S + L`), and a
small-order public key with the trivial signature. The first three are refused by both sides; the last two are
refused by the TypeScript check and marked "to be pinned by piece 2" for the contract. Generated independently
in Rust and TypeScript.

## What authorises a write

```
payload = "hana-id-wallet-fp-v1:" ‖ borsh(signer) ‖ borsh(path)
        ‖ generation u32le ‖ derivation_version u32le
        ‖ count u32le ‖ count × ( borsh(chain) ‖ entry )
message = "hana-id-session-v1:" ‖ 0 as u64le ‖ SHA-256(payload)          the contract's session message, counter 0
signature = Ed25519 by the session key over message
```

`signer` is the contract's own account id and `path` is the session's stored path. The contract builds both into
the payload itself; the caller names neither.

The contract accepts `record_wallet_fingerprints(session_public_key, signature, derivation_version, entries)` when:

1. the contract is not paused;
2. a session exists under that key, is not revoked, was not opened before `sessions_valid_from_ms`, and has not
   expired;
3. **the session has been used at least once** (`used ≥ 1`);
4. `derivation_version` is one the contract knows (1; 0 is refused); there are 1 to 3 entries; each chain name is in
   the contract's fixed list (`stellar`, `evm`, `near`); no chain twice; **and the entries are in the fixed order
   `stellar`, `evm`, `near`** (a subset keeps that order: `[evm, near]` is accepted, `[near, evm]` is refused).
   The order is part of the signed payload, so it is fixed here rather than left to each caller (settled on 2026-12-08
   for the builders, PR 242); **each entry is exactly 32 bytes and not all zeros** ("An entry can't be all zeros": 32
   zero bytes are an unset buffer, never a SHA-256 anyone computed; refused by the builders in `packages/core` and by
   the contract alike, added 2026-12-08). One refused entry refuses the whole write, valid entries beside it included;
   the shared vectors' `refused_writes` list every case;
5. the signature verifies under the session key, over the payload built with this contract's account and this
   session's path.

Then, for each entry, under `(the path's identity key, key_index, generation, derivation_version)`:

- no entry for that chain: **written**;
- an entry with the same 32 bytes: nothing changes;
- an entry with other bytes: **nothing changes**, and the contract emits `wallet_fingerprint_refused`.

The call returns what happened to each entry, so the API can record it. It never panics for an entry that exists.

Why each choice [estimate; for the reviewer to attack]:

- **A signature of its own, counting no use** (finding 3). Counter 0 is never accepted by `derive_key` or
  `revoke_session`, and this payload's first bytes differ from the create proof's (`"hana-id-create-v1:"`) and from
  the passkey spec's (`"hana-id-create-passkey-v1:"`), so a signature made for one can't be read as another. `used`
  doesn't move, so the share's "used up" check and the session's limits are exactly as today.
- **The signer and the path are signed** (review S2). A session key can be registered again after its session
  expires (`sessions.rs:391-393`), on another path or in another deployment. Without the path in the payload, an
  old write signature could be sent again under the key's new session and record one wallet's entries under
  another wallet's path, spoiling it. With the path and the signer signed, a signature is good for one wallet in
  one deployment only.
- **`used ≥ 1`.** A vault writes only after it has derived. A session that exists but never asked for the key has
  no business recording addresses. It costs one comparison. It is not proof that a key was delivered (finding 4).
- **No replay protection is needed, because a replay changes nothing.** The signature has no nonce. Sent again, it
  finds its entries already there. It is bound to one session key, one path and the exact entries.
- **Any session on the path may write: the wallet's first sign-in, a linked sign-in, a Home (exit) session.** There
  is no narrower set the contract could name. (Home's pages don't ask for a write in this design; the contract
  doesn't tell the sessions apart.)
- **A fixed list of chain names** (review S3). The contract has no way to know what a made-up name means, and a
  free-form name was a place to store junk under someone's wallet.
- **Written once per chain, never changed, never deleted.** This is the answer to "may a later session overwrite?":
  **no**.

**The attacker who can sign with one session's key** (script in the vault's origin, in practice) could, with this
design:

- for a chain where the wallet has **no entry yet**: write a wrong one. The wallet's next full sign-in elsewhere
  shows the wrong short address in the sign-in window for a few seconds, the key disagrees, the sign-in is refused,
  that chain's record is withdrawn and staff are alerted ([A mismatch](#a-mismatch)). After that the wallet signs in
  as today, with that chain left out of the fast display, until the generation is raised. Nothing is copied,
  nothing reaches the partner;
- for a chain where the wallet **has its entry**: nothing.

**Which chains are open, plainly** (review M6). Written-once protects a chain only from the moment its entry
exists. Open to whoever writes first are: every chain of a wallet that has not had a full sign-in since the
upgrade; the NEAR entry of a wallet whose sign-ins so far came through an SDK older than 0.4.0; and, for every
wallet, any chain added later. One wrong chain costs that chain's fast display, not the wallet's: each chain is
checked, shown and withdrawn on its own.

Where the session still has a use left, the same attacker can derive the wallet's key, today and after this change.
The fingerprint adds no way to take funds. It adds a way to spoil the fast display for a chain that has no entry
yet. (Getting a row into the database first is not enough: a row is fixed only once it is on chain,
[the write path](#the-write-path) step 2.)

**Overwriting was considered** (one hash for the whole list, replaceable by a live session, so a chain can be
added and a wrong record repaired by the wallet itself). It is the alternative in decision 1. It makes a stolen
session at any time able to change what the next sign-in shows, and it makes "rollback to an older record" a real
question; written-once entries make both impossible by construction.

**Checks the contract does not make, and why.** It does not verify the address's own key signed anything (the API
does, as it does for the wallet record): a key the caller holds proves nothing about what the MPC derived. It does
not look inside an entry: it can't.

## Contract changes (`contracts/hana-signer`)

*(Rewritten 2026-12-08 after the security review of PR 240.)* **The Tech Lead chose route (ii) on 2026-12-08
(decision 10): these changes go in a governed upgrade of their own, before the passkey change.** That upgrade's layout
is v5 and its `migrate` v4 → v5 adds only the empty map; the passkey change becomes v6 (D967 item 2 amended, D982).
*(2026-12-08, later: the v5 upgrade also carries the small-order key refusal, **D987**, approved by the
Tech Lead on 2026-12-08; D987 has the detail.)*
Three things are fixed by that choice and stated here so nobody has to rediscover them:

- **The new storage key's position is fixed for good.** It is appended to `StorageKey` after every v4 key. The
  passkey change adds its keys after it, and its `migrate` v5 → v6 keeps a copy of the v5 state struct (as `migrate.rs`
  keeps v3's today) to read the old layout.
- **If B is dropped later, the method, the view and every entry written stay** until a later upgrade removes them;
  the entries are 32-byte hashes that say nothing without their salts, and the storage they hold stays locked in the
  signer account. Dropping B in the vault and the API (the off switches, [Off switches](#off-switches)) is enough to
  stop it being used.
- **Finality** (corrected 2026-12-08 after the re-review: the first version said `final`, "like every other
  path-deciding read", which is wrong). The vault reads `get_identity` and its other contract views at `optimistic`
  finality (`packages/web/src/vault/near.ts:68`, `:94`). The fingerprint view is read at **`optimistic`** as well, by
  the vault, Home and the API, so the early check's reads share one call shape (and D980's reads). Why that is safe
  here: an entry is written once and never changes, so the only difference an optimistic read makes is seeing a new
  entry a second sooner, or, in the rare case that block is not finalised, seeing one that later is not there, which
  the next sign-in simply doesn't find. The API's check before relaying (the write's step 5) reads at `optimistic` too;
  if it misses an entry by a second, it relays and the contract answers `"same"`.
- **A second new view: when a session was opened** (added 2026-12-08 after the re-review, for the confirm route's
  rule 3). The contract already stores `created_at_ms` with every session opened by v2 code or later
  (`contracts/hana-signer/src/sessions.rs:94`, set at `:468`), but `get_session`'s answer leaves it out
  (`Session`, `sessions.rs:71-79`), and the API reads sessions only through that view. B's upgrade adds
  `get_session_opened(session_public_key) -> Option<u64>`: the session's `created_at_ms`, or `null` for no session, a
  revoked or expired one (as `get_session` hides them), or a session opened by v1 code (no time stored). **A new view,
  not a new field in `get_session`**: `get_session`'s shape is returned by `create_session` too, is documented in
  `contract-interface.md`, cached in the API (`views.ts`), parsed in the API, `packages/core` and the smoke tests, and
  answered by the end-to-end tests' fake chain; the parsers don't refuse an extra key today, but a new view changes
  none of them and can't. A design choice made here, not a decision for the Tech Lead.
  **The alternative, not chosen:** the API's own record of when it relayed each session's `POST /v1/login`, refusing a
  confirm from a session it never relayed. It needs no contract change, but it is the API's word where the chain has
  the fact; it is lost in a database restore; and it refuses every session not opened through Journear's relayer. The
  contract upgrade happens anyway. **Never** work the time out from the session's expiry: apps choose their
  session length, so the expiry says nothing reliable about the opening.

| Area | Change |
|---|---|
| `fingerprints.rs` (new) | The payload, the checks above, the map's rules, the view |
| New state (v5) | `wallet_fingerprints: LookupMap<(IdentityKey, u32, u32, u32), Vec<(String, [u8; 32])>>`: the path's identity key, `key_index`, `generation` and `derivation_version` to at most one `(chain, entry)` pair per accepted chain (3 today). A new storage key appended to `StorageKey`. No existing entry of any map is rewritten |
| New method | `record_wallet_fingerprints(session_public_key, signature, derivation_version, entries) -> Vec<String>` (`"recorded"`, `"same"`, `"different"` per entry). Payable: the caller pays the storage it adds; a sponsor (the relayer) pays nothing and gets any deposit back, as the link methods work. **The method flushes the map before it calls `charge_storage`**, which measures the storage used [code: `lib.rs:501-518`] |
| Argument and answer forms (settled 2026-12-08, PR 242) | As every existing method (`contract-interface.md`: "`Vec<u8>` byte arrays are JSON arrays of numbers (`[1,2,3]`), never base64"): `session_public_key` 32 numbers, `signature` 64 numbers, `derivation_version` a number, `entries` `[{"chain": "stellar", "entry": [32 numbers]}, …]` in the fixed order. The views answer in the same form: `get_wallet_fingerprints`' entries as 32-number arrays (not hex, as this table first said), `get_session_opened` a number or `null` |
| New view | `get_wallet_fingerprints(path, derivation_version) -> {generation, entries: [{chain, entry}]}` for the current generation, entries as 32-number arrays, in the fixed chain order, an empty list when there is none. Takes the path text; needs no session |
| New view (2026-12-08, re-review) | `get_session_opened(session_public_key) -> Option<u64>`: the stored `created_at_ms` of a live session; `null` for none, revoked, expired, or a session opened by v1 code. Reads one session record; changes nothing else |
| Constants | `FINGERPRINT_GENERATION = 1`; the accepted chain names (`stellar`, `evm`, `near`); the accepted derivation versions (1). Changed only by an upgrade. No owner method: a reset or a new chain is rare, and an upgrade already covers it without a new owner power |
| Events | `wallet_fingerprint_recorded {identity_key, key_index, generation, derivation_version, chain}` and `wallet_fingerprint_refused {…}` (an entry existed with other bytes). The identity key in hex, never a `sub`, as `links.rs` requires |
| `migrate.rs` | v4 → v5: the map empty. No session, account, path or `opened` mark is touched |
| Pause | Refuses the write, as it refuses `derive_key`. The view always answers |

Not changed: `create_session`, `create_session_and_derive`, `derive_key`, the session nonce, `max_uses`, every
link method, the registry. A sign-in transaction is byte for byte today's.

**Wallets that exist before the upgrade** have no entries. Each gets them at its next full sign-in after the
upgrade through any app in its scope, and has the fast display from the sign-in after that.

**Sessions opened before the upgrade** can write (the check reads fields v4 sessions already have). Nothing asks
them to: only a vault built with this change signs the payload.

**With passkeys' `retire_root`** (`passkey-spec.md` "Removing a lost or copied passkey from its wallet"): a removed
passkey root stays the wallet's path, so the entries stay where they are and the wallet's members still read them.
The early check has to treat a root marked as removed as still naming the wallet for its members, and must show
nothing for the removed passkey itself, whose sign-in the contract refuses. The exact rule depends on how v5's
`get_identity` shows a removal, and is written when both designs are built together [to confirm].

## Gas, storage and size

| Item | Figure | Status |
|---|---|---|
| `ed25519_verify` | 0.21 TGas base + 9 Mgas per message byte (the message is 59 bytes) | measured (testnet protocol 89, 2026-12-04) |
| `sha256` | 4.5 Ggas base + 24 Mgas per byte | measured |
| A storage write, a storage read | 0.064 TGas and 0.056 TGas base, plus per byte | measured |
| `revoke_session` (the nearest existing call: one session read, one signature, one write) | 2.68 TGas in all | measured on sandbox-dev (`context.md` "Testnet measurements") |
| `record_wallet_fingerprints`, three entries | ≈ 3–5 TGas in all | estimate; to confirm in the sandbox, with a test that fails above a budget |
| Gas the API attaches | 30 TGas | estimate |
| `get_session_opened` (a view: no gas is charged to anyone; one storage read) | well under 1 TGas of view budget | estimate |
| Its code | well under 1 KB of wasm | estimate |
| A sign-in (`create_session_and_derive`) | unchanged: ≈ 22–23 TGas plus 20 forwarded to the MPC | measured (`contract-interface.md`, as cited in `passkey-spec.md` "Gas, storage and size") |
| Storage per wallet path, three chains | ≈ 211 bytes: a 45-byte key (1 prefix + 32 + 4 + 4 + 4), a value of 4 + (11 + 32) + (7 + 32) + (8 + 32) = 126 bytes, plus the protocol's 40 bytes per record. ≈ 0.002 NEAR, once, never deleted | the per-byte price (10^19 yocto) and the 40 bytes measured; the total an estimate, to confirm in the sandbox |
| 100,000 wallets | ≈ 211 NEAR locked in the signer account for good | estimate |
| Contract size | a few KB on 624 KB at v4 | estimate |

**Who pays.** Gas: the relayer, once per wallet path and chain list (not per sign-in). Storage: the contract, for
a relayed write; a direct caller attaches the deposit. Not billed to a partner and not a usage event of its own
[estimate; `mainnet-readiness.md` row 4.25, the signer's minimum balance, must count it].

**What a caller can make the relayer spend.** At most three relayed writes per session key, only for `key_index` 0,
only for entries the API has itself recomputed, and none when the chain already holds them
([the write path](#the-write-path) step 5).

## The API and the database

### Where the record lives

D1 `DB`, beside the wallet directory, in a new migration (the next free number at build):

```
wallet_fingerprints
  user_id             TEXT     the directory's internal id (the scope and the account root; end_users.user_id)
  key_index           INTEGER  0 (the only one the API relays for)
  generation          INTEGER
  derivation_version  INTEGER
  chain               TEXT     'stellar' | 'evm' | 'near'
  address             TEXT     canonical
  salt                BLOB     32 bytes
  state               TEXT     'pending' | 'on_chain' | 'confirmed' | 'disputed' | 'refused' | 'withdrawn'
  writer_session_pk   BLOB     32 bytes or NULL: the session whose signature wrote the entry on chain (B, finding 1)
  confirmed_by_pk     BLOB     32 bytes or NULL: the session key that confirmed it
  prior_state         TEXT     NULL, or the state a `disputed` row had before (re-review)
  created_at, on_chain_at, confirmed_at, withdrawn_at   INTEGER (unix ms)
  PRIMARY KEY (user_id, key_index, generation, derivation_version, chain)
```

One row per wallet, chain, generation and derivation version, the first one written wins: the same rule as the
chain's. Not in `end_user_wallets`: that table can list more than one address per chain for a user (an exported or
reused key, D179's residual) [code: `0011_wallet_directory.sql`], and the fingerprint needs exactly one.

Personal data: the same class the directory already holds (which Google account has which public addresses), plus
the salt, which is worth more than the row ([above](#the-fingerprint)). Never logged. Not in Neon: it is read on the
sign-in path, where D1 is already read.

**Deletion.** If these rows follow the directory's deletion rules (D363: the directory of a scope left without
apps), a deleted row's salt is gone while its entry stays on chain for good, and that wallet has no fast display
until the generation is raised. With a random stored salt that is the price of any deletion or loss; with a salt
the API can work out again, the row is rebuilt at the next full sign-in (decision 5).

### Record states

*(Added 2026-12-08 after the security review of PR 240, finding 2.)* One table, and every route names the states it
reads or changes. Nothing else moves a row.

| State | Meaning | Becomes | By |
|---|---|---|---|
| `pending` | The API has made the row and its salt; nothing is on chain yet | `on_chain`, `refused`, `withdrawn`, `disputed`; or replaced by another `pending` (another address proved by a later record) | The write ([step 2, step 5](#the-write-path)); the withdrawal |
| `on_chain` | The chain holds the entry with these bytes | `confirmed`, `withdrawn`, `disputed` | The confirm route ([Only records a key has confirmed](#only-records-a-key-has-confirmed-decision-11)); the withdrawal |
| `confirmed` | As `on_chain`, and a later, different sign-in derived the key and found the same address | `withdrawn`, `disputed`; back to `on_chain` only by the playbook step of [Off switches](#off-switches) | The withdrawal; staff by the playbook |
| `disputed` (added after the re-review) | A withdrawal arrived while the environment's withdrawal rate was over its threshold ([Withdrawals held when too many arrive](#withdrawals-held-when-too-many-arrive)). Not final: the row keeps the state it had before (`prior_state`) | `withdrawn`, or back to its `prior_state` | Staff, by the playbook step, never the API on its own |
| `refused` | The chain held other bytes for this chain when the API read the view (`fingerprint_conflict`) | nothing (a raised generation starts again) | — |
| `withdrawn` | A key disagreed with the record | nothing (a raised generation starts again) | — |

Which states each reader takes:

| Reader | States |
|---|---|
| The lookup, for the sign-in window's words and `wallet_found` | `on_chain`, `confirmed` |
| The lookup, for the sign-in window's shortened lines (decision 2, as the Tech Lead chose) | `confirmed` only |
| The lookup's answer, for an opted-in partner page | `confirmed` only (the vault reads each chain's state from the answer) |
| Home's list (a checked address before opening, only if ever decided) | `on_chain`, `confirmed` |
| The write, deciding whether to write | a chain with no row in `on_chain`, `confirmed` or `disputed` (and none `refused` or `withdrawn`) |
| The withdrawal | `pending`, `on_chain`, `confirmed` (to `withdrawn`, or to `disputed` over the threshold); a report on a `disputed` row is counted and changes nothing |
| The confirm route | `on_chain` |
| The lookup and Home's list, for a `disputed` row | not served (as if absent: today's wait for that chain) |

**A database restore** must replay every withdrawal made since the backup over the restored rows, **including rows
the backup holds as `confirmed`**, and set back to `on_chain` any row confirmed since the backup whose confirming
sign-in can't be checked again; or be followed by a raised generation (threat row 7; the restore playbook).

### Withdrawals held when too many arrive

Added on 2026-12-08 after the re-review (decision 19). A withdrawal is final until a governed upgrade raises the
generation. With decision 15, a vault release that worked addresses out wrongly from a right key would find a
"mismatch" at every sign-in, finish the sign-ins (nothing sent) and withdraw every true record it met, quietly, with
only a rate alert. So:

- The API counts withdrawals per environment over a sliding hour. **Past a threshold** (to tune at build; a starting
  point: more than 10 in an hour, or more than 1 % of the hour's lookups, whichever is larger), each new withdrawal
  turns its row into `disputed` instead of `withdrawn`, keeping the state it had in `prior_state`.
- At the moment the threshold is crossed the API **switches the environment off** ([Off switches](#off-switches))
  and raises a critical alert (`fingerprint_withdrawals_held`), so no page receives anything while staff look, and no
  more records are lost.
- **A playbook step resolves disputed rows, both ways**: if the reports were right (a real attack, real poisoning),
  `disputed` → `withdrawn` for the rows named; if the reports came from a faulty release, after that release is
  rolled back, `disputed` → its `prior_state`. Then staff switch the environment on again. The rows stay `disputed`, served to
  nobody, until a person decides.

On the path where nothing was sent to a page (decision 15), the vault sends the withdrawal **in the background** and
finishes the sign-in at once, instead of holding it for up to 3 seconds; only when a page had the addresses does the
sign-in wait for the report (as in [A mismatch](#a-mismatch), step 4).

*(2026-12-08, later: the mechanism above is refined by **D986**, approved by the Tech Lead on 2026-12-08 and being
built in the API piece: holding withdrawals is separate from switching the environment off, and the automatic
environment switch-off needs a signal scaled to traffic across at least three busy scopes. D986 has the detail.)*

### The write path

After a full sign-in, in the background, never awaited by the sign-in (as the wallet record is today):

1. The vault sends `POST /v1/wallets/record` as today. All its checks are unchanged: the vault gate and limits,
   each address proven by its own key, the whole request signed by the session key, the session live on chain and
   on exactly this path [code: `directory/record.ts`].
2. New: where the environment's contract has the fingerprint **and the session's `key_index` is 0** (the API
   accepts any `key_index` for a session today, `validate.ts:81`; it relays fingerprints only for the one the vault
   uses), the API then inserts a `pending` row with a salt for each chain that has none (insert-or-ignore, so two
   devices recording the same wallet at once get one salt). A `pending` row whose address differs from the one this
   request proved is replaced: a row is fixed only once it is on chain, so nobody can block a wallet by getting a
   row into the database first. *(2026-12-08, review: with a random salt (decision 5 (a)) the replacement gets a new
   salt; with a salt the API works out from its secret (decision 5 (c), recommended) the salt is the same for that
   path and chain whatever the address, so only the address is replaced. Either is safe, because before relaying the
   API reads the view (step 5) and an entry already on chain with other bytes marks the row `refused`.)* The row
   A replaced `pending` row has its `writer_session_pk` cleared. *(Corrected after the re-review: `writer_session_pk`
   is the session whose signed payload is on chain. It is set in step 5, from the `POST /v1/wallets/fingerprints`
   request whose recomputed entries move the row to `on_chain`, whether the API relayed them or found them already
   on chain with the same bytes, and is never changed after that.)* A row in any other state is never changed here. The API
   answers with the rows as they now are: `fingerprints: [{chain, address, salt, state}]`.
3. For each `pending` row, the vault compares the row's address with **its own derived address**. Only if they are
   equal does it compute the entry. A row in another state with another address means other addresses were
   recorded for this wallet before: the vault signs nothing for it and reports that chain
   ([the withdrawal](#the-withdrawal)), naming its own derived address, which the API compares with the row's
   (finding 7 of the review).
4. The vault signs the [payload](#what-authorises-a-write) and sends `POST /v1/wallets/fingerprints` with the
   session public key, the entries and the signature.
5. The API: the vault gate and limits; the signature, over the contract's exact message; **each entry recomputed
   from its own row** (salt, address, the session's path read from the chain, the signer) and refused if it
   differs. Then it **reads `get_wallet_fingerprints` first**: entries already on chain with the same bytes are
   marked `on_chain` with no relay; other bytes on chain mark the row `refused` (an alert, `fingerprint_conflict`).
   Only for what is left does it call `record_wallet_fingerprints` through the relayer, and it marks each row from
   the call's answer. A session key gets **at most three relays**. So a write whose outcome was unknown can be sent
   again: the second attempt is settled by the view, or by one of the two relays left (review S5).

Order matters: **the database row exists before anything is written on chain**, so an entry on chain can't be left
without its salt by a crash between the two.

The API never relays an entry it has not recomputed, so the relayer's gas and the contract's storage can't be
spent on junk through the API. A direct caller pays its own.

**After an unlock too, possibly.** The wallet record is also sent once after an unlock for a session whose record
was missed (`vault.ts:2750-2751`). A wallet from before the upgrade that is inside its stay-unlocked window could
get its entries then, without waiting for its next full sign-in: an unlocked session is live on chain and has been
used. Whether to do that is settled at build; the checks are the same [to confirm]. Settled at build (piece 4c,
2026-12-09): no. An unlock has no early part (no fresh lookup, no comparison against the chain), so the vault writes
only after a full sign-in; a wallet from before the upgrade gets its entries at its next full sign-in.

### The withdrawal

`POST /v1/wallets/fingerprints/withdraw`, sent by a vault whose derived address for a chain disagrees with a row or
with what the check showed. Body: the session public key, **one chain**, **the address the vault derived for it**, and
a signature by the session key over a text of its own that names the chain and that address. *(The derived address
was added on 2026-12-08 after the security review of PR 240, finding 7.)*

- **Its own limits** (review M5). The vault gate and the per-IP limit, but **not the app's shared vault quota**:
  that quota is counted before a caller has proved anything (`apps/api/src/vault/endpoints.ts:134-145`), so anyone
  could use it up and stop reports arriving. The withdrawal's limit is its own, counted after the signature: a few
  per session key.
- **What it proves:** the session-key signature, and the session live on chain, as the wallet record checks.
- **What it changes:** the row for **that chain only**, under **the session's own path** as read from the chain
  (never a path or a user named in the body), for `key_index` 0 and the current generation: `pending`, `on_chain`
  or `confirmed` becomes `withdrawn` (or `disputed` while the environment is over its withdrawal threshold,
  [Withdrawals held](#withdrawals-held-when-too-many-arrive)), **only if the reported address differs from the
  row's**. A report naming the
  row's own address changes nothing. That guards against a vault or Home reporting by mistake (Home's directory can
  list more than one address per chain, D179's residual, so Home compares the derived address with the fingerprint
  row's, never with a directory row). It does not stop a holder of a session on the path from naming some other
  address and withdrawing a true record (threat row 16). *(Corrected after the re-review: no address is recorded
  anywhere, in the alert or the logs; the alert says only that a withdrawal happened, for which app and chain.)* Other chains of
  the wallet are untouched.
- **The alert** (`fingerprint_mismatch`: the app, the chain, the request id; no address and no `sub`) is raised
  **once per wallet and chain**, when the row changes state, and a second alert fires on the **rate** of
  withdrawals in an environment, so one broken build can't page staff once per user.
- **There is no way back but the generation.** No staff command restores a withdrawn row in the first build: staff
  can't tell which address is true (the record's, or the one a reporting vault says it derived), so a restore
  would be a guess. A withdrawn chain has today's wait until an upgrade raises the generation. That also means
  **anyone who can sign with a session on the path can switch off that wallet's fast display, chain by chain, for
  as long as the generation lasts** (threat row 16). They can do nothing else with it.

Home reports through a route of its own ([Passport Home](#passport-home)): this one is behind the vault gate, and
Home has no vault.

### The read: `POST /v1/wallets/lookup`

Called by the vault once per sign-in, the moment it has verified the token, beside the sign-in itself.

Request: the token; the session's parameters (public key, expiry, salt, `key_index`, `max_uses`), as `/v1/login`
takes them; `issuedAtMs`; and a signature by the session key over

```
"hana-id/wallet-lookup/v1" ‖ 0x00 ‖ borsh(env) ‖ borsh(signer) ‖ borsh(app_id) ‖ borsh(scope_id)
  ‖ session_pk(32) ‖ u64le(issued_at_ms) ‖ SHA-256(token)
```

(an off-chain session-key message in the form of the wallet record's, with its own text).

The API, in order, cheapest first:

1. The vault gate: the app's key, the app active, `Origin` the vault's, the parent page allowed for the app; and
   the per-IP limit. **Not the app's quota yet.**
2. The body's shape; `key_index` 0; `issuedAtMs` within 5 minutes of the API's clock.
3. The token: signature, issuer, audience (a client of this app's scope), expiry, the claim allow-list
   (`verifyLoginToken`, as `/v1/login`).
4. **The token's nonce equals the session nonce for these parameters**, so the token is bound to this session key
   (as `/v1/login` recomputes it).
5. **The session key's signature.** Only the vault that made the session key for this sign-in can produce it.
6. **Only now the limits**: the lookup's own per-app limit, counted after the caller has proved itself (review S7),
   and at most 3 lookups per session key (the limiter's single-use marks). *(2026-12-08, review of PR 240, finding 9:
   the lookup has a budget of its own and does **not** count against the app's vault quota or any limit
   `/v1/login` uses, so lookups can never slow or refuse a real sign-in. Past its budget it answers `{known: false}`
   at once, not 429. The vault gives it a short time limit (1 s, to tune) inside the check's own and never retries.)*
   *(After the re-review: the budget is capped **per identity** too (the path's identity key: a starting point of 30
   lookups an hour, to tune), so one account signed in again and again can't use up the app's budget for everyone
   else; and the API raises an alert (`lookup_budget_exhausted`, the app and which budget, no `sub`) when a budget runs
   out, once per hour per budget.)*
   The API records that this session key made a lookup, for which rows, and when (the confirm route needs it: its
   rule 4 takes only a lookup within the last 10 minutes).
7. The path: `get_identity` for the token's identity in the app's scope, read from the chain (the identity's own
   path, or its account root's when it is an active member; a pending member gets no record). **Never from the
   directory's identity rows.**
8. The rows for that path's user, `key_index` 0, the current generation and derivation version 1 whose state is
   `on_chain` or `confirmed`, each answered with its state ([Record states](#record-states)). In an environment whose
   switch is off (the default until staff switch it on), every lookup answers `{known: false}` ([Off
   switches](#off-switches)).

*(2026-12-09, D982's dated lines: how these steps run in the code. The order of judgement, every "no" and every
count are as listed; some waits now overlap. Between steps 5 and 6 the API reads the chain for the token's audience
and the chain gate (the code's step 5b: after the signature, so a forged request costs no chain read). Step 6's
identity budget may be asked beside those reads, only for an audience already known good without a chain read; the
app's budget is asked beside the session-key count, only after the audience and the identity budget passed. Step
7's `get_identity` starts only after 5b and step 6's three budgets (identity, app, session key) admitted the request,
and step 8's database read of the rows of the token's own wallet starts beside it, at that same point. Those rows
are used only when the chain then names that same wallet and the read is no more than 1 s old; otherwise the path's
wallet's rows are read after the path, as before. One budget is judged after that early rows read has started: a
member's lookup also counts against its account root's identity budget, which needs the path from step 7. The exact
rules: `docs/api.md`, "POST /v1/wallets/lookup"; `apps/api/src/fingerprints/lookup.ts`.)*

Answer: `{known: true, path, generation, entries: [{chain, address, salt, state}], memberPinRule}` or
`{known: false}`. `memberPinRule` is the environment's decision-16 switch (a boolean, off by default), read by the
vault for condition 6. After step 5
every "no" is the same `{known: false}`, with no reason.

What a caller can learn:

| Caller | Learns |
|---|---|
| Knows only a `sub` (or an email, or an address) | Nothing. No token, no answer; the lookup runs only after steps 1 to 5 |
| Copied a token from a sign-in transaction (public) | Nothing. It can't sign as the session key (step 5) |
| The user's own vault, during a sign-in | Its own wallet's addresses and salts |
| **A partner that holds its own Google client** (it can obtain tokens for its users with a nonce of its choosing, and a server can send any `Origin`) | Its own users' addresses in its own scope, which its app receives at every sign-in anyway, **and their salts, which it does not have today.** A salt with an address is a proof anyone can check against the chain, for good. Whether that is acceptable is decision 6 |
| The API and D1 | As the directory today, plus the salts |

The answer goes only to the vault's origin. It is never sent to a partner page and never logged.

**Passkeys later.** The same endpoint takes a passkey proof in place of the token, verified as `/v1/login` will
verify it, with the same session-key signature. Nothing else differs.

**Home** reads the record through its existing authenticated list (`GET /v1/home/apps`, the Home identity: a token
and a signature by a key only the Home page holds [code: `apps/api/src/home/identity.ts`]), which would gain
`{address, salt}` per chain for `on_chain` and `confirmed` rows only. That list finds the user through the directory's rows, which
the lookup above refuses to do. It is safe for Home because Home takes nothing from the list on trust: it reads the
path from the chain itself, on both providers, and the recomputed entry includes that path, so a row of another
user's can't pass.

## Flows

Partner page → vault (hidden frame) → sign-in window → vault → API and NEAR. The sign-in itself is today's, step
for step (`architecture.md` "Login, one transaction"). What is new runs **beside** it, from the moment the vault
has verified the token (step 5 there), and never delays the request that starts the derivation.

### The early check

Started when the token is verified. Skipped for the rest of the page's life once a mismatch has happened on it, and
for a wallet this browser has marked ([A mismatch](#a-mismatch)). In parallel:

- **A.** On each of the two providers separately: `get_identity` for the signed-in identity, and
  `get_wallet_fingerprints` for that identity's **own** path (a guess that is right for most users).
- **B.** `POST /v1/wallets/lookup`.

Then:

1. The two `get_identity` answers must be equal and be the identity asked about (`confirmPath`'s rules, applied to
   an "own" view too). If the identity is an active member, the root's `get_identity` and the root path's
   `get_wallet_fingerprints` are read on both providers as well, and the root must be an account root on both. A
   provider that doesn't answer, or any disagreement: **stop, the check has no result.**
2. **First-ever.** The identity opens its own path and both providers say `opened` is false: the check's result is
   "new", for that path. No address exists.
3. Otherwise the lookup's `path` must equal the path from step 1, and its `generation` the chain's. If not: no
   result.
4. For each chain in the lookup: recompute the [entry](#the-fingerprint) from the lookup's address and salt, the
   pinned signer and the path from step 1; require the same 32 bytes from **both** providers. A chain that passes
   is in the result; one that doesn't is left out.
5. The result is "found", for that path, with the chains that passed; or nothing, if none did.

The check has a time limit (2.5 seconds, to tune after [piece 0](#build-plan)); past it, this sign-in shows nothing
early. A late answer is dropped.

*(Changed 2026-12-09, step 0 of the rethink, D982's dated line: on sandbox-dev no record ever confirmed and nothing was
ever shown, because the lookup was cut at 1 s and the check at 2.5 s.)* **No display deadline:** the check's result is
shown whenever it comes before the key; the only deadline is the key itself. The lookup belongs to the sign-in's
early part, not the check: it runs until it answers, the sign-in ends, or 15 s, and is never cut short because the
check gave up. The check keeps a 15 s outer bound so nothing hangs. A provider read that fails is made once more on
the same provider (never on the other); a malformed answer or a disagreement is not retried. A check that ends after
the key is still compared with it ([When the key arrives](#when-the-key-arrives)).

The path used here comes only from the chain, read twice. The lookup's path is compared with it, never trusted in
its place.

**The check's result is not shown by the check.** It is held until the rule below lets it through.

### One rule for showing anything

The early check guesses which wallet this sign-in opens. The sign-in itself decides, a little later, and can decide
otherwise. So there is one rule (review M2):

> **Show the wallet, and send `wallet_found` or `wallet_new`, only when the real sign-in has reached its `chain`
> step with no link attached, and the path it chose equals the path of the check's result.** Otherwise show
> nothing, and say nothing.

The `chain` step is reached only after the email match (`matchGoogle`), the path (`ownPath`), the linked-wallet
notice (`memberNotice`) and the pinned-root check (`checkPin`) have all passed (`login.ts:1003-1040`). The rule
therefore covers, with no case of its own:

- **A linked sign-in.** Nothing shows before the linked-wallet notice has been answered "That was me" (a device
  that remembered the answer is still asked, and the window answers at once), or passed without asking because the
  sign-in has no follow-up channel (`login.ts:1557`) or the link was made silently for the same person's hosted
  address (`:1564`). "I didn't do this" ends the sign-in before `chain`, and nothing is ever shown.
- **A sign-in that makes a link** (automatic linking, or a link the user asked for). A link is attached: nothing is
  shown.
- **A Google sign-in that turns out to open an email wallet.** The check sees a Google identity that has never
  opened a wallet (`opened` false) and would say "new"; the email match then attaches a link to an existing email
  wallet. A link is attached: nothing is shown, and "Creating your wallet" is never said about a wallet that
  exists.
- **A pinned root that changed.** `checkPin` refuses or re-confirms before `chain`.

**When the key arrives**, the same rule once more:

> **Compare addresses only if the path the sign-in ended on equals the path that was shown.** If the path moved
> (`login.ts:1075-1092`), hide what was shown, silently, and finish the sign-in as today: no comparison, no
> mismatch, no alert.

### When the key arrives

The vault decrypts the MPC's answer with the pairing check against the pinned network key and derives the
addresses, as today. Then, if the final path is the one that was shown, for every chain it showed:

- **equal:** the sign-in completes as today: `login()` resolves, `accountsChanged`, the sign-in window gets the
  vault's last word and closes;
- **not equal:** [a mismatch](#a-mismatch).

Then, in the background, [the write path](#the-write-path) runs if any derived chain has no row in `on_chain`,
`confirmed` or `disputed`, and [the confirm route](#only-records-a-key-has-confirmed-decision-11) runs for chains whose `on_chain`
record this sign-in looked up and found equal to its derived address.

*(Step 0, 2026-12-09.)* The confirm no longer depends on the display: it is sent once the key has arrived and the
lookup has answered, in either order, whether or not anything was shown or the chain reads were in time, provided the
one rule held at `chain`, the path did not move, the lookup named that path, every record it served equals the key's
address, the page has not stopped after a mismatch, the sign-in has not failed yet, and the chain is not one this
sign-in's own write covers. Up to three tries, 2 s apart, on a network failure, a time-out or a server error; a
refusal is final; a missed one is the next full sign-in's to send (nothing is saved). The first try goes as soon as
the key and the lookup's answer are both in, before the sign-in is done: a sign-in that then fails at a later step
(the user declines the email-sharing step, say) may already have confirmed; only the later tries are dropped. That is
still true to the confirm's meaning (this key did derive those addresses, after the one rule held), and the code
before step 0 had the same timing (its confirm also went at the key, before `done`). A check that ends only after
the key and disagrees with it is a mismatch with "nothing sent" (decision 15): the record is withdrawn naming the
key's address, the page stops checking and the browser marks the chain; the sign-in is not touched.

### A mismatch

The derived address for a chain differs from the one that passed the check and was shown, on the same path. Then,
in this order:

1. The key material is zeroed. No session is adopted. Nothing is sent to the partner but a failed sign-in.
2. The vault stops checking: no early check runs again on this page, whatever signs in next, until it is reloaded.
3. This browser remembers, for this wallet and chain, not to show anything early (a mark in the vault's storage).
4. The vault sends [the withdrawal](#the-withdrawal) for **the chain that disagreed**, and **waits for its answer,
   up to a time limit** (3 seconds, to tune), before going on. The session must still be live for the report to be
   accepted, so this comes before the next step.
5. The on-chain session is revoked.
6. `login()` rejects with a new code, `wallet_check_failed`, and the sign-in window, if it is open, shows a plain
   message that asks the user to sign in again and says nothing was moved. (Wording, as everything shown to users,
   is the Tech Lead's to approve.)

The next sign-in finds no record for that chain and is today's for it. The wallet has lost that chain's fast
display, not its sign-in, and gets it back only with a raised generation ([the withdrawal](#the-withdrawal)).

If the report did not arrive in time, steps 2 and 3 keep this browser out of a loop; another browser would hit the
mismatch once more and report again.

What a mismatch means, so staff know how to read the alert: someone who could sign with a session on this path
recorded another address before the wallet's own vault did; or two RPC providers and the database lied together;
or the vault's own code derived something else (a bug, a tampered build, another derivation version). Each
deserves a person, and none tells staff which address is the true one.

**Whether the sign-in should be refused at all** is decision 4. The key the vault derived passed the pairing check
and is right whatever the record said; the user did nothing wrong. Refusing follows D967 item 5 and treats a wrong
address on screen as serious. Finishing the sign-in, replacing what was shown with the derived addresses, and
alerting, costs the user nothing. It is the Tech Lead's call, because it changes a decided rule.
*(2026-12-08, after the security review of PR 240: decision 15 replaces decision 4. The steps above apply when
addresses were sent to a partner's page. When nothing was sent, recommended: steps 2 to 4 only (no early check again
on the page, the browser's mark, the withdrawal with the derived address), then the sign-in finishes with the derived
addresses, with no revocation and no rejection, and the alert says `sentToPage: false`: [A mismatch under
B](#a-mismatch-under-b).)*

### The situations

| Situation | What happens | Early display |
|---|---|---|
| **The same site, within the stay-unlocked window** | Unchanged: the vault opens its saved record with the server's share, about 0.9 s. The addresses are this vault's own, already confirmed by the key when it saved them, and go to the partner as today. No fingerprint is involved | Not needed |
| **The same site, after the window** | A full sign-in. The early check runs | Yes |
| **The same browser, another partner in the same scope** | The browser keeps each site's storage apart, so this vault has no record. One wallet per scope, so the fingerprint is the same one | Yes |
| **Another scope** | A different wallet. If the user has never signed in there: first-ever | "Creating your wallet" the first time; yes from the second sign-in |
| **A new device** | Nothing is needed in the browser | Yes |
| **A linked sign-in** (it opens another identity's wallet) | The path is the account root's. [The rule](#one-rule-for-showing-anything): nothing before the notice is answered or passed | Yes, after the notice |
| **A link made in this sign-in**, or a Google sign-in matched to an email wallet | A link is attached | No |
| **A waiting link** (pending) | The sign-in is refused, as today | No |
| **The path moved while the MPC worked** | What was shown is hidden, silently; no comparison | Shown, then hidden |
| **A wallet from before the upgrade** | No entries. The first full sign-in after the upgrade writes them | From the sign-in after |
| **A chain with no entry** (an older SDK's wallet without NEAR; a chain added later) | The chains that have entries show; the other appears with the key, and gets its entry then | Partly |
| **A passkey user (later)** | The same, from the moment the vault has verified the passkey's proof. The path is `scope#passkey#sub#0`. The reserved bytes stay zero. A removed passkey root: see [Contract changes](#contract-changes-contractshana-signer) | Yes |
| **An environment with no email issuer, or a sign-in with no follow-up channel** | The sign-in window has closed. The panel in the partner's page shows fixed words only | Words only, no address |
| **The export window** | Its own fresh sign-in, unchanged | No |

### Passport Home

Home has no vault. **What Home does is being changed now, apart from this design** (D967, branch
`fix/home-address-copy`, PR 201; the Tech Lead's decisions of 2026-12-04):

- **Before the wallet is opened in Home, an address the page has only from the API's list is not shown at all**, not
  even its start and end: only the chain's name, with "hidden until you open your wallet". The reason given with the
  recommendation the Tech Lead agreed to: a short form of 6 and 4 characters protects nothing (a look-alike address
  matching both ends takes seconds to make for EVM and hours for Stellar and NEAR), and it can seem to confirm a wrong
  address from a phishing message.
- **An "addresses only" way to open the wallet.** The user signs in again, the page works out the addresses, wipes the
  key at once (never stored, no 5-minute key timer) and returns to the Addresses tab, with no private-key wording and
  no key buttons. It reuses the existing derive code. The reason given with the recommendation: sending someone who
  only wants an address through the key-export screen makes that screen routine and gives scammers a script.
- **A mismatch found in Home** (the list's address differs from the derived one) **warns the user and alerts
  Journear's staff. Home keeps going** and shows the derived addresses, on the user's own path, as today. This is
  Home's rule, and it differs on purpose from the vault's sign-out rule (D967 item 5).
- Also in the fix, not a Tech Lead decision: an app name supplied by the API that contains an address-shaped run of
  characters is shown as "Unnamed app" in Home.

So the first draft's two Home decisions are settled, and **the fix leaves little for the fingerprint to add to
Home**:

1. After the fix nothing in Home rests on the database's word: before opening, no address is shown; after, only
   derived ones. The accepted risk the first draft set out to close is closed without the fingerprint.
2. The fingerprint could let Home show a **checked** address before the wallet is opened: Home would read, on both
   providers separately, `get_identity` for the user in that scope (and the root's, for a linked sign-in) and
   `get_wallet_fingerprints` for the path, as it already resolves the root before an export (`hana-home-spec.md`
   "Wallets and export"), and recompute each entry from the list's `{address, salt}`. Whether a checked address
   may be shown there, and in what form, is the Tech Lead's to decide if this is taken up: the reason given for
   hiding short forms applies to a checked one too, only with more parties needed to make it wrong. This design
   does not assume it. **Unlike in a sign-in, anything shown in Home is not on screen for a few seconds**: it stays
   for as long as the page is open, until the wallet is opened there (review M4).
3. **The report.** Home's mismatch alert exists with the fix. If the fingerprint is built, the same report also
   withdraws that chain's fingerprint row, with the effect of [the withdrawal](#the-withdrawal): that chain only,
   the path read from the chain, one alert. It goes through **a route of Home's own**, authenticated as Home's
   other calls are (the Home identity), because the vault's route is behind the vault gate and Home has no vault.
4. **Home does not write entries.** The wallet record is a vault-only call today [code:
   `apps/api/src/directory/record.ts`, the vault gate]. A wallet's entries are written by a sign-in through one of
   its apps.

**What Home's decision means for the sign-in window.** *(2026-12-08, evening: the Tech Lead chose shortened addresses in the window, decision 2, knowing this reasoning, and confirmed that Home keeps its rule; the rest of this paragraph is the reasoning of 2026-12-04.)* Option A as first designed here showed short forms (6 and 4
characters) in the sign-in window. They are checked, not taken on the database's word, and they are compared with the
key within seconds. But the reason given, with the recommendation the Tech Lead agreed to, for hiding short forms in
Home is about short forms as such, and it reaches this design too: whoever can make the check pass for a wrong address
(both providers and the database; or a first write by someone who can sign with a session,
[above](#what-authorises-a-write)) can choose a look-alike. That is taken up in decision 2, and it leads to a smaller
variant: see [Words only, with no fingerprint](#words-only-with-no-fingerprint).

## What each surface shows, and when

Times are from the moment the vault has verified the token ("the sign-in is recognised"). Today that moment is
followed by about 1.4 s of checks, then about 5.8 s of NEAR and the MPC. [Measured again 2026-12-08 (D977), five
sign-ins of one account on sandbox-dev's demo: about 4.7 s of reads before `POST /v1/login` (for a linked wallet,
mostly waiting for the slow second NEAR provider, now being replaced), then 7.5 s for the call itself, of which the
server waited 5.9 s for NEAR and the MPC.] [Measured again later on 2026-12-08, after D979 and D980: 9.88 s from
the token to the addresses; the `chain` step an estimated 2.7 s after the token; under B, the partner's page about 2.75
s after the token ([the measurements](#the-measurements-behind-the-choice-2026-12-08)). Under B the window shows
shortened addresses marked as still loading (decision 2, the Tech Lead's choice of 2026-12-08) and an opted-in page
gets `unconfirmedAddresses` in the second row ([Option B: the design](#option-b-the-design)).]

In an environment with an email issuer (sandbox-dev, and any environment that offers email sign-in), which is the
normal case:

| When | The sign-in window (Journear's own page) | The partner's page (SDK) |
|---|---|---|
| 0 s | "Finishing sign-in…", as today | `loginProgress: token`, as today |
| The real sign-in reaches `chain`, and the check has a result for the same path (≈ 0.5–1.5 s) [estimate; to measure. 2026-12-08 (D977): the stages measured that day put this roughly 6.6 s after the token with a fast second provider, an estimated 3 to 4 s once the slow read is gone. 2026-12-08, later: an estimated 2.75 s after the token] | **A returning wallet:** "Loading your wallet" and, for each chain whose record a key has confirmed, its **shortened address** (`0x3623…fe72`), marked "still loading", not selectable, no copy (decision 2, the Tech Lead's choice of 2026-12-08). A chain whose record is not yet confirmed: no address. **A first sign-in:** "Creating your wallet". No result, or another path: "Finishing sign-in…" stays | `loginProgress: chain`, as today. SDK 0.6.0 and later: then `wallet_found` or `wallet_new`. Under B, an opted-in page also gets `unconfirmedAddresses` here ([Option B: the design](#the-event)). **Every other surface: no address, and no part of one.** Older SDKs: nothing new |
| until the key arrives (≈ 7 s; 2026-12-08: about 9.9 s after the token) | the same | status `logging_in`; no address anywhere |
| the key confirms | the shortened forms of the key's own addresses replace the ones shown, without the "still loading" mark; then the vault's last word; the window closes, as today | `loginProgress: done`, `accountsChanged`, `login()` resolves with the addresses: today's |
| the key disagrees | where a page had the addresses, the failure message; where only this window showed them, the key's own addresses replace them and the sign-in finishes (decision 15, confirmed by the Tech Lead) | `login()` rejects, `wallet_check_failed` |

**How the window learns it.** Through the follow-up channel that already carries the vault's notices to the window
during a sign-in (the linked-wallet notice, link banners, the last word), end-to-end encrypted between the two
(`login.ts:476-480`). One new notice, sent best effort and needing no answer: `found` with a list of
`{chain, short}`, or `new`. **The vault shortens the addresses itself and sends only the shortened strings**, never
a full unconfirmed address, so the window can't leak what it never holds (its DOM, its messages, its memory). When
the key confirms, a second notice carries the shortened forms of the key's own addresses with `confirmed`. How a
notice that needs no answer sits among the numbered slots is to confirm at build [to confirm]. *(Rewritten on
2026-12-08, evening, for the Tech Lead's decision 2.)*

**What the window shows, as designed** (decision 2, the Tech Lead's choice of 2026-12-08, evening).

- **The shortened form**, made by one shared function in `packages/core` (`shortAddress(chain, address)`), which the
  SDK's ready-made form uses too, so the two never differ. The `…` is one character (U+2026):

  | Chain | Kept | Example |
  |---|---|---|
  | EVM | `0x` and the next 4 characters, then the last 4 (EIP-55 letter case kept) | `0x3623…fE72` |
  | Stellar | the first 5 characters (`G` and 4), then the last 4 | `GDQP2…7XKA` |
  | NEAR (the 64-character implicit account) | the first 4, then the last 4 | `3f2a…9c01` |

- **Marked as still loading**: a spinner and "still loading" beside each line, until the key confirms. Then the mark
  goes, the lines show the key's own addresses (shortened the same way), and the window gives its last word and
  closes as today. The window never shows a full address, before or after: the partner's app and Passport Home are
  where a user reads one. *(Keeping the lines shortened after the key confirms was confirmed by the Tech Lead later on
  2026-12-08, D988; the alternative, swapping to the full, copyable address, was not chosen.)*
- **No copy**: not a link, no copy button, `user-select: none`, `-webkit-touch-callout: none`, and a `copy` and
  `contextmenu` handler that cancels on those lines. Even a forced selection holds only the shortened text.
- **For a screen reader**: the list has `aria-busy="true"` until confirmed, and a polite live region says "Loading
  your wallet" once. Each line's accessible name spells the parts out so the dots aren't skipped: "Ethereum address
  starting 0x3623, ending fE72, still loading"; after confirmation, "…, confirmed".
- **Where it comes from**: only from a record a key has already confirmed (the state `confirmed`, decision 11's rule,
  so the review's finding 1 protects the window too), only under [the one rule](#one-rule-for-showing-anything) (the
  `chain` step, no link, the same path, the linked-wallet notice first), with no mismatch mark in this browser, the
  member pin rule when its switch is on (decision 16), and the environment switched on (decision 17; off by default).
  A chain with a record
  only `on_chain` gets "Loading your wallet" with no line. It does **not** depend on the partner's opt-in, the app's
  `earlyAddresses` setting or the SDK's version: the window is Journear's own page, and nothing in it reaches the
  partner's page. *(A design choice made here, **confirmed by the Tech Lead later on 2026-12-08, D988**, as is taking
  the lines only from `confirmed` records; the environment's switch stops it for every app at once.)*
- **Why the Tech Lead chose it**, and what was accepted: a user who can't obtain the full address can't send money to
  a poisoned one. The earlier counter-argument, that a look-alike address matching the first and last characters is
  cheap to make, so a shortened form can seem to confirm a wrong address, is **known and accepted** for a wait of
  about 6 seconds, with the key comparing within seconds. **Passport Home keeps its rule** (D967 item 6: no shortened
  form of an address the key hasn't confirmed), as the Tech Lead confirmed on 2026-12-08: the window and Home follow
  different rules on purpose.

**Where the window has closed** (an environment with no email issuer, or a sign-in that has no follow-up channel):
the vault's existing element in the partner's page shows, as a notice that needs nothing from the user, **fixed
words only: "Loading your wallet" or "Creating your wallet". No address, no short form, no fragment**, also after
decision 2's reversal: this element sits in the partner's page, not Journear's window. The words of
that element are sent to the partner's page as the `launcher` event's label (`vault.ts:752`, `client.ts:859`), so
anything in them is something the partner's page has (review M3). Existing SDKs already place this element and
report it as a non-clickable `launcher`, so it works with every SDK version.

**The SDK contract, precisely.**

- **Unchanged, in every SDK version:** `hana.login()` resolves with addresses only after the key has confirmed
  them. `accountsChanged`, `hana.addresses`, `eth_accounts`, `eth_requestAccounts`, the Stellar signer's and the
  Stellar Wallets Kit module's `getAddress()`, `hana.near.accountId`, the identity token, **the `launcher` event's
  label**: none carries an address, a short form or a fragment of one before that. `statusChanged` stays
  `logging_in` until then.
- **New in SDK 0.6.0** (a minor version, with release notes): two `loginProgress` stages, `wallet_found` (a
  returning wallet was recognised) and `wallet_new` (a first sign-in to this scope). They carry nothing else. They
  are sent only under [the rule](#one-rule-for-showing-anything), after `chain`, and only to an SDK of 0.6.0 or
  later (the hello's version, as every newer field is gated today); an older SDK would drop a stage it doesn't
  know, and is not sent one.
- **What a partner may do with them:** word its own waiting state ("Welcome back" / "Setting up your wallet").
  **What it must not do:** treat `wallet_found` as signed in. There is no address to use and the sign-in can still
  fail.
- **Requests before the key is ready.** A signing or sending request that reaches the vault while a sign-in is
  between `wallet_found` and its end is held, and goes on (to its approval) when the sign-in completes, or fails
  with the sign-in's error. A partner page has no address at that point, so in practice this is for wallet kits
  that queue a request behind `eth_requestAccounts`. What each signing method does today during a pending sign-in
  is to confirm in the code at build.
- **The wallet-kit adapters** (`hana.ethereum`, the Stellar Wallets Kit module, `@hana-id/sodax`): no change. They
  resolve addresses when `login()` does.
- **The React bindings** re-render on status and account changes and expose no sign-in stage today [code:
  `packages/react/src/hooks.ts`]. `useHana()` gains `loginStage`, the latest `loginProgress` stage, in 0.6.0. It
  never carries an address.
- **The sample repository** (the Sodax wallet-kit demo, on SDK 0.5.2): works unchanged. Using the new stages is
  optional and comes with its move to 0.6.0. Partner notes: a section in `integration.md` and the release notes,
  saying what the stages mean and that no address arrives early.

**An idea noted, not tested: a "who is this" hint with no address.** A partner that keeps its own records of its
users could use an early, stable identifier of the user (not an address) to load its own data during the wait. It
would need an identifier the partner already knows, a decision on what proof stands behind it that early, and a
look at what it tells a hostile page. Nothing here designs it [to confirm, only if the Tech Lead wants it looked
at].

## Option B: the design

Written on 2026-12-08 after the Tech Lead chose direction B (D982); **revised the same day after an independent
security review of PR 240** ([What the review of PR 240 changed](#what-the-review-of-pr-240-changed)) and the
re-review; **approved by the Tech Lead on the evening of 2026-12-08** (decision 0), with decision 16 built as a
switch and decision 2 reversed ([their answers](#the-tech-leads-answers-of-2026-12-08-evening-and-what-they-change)). It adds
to everything above, which A and B share (the fingerprint, the write, the lookup, the early check, the one rule for
showing, the mismatch path), and changes five things in it: what the partner's page may receive, what the sign-in
window shows, which records may be sent (decision 11), which member sign-ins may send (decision 16), and what a
mismatch does when nothing was sent (decision 15). Code was read on `next` @ `bd5c7796` for this section.

Until it was written, this section was "Option B, not designed": a sketch of what B would be, gain and cost. The gain
is now measured: about 7 seconds sooner for the partner's read-only screens (about 2.75 s after the token, against
9.88 s). The cost is unchanged: once an address is in the partner's page, Journear can't enforce what the page does
with it. "Read only, not for deposits" is a rule in the partner's agreement and docs, not a property of the system.

### What changes in a decided rule

D967 item 5 says early addresses are display only and "not returned to the partner's app". **B reverses that, and
only that, for a partner page that has opted in** (decision 12), through one new event that no existing code reads.
Every other part of item 5 stays: nothing before the linked-wallet notice; the key confirms or the sign-in ends; a
request before the key is ready waits; "Creating your wallet" for a first-ever sign-in; no address or derivation
change. D967 item 4 (no address on the database's word alone) stays: what is sent has passed the check.

### The opt-in, in two layers (decision 12)

1. **The app, by Journear's staff.** A per-app setting, `earlyAddresses`, off by default, switched on by staff with an
   admin command after the partner has accepted the terms note ([Partner docs and terms](#partner-docs-and-terms)).
   Modelled on the mainnet demo switch: the API returns it in the app's configuration (`GET /v1/app`, `AppConfig`, as
   `mainnetDemo` is today [code: `packages/core/src/api-types.ts:32`]), a missing value reads as off, and the console
   shows it but can't change it. Test apps (`pk_test_`) may be switched on by staff for testing. **The vault reads
   the setting again before each send, at most 10 seconds old** (as it re-reads `mainnetDemo` and `rawSign`,
   `api-types.ts:22-32`), so switching an app off takes effect in open pages within about 10 seconds; a failed read
   counts as off.
2. **The page, by the partner's code.** A setting when the SDK is created:
   `createHana({ …, unconfirmedAddresses: 'read-only' })` (the value is a word, not `true`, so the setting itself says
   what it is for). With it, the SDK sends a new port request, `hana_unconfirmedAddresses` with `{ mode: 'read-only' }`,
   once the vault is `ready` (and again after a reconnect). The vault answers `{ enabled: boolean }`: true only when
   the app's setting is on and the SDK is 0.6.0 or later. A vault that predates B answers the unknown method with
   4200 (`unsupportedMethodId`, `protocol.ts:544-549`), and the SDK then never emits the event: an older vault and a
   newer SDK work together. It is a request of its own, not a new `hana_login` option, because an older vault refuses
   a `hana_login` with an option it doesn't know (`protocol.ts:432-444`, `exactKeys`) and the whole sign-in would fail.

Both layers are needed for anything to be sent. Neither is a security boundary against the partner's own page (it
gets the addresses at the end of the sign-in anyway); they make sure only a partner that agreed to the rules, and
code that expects "not yet confirmed" addresses, ever receives them.

### The event

New port events, validated in `packages/core/src/protocol.ts` like every other (`EVENTS`, `parsePortEvent`), sent only
to an SDK of `UNCONFIRMED_SDK_MIN` (0.6.0) or later that has opted in on this port:

```
unconfirmedAddresses     { attempt, addresses: { stellar?, evm?, near? } }     each value: the full address string
unconfirmedAddressesEnd  { attempt, outcome: 'confirmed' | 'discard' }
```

- `attempt`: 16 random bytes in hex, new for each sign-in, so a page can't mix up two sign-ins' messages.
- `addresses` (on the port): only the chains whose fingerprint passed the check (one, two or three); each in its
  canonical form (Stellar `G…`, EVM EIP-55, NEAR the 64-hex implicit account). Never an empty object: with no chain
  passing, nothing is sent.

**What a partner's app is given: "not yet verified", said in the data and in the types** (the Tech Lead's
requirement of 2026-12-08, evening). The SDK turns each port address into an object, and that object is what the app
sees:

```ts
interface UnconfirmedAddress {
  readonly chain: 'stellar' | 'evm' | 'near';
  readonly status: 'unconfirmed';
  readonly display: string;          // shortAddress(chain, address): '0x3623…fE72', the same as the sign-in window
  readonly readOnlyAddress: string;  // the full address, for reading balances only
  toString(): string;                // returns `display`, never the full address
  toJSON(): { chain: string; status: 'unconfirmed'; display: string };  // no full address in JSON
}
type UnconfirmedAddresses = { stellar?: UnconfirmedAddress; evm?: UnconfirmedAddress; near?: UnconfirmedAddress };
```

- **Not a string, on purpose.** Today's confirmed addresses are plain strings (`hana.addresses`, `accountsChanged`,
  `login()`'s result) and stay so; changing them would break every partner. A branded string (`string & {…}`) would
  still pass wherever a string is expected, so it would not stop a mistake. An object does: passing an
  `UnconfirmedAddress` where an address string is expected (a send form, `eth_sendTransaction`'s `from`, a deposit
  screen) is a type error, and the full address is reached only by writing `.readOnlyAddress`, a name that says what
  it is for. `toString()` and `toJSON()` give only the shortened form, so putting one into a template, a log line or
  a request to the partner's server by accident carries no full address. The objects are frozen.
- `status` is always `'unconfirmed'`; the end event says what became of them (`confirmed` or `discard`). After
  `confirmed` the page uses the plain addresses of `login()` and `accountsChanged`; the SDK keeps no confirmed copy
  of these objects.
- **The partner's app still receives the full address** (`readOnlyAddress`): it needs it to read balances. What it
  shows and offers is a rule in the partner's terms and docs ([What "not yet confirmed"
  obliges](#what-not-yet-confirmed-obliges-a-partner-to-do)), not something the SDK or Journear can enforce.
- The SDK emits them to the page as `hana.on('unconfirmedAddresses', ({ attempt, addresses }) => …)` and
  `hana.on('unconfirmedAddressesEnd', ({ attempt, outcome }) => …)`, and keeps the latest in
  `hana.unconfirmedAddresses` (null outside the window between the two). **The React bindings**: `useHana()` gains
  `unconfirmedAddresses` (the same objects), beside and never inside `addresses`. `packages/react` has no ready-made
  components today (hooks and a provider only); if one that shows an address is added, it shows `display` with the
  "still loading" mark and no copy until `confirmed`, and the full address only after.

**When `unconfirmedAddresses` fires.** At the moment [the one rule](#one-rule-for-showing-anything) lets the early
check's result through, and only if all of these hold:

1. the real sign-in has reached its `chain` step, with no link attached, on the same path as the check's result;
2. the check is "found" with at least one chain (a first-ever sign-in sends nothing; the page gets `wallet_new` if it
   takes the stages of decision 13);
3. every chain sent comes from a record in the state `confirmed` (decision 11, [below](#only-records-a-key-has-confirmed-decision-11));
4. the port opted in, the app's setting is on, the SDK is 0.6.0 or later (the sign-in window's shortened lines don't
   need this one: [What the window shows](#what-each-surface-shows-and-when));
5. no mismatch has happened on this page, and this browser has no mark against this wallet and chain
   ([A mismatch](#a-mismatch) steps 2 and 3);
6. **only while the environment's member pin switch is on** (decision 16, as the Tech Lead decided on 2026-12-08: a
   staff setting per environment, **off by default** on sandbox and production; served in the lookup's answer as
   `memberPinRule`): **for a sign-in that opens another identity's wallet (a member's), this device's pin already
   names that wallet's root** (review finding 3). With the switch off, a member's sign-in gets early addresses as any
   other sign-in does, and the rest of this item does not apply. The pin is written only after a derivation on that root passed its pairing
   check against the pinned network key (`login.ts` `writePin`, called after `decryptCkd`), so it proves this browser
   opened that wallet before **on this same partner site**: the pin lives in the vault frame's storage, which the
   browser keeps separately for each top-level site, and which a private window, or a browser that clears
   third-party frame storage after a while (Safari), doesn't keep. Without such a pin a member's sign-in gets the
   window's words only and no addresses; it gets them from its next sign-in in the same browser, on the same site,
   outside a private window (corrected after the re-review: the first version said "on this device");
7. the environment is switched on (decision 17; off by default), and the app's setting, read again within 10 seconds,
   is still on
   ([Off switches](#off-switches)).

So **the linked-wallet notice always comes first**: a sign-in that opens another identity's wallet reaches `chain`
only after `memberNotice` has been answered "That was me", or passed without asking in its two existing cases
(`login.ts` `memberNotice`; D961, D962). "I didn't do this" ends the sign-in before `chain`, and nothing is sent. A
sign-in that makes a link, or a Google sign-in that google-match turns into an email wallet, has a link attached:
nothing is sent. A path that changes in the pinned-root check (`checkPin`) is decided before `chain`.

**Why condition 6** (review finding 3, checked in the code; with the switch off, this is the risk being accepted, see
[B2](#threat-model-additions-for-b)). Both of the vault's NEAR providers answering together
can say that the signed-in identity is an active member of another root R, for example a genuine wallet the attacker
owns in the same scope. Then the vault's path is R's; the API's lookup reads the path through its first provider, the
same as the vault's (`envs/sandbox-dev.json`, `rpc`), and finds R's genuine, `confirmed` fingerprints; the check
passes for R's real addresses. The linked-wallet notice doesn't stop it: it is skipped where there is no follow-up
channel (`memberNotice` returns at once without one), and its "silent" case rests on a `get_account` read from the
same providers. The contract uses its own path, so the MPC's answer fails the pairing check for R's path and
`movedPath` refuses or moves back to the identity's own path; but by then the page has had R's addresses. Requiring a
pin that names R closes this: two lying providers can't make this device's pin name R (only a derivation on R that
passed its pairing check writes it), and a pin naming the identity itself or any other root doesn't meet condition 6.
`checkPin` is no help here on its own: a move from the identity's own path to a member's is not confirmed again
(`login.ts` `checkPin` returns when the pin names the identity itself), and its re-reads would ask the same two
providers. Under A the same lie put only words on screen.

**`unconfirmedAddressesEnd` follows every `unconfirmedAddresses`, exactly once, before `login()` settles:**

- `confirmed`: the key's addresses equal every address sent. Sent just before `loginProgress: done`; then
  `accountsChanged` and `login()`'s result carry the addresses, as today. The page must switch to those.
- `discard`: anything else. The key disagreed (a mismatch: decision 15); the path moved during the sign-in; the user
  cancelled; the sign-in failed or timed out for any reason. No reason is given in the event: a page treats every
  `discard` the same way, and `login()`'s error says what happened.
- **After addresses were sent, every exit other than `confirmed` or the user cancelling raises a staff alert**
  (`early_addresses_discarded`: the app, the chain or chains, `sentToPage: true`, and the reason: `mismatch`,
  `path_moved`, `pairing_failed`, `identity_unchecked`, a timeout or another error code; no address and no `sub`).
  A moved path is no longer silent once a page has had addresses: it is exactly what two lying providers would cause
  (condition 6). Rated like the mismatch alert: once per wallet and reason, and on the rate across an environment.
- **The SDK emits `discard` itself** when the port closes, when the client is destroyed, when `login()` settles
  without an `End` having arrived, and when a new sign-in attempt starts while one is open, so a page never keeps
  unconfirmed addresses past the end of the sign-in, whatever the vault did.

**A page that is already signed in** (wallet A) and signs in again (as another person, or the same): `hana.addresses`,
`accountsChanged` and every ordinary surface stay A until the new sign-in reaches `done`; the new wallet's unconfirmed
addresses (B) are only in the event and `hana.unconfirmedAddresses`. At `confirmed` the ordinary surfaces move to the
new wallet as today. At `discard` they stay whatever today's code leaves them after a failed second sign-in (to
confirm in the code, piece 4, and pinned by a test).

**Sign-ins the vault starts itself** (the launcher's "Continue signing in" after `session_consumed`,
`vault.ts` `offerContinue`) and a second `login()` that aborts the first follow the same rules: the event only to an
opted-in port, its `End` in every exit.

**Clearing a pin** (added after the re-review; done whether decision 16's switch is on or off, so that switching it
on later finds no stale pin). Signing out keeps pins today (`vault.ts` `dropRecordAt`: "what a
logout … leaves is only the root pins"), and a pin naming a root the identity has since left stays until the next
successful sign-in rewrites it. Under B the vault **deletes this identity's pin** when the user answers "I didn't do
this" in the linked-wallet notice, and when a link removal starts from the vault's own notice (`MemberRemove`). A
removal made elsewhere (in Home, or from the other sign-in method) can't reach this site's frame storage; that pin
stays until the next sign-in on this site, which reads the chain, finds no member link and rewrites it. The
remaining risk is in the residual-risk text below.

**What never carries them.** The vault sends unconfirmed addresses through `unconfirmedAddresses` only. They never
flow through `login()`'s result, `accountsChanged`, `hana.addresses`, `eth_accounts`, `eth_requestAccounts`,
`hana.ethereum`'s events, the Stellar signer's or the Stellar Wallets Kit module's `getAddress()`,
`hana.near.accountId`, `@hana-id/sodax`, the identity token, the `launcher` label, `statusChanged` (which stays
`logging_in`), or any other port message. The wallet-kit adapters are not changed: they still resolve addresses when
`login()` does. The SDK never copies an unconfirmed address into its own address state. Tests prove each
([Tests for B](#tests-for-b)).

**Requests during the window.** Unchanged from A: a signing or sending request that reaches the vault between
`chain` and the end of the sign-in waits, and goes on to its approval when the sign-in completes, or fails with the
sign-in's error. With no address in `eth_accounts`, a page has nothing to sign from in practice. What each signing
method does today during a pending sign-in is still to confirm in the code ([To confirm](#to-confirm) 8).

### Only records a key has confirmed (decision 11)

The fingerprint proves that someone holding a session on the wallet's path recorded those addresses, not that they
are the wallet's (finding 4). Under A, a wrong first record only cost a few seconds of wrong text in Journear's own
window. **Under B it would put a full wrong address in a partner's page**, and the cheapest way to make one needs no
collusion of providers and database: one session on the path, used to write a chain's first record before the
wallet's own vault does (threat row 6), for example with a session whose single use went to an MPC call that failed.

So under B a record is sent to partner pages only after a **later, different** sign-in has derived the key and found
the same address. The row gains one state, `confirmed` ([Record states](#record-states)), set by
`POST /v1/wallets/fingerprints/confirm`: the session public key, the chains and the addresses the vault derived, and a
session-key signature over a text of its own naming them. **Revised after the security review of PR 240 (finding 1):**
the first version accepted any live session on the path, so the very session that wrote a poisoned record could
confirm it (the record route checks only a live session on exactly that path, `directory/record.ts` `checkChainSession`,
and not that it was used). The API now accepts a confirm only when, all checked from the chain and its own records:

1. the session is live, on this path, `key_index` 0, and **has been used** (`used ≥ 1`: it derived a key);
2. the session key is **not the row's `writer_session_pk`**;
3. the session was **opened after the row went `on_chain`**: its opening time as the chain stores it, read with the
   new view `get_session_opened` ([Contract changes](#contract-changes-contractshana-signer)), is later than
   `on_chain_at` plus a few seconds' margin for clocks; a session with no stored time (opened by v1 code) is refused;
4. the same session key **made a lookup that returned this row within the last 10 minutes** before this confirm (the
   API's own record of the lookup and when it was made, step 6 of [the read](#the-read-post-v1walletslookup));
5. each address in the body equals the row's;
6. the call comes from a full sign-in, **never from an unlock**. What enforces it: rule 4's recency check (an unlock
   reuses the session of an earlier sign-in and makes no lookup of its own, so its last lookup is that sign-in's,
   normally more than 10 minutes old), and the vault, which never sends a confirm after an unlock.

*(Corrected on 2026-12-08 after the review of PR 246: this list first said rule 4 was "looked the record up in this
sign-in" and that it alone refused an unlock. It didn't: an unlocked session that had made a lookup during its
original sign-in would have passed. The 10-minute recency check is being built in the API piece. Within 10 minutes of
its own sign-in an unlock can still pass rule 4; the vault's rule covers that case, and the session is the same one
whose sign-in already derived the key and could have confirmed then (D988).)*

Only `on_chain` rows of the chains named move to `confirmed`; `confirmed_by_pk` and `confirmed_at` are kept. The
lookup returns each chain's state; the vault sends a chain to a partner page only if it is `confirmed`. Sign-in
windows and Passport Home are not affected.

What it buys and costs:

- A first-write poisoning now needs either the API (to mark a wrong row `confirmed`) or a second, later session of
  that wallet that derived a key and still chose to confirm a wrong address; not one stolen session. Who can open
  such a second session: the wallet's own vault code (threat row 3: the served code, which is total anyway), and **a
  partner that runs its own Google client**, which can obtain tokens for its users with a nonce of its choosing and
  so open sessions and confirm a wrong record in its own scope (said plainly after the re-review). Such a partner
  can already take its users' keys (`security.md`, "Partner (app owner)"), which is far worse. The early
  check's own rules are unchanged: a `confirmed` mark is the API's word and adds nothing to the proof; it only
  narrows what may be sent.
- A wallet gets B from its third full sign-in after the upgrade, not its second (the first writes, the second
  confirms; **confirmed by the Tech Lead later on 2026-12-08, D988**, for the window's lines and a partner's page
  alike; using the second sign-in's record unconfirmed was advised against and not chosen). Within the stay-unlocked window a return needs no sign-in at all, so the full sign-ins that count are the
  first of the day, another site, another device.
- The confirming sign-in itself shows the words in the window and sends `wallet_found`, as A would, and no addresses.

*(Step 0, 2026-12-09, for the reviewer.)* The vault now sends the confirm from the lookup's answer and the key
alone ([When the key arrives](#when-the-key-arrives)), so a confirm means "a later, different sign-in's key agreed
with the row", no longer also "that vault saw both providers agree with the row". That adds no trust in the database:
the row reached `on_chain` only from the API's own view of the chain at final finality, recomputed from its own row
(the write path), and the six rules above are unchanged (all from the chain and the API's records; the vault's word
never decided a state, and the body names only the key's own addresses); and every display, in the window or on a
page, still recomputes the record against both providers before anything is let through, so a `confirmed` row the
chain contradicts is never shown (and is reported as unverified). The full argument is in `security.md`, "Instant
sign-in: the vault's early check".

### What "not yet confirmed" obliges a partner to do

Written into the partner docs and the terms clause (decision 14). This applies **in the partner's own app**, where its
users are (confirmed by the Tech Lead on 2026-12-08); Journear's partner console and admin console are not changed by
B. In plain words:

- **Use them only to read and to show**: balances, holdings, history, a greeting, a loading screen that looks like the
  account. **Show the address shortened** (the ready-made `display`), marked as not yet verified ("checking",
  "loading"), never as final.
- **Offer no copy** of it, and never use it as a deposit or receive address, until `confirmed`.
- **Do not**: offer to copy them; show them as a deposit or receive address, or in a QR code; pre-fill them as a
  destination; send them to your servers as the user's address of record; store them beyond the sign-in; start any
  signing or payment flow from them; treat the user as signed in.
- **At `confirmed`**: switch to the addresses `login()` returns (and `accountsChanged`), and use only those from then
  on.
- **At `discard`**: remove everything shown from them at once, and throw them away.
- **If the user leaves or the sign-in fails**: the same as `discard` (the SDK emits it).

The SDK's documentation comment on the event says the same in five lines, so a developer sees it where they write the
code. **The app does receive the full address** (`readOnlyAddress`, needed to read balances): these are rules in the
terms, not something the system can enforce; the types and the shortened `toString()` make the right use the easy one.

### What the sign-in window shows meanwhile (decision 2)

**Shortened addresses, marked as still loading, with no copy** (the Tech Lead's choice of 2026-12-08, evening,
reversing the recommendation of words only). From the moment the one rule lets the check's result through, the sign-in
window, which is still open in an environment with an email issuer, replaces "Finishing sign-in…" with "Loading your
wallet" and a shortened line per chain whose record a key has confirmed, or "Creating your wallet" for a first-ever
sign-in. The exact form, what the window is sent, accessibility and where the lines come from are in [What the window
shows, as designed](#what-each-surface-shows-and-when). The window is sent the shortened strings only.

Passport Home is unchanged (D967 item 6; confirmed by the Tech Lead on 2026-12-08): the two follow different rules on
purpose. Where the window has already closed, the vault's element in the partner's page shows fixed words only. The
words are approved by the Tech Lead from screenshots (D961). *(2026-12-09, D990: the window now usually closes at the chain step, and
the vault's element, Journear's card, draws the same shortened lines inside its own frame; the label the page receives
is still fixed words. [The D990 section](#2026-12-09-the-window-leaves-at-the-chain-step-and-journears-card-d990-steps-1a-and-1b).)*

**A mismatch after the window showed shortened addresses**, with nothing sent to a page, counts as "nothing was sent"
under decision 15 (confirmed by the Tech Lead on 2026-12-08): the sign-in finishes with the key's addresses, which
replace the shortened lines; the record is withdrawn (or held as `disputed`, decision 19) in the background; staff
are alerted with `sentToPage: false, shownInWindow: true`.

### The early check reuses reads already in flight (D979, D980)

The early check starts at the same moment as D980's early path reads: right after the ID token's signature has been
checked in the vault (`verify.first`), beside google-match (`login.ts:1094-1118`, `startEarlyPath` `:1253`). Where they
ask the same question, the check uses the same answer instead of asking again:

| Read | D980 already makes it | The early check |
|---|---|---|
| `get_identity` of the signed-in identity, on the vault's first provider | always, for a Google sign-in of an app with email login | reuses it |
| `get_identity` of the identity on each provider, and of its root on each provider | only where the device's pin names another root (a member last time) | reuses them |
| `get_identity` of the identity on the second provider | not for an own wallet | makes it |
| `get_wallet_fingerprints` of the path, on each provider | never | makes them (two reads, side by side) |
| `POST /v1/wallets/lookup` | never | makes it, beside the reads |

Rules for the reuse:

- **Sharing a read, never a judgement.** The two share a promise for the same call (same provider, same method, same
  arguments). Each judges the answers by its own rules: D980's keep-or-drop conditions (google-match answered, the
  identity unchanged, no link, no screen, within 5 s) are unchanged and never look at the early check; the early
  check's rules (both providers equal, its own time limit) never look at D980's.
- **A read either one drops is dropped for that one only.** If D980 drops its early set and reads again after
  google-match, the early check keeps the answers it has; if the early check fails, D980 is not told.
- **Every shared promise is settled** (no unhandled rejection when both drop it), as D979 and D980 require.
- Where D980 makes no early read (a sign-in with no email login, an email sign-in, a passkey proof later), the early
  check makes all its reads itself, from the same moment.
- The input stays the locally checked token's identity (`provider`, `sub`) and, for a member, the root the first view
  names. Nothing from google-match's answer reaches the check (D980 condition 4).

In time: the two new provider reads and the lookup run side by side with google-match, so on fast providers the check
is usually done before our checks are (the 0.35 s in [the estimate](#the-measurements-behind-the-choice-2026-12-08) is
the worst case).

### A mismatch under B

Revised after the security review of PR 240 (finding 4): what happens depends on whether a page had the addresses
(decision 15, which replaces decision 4).

- **Addresses were sent to the page:** [A mismatch](#a-mismatch) as written: the vault sends
  `unconfirmedAddressesEnd { outcome: 'discard' }` **before** `login()` rejects with `wallet_check_failed`; that
  chain's record is withdrawn; staff are alerted with `sentToPage: true`, so they can tell that partner.
- **Nothing was sent** (the page didn't opt in, the record wasn't `confirmed`, a member without a pin while decision
  16's switch is on, or only Journear's own window showed shortened addresses: confirmed by the Tech Lead on
  2026-12-08): **the sign-in finishes** with the derived addresses, which passed the pairing check and are
  right; the record is withdrawn (with the derived address, as above), **in the background**, so the sign-in doesn't
  wait for the report (after the re-review); staff are alerted with `sentToPage: false` and `shownInWindow` (whether
  the window had shortened lines). Any shortened lines in the window are replaced by the key's own.
  The user loses nothing for a wrong record they didn't make, and nobody can end other people's sign-ins on purpose by
  poisoning a record (threat row 6).

### Off switches

Added after the security review of PR 240 (finding 6). Three levers, from narrow to wide, none needing a deploy:

1. **One app**: staff switch the app's `earlyAddresses` off. Open pages stop receiving addresses within about 10
   seconds (the vault's re-read, condition 7).
2. **The whole environment** (decision 17): one on-or-off setting the API reads on every lookup, **off by default**.
   While it is off, every lookup answers `{known: false}` at once, so no vault in that environment shows or sends
   anything early, for any app. A staff command switches it on and off, with an audit line. Sign-ins carry on as
   today either way. The API may switch it off by itself (decision 19, as refined by D986); **the API never switches
   it on**: only staff do. *(Made plain on 2026-12-08, D988: this item first described a switch that stops B when
   set, so that B would run in an environment from its first deploy. The switch is an on switch, off by default: B
   does nothing in an environment until staff switch it on, as the API piece builds it and as the Tech Lead was told
   when confirming D988's first call. Its purpose is unchanged: one setting that stops B for the whole environment.
   It is not decision 16's member pin switch, which is a separate per-environment setting, also off by default.)*
3. **Records**: a playbook step (`playbooks.md`, "Instant sign-in: stop sending addresses") that turns every
   `confirmed` row back to `on_chain` in one statement, so no record is sent to a page again until a later sign-in
   confirms it afresh (for example after a bug in the confirm route). The window then shows words with no shortened
   lines, since those come only from `confirmed` rows.

*(2026-12-09, D990.)* None of these undoes the window's early close: each removes the shortened lines (window and
card) and leaves the words. A switch for the early close itself would need a migration; until one exists, undoing it
is a deploy of the previous vault.

**And one protection switch** (decision 16, as the Tech Lead decided on 2026-12-08): the **member pin rule**, one
setting per environment that staff set and clear with a command and an audit line, **off by default on sandbox and
production**, served in the lookup's answer. Staff switch it on for an environment if its NEAR providers look
doubtful (one operator behind both, a provider answering wrongly, an alert with `path_moved` or `pairing_failed` after
sending). It is the opposite of the others: on is the stricter state.

### Privacy under B

Added after the security review of PR 240 (finding 8).

- **The second provider learns more.** Today the second NEAR provider is asked about a sign-in only for a member. With
  the early check it gets a `get_identity` read (the scope and the Google `sub`) and a `get_wallet_fingerprints` read
  (the path, which contains them) at every sign-in, from the user's own IP address. On testnet that is accepted with
  decision 8. **For production it is a decision of its own** (decision 18): whether the second provider's privacy
  terms are acceptable for that, or the early check runs only for users whose sign-in already reads both providers.
- **A leaked salt secret** (decision 5 (c); corrected after the re-review). With salts worked out from one secret,
  whoever holds that secret needs **nothing else from Journear**: every wallet path is public (it is in every sign-in
  transaction), so the secret gives every salt; every entry is on the public chain; and testing a candidate address
  against an entry takes one hash. Candidate addresses are public on their own chains, so a targeted check is instant
  and a sweep of active addresses is feasible. That matches Google accounts to wallet addresses for every user, **with
  a proof anyone can check against the public chain**, and it can't be rotated short of raising the generation. It is kept like the
  directory's own key (`.secrets/`, never logged, the same access), and its leak is a playbook of its own.
- **Salts for partners with their own Google client** (decision 6). Such a partner can already derive its users'
  keys (`security.md`, the "Partner (app owner)" row: "Own-client mode: obtain tokens with any nonce for its client
  and derive its own users' keys in its scope"), which is far more than a salt. The identity token's `wallets` claim
  is a second, weaker reason: it covers Stellar and EVM only, not NEAR (`apps/api/src/identity/token.ts:360-366`).

### Threat model additions for B

To the [threat model](#threat-model) below. "Sent" means sent to an opted-in partner page through
`unconfirmedAddresses`.

| # | Threat | Outcome under B |
|---|---|---|
| B1 | **A partner ignores the rules** and shows an unconfirmed address as a deposit address, or copies it | For a correct address, nothing is lost (it is the wallet's). For a wrong one (B2), a user could send funds to it in the seconds before `discard`. Journear can't prevent this technically: mitigated by the opt-in by staff, the terms clause, the docs, and the event's name and shape. The residual of B |
| B2 | **A wrong address is sent** (corrected after the review of PR 240) | Three ways. (a) The check passes for a wrong address on the user's own wallet: both RPC providers wrong together (or one operator behind both, decision 8) **together with** the database or API. (b) A first record poisoned by someone with a session on the path (row 6), **together with** the API marking it `confirmed` (the confirm route refuses the writing session, finding 1). (c) **Both RPC providers alone** point a member's sign-in at another genuine wallet (the attacker's, whose records are true and `confirmed`). **With decision 16's switch off (the default, the Tech Lead's choice of 2026-12-08) this is open**: the protection then rests on the two providers being run separately, so that both lying together is unlikely; that makes decision 18's written confirmation of who runs the second provider more important before production, and on testnet dRPC's operator is not yet confirmed (decision 8). With the switch on, it is closed by condition 6, a pin naming that root; a browser that has such a pin opened that wallet before on the same partner site. Staff switch it on per environment if the providers look doubtful. In each case the page has it until the key disagrees or the pairing check fails (seconds), receives `discard`, and staff are alerted with `sentToPage: true` and the reason |
| B3 | **A hostile partner page** | Learns the user's addresses about 7 seconds sooner than today; it learns them at the end of every successful sign-in today. New: for a sign-in that then fails (a mismatch, a cancel, the user closing the window after `chain`), it has the addresses of the wallet the person was signing into without a completed sign-in. That person chose to sign in on that page, and the linked-wallet notice still comes first, so nothing is learned about a wallet the person said "I didn't do this" to |
| B4 | **Script injected into the partner's page** | As today: it sees everything the page sees, including the confirmed addresses seconds later |
| B5 | **The API is controlled** | As row 2, and it can mark rows `confirmed` or turn an app's setting on. Turning the setting on sends nothing to a page that didn't opt in (layer 2). Marking a row `confirmed` helps only together with a poisoned or colluding record (B2) |
| B6 | **A page holds on to unconfirmed addresses** after `discard` or a failed sign-in | Against the terms; the SDK clears `hana.unconfirmedAddresses` and never let them into its address state, so the page's own code must have copied them |
| B7 | **A look-alike address** | The partner's app is told to show the shortened form, and Journear's sign-in window shows it (decision 2, as the Tech Lead chose). A look-alike matching the first and last characters is cheap to make, so a shortened form can seem to confirm a wrong address; that needs a wrong record (B2), lasts until the key compares within seconds, and was **accepted by the Tech Lead for a wait of about 6 seconds**. Neither surface lets the user copy it, so the user can't send funds to it from there. Passport Home shows no shortened form of an unconfirmed address (D967 item 6) |

**Residual risk of B, plainly** (corrected after the review of PR 240, and after the Tech Lead's answers of
2026-12-08). A partner that broke the rules could show a wrong deposit address for a few seconds if: both providers
and the database or API lied together; or someone with a session on the wallet and control of the API wrote and
confirmed a wrong record; or **both providers lied together about a member link** to another genuine wallet: with
decision 16's switch off (the default), nothing else is needed, so this rests on the two providers being run by
different companies (decision 8 on testnet, decision 18 before production); with the switch on, only for a wallet
this browser had genuinely opened before on the same site, including one the user has since left
through a route that doesn't clear the pin (signing out keeps pins, `vault.ts` `dropRecordAt`; a link removed in
Home or by the other method, not in this site's vault, leaves this site's pin until its next sign-in rewrites it). Where one operator runs both providers, "both providers" is
one party. Every such case ends in `discard` and a staff alert that says a page had the addresses. Everything else in B
is the same trust as A, and the same as today once the key arrives.

### Tests for B

In addition to [Tests](#tests):

- **A real network's order** *(added 2026-12-09, step 0)*: no test of the display or the confirm holds `/v1/login`
  until the check has ended, which forces the one order in which a check-bound confirm works. End to end
  (`apps/e2e/tests/instant-signin-real-network.spec.ts`): the lookup answering only after the sign-in is done, a
  provider read failing once, and the lookup answering after 2.5 s but before the key; unit tests for each rule of
  the confirm and every case where it must not be sent (`early-signin.test.ts`, `early-login.test.ts` "step 0").

- **No ordinary surface carries an unconfirmed address** (web unit, over every port message of a sign-in, with fixture
  addresses chosen so nothing matches by chance): before `loginProgress: done`, no message other than
  `unconfirmedAddresses` contains an address, its short form, or its first 6 or last 4 characters, **for an opted-in
  page too**; `accountsChanged`, `login()`'s result, `eth_accounts`, `eth_requestAccounts`, `hana.ethereum`'s
  `accountsChanged`, the Stellar signer's and the Stellar Wallets Kit module's `getAddress()`, `hana.near.accountId`,
  the `@hana-id/sodax` adapter, `useHana().addresses`, the `launcher` label and the identity token hold nothing until
  `done`; `statusChanged` stays `logging_in`. A test spies on every address getter of the SDK between the two events.
  **Revised after the review of PR 240 (finding 5):** the assertion runs over the **whole** run, success and every
  failure exit, including the `wallet_check_failed` error and its `data`; over sign-ins the vault starts itself (the
  launcher's "Continue signing in") and a second `login()` that aborts the first; over a page already signed in to
  wallet A that signs in again (`hana.addresses` stays A while the unconfirmed addresses are B, until `done`); over
  the per-app `BroadcastChannel` the vault's tabs share, the saved record and the pin store in IndexedDB, and every
  `hana_status` answer (none ever holds an unconfirmed address); and the test **calls every read method** of the SDK
  and of each adapter between the two events, not only the getters.
- **The SDK's own `discard`**: on a closed port, on `destroy()`, when `login()` settles without an `End`, and when a
  new attempt starts while one is open; never twice for one attempt.
- **The member pin switch** (decision 16 as decided): off by default in a fresh environment; with it off, a member's
  sign-in with no pin sends addresses as any other does; staff's command sets and clears it with an audit line; the
  lookup's answer carries it; the pin clearing below happens with the switch off too.
- **The member rule** (condition 6, with the switch on): a member's sign-in with no pin, or a pin naming another root, sends no addresses
  (words only); with a pin naming that root, it does; a pin made on another partner site is not seen (the frame's
  storage is per site); after "I didn't do this" or a link removal in the vault's notice the pin is gone; two faked
  providers that agree on a member link to a root with genuine, `confirmed` records send nothing without that pin,
  and with it the
  later pairing failure ends in `discard` and the `early_addresses_discarded` alert with `path_moved` or
  `pairing_failed`.
- **The alerts after sending**: every exit other than `confirmed` and a user's cancel raises
  `early_addresses_discarded` with its reason; a cancel raises none.
- **The gates**: the app's setting off and the page opted in, nothing; the setting on and the page not opted in,
  nothing; an SDK older than 0.6.0, nothing (the hello's version); an older vault (a 4200 answer) leaves the SDK
  working, with no event; a record that is `on_chain` but not `confirmed`, not sent (the window still gets "found").
- **The order**: a linked sign-in sends nothing before the notice's answer and nothing after "I didn't do this"; a link
  attached, nothing; a Google sign-in matched to an email wallet, nothing; a path that differs from the check's,
  nothing; the event comes after `loginProgress: chain`.
- **The end**: every `unconfirmedAddresses` is followed by exactly one `unconfirmedAddressesEnd` before `login()`
  settles, in each exit: confirmed, mismatch, a moved path, a cancel, a timeout, an API error, a closed sign-in
  window; the SDK emits `discard` on a closed port and on `destroy()`; `confirmed` comes before `done`; a mismatch's
  `discard` comes before the rejection.
- **The reuse**: with D980's early reads under way, the early check makes no second call for the same read (a counting
  fake provider); D980's keep-or-drop result is the same with and without the early check running; every shared
  promise settles when both drop it.
- **The confirm route** (API), one test per rule (finding 1): refused for the row's writing session; for a session
  opened before the row went `on_chain`; for a session with `used = 0`; for a session that made no lookup returning
  that row; for a session whose lookup of that row was more than 10 minutes before the confirm (an unlocked session
  whose only lookup was in its original sign-in); for an address that differs; for a call after an unlock; accepted
  only with all of them. It changes only
  `on_chain` rows, of the chains named, under the session's own path; a path in the body is ignored; one signature
  can't be replayed for another chain.
- **The states** (finding 2): each route reads and moves only the states [Record states](#record-states) gives it; a
  `confirmed` row can be withdrawn; the lookup gives `confirmed` rows to pages and `on_chain` rows only to the window's
  words; a restore test replays withdrawals over `confirmed` rows.
- **The withdrawal's address** (finding 7): a report naming the row's own address changes nothing; Home's report
  compares with the fingerprint row, not with one of several directory rows.
- **The mismatch split** (decision 15): nothing sent → the sign-in finishes with the derived addresses, the record is
  withdrawn, `sentToPage: false`; something sent → `discard`, refused, `sentToPage: true`; **only the window showed
  shortened lines** → finishes, the lines are replaced by the key's own, `sentToPage: false, shownInWindow: true`.
- **The sign-in window** (decision 2 as the Tech Lead chose): over every notice the vault sends the window in a
  sign-in, success and every exit, no full unconfirmed address and no part longer than the shortened form; the
  window's DOM (text, attributes, accessible names, titles), its clipboard after a forced `copy`, its selection after
  select-all, and every message it posts hold only the shortened strings; lines appear only for `confirmed` records,
  under the one rule, and not for a member without a pin while the switch is on; the "still loading" mark and
  `aria-busy` go at `confirmed`; the lines are replaced by the key's own; `shortAddress` gives the forms of the table
  for each chain, keeps EIP-55 case, and matches the SDK's `display` byte for byte.
- **The SDK's typed objects**: each address in `unconfirmedAddresses` has `status: 'unconfirmed'` and a `display`
  equal to `shortAddress`; `String(x)`, a template string and `JSON.stringify(x)` give no full address; the objects
  are frozen; a type test (`tsd` or `expect-type`) fails to compile when an `UnconfirmedAddress` is passed where an
  address string is expected (a send's `from`, `hana.addresses`' type) and compiles with `.readOnlyAddress`.
- **Off switches** (finding 6): an app switched off stops sending within the re-read time; a failed re-read counts as
  off; the environment's switch is off in a fresh environment, and while it is off every lookup is `{known: false}`;
  staff's command switches it on and off with an audit line; the API can switch it off and never on; the playbook
  statement leaves no `confirmed` row.
- **The lookup's budget** (finding 9): lookups past their budget answer `{known: false}` at once and never touch the
  app's vault quota; a sign-in with a slow or refused lookup is as fast as one without. After the re-review: the
  per-identity budget runs out for one account without touching others; each budget's exhaustion raises one alert
  an hour.
- **When a session was opened** (the re-review): the contract's `get_session_opened` returns `created_at_ms` for a
  live session, `null` for none, revoked, expired and a v1-codec session; `get_session`'s answer is byte for byte
  unchanged; the confirm route refuses a session with `null`, and one opened before `on_chain_at` plus the margin.
- **Withdrawals held** (decision 19): past the threshold a withdrawal makes the row `disputed` with its
  `prior_state`, switches the environment off and raises the critical alert once; a `disputed` row is served to
  nobody and blocks a new write; a report on it changes nothing; the playbook's two resolutions give `withdrawn` or
  the prior state; below the threshold nothing is held. On the path where nothing was sent the sign-in finishes
  without waiting for the withdrawal.
- **Pins** (the re-review): "I didn't do this" and a removal started from the vault's notice delete the identity's
  pin; signing out still keeps it; a pin from another partner site is not visible.
- **Playwright**, in three browsers: an opted-in page shows the unconfirmed addresses, then the confirmed ones; a
  seeded wrong (and `confirmed`) record ends in `discard`, a refused sign-in, and a normal sign-in after; a page that
  did not opt in sees no event; the sample Sodax demo on 0.5.x and on 0.6.0 works unchanged.

### Partner docs and terms

- `integration.md`: a section "Unconfirmed addresses (opt-in)": how to ask, the event, what a partner may and must not
  do (the list above), a code example that greys the account out until `confirmed`, and that most sign-ins within a
  day are a one-second unlock anyway. `partner-start-here.md`: one sentence that the option exists and must be asked
  for. The SDK 0.6.0 release notes. The SDK's comment on the event. Both say, in these words: **until an address is
  confirmed, show it shortened (use `display`), offer no copy, and never use it as a deposit address**; the app
  receives the full address for reading balances, and that rule is in the terms, not enforced by the SDK.
- **The consoles are not changed** (the Tech Lead, 2026-12-08: leave as is). The partner console and the admin
  console are Journear's tools for partners and staff; the display rule below is for **the partner's own app**,
  where its users see the addresses. A partner learns from staff whether its app is switched on.
- **A terms clause, for the Tech Lead to approve** (decision 14), in substance: "Addresses delivered through the
  unconfirmed-addresses event are provisional. You may use them only to display the user's balances and account
  information while sign-in completes. Until they are confirmed you must show them only in shortened form, marked as
  not yet verified. You must not present them as a deposit or receive address, let the user copy them, use them for any payment or signing, store them, or treat the user as signed in, and you must discard them
  when told to or when sign-in does not complete." Legal wording is not this file's job.
- Staff keep a list of the apps switched on (the admin command's audit line), for the mismatch alert's
  `sentToPage`.

### What B changes where

In addition to [What changes where](#what-changes-where):

| Where | What |
|---|---|
| `packages/core` | `shortAddress(chain, address)`, shared by the window and the SDK; the window's two notices (shortened strings only); the two events and their validators; `hana_unconfirmedAddresses` and its answer; `UNCONFIRMED_SDK_MIN`; `earlyAddresses` in `AppConfig`; the confirm message's bytes |
| API | The `earlyAddresses` app setting (a migration, the admin command, `GET /v1/app`); the environment's switch (off by default) and its commands; the `confirmed` state, `writer_session_pk` and `POST /v1/wallets/fingerprints/confirm` with its six rules; the lookup's own budget (per app and per identity, with its alert), its record of what each session looked up; the `disputed` state, `prior_state` and the withdrawal threshold (decision 19); the member pin switch per environment (decision 16), its command and `memberPinRule` in the lookup's answer; and each chain's state in its answer; the withdrawal's derived address; `sentToPage` in the mismatch alert and the `early_addresses_discarded` alert |
| Contract | `get_session_opened` beside the fingerprint map, method and view (the re-review) |
| Vault | The opt-in per port; the gates, with the 10-second re-read and the member pin rule; deleting the pin after "I didn't do this" or a removal from the notice; the no-send withdrawal in the background; the event and its end in every exit, with the alert after sending; the shared reads with D980; the confirm call after a matching sign-in; the mismatch split |
| Sign-in window | The shortened lines, marked "still loading", no copy, the screen-reader names, replaced at `confirmed`; sent only the shortened strings |
| Playbooks | "Instant sign-in: stop sending addresses" (the three off switches); the restore step over `confirmed` rows; the salt secret's leak |
| SDK 0.6.0 and bindings | `unconfirmedAddresses` in `HanaConfig`; the two events; the `UnconfirmedAddress` objects (`status`, `display`, `readOnlyAddress`, the shortened `toString()` and `toJSON()`), frozen; `hana.unconfirmedAddresses`; the synthetic `discard`; `useHana().unconfirmedAddresses`; release notes. No adapter change |
| Consoles | **None.** The partner console and the admin console are not changed by B (the Tech Lead, 2026-12-08). Staff tell a partner whether its app is switched on. The display rule is for the partner's own app, where its users are |

## Decision 8, checked: who runs the two providers

Checked on 2026-12-08 from public sources and with read-only calls (the method `status`, which says nothing about us).
What is **confirmed** and what is **not**:

- **FastNEAR runs `test.rpc.fastnear.com`.** Confirmed only by its domain. NEAR's own list of RPC providers names
  FASTNEAR (fastnear.com) with the testnet endpoint `rpc.testnet.fastnear.com`, and FastNEAR's own RPC docs list
  `rpc.testnet.fastnear.com` and `archival-rpc.testnet.fastnear.com` [documented: docs.near.org "RPC Providers";
  docs.fastnear.com "RPC"]. **Neither lists `test.rpc.fastnear.com`**, the name sandbox-dev uses. It answered from the
  same four nodes as `rpc.testnet.fastnear.com` in 12 reads each (the nodes' own public keys, as each node reports
  them in `status`) [measured]. So it is FastNEAR's, but it is an older, undocumented name: switching sandbox-dev to
  the documented one is a small follow-up to consider, not part of B.
- **FastNEAR also maintains NEAR's own `rpc.testnet.near.org`.** NEAR's notice deprecating the near.org endpoints
  says "FastNear will continue to maintain these endpoints" [documented: near.org blog, "Deprecation of near.org and
  pagoda.co RPC endpoints"], and `rpc.testnet.near.org` answered from one of the same four FastNEAR nodes [measured].
  This confirms the repo's note (D903). It matters only as the API's last fallback now (D977).
- **dRPC's NEAR testnet answers: who runs the nodes is not confirmed.** dRPC says its "data providers are independent
  third-party companies that own and operate the blockchain infrastructure", and that a request goes to a provider
  its gateway picks by rating, at random weighted by that rating [documented: dRPC docs, "How it works"]. Its free
  plan uses "public nodes only" [documented: dRPC docs, "Free vs paid"], a term it doesn't define, and its NEAR
  testnet page names no provider. What was seen [measured, 20 reads]: every answer carried the header
  `x-drpc-provider-id: drpc-core-free` (the name suggests dRPC's own free pool) and came from one of two nodes, neither
  of them one of FastNEAR's four, and reporting another build of the NEAR node software. **That is good evidence that
  dRPC's free NEAR testnet answers do not come from FastNEAR's nodes today. It is not proof of a separate operator**:
  a node's key doesn't name who runs it; a public node could be hosted for anyone; dRPC may route elsewhere tomorrow
  (it says its routing changes every second); and 20 reads are a small sample.
- **Could dRPC's answers be served by FastNEAR behind the scenes?** In principle yes: a gateway that routes to
  "public nodes" could route to FastNEAR's free endpoints. On 2026-12-08 it did not, as far as 20 reads show.

**Recommendation (decision 8; accepted by the Tech Lead on 2026-12-08, D982).** For testnet: accept FastNEAR + dRPC as two separately run providers on this
evidence, write that down in the manifest's operator fields only once dRPC confirms in writing, and ask dRPC in
writing which operators serve NEAR testnet on its free plan and whether any is FastNEAR. A paid dRPC plan lets a
caller name its providers ("custom provider lists"), but a paid plan on the personal accounts needs the Tech Lead's
say first (D417), and testnet holds no real funds. For production: D903's rule stands (two different named
operators), with written confirmation from each, before B is switched on there. If dRPC can't confirm, the fallback
for testnet is a third provider that runs its own nodes and says so, and B on sandbox-dev stays for test apps only.

## Sequencing: wait for the passkey upgrade, or an upgrade of its own

D967 item 2 put the fingerprint in the passkey contract change (state v5), in the same upgrade and migration. That
was decided while the direction was parked. What exists today [code, `next` @ `bd5c7796`; git log of
`contracts/hana-signer`]:

- The passkey spec's piece 1, the toolchain (near-sdk 5.30.2, Rust 1.95), is built and was deployed to sandbox-dev in
  the governed upgrade of 2026-12-08, with D969.
- Pieces 4 and the first part of 5 (the TypeScript core module, the API's proof check, switched off) are built.
- **The contract pieces 2 and 3 are not started**: there is no `webauthn.rs`, the state is still layout version 4
  (`lib.rs:155`), and no branch carries passkey contract code. The passkey spec itself is still a draft, not approved
  (its piece 0).

**Route (i): wait for v5.** B's contract part (about 3 to 4 days) is built inside the passkey spec's piece 3. The
passkey contract work is 16 to 21 working days (pieces 2 and 3) and has not started. If it started now, beside B's
other pieces, and the Tech Lead brought v5 to sandbox-dev as soon as the contract was ready (decision 7), B could run
there from about **mid-February 2027 at the earliest**. If v5 waits for the rest of passkeys, a commit worth freezing
exists between about 2027-02-25 and 2027-03-22 (the passkey spec's estimate), so B would run on sandbox-dev around
**March to April 2027**. What the Tech Lead does: approve the passkey spec (its piece 0); answer decision 7; run the
one v4 → v5 governed upgrade and migration when it comes. Its merit: one upgrade, one migration, one follow-up review
for both.

**Route (ii): an upgrade of its own, sooner (recommended; chosen by the Tech Lead on 2026-12-08, D982).** B's contract part becomes its own small change: the
fingerprint map, one method, one view, two events, and a `migrate` v4 → v5 that adds the empty map and touches
nothing else. The passkey change then becomes v5 → v6, with its own `migrate`. B on sandbox-dev **about 9 to 11 weeks
after the design is approved, around late February to mid-March 2027** (2026-12-08: was 7 to 9 weeks, then 8 to 10
after the security review; 9 to 11 after the re-review) (the [build plan](#build-plan), with the year-end break); the
contract part itself could be ready for its upgrade within about 2 weeks. What the Tech Lead does: amend D967 item 2
(decision 10); run one extra governed upgrade with its `migrate` on sandbox-dev (`deploy-contract sandbox-dev
--upgrade`: the council's proposal, two approvals, the governance delay (60 s on sandbox-dev), the upgrade and the
migration, then the checks in `operations.md`), after the rehearsal in the sandbox that the builder runs first. Its
costs: one more upgrade and migration (each is a chance to get the state wrong, so each gets its sandbox rehearsal
with live sessions); the passkey spec's "v5" becomes "v6" in its text and its `migrate`; and the audit question below.

**The audit, either way.** The first audit covers today's system (D960, D965); passkeys get a follow-up review before
mainnet (D966). Under route (i) the fingerprint is reviewed in that follow-up review, as planned. Under route (ii)
it depends on the dates: if B's contract change is merged before the first audit's code freeze, it is in the first
audit (about 150 to 250 more contract lines, plus the vault's sign-in path); if the freeze comes first, it goes into
the follow-up review with passkeys. Either way it reaches mainnet only after a review, before the address freeze
(D965). What must not happen is half of it in the frozen commit ([Audit scope and timing](#audit-scope-and-timing)).
The vault, API and SDK parts merge as one, after their own internal security review (the Tech Lead's condition: a
security review before merge).

**Address impact: none, on either route, confirmed.** The fingerprint is computed from addresses after the key exists;
it is not an input to any path, key or address. The new map is under a new storage key; the `migrate` touches no
session, account, path or `opened` mark; `create_session_and_derive`, `derive_key` and the CKD request are byte for
byte today's; derivation v1 is untouched (`packages/core/src/derivation.ts`). B's opt-in, events and `confirmed` state
are outside the contract and outside derivation.

## Words only, with no fingerprint

*(2026-12-08: of historical interest only. The Tech Lead chose B, and then shortened addresses in the sign-in window,
decision 2.)*

The author's note, written after the Tech Lead's decision for Passport Home. Not asked for, not decided, and not
designed in detail. It is here because it changes what A, B and C are a choice between.

If the sign-in window shows no address characters before the key has confirmed them (Home's reasoning, applied
here), then all option A has left to show is two sentences: "Loading your wallet" and "Creating your wallet".
**Those need no fingerprint.** Which one applies is the `opened` mark of the identity whose path the sign-in opens:
the signed-in identity's own (the view `ownPath` already reads), or, for a linked sign-in, the account root's (the
root's `get_identity`, which `confirmPath` already reads on both providers). A member's own mark says nothing
about the root's wallet; where the root's mark isn't to hand, the window keeps "Finishing sign-in…". The
independent review found the variant sound (2026-12-04); for an own path the mark comes from one provider, so a
lying provider could make the sentence wrong and nothing else. [code: `links.rs:102-104`, `:394`]

- **What it would not need:** a contract change, a database table, salts, the lookup, the withdrawal, the mismatch
  path (there is no address to disagree with), a second secret, decision 8's condition, or the passkey upgrade.
- **What it would still need:** [the rule for showing](#one-rule-for-showing-anything) (only at `chain`, no link
  attached, the sign-in's own path); the one notice to the sign-in window; the element's fixed words where the
  window has closed; the two SDK stages, if wanted. Reading an own path's `opened` on a second provider as well
  would be a courtesy, not a defence: a provider that lied could only make the sentence wrong. If it is read on
  both and they disagree, the window keeps "Finishing sign-in…".
- **What it would give:** the same friendlier wait as option A, without the wallet's short addresses. About a week
  of work [estimate], in the pages and the vault only, and it could be built without waiting for anything.
- **What it would leave the fingerprint for:** option B (addresses a partner can read early), and a checked address
  in Home before the wallet is opened. If neither is wanted, the fingerprint has no job.

So when this is taken up, the choice is between four things, not three: nothing (C); words only (small, soon, no
new trust); A with short forms (the fingerprint, for ten characters on screen); and B (the fingerprint, for
something a partner can use, at the price of D967 item 5). (Since 2026-12-08 A is closed, so the options put to the
Tech Lead are B or nothing; words only was not part of that decision.)

## The stay-unlocked limits

Decided on 2026-12-04 (D967 item 3) and **built as its own changes, on their own branches, each with its own
independent review. This spec only describes them.** *(2026-12-08: deployed to sandbox-dev with the Passport Home fix,
`develop` @ `11f0c820`; D967's dated line.)*

- **What changes** (branch `feat/longer-stay-unlocked`): an app's default stay-unlocked limits go from 12 hours
  absolute and 2 hours idle to **23 hours 50 minutes for both**, for existing apps too (all are test apps). A user
  who returns to the same site within about a day opens their wallet in about a second with no sign-in.
- **With it, a fixed 2-hour limit on the key in memory** (the build's own addition, told to the Tech Lead). The vault
  zeroes the key in a tab that has been idle for 2 hours; the next action opens it again quietly from the server's
  share. So the longer window does not mean a key sitting in an idle tab's memory for a day.
- **A stored last-use time per signed-in browser** (D610 reopened; the Tech Lead said yes on 2026-12-04). With the
  idle limit as long as the session, the old way of working out "last used" (`idle_until − idle_ttl_ms`, D610)
  gives nothing, so Passport Home would lose "Last opened or approved here" and a session that only auto-approves
  would lose its 2-hour check that a person is there (D539). A column on `vault_shares`, written by the same
  update that an unlock and a touch already run, restores both. Built as a follow-up right after the stay-unlocked
  change merges, with its own review, so both can go out in one deploy with one combined database step.
  **Built 2026-12-04** on branch `feat/share-last-use` (D971, migration 0038; not merged, not deployed), as two
  stored times and not one: `security.md` "Auto-approve needs a person every 2 hours" has what was built and
  D971 the choices made in building it.
  **Decided 2026-12-07** by the Tech Lead (D971, same branch): when the 2 hours have run out the next auto-approved
  request is shown in the approval window, and nobody is signed out; and a sign-in that isn't saved gets the same
  rule from its tab's own memory.
- **Why not 7 days**, as first agreed: the app setting `session_ttl_ms` is at once the on-chain session's length,
  which the contract caps at 24 hours [code: `sessions.rs:43`, `:388`]; the server share's life, which ends with
  the session [code: `apps/api/src/vault/endpoints.ts:306`]; and the limit of auto-approve consents. The database
  caps it at 23 h 50 min [code: `apps/api/migrations/0003_vault.sql:7-9`]. A share that outlived its chain session
  would break everything that requires a live chain session (identity tokens, email-sharing decisions, the wallet
  record, sponsorship) [code: `apps/api/src/identity/token.ts:174` `checkChainSession`], and would weaken the
  owner's lever that ends every session at once, because an unlock doesn't read the chain [documented:
  `architecture.md` "Key persistence across reloads": "No chain RPC"]. That option was looked at and not chosen.
- **2026-12-09: 7 days decided, another way (D995); not built.** The Tech Lead accepted a 7-day stay-unlocked time
  ("yes to 7 days, going into same contract upgrade as passkeys"), done by raising the contract's own ceiling on a
  session's length to 7 days, so the share still never outlives its chain session (the option refused above stays
  refused), with the unlock also checking the owner's "end every session" time. It ships with the passkey contract
  upgrade (layout version 6). Later: a per-partner setting under that ceiling, and a passkey confirmation for exports
  and large approvals. The trade-off below then reads "up to 7 days". No address moves. Nothing of it is built on any
  branch yet; `roadmap.md` has its row.
- **The trade-off:** a device left signed in can open the wallet for up to about a day without the user signing in
  again, where today two idle hours end it. Signing out, "sign out this device" in Home, revoking other devices and
  the app's own setting still end it at once, and every request still goes through its approval. For a shared or
  lost device the window is longer; that is what was chosen, for "sign in about once a day".
- **How it meets this spec:** inside the window, the same site needs no fingerprint. How much of the wait it
  removes in practice is one of the three inputs for choosing B or C (A was closed on 2026-12-08).

## Threat model

"Shows" means in the sign-in window, display only, in short form (under A's first design, and again under B by
the Tech Lead's decision 2 of 2026-12-08) (and in Home's page only if a later decision lets
a checked address show there). No row lets an address, or a part
of one, reach a partner page or a Copy button before the key has confirmed it. *(2026-12-08: that last sentence is
option A's. Under B an opted-in partner page receives the checked addresses early; the rows that adds are in [Threat
model additions for B](#threat-model-additions-for-b).)*

| # | Threat | Outcome |
|---|---|---|
| 1 | **Someone can write to the database** | A changed address or salt no longer hashes to the chain's entry: nothing is shown. A deleted or withdrawn row: nothing is shown. They can't make a wrong address appear. They can take the fast display away (row 8) |
| 2 | **The API Worker is controlled** | The same as row 1 for the read: whatever it sends is checked against the chain. For the write: it can hand the vault any salt, but the vault hashes **its own** derived address and signs the result, so the API can't change what is recorded; it can decline to relay (no record, today's wait). It can't write on chain itself: the contract needs a session key's signature. It learns salts and addresses, as it already holds the directory; with a salt worked out from a secret (decision 5) it holds that secret |
| 3 | **The served vault or sign-in code is controlled** (the page-serving trust root, as today) | Total, as today: it holds keys and draws the screen. New, and outlasting the compromise: for chains that have no entry yet, in wallets that sign in meanwhile, it can record wrong entries. Those chains later hit [a mismatch](#a-mismatch) once and then have today's wait until the generation is raised. Entries already recorded can't be changed |
| 4 | **One RPC provider lies** | The two answers differ: nothing is shown, today's wait. It can deny the fast display to anyone it serves. It can't cause a wrong address to be shown. A lie about `opened` gives a plain wait instead of "Creating your wallet". **All of this assumes the other provider is someone else's** (row 5, decision 8) |
| 5 | **Both RPC providers lie together** (or one operator runs both), **and the database or API is controlled too** | In a sign-in: a wrong short address shows in the sign-in window for the few seconds until the key arrives (under B, and only from a `confirmed` record; not copyable); then the key disagrees: [a mismatch](#a-mismatch). **In Passport Home** nothing is shown before the wallet is opened (the fix being built now); if a later decision let a checked address show there, a wrong one would **stay on screen for as long as the page is open**, not for seconds. In neither can it be copied or followed, and the partner never has it. Left over: a person who compares a short form by eye with an address seen elsewhere, for example in a phishing message; a look-alike matching 6 and 4 characters is cheap to make, which is why short forms were removed from Home. For a linked sign-in, two lying providers can already point the vault at another wallet today (D263's residual); not new and not made worse. On sandbox-dev today the two providers are, by the repo's notes, one operator: there this row needs one party fewer. **Corrected 2026-12-08 after the review of PR 240 (finding 3):** "D263's residual, not new and not made worse" holds for A but not for B: for a member's sign-in, both providers **alone** (with no database or API) can point the vault at another genuine wallet whose records are true and `confirmed`, and under B that wallet's full addresses would reach an opted-in page before the pairing check fails. B closes it by sending addresses for a member's sign-in only when this device's pin already names that root (decision 16; [Option B: the design](#the-event), condition 6), and raises an alert if a page had addresses when the path then moves |
| 6 | **Someone can sign with one live session's key** | If the session has a use left it can already derive the key: total, today. New: for a chain with no entry it can record a wrong one, with the outcome of row 3, and it can do so even when its one use was spent and gave no key (finding 4). For a chain that has its entry: nothing. It can also withdraw (row 16). See [The attacker who can sign with one session's key](#what-authorises-a-write) |
| 7 | **Rollback to an older valid record** | On chain there is no older record: an entry is written once, never changed, never deleted. An RPC provider serving old state shows fewer entries, never different ones: less is shown. A path's addresses never change, so an old true entry is still true. **A database restored from a backup can bring back a row that had been withdrawn** (it was `on_chain` when the backup was taken): that chain's wrong record is served again, the next sign-in hits the mismatch once more and withdraws it again. A restore must replay the withdrawals made since the backup (from the alerts), or be followed by a raised generation; a step for the restore playbook. *(2026-12-08, B: the replay covers rows the backup holds as `confirmed`, and a row confirmed since the backup goes back to `on_chain`: [Record states](#record-states))* |
| 8 | **Deletion** (the database rows, by an attacker, an accident, or the directory's own deletion rules) | Denial only: those wallets sign in as today. With a random stored salt it lasts: the salt is gone, the chain's entry can't be replaced, so those wallets have no fast display until the generation is raised by an upgrade. Backups limit this to the rows written since the last one. With a salt the API can work out again, the row comes back at the next full sign-in (decision 5) |
| 9 | **Privacy on a public chain** | An entry is a hash under a 256-bit salt: it shows nothing about an address. What is public and new: that a wallet path has entries, for which chains, and when the first was written; and the session key that wrote them, which ties the write to a sign-in transaction that is already public. The path's identity key is a hash of the scope and the `sub`, which anyone who knows the `sub` can compute, and the `sub` is public in sign-in transactions today. No address is ever on NEAR. One more party sees more than today: the second RPC provider gets a `get_identity` read (with the `sub`, from the user's IP address) at every sign-in, where today it gets one only for a linked sign-in. **If a salt leaks with its address, it is worse than a leak of the directory:** the directory is a claim, a salt and an address are a proof that anyone can check against the chain, for good, and it can't be rotated short of a new generation. Who gets salts: the user's own vault, Home, the API and D1, and a partner with its own Google client (decision 6) |
| 10 | **A copied sign-in token** (they are public in transactions) | No answer from the lookup: it needs the session key's signature. Nothing learned |
| 11 | **A malicious partner page** | Receives no address and no part of one early: the element's words are fixed. Can't read the sign-in window. Can cover the element or draw a fake one, as it can already draw anything on its own page. It can't make the vault or the window show an address the check didn't pass |
| 12 | **The relayer** | Can decline. Can send a signed write again: nothing changes |
| 13 | **Whoever races the wallet's own first write** | Two honest devices: the database gave both the same salt; both sign the same entry; the second finds it there. A dishonest one needs a session on the path: row 6 |
| 14 | **An old write signature sent again after the session key is registered anew** (a key may be reused once its session has expired) | Refused: the signature covers the signer account and the session's path. Under the same path it finds its own entries there and changes nothing. Under another path or deployment it doesn't verify |
| 15 | **The contract's owner** (the council) | As today: an upgrade is total control, after the governance delay. No new owner method, no new setting |
| 16 | **False withdrawal reports** | Need a signature by a live session's key on the path. That wallet loses the fast display for the chain named, until the generation is raised: nobody can restore it by hand. Denial of a convenience, by someone who holds a session on the wallet. A linked sign-in's holder, or a former one whose session is still live, is such a party |
| 17 | **Someone uses up the app's shared limits to block lookups or reports** | The lookup counts the app's quota only after the session-key signature; the withdrawal has its own limit. Before those, only the per-IP limit applies |

**Residual risks, plainly.**

- The early display is as trustworthy as "two RPC providers, run by different operators, did not both lie in the
  same way, or the database and API were honest". Where one operator runs both providers, it is as trustworthy as
  "that operator, or the database and API". It is shown as a wallet loading, never as an address to use, because of
  that.
- A chain whose entry is wrong, lost or withdrawn has no fast display until the generation is raised by a contract
  upgrade. The wallet can always sign in.
- Whoever briefly controls the pages, or can sign with a session, can spoil the fast display chain by chain: by
  writing first where there is no entry, or by withdrawing where there is. They can take nothing with it.
- A salt is a secret that can't be rotated, and more parties hold salts than hold keys.
- The user still waits about 7 seconds for the partner's own screens.

## What changes where

| Where | What |
|---|---|
| Contract | [Contract changes](#contract-changes-contractshana-signer): `fingerprints.rs`, one map in state v5 (its own upgrade, route ii), one method, one view, two events |
| `packages/core` | The entry and payload builders (`src/wallet-fingerprint/`, through the repo-only subpath `@hana-id/core/wallet-fingerprint`; built on `feat/instant-signin-core`, PR 242), the lookup and withdrawal messages, the shared vectors, the new `loginProgress` stages and their SDK minimum, the follow-up channel's new notice, the `wallet_check_failed` code, the API types; the stale comment at `protocol.ts:1017-1019` |
| API (`apps/api`) | Migration `wallet_fingerprints`; `/v1/wallets/record`'s answer gains the rows; `POST /v1/wallets/fingerprints` (recompute, read the view, relay); `POST /v1/wallets/fingerprints/withdraw` and Home's own report route; `POST /v1/wallets/lookup`; Home's list gains salts; the limits; the alerts `fingerprint_mismatch` (once per wallet and chain, and on a rate) and `fingerprint_conflict`; the gas table. No staff restore command |
| Vault (`packages/web/src/vault`) | The early check (two-provider reads, the lookup, the recompute), the rule for showing, the notice to the sign-in window, the element's two fixed notices, the comparison when the key arrives, the mismatch path, the write after a sign-in, the hold on requests during a sign-in |
| Sign-in window (`packages/web/src/auth`) | The follow-up page shows the new notice: "Loading your wallet" with a shortened, non-copyable line per confirmed chain marked "still loading", replaced by the key's own when it confirms, or "Creating your wallet" (decision 2, as the Tech Lead chose on 2026-12-08, evening), and the mismatch message. It is sent only the shortened strings |
| SDK and bindings | 0.6.0: the two stages, `loginStage` in the React bindings, and B's event ([What B changes where](#what-b-changes-where)), release notes. No adapter change |
| Home (`packages/web/src/auth/home-page.ts`) | On top of the fix being built now: its mismatch report also withdraws the chain's fingerprint row, through Home's own route. A checked address before opening only if the Tech Lead decides so |
| Watchdog | Alerts on `wallet_fingerprint_refused`; a count of entries recorded per hour, for a spike |
| Docs | [Docs to update when built](#docs-to-update-when-built) |

B's own additions are in [What B changes where](#what-b-changes-where). *(2026-12-08: this table was option A's; the
rows above now match B.)*

Not changed: the email issuer, the console, the manifest (both RPC providers are already in it), the sign-in
transaction, derivation.

## Tests

- **Shared vectors** (`wallet-fingerprint-v1.json`): the entry for each chain, the payload, the signed message, and
  the inputs that must differ, generated independently in Rust and TypeScript and pinned by hash. The lookup and
  withdrawal messages' bytes.
- **Contract unit (`tests.rs`)**, each check with its failing case: paused; no session; a revoked, expired or
  pre-floor session; a session that has not been used; a bad signature; a signature made for a CKD request, for a
  create proof and for a revoke, each refused as a fingerprint signature, and a fingerprint signature refused by
  `derive_key` and `revoke_session`; **a signature made under a session key's earlier session on another path,
  refused under its new session**; a wrong generation; an unknown derivation version, and derivation version 0; 0
  and 4 entries; a repeated chain; a chain name outside the list; **entries out of the fixed order** (`[near, evm]`,
  `[evm, stellar]`) refused and every in-order subset accepted; an all-zero entry refused, alone and beside valid
  ones; byte arguments in any form but number arrays refused
  by the JSON decoding; the shared vectors' payloads verified byte for byte. The rules: written once; the same bytes again change nothing; other bytes
  change nothing and emit the event; a used-up `max_uses = 1` session can write and its `used` doesn't move; a
  session with `used = 1` whose MPC call failed can write (finding 4, pinned so it is known); a linked sign-in's
  session and an exit session write under the root's path; a v1 and a later derivation version are two records; a
  replay changes nothing; **storage is charged to a direct caller for exactly the bytes added (the map flushed
  first)** and not to a sponsor; the view for a path with none; `migrate` v4 → v5 leaves the map empty and every
  session usable.
- **Sandbox (`contracts/integration-tests`)**: gas of the write with a test that fails above a budget; bytes per
  record; a full sign-in, write and view against the mock MPC; the v4 → v5 upgrade rehearsed with live sessions (the
  passkey spec's rehearsal), then a write from a session opened before the upgrade.
- **API (vitest)**: the lookup's refusals in order: no token; a valid token with no session signature (the copied
  token); a signature by another key; a token for another app; an expired token; a nonce for other session
  parameters; a `key_index` other than 0; the fourth lookup for one session key; a pending member; `pending`,
  `refused` and `withdrawn` rows not served; every "no" after authentication byte-identical; nothing in the logs;
  **a flood of unauthenticated lookups leaves the app's quota untouched**. The write: an entry that doesn't
  recompute is not relayed; a session on `key_index` 1 is not relayed; two first writers get one salt; entries
  already on chain are marked from the view with no relay; the chain's answer sets each row's state; the fourth
  relay for one session key is refused. The withdrawal: needs a live session on the path; changes only the chain
  named, only under the session's path; a path or user in the body is ignored; **it still works when the app's
  vault quota is used up**; one alert per wallet and chain, and the rate alert. Home's report route: the same, under
  the Home identity.
- **Web unit (vitest)**: the early check never delays `/v1/login` (an ordering test with a slow lookup and slow
  providers); the decision table: providers disagree, one unreachable, no record, a path that differs, one chain
  failing and two passing, the time limit, a late answer dropped. **The rule for showing:** nothing before `chain`;
  nothing when a link is attached; nothing when the sign-in's path differs from the check's; a Google identity with
  `opened` false that is matched to an email wallet never shows "Creating your wallet"; a linked sign-in shows
  nothing before the notice's answer and nothing at all after "I didn't do this", and shows when the notice passes
  without asking; a moved path hides what was shown with no comparison and no report (under B, once a page had
  addresses, a moved path sends `discard` and raises the `early_addresses_discarded` alert: [Tests for
  B](#tests-for-b)). The mismatch path in order
  (zeroed, checks off for the page, remembered, reported **and awaited up to the limit**, revoked, rejected), and
  that a second sign-in on the same page runs no early check. The write is signed only for rows that equal the
  derived address. An SDK older than 0.6.0 is sent no new stage. **No port message before `done`, the `launcher`
  label included, contains an address, its short form, or its first 6 or last 4 characters** (asserted over every
  message of a sign-in, with fixture addresses chosen so nothing matches by chance). The notices to the sign-in
  window carry only the shortened strings, never a full address (decision 2 as the Tech Lead chose; [Tests for
  B](#tests-for-b)). Under B the same assertion
  covers every message except `unconfirmedAddresses`, and every exit ([Tests for B](#tests-for-b)).
- **Playwright, in Chromium, Firefox and WebKit**: a returning wallet (the sign-in window's "Loading your wallet",
  then the confirmed sign-in); another partner's site in the same scope in the same browser; a first-ever sign-in
  ("Creating your wallet"); the fallback with one provider's answer changed by a route; a mismatch (a seeded wrong
  record) ending in a refused sign-in and a normal one after, with the other chains still shown; a linked
  sign-in's order; an environment with no email issuer (the element's fixed words, no address); Home's report
  after a mismatch (the user warned, the derived addresses shown, the row withdrawn); the window shows words and no
  address characters. Each run records the time
  from the token to the display.
- **By hand:** Safari on an iPhone and a Mac against sandbox-dev (timings; the sign-in window during the wait); the
  sample repository's Sodax demo on 0.5.2 and on 0.6.0.

## Audit scope and timing

**What follows from what is decided.** The first audit covers today's system, contract v4 (D960, D965). Passkeys
are reviewed on their own after it, as contract v5 (D966). If the fingerprint is built it ships in v5 (D967 item
2). So **the fingerprint would be reviewed in the passkey follow-up review, not in the first audit**, and would be
on mainnet only after that review, before the address freeze like everything else (D965). *(2026-12-08: under
route (ii) of decision 10 it depends on the dates; [Sequencing](#sequencing-wait-for-the-passkey-upgrade-or-an-upgrade-of-its-own),
"The audit, either way".)*

What that implies:

- **On testnet** it could run as soon as the v5 contract is on sandbox-dev, which needs the passkey contract pieces
  (pieces 1 to 3 of `passkey-spec.md`, about 19 to 25 working days) but not the passkey pages. Whether to ask for
  the v5 upgrade on sandbox-dev when the contract is ready, not when all of passkeys is, is decision 7.
- **The first audit's frozen commit must not carry half of this, and not behind a runtime switch** (review S8). A
  switch that is off is still code in the audited bundle, on the sign-in path. The vault, sign-in window and API
  parts are merged **after the first audit's freeze**, or, if they must merge sooner, are **left out of the audited
  bundle at build time** (not compiled in), so that the code the firm reads is the code that runs.
- **The follow-up review grows, in its "must" tier.** The contract part is small (about 150 to 250 source lines,
  estimate) and touches no existing method. **The vault's sign-in path is not "should": it is the code that
  handles the key between the MPC's answer and the session**, and this design adds a comparison, a refusal and a
  revocation there. It belongs with the passkey change's must-read code, as do the builders in `packages/core`. The
  new endpoints and the sign-in window's notice are "should". Tell the firm with the passkey note, if this is built.
- **D966's exception still applies:** if the firm can't start until passkeys have finished on testnet, everything
  goes into the one audit, this included.

## Build plan

**Rewritten on 2026-12-08 for B, route (ii)** (decision 10). The design was approved by the Tech Lead on the evening
of 2026-12-08, with every decision that blocked a piece answered; each piece starts when the pieces it needs are in. Each piece is a reviewable PR (or a few), in dependency order.
Days are working days of build and review [estimate]. The plan for A of 2026-12-04 (pieces 1 to 7, 21 to 30 days) is
replaced by this one.

| # | Piece | Needs | Days |
|---|---|---|---|
| 0 | **Measure and check, building nothing.** Mostly done on 2026-12-08: today's stages in Chrome ([the measurements](#the-measurements-behind-the-choice-2026-12-08)) and who runs the two providers ([Decision 8, checked](#decision-8-checked-who-runs-the-two-providers)). Left: dRPC's written answer (the Tech Lead or the main session sends the question); the early check's own cost, measured with the build (piece 8); Safari on a Mac and an iPhone (the Tech Lead's devices, with the build) | nothing | 0.5, plus the wait for dRPC's answer |
| 1 | `packages/core`: the fingerprint and payload builders, the shared vectors, the lookup, withdrawal and confirm messages, the two events and the opt-in request, `UNCONFIRMED_SDK_MIN`, `earlyAddresses` in `AppConfig`, the window's two notices (shortened strings only), `shortAddress`, the new `loginProgress` stages (decision 13: yes); the 0x00 terminator, well-formed strings and the `refused_signatures` vectors (PR 242's review) | nothing (all answered 2026-12-08); under way as PR 242 | 2–3 |
| 2 | Contract, as an upgrade of its own: `fingerprints.rs`, the map under a new storage key, `migrate` v4 → v5, the method, the view, `get_session_opened` (re-review), the events, tests, gas and storage measured, the upgrade rehearsed in the sandbox with live sessions | 1 | 5–6 |
| 3 | API: the migration, the write path, the lookup (with each chain's state), the withdrawal, the confirm route with its six rules, the record states, Home's report route, the `earlyAddresses` setting and its admin command, the environment's switch (off by default), the lookup's own budget (per app and per identity, with its alert), the `disputed` state and the withdrawal threshold, the member pin switch per environment (off by default) and `memberPinRule` in the lookup's answer, limits, alerts (`sentToPage`, `shownInWindow`) | 1 (decisions 17, 19, 3, 5, 6 answered) | 9–11 |
| 4 | Vault, sign-in window and SDK 0.6.0: the early check and its shared reads with D980, the one rule, the window's shortened lines (no copy, "still loading", screen-reader names, replaced at `confirmed`), the element's fixed words, the opt-in, the SDK's `UnconfirmedAddress` objects and their type tests, the member pin switch, the event and its end in every exit, the comparison, the mismatch path, the write and the confirm after a sign-in, the hold on requests; the React bindings | 1 (beside 3) (decisions 15, 2, 13 answered); 4a (the early check, the comparison, the confirm, withdrawal and discard calls, no display) built on `feat/instant-signin-vault`; 4b (display, SDK) beside it | 12–14 |
| 5 | Home: the report route's withdrawal, on top of the deployed Home fix | 3, 4 | 1–2 |
| 6 | Watchdog alerts, the playbooks (a mismatch, with a partner told when `sentToPage`; a database restore), operations notes | 2, 3 | 1–2 |
| 7 | End-to-end tests in three browsers, **an internal security review of the whole of B with its fixes** (the Tech Lead's condition), the reference docs, the partner docs ("until confirmed: shortened, no copy, never a deposit address") and release notes | 3, 4, 5 | 8–10 |
| 8 | sandbox-dev: the Tech Lead's governed upgrade (v4 → v5) and `deploy:env`; measure again (Chrome, Firefox, Safari); staff switch the environment on (off by default, D988) and one Journear test app; the sample repository on 0.6.0 | 7; the upgrade | 2–3, plus the upgrade's wait |

Pieces 1 to 7 are about **38 to 48 working days, about 8 to 10 weeks** for one builder; pieces 3 and 4 can run side
by side. With piece 8 and the year-end break, **B runs on sandbox-dev about 10 to 12 weeks after the approval of
2026-12-08, around mid-February to early March 2027**. *(After the Tech Lead's answers of 2026-12-08, evening: was 35
to 44 days; the window's shortened lines with their accessibility and leak tests, the SDK's typed objects, the member
pin switch and the partner docs' new rule add about 3 to 4 days. The date moves little because the approval came
the same day.)* *(After the re-review of PR 240: was 31 to 40 days and 8 to 10 weeks; the
session-opened view, the `disputed` state and its threshold, the per-identity lookup budget and the pin clearing add
about 3 to 4 days.)* *(2026-12-08, after the security review of PR 240: was 27 to 36 days and 7 to 9
weeks; the stricter confirm route, the record states, the off switches, the member pin rule, the mismatch split and
the wider leak tests add about 4 to 6 days.)* The contract piece (2) can be proposed for its upgrade as soon as it is reviewed, before the
rest is done; nothing calls it until the vault does.

**Status 2026-12-08:** piece 4b (the display half of piece 4: the window's shortened lines and words, the page's
opt-in, the two events and their ends, the SDK's `UnconfirmedAddress` objects and SDK 0.6.0, the React field, the
demo's opt-in, the partner docs) is built on `feat/instant-signin-window` against a fake of the early check, not
merged, not deployed; piece 4a (the early check itself) plugs in through `VaultOptions.earlySource`
(`architecture.md` "Instant sign-in: what the window and the page are shown early").

**Status 2026-12-09:** pieces 4a and 4b are joined on `feat/instant-signin-join` (stacked on `feat/instant-signin-vault`,
not merged, not deployed, off): the display is driven by the early check's own observer (the pull seam
`VaultOptions.earlySource` is gone), the window's lines show for every app with the env's switch, the page's addresses
only with the app's setting too, a page send is reported before it is made, the refusal has one wording, and
`loginProgress` gains `wallet_found` / `wallet_new` (SDK 0.6.0, React `useHana().loginStage`). Not built: "requests
before the key is ready are held".

**Status 2026-12-09 (later):** Passport Home's withdrawal ("Passport Home" item 3: one
`POST /v1/home/fingerprint-withdraw` per differing chain, beside the D967 report) and the vault's pin clearing
("Clearing a pin", at the start of `MemberRemove`) are built on `feat/instant-signin-home` (stacked on
`feat/instant-signin-join`, not merged, not deployed). Home's screens and words are unchanged.

**Status 2026-12-09 (alerts):** piece 6 is built on `feat/instant-signin-alerts` (stacked on
`feat/instant-signin-write`, not merged, not deployed), **on the API side, not in the watchdog**: the watchdog only
makes view calls on one RPC, the contract has no counter view, and it can't read the environment's switch, so the
table's "Watchdog" row is done by the API, inert while the switch is off. Built: (1) the "unverified record" report
(`POST /v1/wallets/fingerprints/unverified`: the vault tells staff when a record the lookup served fails the check
while both providers agree on the entry; with `fingerprint_conflict`, security.md's "Known residual" is covered), alert
`fingerprint_record_unverified` once per wallet, chain and served record with the Support ID, at most 20 new ones an
app and hour then one `burst`; (2) the
hourly count of records written (`wallet_fingerprints.on_chain_at` in the last full hour against the 24 hours
before; past max(200, 5 × the hourly average) one `fingerprint_write_volume` alert for the hour); migration 0041 for
the two kinds and the count's index; the playbooks `fingerprint-record-unverified` and `fingerprint-write-volume`.
The contract stays v5 as reviewed: a record written straight to the contract (not through the API) isn't counted;
**a later choice (option (a))** is a counter view on the contract (as `get_link_stats`) that the watchdog could read.
No watchdog code and no new alert channel (the watchdog's Slack channel stays parked).

Under route (i) the pieces are the same, but piece 2 moves into the passkey spec's piece 3 and piece 8 waits for v5
([Sequencing](#sequencing-wait-for-the-passkey-upgrade-or-an-upgrade-of-its-own)).

The user-facing sentences (the window's words, the mismatch message) are approved by the Tech Lead from screenshots,
as for the link notice (D961). B is switched on for a partner other than Journear's own demos only after the terms
clause is approved (decision 14).

## What the Tech Lead does

*(Rewritten on 2026-12-08, evening: the design is approved and nothing they owe blocks the code.)*

1. Asks dRPC in writing which operators serve NEAR testnet on its free plan, or says who should (decision 8's
   answer). With decision 16's switch off, this answer is what the member protection rests on in testnet.
2. Approves the words and the shortened lines in the sign-in window, and the mismatch message, from screenshots.
3. **Runs the contract upgrade on sandbox-dev** (route ii: an upgrade of its own, about 2 weeks after the start or
   when the rest is ready): the governed upgrade and its migration through the council, as in `operations.md`, after
   the builder's rehearsal.
4. Runs `deploy:env sandbox-dev` for the rest (dry run first), and the Safari checks on their own devices.
5. Approves the partner terms clause (decision 14) before B is switched on for a real partner, and says which test
   apps to switch on.
6. Decides decision 18 when production's NEAR providers are chosen, with a written confirmation of who runs each; and
   says whether to switch decision 16's member pin rule on for production if that confirmation is missing.
7. Tells the audit firm, depending on the dates (route ii): in the first audit if merged before its freeze, otherwise
   in the follow-up review with passkeys.

Not needed for B, any time: send the three questions in [Appendix A](#appendix-a-three-questions-for-nears-mpc-team)
(decision 9).

## The decisions and their reasons

The numbers match [the table](#decisions-for-the-tech-lead). Items 0 to 9 are kept as written on 2026-12-04, each with
a dated line of 2026-12-08 for B where its answer changes. Items 10 to 14 are new with B; 15 to 18 came from the
security review of PR 240; 19 from the re-review. **Answered by the Tech Lead on 2026-12-08, as recommended: 1, 8, 10,
11, 12; in the evening: 0 (approved), 15, 13, 17, 19, 5, 6 and 3 as recommended, 16 built as a staff switch per
environment, off by default, and 2 reversed (shortened addresses in the sign-in window).** Later the same day the
Tech Lead also confirmed three calls the design had made without asking (D988; [the table](#decisions-for-the-tech-lead)).
Still open: 18, 14, 9.

0. **A, B or C.** Chosen on 2026-12-04: **C for now**, for the reasons in the status block. The author's view when
   it comes back: the three inputs decide it. If the stay-unlocked change turns most sign-ins into one-second
   unlocks, what is left for A is the first sign-in of the day and a new site or device, and A gives those a
   friendlier wait, not a shorter one, for a contract change, three endpoints and a new secret-like value (the
   salts). That is a thin case unless the measurements say users give up during the wait. B is the only option that
   shortens anything a partner shows, and it is the only one that gives up a safety rule; it should be chosen, if at
   all, with partners' real needs in hand and decision 8 settled. The reviewer's view: A as corrected is sound; C
   loses nothing while the passkey contract work is weeks away. Since the Tech Lead's decision for Passport Home
   there is a fourth, smaller thing to weigh: the two sentences with no address, which need no fingerprint
   ([Words only](#words-only-with-no-fingerprint), decision 2).
   **2026-12-08: the Tech Lead closed A** ("let's close A"): it brings no speed, only a 7-second wait with words and
   addresses on screen in place of a blank one, for contract code, a database carrier and a new way to fail. B or
   nothing (C) is left, decided at the same point with the same three inputs.
   **2026-12-08, later: direction B chosen (D982)**, after the measurements of that day. What is asked now is
   whether to approve B as designed in [Option B: the design](#option-b-the-design). Recommended: approve. The measured
   gain is real (an opted-in partner's read-only screens about 7 seconds sooner on a full sign-in); the design keeps
   every other rule of D967 item 5 and adds one safeguard of its own (decision 11). What approving gives up: the
   display-only rule, for partner pages that opt in, which makes "don't use it as a deposit address" a rule in the
   partner's agreement rather than a property of the system.
1. **One fingerprint per chain, written once; or one for the whole list, replaceable.** D967 item 1 says "a salted
   hash of (domain tag, salt, path, derivation version, chain list, addresses)", one hash. Recommended by both:
   the same contents, as one hash per chain. Reasons: an entry then never has to change, so a session stolen later
   can change nothing for that chain and there is no older record to roll back to; two apps on one scope that know
   different chains (finding 6) don't write different hashes for one wallet; a new chain adds an entry. The
   reviewer's limits, now in the design: the protection is per chain, so a chain with no entry is open to whoever
   writes first; one bad chain must cost only that chain; and the contract accepts a fixed list of names. The other
   choice is simpler to describe and lets a wallet repair its own record, at the price of letting any later session
   replace it. Cost to change later: a raised generation and a contract upgrade; no address moves.
2. **Where the early wallet shows.** The first draft recommended Journear's panel inside the partner's page, with
   short addresses, on the belief that the sign-in window closes when Google answers. It doesn't, wherever an email
   issuer is configured: the window is on screen for the whole wait (review M1). And the panel's words are sent to
   the partner's page (review M3). So, by both: the sign-in window shows the wallet, through the channel it already
   has with the vault; the panel shows fixed words only, and only where the window has closed. **What is open is
   whether the window shows short forms.** The reviewer's design shows them. The same day, for Passport Home, the
   Tech Lead decided that a short form of an unproved address is not shown. The reason given with the recommendation
   they agreed to: a look-alike matching 6 and 4 characters is cheap, and a short form can seem to confirm a
   phishing message's address. For showing them here:
   they are checked against the chain, not taken from the database, and compared with the key seconds later. For
   words only: whoever can defeat the check, or writes a chain's first entry with a stolen session, chooses the
   look-alike, and a rule that differs between Home and the sign-in window is harder to hold. The author
   recommends words only, and then no fingerprint ([Words only](#words-only-with-no-fingerprint)). Cost to change
   later: pages only.
   **2026-12-08, for B:** the question is now only what Journear's own window shows; the fingerprint has its job in
   the partner's page. Recommended: words only. Journear's own surfaces then follow one rule (Home's: no short form of
   an address the key hasn't confirmed), and the window's notice carries no address characters at all.
   **2026-12-08, evening: the Tech Lead chose the other way: shortened addresses in the window**, not selectable, no
   copy, marked as still loading, replaced when the key confirms. Their reason: a user who can't obtain the full
   address can't send money to a poisoned one. The look-alike argument above is known and accepted for a wait of about
   6 seconds. Home keeps its rule (confirmed by them the same evening). How it is built: [What the window shows, as
   designed](#what-each-surface-shows-and-when).
3. **After a mismatch, the way back.** The first draft had staff restore a withdrawn record after looking. The
   reviewer's point: looking tells staff nothing, because the two addresses come from the two parties whose
   disagreement is the problem. By both now: no restore command; only the chain that disagreed is withdrawn; a
   raised generation resets everything when enough has gone wrong to justify an upgrade. The cost, stated in the
   threat model: a withdrawal by anyone who holds a session on the wallet lasts until then. Cost to change later:
   API only.
4. *(Replaced by decision 15 on 2026-12-08, after the security review of PR 240.)* **Whether a mismatch refuses the sign-in.** The reviewer asked. For refusing (D967 item 5, the author's
   recommendation unless the Tech Lead prefers otherwise): a wrong address reached a screen, which means a provider
   pair, the database or the vault's code is wrong, and stopping is the cautious answer; the user loses one
   sign-in. For finishing: the derived key passed the pairing check and is right; the user did nothing wrong and
   the wrong address was never usable; refusing turns someone else's poisoning into the user's failed sign-in, and
   can be triggered on purpose (threat row 6). Either way the record is withdrawn and staff are alerted. Cost to
   change later: pages and the vault only.
   **2026-12-08, for B:** recommended: refuse, as D967 item 5 says. Under B the wrong address was not only in
   Journear's window but in full in a partner's page; ending the sign-in, with `discard` sent first, makes the page
   drop it and gives the clearest signal to the user, the partner and staff.
5. **A lost, restored or deleted database row.** Three options. (a) Accept: the salt is random and kept only in the
   database; a lost row means today's wait for that wallet until an upgrade raises the generation. Simple; denial
   only; but the directory's own deletion rules and any restore then cost wallets their fast display for good.
   (b) Derive the salt from the wallet's key: self-healing, but a new value derived from the key and sent to the
   server, where today only addresses and signatures leave the vault [code: `derivation.ts:21-23`]; D967 item 5
   says no derivation changes. Not recommended by either. (c) The reviewer's: the API works the salt out as a keyed
   hash, under a secret it holds, of the path, the generation, the derivation version and the chain. The database
   then needs only the address, and a lost row is rebuilt at the next full sign-in. The cost is one more secret
   that can't be rotated without raising the generation, and whose leak gives every salt at once (still needing the
   addresses to make proofs of them). The author now recommends (c) if the Tech Lead accepts one more long-lived
   secret, kept as the directory's own key is; otherwise (a). Cost to change later: a raised generation.
   **2026-12-08, after the security review of PR 240, said plainly:** whoever holds that secret and the directory's
   addresses can match Google accounts to wallet addresses for every user at once, with a proof anyone can check
   against the public chain, and it can't be rotated short of raising the generation. Still recommended (c), with
   the secret handled as the directory's key is and a leak playbook of its own. With (c), the write's step 2 keeps the
   salt and replaces only the address ([the write path](#the-write-path)).
6. **Salts for partners with their own Google client.** Such a partner can get a token for its own user bound to a
   session key it made, and so pass the lookup. It receives its users' addresses anyway. What is new is the salt:
   with it the partner holds a proof, checkable by anyone against the public chain, that a Google account's wallet
   has an address. The author's recommendation: accept it **if** the identity token the partner already gets from
   Journear ties the user to the address in a signed form (then the salt adds little), which must be confirmed
   before building; if not, either such scopes get no fast display, or the Tech Lead accepts it knowingly. The
   reviewer named it open. There is no way to run the check in the browser without the browser having the salt.
   **2026-12-08: checked in the code.** Journear's identity token, which a partner's app can ask for, carries a
   `wallets` claim with the user's Stellar and EVM addresses, signed by Journear (ES256), with the app's User ID as
   `sub` (`packages/core/src/identity.ts:359-437`, `apps/api/src/identity/token.ts:362-366`). So such a partner already
   holds a signed statement of which addresses its user has, for those two chains (not NEAR). The salt adds that
   anyone can check it against the public chain together with the Google `sub` in the path, which the partner knows
   already. Recommended: allow it, and say in the partner terms that salts are not to be published.
   **2026-12-08, after the security review of PR 240: a stronger reason.** A partner that runs its own Google client
   can already obtain tokens with any nonce for its client and derive its own users' keys in its scope (`security.md`,
   the "Partner (app owner)" row). A salt is far less than that. The `wallets` claim is the weaker reason, and covers
   Stellar and EVM only (`apps/api/src/identity/token.ts:360-366`).
7. **Timing.** That the fingerprint ships in the passkey upgrade is D967 item 2 and is not asked again (review S9).
   What is open is only whether to bring the v5 contract to sandbox-dev as early as it is ready. Recommended: yes.
   **2026-12-08:** it matters only if decision 10 chooses route (i). Under route (ii) D967 item 2 is amended and B
   doesn't wait for v5.
8. **Two separately run RPC providers: a condition.** The whole check is "the chain says so, and two providers
   agree it does". If one operator runs both, it is one party's word. The repo's notes say that is sandbox-dev
   today, accepted on testnet for the existing checks (D903). For those checks the second provider guards a path;
   here it would be most of what stands between a database row and an address on screen. By both: confirm the
   operators in piece 0, and build only for an environment that names two.
   **2026-12-08: checked** ([Decision 8, checked](#decision-8-checked-who-runs-the-two-providers)). sandbox-dev's pair
   is now FastNEAR and dRPC; they answered from different machines and dRPC says its providers are independent
   companies, but who runs dRPC's free NEAR testnet nodes is not public. Under B the second provider matters more than
   under A: it stands between a database row and a full address in a partner's page. Recommended: accept for testnet
   on this evidence, ask dRPC in writing, and require two operators named and confirmed in writing before B is
   switched on in production.
9. **The three questions for NEAR.** Their answers are one of the inputs for decision 0, and decide whether
   [the later option](#a-later-option-a-proof-signed-by-the-mpc) exists at all, which would remove decision 8's
   condition. Recommended: send them now.
   **2026-12-08:** B no longer waits for them; still worth sending.
10. **Route: an upgrade of its own, or wait for v5** (new, 2026-12-08). The two routes, their times and what each needs
    from the Tech Lead are in [Sequencing](#sequencing-wait-for-the-passkey-upgrade-or-an-upgrade-of-its-own).
    Recommended: route (ii), an upgrade of its own. Reasons: the passkey contract work has not started and its spec is
    not approved, so waiting puts B behind it by weeks to months; B's contract part is small and touches no existing
    method, so a separate upgrade is a low-risk change to rehearse; and the yes of 2026-12-08 was to build B now.
    Against it: one more governed upgrade and migration on sandbox-dev (and later on mainnet), and D967 item 2's "one
    upgrade for both" is given up. Cost to change later: none for addresses; a layout number.
11. **Only records a key has confirmed go to partner pages** (new). [Details](#only-records-a-key-has-confirmed-decision-11).
    Recommended: yes. Reason: under A a poisoned first record cost a few seconds of wrong text in Journear's window;
    under B it would be a full wrong address in a partner's page, and writing a first record needs only one session on
    the path (finding 4), not two lying providers. Waiting for one confirming sign-in raises that to "a session and the
    API". The cost is one more full sign-in before a wallet gets B. Cost to change later: API and vault only.
    **2026-12-08, later: confirmed by the Tech Lead (D988)** that this rule also gives the sign-in window's lines, and
    that the third full sign-in is the first that feels instant; using the second sign-in's record was not chosen.
12. **The opt-in in two layers** (new). [Details](#the-opt-in-in-two-layers-decision-12). Recommended: both layers.
    The staff switch ties sending to a partner that accepted the terms; the page's own setting ties it to code that
    expects "not yet confirmed" addresses. One layer alone would let either a config change or an SDK default send
    them where nobody agreed to the rules. Cost to change later: small.
13. **Two wait messages for every partner on SDK 0.6.0** (new): `loginProgress` stages `wallet_found` and
    `wallet_new`, with no address, as designed for A ([What each surface shows](#what-each-surface-shows-and-when)).
    Recommended: yes; about a day, and partners that don't opt in to addresses can still word their wait. Dropping
    them changes nothing else in B.
14. **The partner terms clause** (new). Draft in [Partner docs and terms](#partner-docs-and-terms). Recommended: the
    Tech Lead approves the wording (with whoever writes partner agreements) before B is switched on for any partner
    other than Journear's own demos and test apps. Journear can't enforce read-only use in code, so the agreement is
    where it is enforced.
15. **When the key disagrees** (new, replaces 4; review finding 4; agreed by the Tech Lead on 2026-12-08, who also
    confirmed that a mismatch where only Journear's own window showed shortened addresses counts as nothing sent). If addresses were sent to a page: `discard`, end
    the sign-in, withdraw, alert with `sentToPage: true`. If nothing was sent: finish the sign-in with the derived
    addresses, withdraw, alert with `sentToPage: false`. Recommended: this split. Ending the sign-in is worth its cost
    only when a page had the wrong address; otherwise the derived key passed the pairing check and is right, and
    refusing would let anyone who poisons a record end that user's sign-ins. Cost to change later: vault only.
16. **A member's sign-in sends addresses only where this device's pin names the root** (new; review finding 3).
    Recommended: yes. Two NEAR providers lying together can make an identity look like a member of another genuine
    wallet; the pin is written only after a derivation passed its pairing check, so two providers can't make one. The
    cost (corrected after the re-review): a member gets words only at their first sign-in in each browser **on each
    partner site** (the pin is kept per site), and every time in a private window, or after a browser has cleared the
    frame's storage (Safari does this for sites not visited for a while). Cost to change later: vault only.
    **2026-12-08, evening: built as a switch per environment that staff control, off by default on sandbox and
    production** (the Tech Lead: two NEAR providers lying together is rare, "I think we're overthinking it"). Off: a
    member's sign-in gets early addresses like any other, and the protection rests on the two providers being run
    separately (decisions 8 and 18). On: the pin rule above. The pin clearing and the alerts are built either way.
17. **An environment-wide off switch** (new; review finding 6). Recommended: yes, with the per-app switch re-read
    within 10 seconds and the playbook step that un-confirms every record. A single setting the API reads on each
    lookup stops every early display at once, without a deploy.
    **2026-12-08, later (D988): its default is off.** It is an on switch: B does nothing in an environment until
    staff switch it on; staff can switch it off again at any time, the API may switch it off by itself (decision 19,
    D986), and the API never switches it on. Its purpose is unchanged. Not to be confused with decision 16's member
    pin switch, a separate per-environment setting, also off by default.
18. **Production privacy for the second provider** (new; review finding 8). The early check sends the second
    provider the scope and the Google `sub` at every sign-in, from the user's IP address, where today it gets them
    only for a member. Recommended: decide it when production's two providers are chosen, with their privacy terms
    in hand; accepted for testnet with decision 8. If not acceptable, the early check runs only for sign-ins that
    already read both providers.
19. **Withdrawals held when too many arrive** (new; the re-review). With decision 15 a sign-in finishes when nothing
    was sent, and the record is withdrawn for good. A vault release with a bug in working out addresses would then
    withdraw every true record it met, with only a rate alert. Recommended: yes: over a threshold the API holds new
    withdrawals as `disputed` (not final), switches the environment off and raises a critical alert; staff
    resolve the disputed rows either way by the playbook ([Withdrawals held](#withdrawals-held-when-too-many-arrive)).
    The cost: some honest withdrawals wait for a person during an incident, with nothing shown meanwhile.
    **2026-12-08, later:** the mechanism is refined by D986 ([Withdrawals held](#withdrawals-held-when-too-many-arrive)).

## A later option: a proof signed by the MPC

Described as an option only. Not designed, not planned, and dependent on three answers only NEAR's MPC team can
give ([Appendix A](#appendix-a-three-questions-for-nears-mpc-team)).

The idea: a CKD answer is, in effect, a signature by the MPC network's key over the account that asked and the
path it asked for [code: `packages/core/src/ckd.ts:8-13`: the secret is `msk·H(network key ‖ app_id)`, with
`app_id` a hash of the calling account and the path, checked by a pairing against the pinned network key]. If the
contract, on a live session's word, asked the MPC for the answer on a path that **encodes a record's hash**, and
that answer were published, anyone holding the pinned network key could check offline that `hana-signer` vouched
for that record. The browser would then need no RPC provider to agree with another: it would check one value
against a key it already pins.

What it would improve: threat rows 4 and 5 and decision 8 (the RPC providers) go away for the display. What it
would not: it still proves only that a session holder recorded those addresses (finding 4), so display-only and the
comparison with the key stay. What it costs: an MPC request per record (seconds, and its fee), a contract change,
and a new use of the MPC that its team has to agree is safe.

## To confirm

| # | What | When |
|---|---|---|
| 1 | The timings: today's stages, and the early check's two-provider reads and API call, per browser, Safari on a Mac and an iPhone included. *2026-12-08: today's stages measured in Chrome (9.88 s median); the early check's own cost and Safari still to do* | With the build (piece 8) |
| 2 | **Who runs each RPC provider of each environment.** The repo's notes say `rpc.testnet.near.org` is run by FastNear, the operator of sandbox-dev's first provider; not checked here against a primary source. *2026-12-08: that note confirmed (NEAR's notice; a shared node); FastNEAR's `test.rpc.fastnear.com` confirmed by its domain and nodes only (not in either provider list); who runs dRPC's free NEAR testnet nodes not confirmed: dRPC to be asked in writing ([Decision 8, checked](#decision-8-checked-who-runs-the-two-providers))* | Before B is switched on outside test apps |
| 3 | How much the stay-unlocked change solved: the share of sign-ins that are still full sign-ins. *2026-12-08: no longer an input to the direction (chosen); still useful to size B's benefit* | After that change has run |
| 4 | The three answers from NEAR's MPC team | Any time |
| 5 | Whether the identity token already ties a user to their addresses in a signed form a partner keeps (decision 6). *2026-12-08: yes for Stellar and EVM (the `wallets` claim, signed by Journear, `sub` the app's User ID), not for NEAR* | Done |
| 6 | Gas and storage of the write; the contract's size | Piece 2, sandbox |
| 7 | How a follow-up notice that needs no answer sits among the channel's numbered slots, and what the window shows if it arrives after the last word | Piece 4 |
| 8 | What each signing method does today when it arrives during a pending sign-in, and that holding it changes nothing for existing SDKs | Piece 4 |
| 9 | Whether the write should also run after an unlock, when the wallet record is sent then | Piece 4 |
| 10 | The early check's rule for a passkey root removed by `retire_root`, from v5's `get_identity` | With the passkey contract design |
| 11 | The API's RPC rate limits with two more view calls per sign-in from each browser, and the public testnet RPC's limits | Piece 0 |
| 12 | D1's backup window, how a restore of `wallet_fingerprints` is done, and how withdrawals are replayed after one | Piece 3 |
| 13 | Wallets opened before contract v3 on sandbox-dev (not marked `opened`): they will read as "Creating your wallet" once. Test data only | Piece 4 |
| 14 | Whether automatic linking's sign-in can show the wallet early in a later change | After the build |
| 15 | The migration number, and the order of the new storage key among the passkey change's | Pieces 2 and 3 |
| 16 | The size of the follow-up review with this in it, from the audit firm | With the passkey note |
| 17 | The "who is this" hint with no address: whether it is worth designing | Only if the Tech Lead asks |
| 18 | dRPC's written answer: which operators serve NEAR testnet on its free plan, and whether any is FastNEAR (decision 8) | Before B is switched on outside test apps |
| 19 | Whether to move sandbox-dev's first provider to FastNEAR's documented name `rpc.testnet.fastnear.com` (the same nodes as `test.rpc.fastnear.com` on 2026-12-08) | Any time; not part of B |
| 20 | How a page that opted in behaves when the vault holds a signing request between `chain` and the end (with item 8) | Piece 4 |
| 21 | The `migrate` v4 → v5 for the map alone (route ii), and the passkey spec's layout renumbered to v6 | Piece 2 |

## Docs to update when built

`architecture.md` (the sign-in flow, "Wallet directory", "Data stores", Home), `security.md` (the invariants, "What
a compromise gives", Home's known limits), `contract-interface.md` (the method, the view, the events, the payload,
gas), `api.md` (the endpoints, the record's new answer), `integration.md` and `partner-start-here.md` (the two
stages; no address arrives early), `platform-guide.md`, `operations.md` (the alerts, raising the generation, the
salts' handling), `playbooks.md` (a fingerprint mismatch; a database restore), `hana-home-spec.md`'s reference
successor for the Addresses tab, `mainnet-readiness.md` (row 4.25's storage; the two separately run RPC providers),
`passkey-spec.md` while it is a draft (the v5 state and the follow-up review's size), `roadmap.md`,
`docs/README.md`, and `decisions.md` for each decision above as it is made. For B also (2026-12-08): the SDK's
release notes for 0.6.0 and its event comments, the console's app page (the setting, read only), the admin command's
help, and the partner terms (decision 14).

## Sources

Code, all on `origin/next` @ `39678870`: `contracts/hana-signer/src/{lib.rs, sessions.rs, links.rs, migrate.rs}`;
`packages/web/src/{path-check.ts, near-call.ts}`, `packages/web/src/vault/{login.ts, vault.ts, record.ts}`,
`packages/web/src/client/{client.ts, vault-connection.ts}`,
`packages/web/src/auth/{home-page.ts, google.ts, callback-page.ts, email-page.ts}`,
`packages/web/src/stellar-wallets-kit.ts`; `packages/core/src/{wallet-record.ts, derivation.ts, ckd.ts,
protocol.ts}`; `packages/react/src/hooks.ts`; `packages/env/src/schema.ts`; `apps/api/src/{login.ts, handlers.ts,
validate.ts, directory/record.ts, home/apps.ts, home/identity.ts, vault/endpoints.ts, identity/token.ts}`;
`apps/api/migrations/{0003_vault.sql, 0011_wallet_directory.sql}`; `envs/sandbox-dev.json`. The Home fix was read
on `origin/fix/home-address-copy` @ `a41d1966` (its `security.md` text), not merged; that commit still showed short
forms, and the Tech Lead's three later decisions for it (nothing shown, "addresses only", the staff alert) are
recorded from D967, not read in code. Docs: `architecture.md`
("Login, one transaction", "Key persistence across reloads", "Data stores"), `security.md` (Home's residual),
`context.md` (the October timings and gas), `hana-home-spec.md` ("Wallets and export"), `passkey-spec.md` ("What
the passkey signs", "Contract changes", "Gas, storage and size", "Removing a lost or copied passkey from its
wallet", "Build plan and timeline"), `decisions.md` (D179, D263, D363, D539, D610, D755, D756, D762, D900, D903,
D960 to D967).

The independent review of this spec's first draft (PR 198, 2026-12-04), whose points are listed under
[What the review changed](#what-the-review-changed).

Outside: the NEAR protocol configuration, read from the public testnet RPC (`EXPERIMENTAL_protocol_config`, final
block) on 2026-12-04: protocol version 89; `ed25519_verify_base` 210 Ggas, `ed25519_verify_byte` 9 Mgas;
`sha256_base` 4.54 Ggas, `sha256_byte` 24 Mgas; `storage_write_base` 64 Ggas, `storage_read_base` 56 Ggas;
`storage_amount_per_byte` 10^19 yocto; `num_extra_bytes_record` 40. The Tech Lead's instant sign-in study of
2026-12-04 (kept outside the repository) for the timing split and the options compared.

Added on 2026-12-08, for B. Code on `next` @ `bd5c7796`: `packages/core/src/{protocol.ts (LOGIN_STAGES, PortEventMap,
EVENTS, hana_login's params, unsupportedMethodId, the SDK minimums), api-types.ts (AppConfig), identity.ts (the
wallets claim)}`; `packages/web/src/vault/login.ts` (the sign-in from the token to `chain`, `startEarlyPath`,
`memberNotice`, `checkPin`, `movedPath`); `packages/web/src/client/{client.ts (HanaConfig, HanaEvents), login.ts}`;
`apps/api/src/identity/token.ts`; `contracts/hana-signer` (`Cargo.toml`, `rust-toolchain.toml`, `lib.rs`'s layout
version, `migrate.rs`) and its git log; the remote branches `feat/passkey-core` and `feat/passkey-server` (no contract
code). Docs: `decisions.md` D967, D977, D979, D980; `passkey-spec.md` ("Contract changes", "Build plan and
timeline"); `context.md` ("Fresh sign-ins on the deployed demo"); `operations.md` (the governed upgrade).
The Tech Lead's five sign-ins of 2026-12-08 at `develop` @ `9820ea49`, as reported to the main session.

Outside, read on 2026-12-08: NEAR's "RPC Providers" page (docs.near.org/api/rpc/providers); FastNEAR's RPC docs
(docs.fastnear.com/rpc); NEAR's notice "Deprecation of near.org and pagoda.co RPC endpoints"
(near.org/blog/deprecation-of-near-org-and-pagoda-co-rpc-endpoints); dRPC's "How it works"
(drpc.org/docs/howitworks/overview), "Free vs paid" (drpc.org/docs/pricing/requests) and its NEAR testnet page
(drpc.org/chainlist/near-testnet). And read-only `status` calls on 2026-12-08 (about 11:30 UTC): 20 to
`near-testnet.drpc.org` (header `x-drpc-provider-id: drpc-core-free`; two node keys, `ed25519:Cz6fGc…` and
`ed25519:4o1T2y…`, version 2.15.0 with build "unknown"), 15 to `test.rpc.fastnear.com` and 12 to
`rpc.testnet.fastnear.com` (the same four node keys, `AhVre2…`, `B87Qq3…`, `GTdUhF…`, `vknQwA…`, build 2.15.0-rc.1),
1 to `rpc.testnet.near.org` (`AhVre2…`).

## Appendix A: three questions for NEAR's MPC team

To send as written. They concern an idea we are not building yet; we would like to know whether it is possible
before we design it.

---

**Subject: three questions about Confidential Key Derivation (CKD), for a possible later feature**

We use CKD on testnet from a contract of ours (`request_app_private_key`, with the publicly verifiable app key).
We are considering, for later, using a CKD answer as a public proof: our contract would request the answer for a
dedicated derivation path that encodes a 32-byte hash, the answer would be decrypted and **published**, and anyone
could check it against the network's public key (`e(H, pk) = e(sig, G2)`, with `H` computed from the network key
and the `app_id` of our contract and that path). It would show, offline, that our contract asked for that exact
path. The paths used this way would never be used for a wallet key.

1. **Path strings.** Does the MPC contract accept any UTF-8 string as `derivation_path`, and is there a length
   limit? We would need about 100 to 150 bytes (a fixed prefix, an identifier and 64 hexadecimal characters). Is
   the way `app_id` is computed from the calling account and the path (as in `near-mpc-crypto-types`' `kdf.rs`)
   stable, or may it change in a later version?

2. **Publishing an answer.** Is it safe to make public the decrypted CKD secret for a path, when that path is used
   for nothing else? In particular: does knowing `msk·H(pk ‖ app_id)` for paths we choose tell anyone anything
   about the secret for any **other** path of the same or another account, beyond what a BLS signature on a chosen
   message would? Is there anything in the protocol (the encryption to the app key, the proofs, rate limits or
   fees) that assumes an answer stays secret?

3. **The network key over time.** Is the CKD domain's public key the same before and after a resharing or a change
   of the node set, so that an answer published today still verifies against the same key next year? If the key
   can ever change, how is that announced, and would the secrets for existing paths change with it?

Thank you. A short answer to each is enough for us to decide whether to take the idea further.

---

Notes for us, not part of the message: question 3's second half matters far beyond this idea, since every
wallet's key is a CKD secret under that network key; if the answer is anything but "it never changes", it goes to
the Tech Lead at once and into `mainnet-readiness.md`.

## Appendix B: seven speed questions for NEAR's MPC team

**Status: noted, not sent** (2026-12-09, D995). The Tech Lead's words: "we don't have access to NEAR team at the
moment but can try later" and "note this down for now, I will recall these questions when the opportune time comes".
Nobody chases this; the Tech Lead raises it when there is a contact. Appendix A's three questions wait with them.

Why they matter: of a sign-in's time the largest piece, about 5.6 s, is NEAR and the MPC, and about 4.5 s of that is
between our contract's call to the MPC and the MPC's answer landing (measured on testnet, October 2026). By block
arithmetic (about 0.58 s a block): one block for our transaction, one for our contract's receipt, one for the MPC
contract's receipt, then the nodes' own time, then one or two blocks for their answer and one for the resumed call.
That accounts for about 3 s of blocks; the rest, 1.5 to 2.5 s, is the nodes' own time. The usual reason for that much
is waiting for final blocks before acting: that is our inference, not a fact, and the first two questions ask it.

To send as written:

---

**Subject: seven questions about the speed of Confidential Key Derivation (CKD) requests**

We call `request_app_private_key` from a contract of ours on testnet for every sign-in, and the wait for the answer is
the largest part of our users' sign-in time. We would like to understand where it goes and whether any of it can be
shortened.

1. **What the nodes wait for.** After the block in which `request_app_private_key` runs, what do the nodes wait for
   before they start: a final block, or the newest? How many blocks is that in practice?

2. **Optimistic finality.** Could key-derivation requests be acted on at optimistic finality? The answer is fixed by
   the app, the path and the requester's public key, and is encrypted to the requester, so a dropped block cannot
   leak or change anything.

3. **Typical and slow-case times.** What are the typical and the slow-case times from request to `respond`, on
   `v1.signer-prod.testnet` and on mainnet? Is there a target? Do signature requests share a queue with
   key-derivation requests?

4. **Reading the answer from `respond`.** Is the answer readable from the `respond` transaction itself, in a stable
   format, so that a client could check it (it proves itself) one block before the resumed call returns?

5. **Blocks after `respond`.** How many blocks pass between the nodes' `respond` and the resumed call, and can that
   be fewer?

6. **What is planned.** Is anything planned that would shorten this: a faster path for key derivation, an endpoint
   outside the chain, a change in how nodes follow the chain? When?

7. **Our side.** Does anything on our side affect their speed: the gas attached, the deposit, the RPC provider we
   send through?

Thank you. A short answer to each is enough for us to decide what to change on our side.

---

Notes for us, not part of the message: questions 2 and 4 are the two that could take whole seconds off (acting a
block or two sooner; reading the answer one block sooner). Anything built on an answer to 4 would change how the
vault reads its key and needs its own design and security review first. None of these changes an address.
