### D1010. The first measured sign-ins on sandbox-dev: why a returning user still waited for the email match, a diagnostic mark, and the remaining cuts ranked by what was measured
- Date 2026-12-10 · Status: **the diagnostic is built; no other cut is built (none of the rest is free of a decision);
  six open questions for the Tech Lead** · Built (branch `feat/signin-cuts-next`, not merged, not deployed).
- **The numbers** (sandbox-dev at develop `9ac74517`; a returning Google user on the demo, an app with email login,
  `pk_test_`, Chrome on a Mac, Malaysia; two sign-ins, ms): total 16,246 / 14,594. `chain` 7,575 / 7,041, of which
  the API's wait for NEAR and the MPC (`loginServerWait`) 6,209 / 5,994, its checks 707 / 661, its gate 98 / 90,
  the rest of the relay 356 / 113, the network 165 / 165. `verify` 2,518 / 2,478, of which `matchRtt` 2,047 / 2,231
  and `standing` 2 / 1. `google` 2,184 / 2,169. `firstLoad` 1,992 / 1,520, `firstPrep` 898 / 722, the second
  callback load 417 / 427 (`callbackRedirect` + `callbackFetch` + `callbackBoot` + `callbackPrep`). `popup` 583 / 132.
  `scopeCheck` 930 / 894 with `scopeWait` 0. `appRtt` 330 / 502.
- **1. Why `standing` answered in 1 to 2 ms, from the code.** The sign-in waited for google-match although D995 is on.
  `standing` runs from asking the two providers to the decision. Three things end it: the rule's first "no", the
  grace timer (300 ms after slot 1's read, so never this early: `accessRead` was 467 / 245), or a cancel. A "no" in
  1 to 2 ms cannot be a provider's answer over the network. What can answer that fast:
  1. *The device's pin names another root* (`pin_other_root`). The pin is read from the frame's own IndexedDB, in
     about a millisecond. This is the case of a Google account that signed in on this browser as a member of a
     linked wallet. The most likely cause for a demo account. **Not a bug:** D995's rule 3.
  2. *The pin cannot be read* (`pin_unknown`): the store throws at once (blocked site data). Unlikely here, since
     the same store holds the wallet's record and the sign-in worked. Not a bug: rule 3.
  3. *A provider read that fails at once* (`unread`): a request the browser refuses before it leaves (a policy, an
     extension, no network path). Unlikely here: the warm-up's request to the second provider would fail the same
     way, and instant sign-in reads both.
  Ruled out: an already-answered shared view. The shared reads belong to one sign-in and are created in the same
  turn of the event loop that asks them, so nothing is answered when `standing` begins. A member whose pin was
  cleared would wait too, but after a provider's round trip, not in 1 to 2 ms.
  **Could any of these go ahead safely?** Not without a decision. A linked member already has a wallet, so
  google-match can attach no link for it either, and going ahead looks safe in principle; but the member's path is
  the root's, and D995 was decided for "own and opened" only. That is question 1 below.
- **A second thing the numbers show, not yet seen: `slow`.** A never-linked account still has to get both providers'
  answers within slot 1's read plus 300 ms: 767 / 545 ms on these two sign-ins. A view read from this browser took
  about 900 ms when its connection was cold (`scopeCheck`). The standing reads run on warm connections and should
  take one round trip (about 330 to 500 ms by `appRtt`), which is close to the limit. If the retest shows
  `hana-match:why-slow`, the grace is the cause (question 2).
- **The diagnostic (built).** A sign-in that waits sets one more mark in the vault frame, `hana-match:why-<reason>`
  (`LATE_MATCH_WHY_MARKS`; the list is in `architecture.md`, how to read it in `operations.md`). Names only. It
  decides nothing: the decision is taken first, by the same code, and the mark is set after.
  **Chosen while building:** (a) a mark, not a `why` code in the `pk_test_` timings as first asked: a timings record
  holds numbers under letter-only names, at most 48, which released SDKs enforce, and the record of this kind of
  sign-in is already within a few names of that (D995 item 14); a record over the limit loses every timing. The
  mark is read in the vault frame's console, as the other `hana-match:` marks are. (b) No mark with staff's switch
  off: off stays exactly as before D995, which a test pins. (c) `unread` is split by provider, since "which
  provider" is the first question such a mark raises.
- **Found while testing, and fixed after PR 311's review.** A sign-in cancelled while the providers are being
  asked went on to google-match before it looked at the cancel: the code reached the request with an aborted
  signal. A browser sends nothing for a `fetch` whose signal is already aborted, so no token left the browser; but
  that rested on `fetch` honouring the signal. Now the sign-in checks for the cancel right after the wait (after the
  mark is set) and ends there with the same cancel error; it can only send less. Tested with a fake issuer that
  ignores the signal.
- **2. The remaining cuts, ranked by what these two sign-ins measured.**

  | # | Cut | Measured (first / second sign-in) | Saving | Can it be built without a decision? |
  |---|---|---|---|---|
  | 1 | The wait for NEAR and the MPC | 6,209 / 5,994 ms, 38 to 41 % of the sign-in | none in our code (the relay already answers at EXECUTED_OPTIMISTIC) | no: NEAR's side; the parked MPC questions |
  | 2 | Go ahead without the email match (D995 doing its job) | `verify` 2,518 / 2,478 | about 2,000 ms (`verify` falls to the providers' answer, one round trip) | the diagnostic first; then questions 1 and 2 |
  | 3 | The two-answer Google flow | `firstPrep` 898 / 722 + second load 417 / 427 = 1,315 / 1,149 | up to that, by asking Google once | no: D270 (the token on chain carries no email). `firstLoad` (1,992 / 1,520) is not part of it: it is mostly Google answering the user's click, which a one-answer flow pays too. So the flow costs about 1.2 s, not 2.7 s |
  | 3a | inside it: not waiting for slot 1's write before going back to Google | part of `firstPrep`; the marks `hana-signin:tokeninfo-done` and `hana-signin:slot1-done` say which of the two is the slower | at most `firstPrep` less tokeninfo's time; unknown until the two marks are read | no: "slot 1 holds the access token by now, or the login can't go on" is a written rule (question 4) |
  | 4 | The API's checks before the relay | `loginServerChecks` 707 / 661 | up to about 600 ms | no: the reads already run side by side, so this is one NEAR view from the Worker; cutting it means a faster provider for the Worker, or relaying before the pre-checks answer (they repeat the contract's own checks), which changes what a refused sign-in costs (question 3) |
  | 5 | The relay's network legs inside `google` | about 1.5 API round trips: 500 to 750 ms at `appRtt` 330 / 502 | a part of it | no: where Cloudflare takes Malaysia's traffic in (the parked Pro-plan routing test) |
  | 6 | The rest of the relay step (the app's quota, the hop to the key object) | 356 / 113 | under 250 ms | the quota is counted last by D100; cut 4b's effect needs the request log (`relayWarm`, `relayInstance.warmed`) |
  | 7 | Reading slot 1 before the ID token arrives | `accessRead` 467 / 245, only for a sign-in that waits | up to that, for first-time users only | no: slot 1 is read only beside a checked ID token (question 5) |
  | 8 | The larger half of cut 6 (D1006) | not in these numbers: this app has email login | 0 for the sign-in; in an app without email login the address arrives about 7 s sooner | no: D269 (decided 2026-12-10: after the deploy is measured) |
  | 9 | `scopeCheck` | 930 / 894, `scopeWait` 0 | 0: it runs beside the popup and Google and is never waited for | nothing to build |
  | 10 | `popup`, `decrypt`, `chainPrep`, `callbackPrep`, `relayHeld` | 583 / 132, 23 / 9, 34 / 3, 1 / 0, 0 / 0 | nothing worth a change | nothing to build |

  Cuts 1, 2, 7 and 8 of the earlier audit are not in this table under those numbers: the audit's numbered list was
  not at hand when this was written (question 6).
- **3. What was built.** Only the diagnostic. Every cut above with a saving changes a decision or a security
  property, or cannot be sized without a reading that these two sign-ins do not hold.
- **Questions for the Tech Lead, each with a recommendation.**
  1. *Should a linked member go ahead without waiting for the match?* Recommended: wait for the retest. If the mark
     is `why-pin-other-root` or `why-not-own`, then yes, design it (linked users are the returning users of every
     app with email login), as its own decision with a security review.
  2. *If the retest shows `why-slow`: raise the 300 ms grace?* Recommended: yes, to about 1,000 ms; a first-time
     user then waits up to 0.7 s longer before a match that takes 2 s, and returning users save 2 s.
  3. *Relay before the API's pre-checks have answered?* Recommended: no for now. Ask first for the request log's
     parts of `checks` on these sign-ins (`scope`, `sessionKey`, `chainGate`, `standing`): if one view is the slow
     one, a faster NEAR provider for the Worker is the cut, and it changes no rule.
  4. *Go back to Google without waiting for slot 1's write?* Recommended: read the two callback marks first (the
     smoke run or the e2e stack against sandbox-dev); only if the write is the slower one is this worth a design.
  5. *Read slot 1's sealed value before the ID token is checked?* Recommended: no. It only helps a first sign-in,
     and "never read for a refused token" is worth more.
  6. *Which were cuts 1, 2, 7 and 8 of the audit?* Needed to place them in the table.
  7. *Closed (PR 311's review).* A sign-in cancelled during the wait reached google-match with an aborted signal; a
     browser sends nothing then. The check for the cancel now comes right after the wait, so this no longer rests on
     `fetch`.
- **Tests.** `packages/web/test/vault/match-not-awaited.test.ts`: every reason, the names, none for a sign-in that
  goes ahead, none with the switch off.
- Address impact: **none**.

