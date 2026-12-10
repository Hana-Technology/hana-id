### D990. Instant sign-in steps 1a and 1b together: the sign-in window closes at the chain step by default, and Journear's card in the partner's page shows the loading wallet, with every checked chain's shortened address
- Date 2026-12-09 · Status: **decided by the Tech Lead, 2026-12-09**; built on branch
  `feat/instant-signin-window-leaves` (not merged, not deployed); every added or changed phrase pending the Tech
  Lead's ok · Relates to D982 (option B, its one rule, decisions 2, 15 and 17), D988 (the window's calls, which this
  moves to the card when the window has left), D347 and D400 (the popup's close watch and its signals), D961 (the
  member's notice) · Docs: `architecture.md` "Instant sign-in step 1", `security.md` "The sign-in window leaves at the
  chain step; Journear's card", `instant-signin-spec.md` (the D990 section), `operations.md` "The sign-in window closes
  early", `integration.md` section 4 "The window closes before `login()` resolves" and section 5 · Number note: D989
  is `deploy:prepare`'s; D991 is taken on `feat/contract-upgrade-helper`, which left D990 for this branch.
- **The calls, in the Tech Lead's words (2026-12-09):**
  - "May the popup close before the wallet is ready? <-- yes, make it default behaviour, we're in the businesss of
    making the best possible User Experience."
  - "checked source sounds good assuming it's only quarter to half a second. let's go with this approach. also can we
    do 1b together? no need to divide into 1a and 1b, do both 1a and 1b together?"
  - "just confirming, the shortened address is for all supported chains, and not just one chain i.e. NEAR?" (yes:
    every chain that passed, Stellar, EVM and NEAR).
  - On whether a checked source still needs shortening and no copy (after the reasons: two public providers plus
    Journear's record are still trusted; only the key proves the address; early copy saves 5 to 7 seconds against
    funds sent to a wrong address): "ok let's do that for now." So this build keeps the card's addresses shortened and
    not copyable. Early copy will be looked at again for the browser's own saved copy (step 2), with its own security
    review.
- **What was built.** At the sign-in's chain step, with no link attached, no `at_login` email-sharing sheet and a
  follow-up channel, the vault sends the window a `leave` notice with the wallet's banners (no actions). The window
  closes itself unless a banner is worth showing (then it stays and the last word comes as before); a window that
  can't close itself says "Signed in" / "You can close this window. Your wallet is loading in the app.". From the
  notice on, a closed window is never a cancel; before it, closing cancels as before. The vault frame's button,
  Journear's card (320×72), shows "Loading your wallet…" ("Creating your wallet…" for a first sign-in, in the frame
  only), "Still loading your wallet. This is taking longer than usual." after 20 s, "Your wallet is ready" for 3 s,
  or on a failure "Sign-in didn’t finish. Tap to try again." or "Sign-in stopped" with "Sign in again" (the full words,
  "Sign-in stopped. We stopped it to keep your wallet safe. No money was moved.", are `login()`'s error message: a
  released SDK can't grow the frame). Only the card's own click opens a new window. `login()` still resolves only
  when the wallet is ready. Step 1b: once the existing early check passes (both providers, a confirmed record, never
  the database alone), the card adds each passing chain's shortened address with "Still loading", in the window's
  order with plain names (Stellar, Ethereum-style, NEAR; all three fit at 12-13 px), drawn as elements inside the
  frame, never in the label the page is told; new users and unconfirmed records get words only; a line only the card
  showed that the key disagrees with is decision 15's case (replaced, the sign-in carries on, staff alerted, the
  record withdrawn). The added time, `hana-early:looked-up` to the new mark `hana-early:card-lines`: 23 to 27 ms on the
  local stack (sandbox-dev to be read by hand with the marks, `operations.md`).
- **Unchanged:** the one rule, the two-provider check, the mismatch handling, step 0's confirm, the stages (still
  only from the early check), the page's three layers. No contract, API or SDK change; no SDK release.
- **No staff switch for the early close.** The Tech Lead asked for one per environment only if it needs no migration.
  It does: `env_settings` (migration 0040) allows only named settings through a CHECK constraint. What it would take:
  a migration rebuilding `env_settings` and `env_setting_changes` with the new name, GET /v1/app sending the field,
  an `admin <env>` command with its audit line, and the vault reading the field before it writes `leave`. Built
  without it; until then undoing the early close is a deploy.
- **Departures from the design (option 2), and why:** (1) the `leave` notice goes through the relay only, not also
  posted straight to the window: one path keeps it in order with the other notices, and the window already
  long-polls its next slot; (2) the stages still come only from the early check, not from the sign-in's own path
  reading (the card's "Creating" uses that reading, in the frame only): nothing new is sent to the page; (3) the label
  the page receives is "Loading your wallet…" for new users too, so the page learns nothing it didn't before from the
  label; (4) no environment switch (above).
- **Residual risks** (`security.md`): a partner's page can cover the card; leaving the page in the loading seconds
  loses the sign-in; closing the window after the notice no longer cancels.
- 2026-12-09, **after PR 271's review** (no security blocker; ready after changes), **decided while building**, for
  the Tech Lead's review in the PR:
  - The `leave` slot is settled once. `leave` is written only when the wallet's banners read answered within 1.5 s
    and the sign-in is still going without its key. A failed or slower read, a failure, a cancel, a newer sign-in or
    the key arriving first fills the slot with `early_discard`, and the window stays as before D990 (a failure fills
    it before the stop, so the window shows the stop at once). The window is let go when `leave` is written, not when
    the slot is reserved; a close the watch saw before that (after the token) counts as the window having left then.
  - A failure once `leave` was written shows the failure card even before the window says it left.
  - "Your wallet is ready" is the card's status with its own 3 s timer (below intents), so an approval's "Review in …"
    asked right after `login()` resolves shows and takes taps at once.
  - The failure card goes after 30 s, at a sign-out and when a session starts; the page is told "Try signing in
    again" (the frame keeps "Sign-in didn’t finish. Tap to try again.").
  - With address lines, the slow card keeps them under "This is taking longer than usual."; three lines fit 72 px.
  - A polite live status in the vault document says the card's heading (never a line).
  - The window that can't close itself says "Almost done" instead of "Signed in".
  - The off switch is not tied to the instant sign-in switch (that would make the early close not the default); the
    real options are in `operations.md`. "An off switch needs a migration" was true only of a new `env_settings`
    name. For this release the sign-in pages are deployed before the vault.
  - Accepted disclosure: the card's first show after `chain` (or its absence) tells the page one bit before
    completion: whether the window stayed (pending or recent links, an undismissed member in this browser).
- 2026-12-09, **the Tech Lead approved the wording and screens as built at `125f78ab`** ("yes early closing popup
  wording is OK"): "Almost done" in the window that can't close itself; "Try signing in again" as the label the page is
  told for the failure card; "This is taking longer than usual." over the address lines; the chain names (Stellar,
  Ethereum-style, NEAR); and the rest of the card's words as listed in `operations.md`.
- 2026-12-09, **after the review's re-checks** (all findings closed), decided while building: a window the watch has
  already seen closed has left even when the banners read failed or was too slow (the slot still gets `early_discard`;
  the card shows); the live status says a card's first heading 200 ms after the frame shows from hidden (the SDK shows
  the iframe on the same event, and screen readers skip a region filled while hidden).
- 2026-12-09, **the Tech Lead chose the off switch** ("off-switch: option A"): the early close gets its own switch
  per environment, ON by default in every env, that staff turn off without a deploy. Built on
  `feat/instant-signin-leave-switch` (after PR 271): migration 0043 rebuilds `env_settings` and `env_setting_changes`
  to allow `early_close` (no row is on; only 0 is off); GET /v1/app sends `earlyClose: false` on the vault's read only
  when it is off; the vault reads it before it reserves the `leave` slot (and then makes no banners read for it), and a
  missing field (an older API) is on; `admin <env> early-close:on|off --reason "<why>" [--yes]` with one audit line
  each; `instant-signin:status` and `check-instant-signin` show it. Not tied to the instant sign-in switch. Deploy
  order: migration 0043 first (the API's deploy requires it; `deploy:prepare` lists it).
- 2026-12-09, PR 275's security review (one Low): the switch didn't reach a partner tab already open (the vault keeps
  its page-load GET /v1/app answer, and a signed-out tab never re-reads it), while the admin output said it did. Fixed
  in code: a sign-in whose vault's newest answer is 10 s old or more (POLICY_FRESH_MS) re-reads GET /v1/app in the
  background as it starts (one request, never awaited, a failure ignored: at most 6 a minute per page against the
  per-IP limit for Journear's own reads), and the chain step takes the newest answer the vault has (the earlier one
  if the re-read failed or is late). Chosen: everything else the sign-in reads (its configuration, policy, origins,
  Google client) stays on its step-2 answer; only the early close takes the newest: it is read at the chain step, and
  switching the vault's configuration mid-sign-in would need its own review. The re-read updates the vault's own state as its background
  read already does while signed in. The admin output and operations.md now say exactly which sign-ins follow a
  change (a sign-in already past its chain step is unaffected). Also on the branch: two flaky "not one extra request"
  tests pinned (an empty relay read under load; the leave slot settling as `early_discard`).
- 2026-12-09, PR 275's re-check (one Low): the re-read went through `refreshPolicy()`, which drops the saved answer
  before reading, so a failed re-read (a 429 on a shared IP, the 15 s timeout, a dropped connection) left a signed-out
  page with none: its next sign-in read GET /v1/app at step 2, where a second 429 is final. Fixed: a failed or
  timed-out re-read puts the saved answer back if nothing newer replaced it; only a re-read that succeeds replaces it.
  Every other `refreshPolicy()` caller behaves as before. Also pinned: two early-login tests whose `/v1/login` hold
  let the key through after `checked` but before `released` (the release still reads the page's marks), when only a
  released result's outcome is told; they now wait for `released`.
- 2026-12-09, PR 275's second re-check (one Low): through `refreshPolicy()`, the re-read was the saved answer while it
  ran, so a sign-in started meanwhile (a cancel and a click again) joined it at step 2: up to 15 s on a hang, or a
  failure on a 429. Fixed: the re-read is a read of its own (`readApp`, the same apply path as `appConfig`); the saved
  answer stays in place while it runs and is replaced only by a re-read that succeeded with nothing newer begun or
  settled, so nothing needs putting back (the restore is gone). At most one re-read runs; the 10 s rule, the chain
  step's newest answer and every other `refreshPolicy()` caller are unchanged.
- Address impact: **none.** Nothing here changes a path, a key, the derivation or a contract's code.

