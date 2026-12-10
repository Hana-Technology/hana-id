### D994. Sign-in speed, the browser's side: marks for the first Google leg and the issuer, the callback page's two calls side by side, a warm-up while the user is at Google, and content-hashed files kept by the browser for one hour, named with integrity values; `vault.js`'s hashed name and the window reading `leave` in the callback page are not built
- Date 2026-12-09 · Status: **asked for by the Tech Lead on 2026-12-09** ("make the sign in as fast as possible
  regardless on new/existing devices/browsers ... tighten everything"); these are the design's cuts that need no
  decision (16's browser half, 10, 9, 8, 7), the details below **decided while building**, for review in the PR ·
  Built (branch `perf/signin-web-cuts`, not merged, not deployed): `packages/core/src/timings.ts` (`firstLoad`,
  `firstPrep`, `accessRead`, `matchRtt`); `packages/web/src/auth/callback-page.ts` (`CALLBACK_MARKS`,
  `firstLegTimings`, tokeninfo beside slot 1's write) and `login-storage.ts` (`fitRelayTimings`, `withoutFirstLeg`);
  `packages/web/src/vault/login.ts` (`SIGNIN_MARKS`, `warmForToken`), `near.ts` (`warmSecond`, `WARM_VIEW`) and
  `issuer.ts` (`warm`); `packages/web/scripts/build-auth-pages.ts` (`_headers`, `KEPT_SECONDS`, `KEPT_CACHE`,
  `keptProblem`, `integrityOf`) and `src/auth/pages.ts` (`authPagePreconnect`); the e2e stack's assets stand-in
  honours `_headers` (`apps/e2e/src/server/hosts.ts`) · Tests: `packages/web/test/auth/callback-marks.test.ts`,
  `callback-side-by-side.test.ts`, `pages.test.ts`; `test/vault/signin-marks.test.ts`, `slot1-never-read.test.ts`,
  `warm.test.ts`; e2e `signin-marks.spec.ts`, `callback-side-by-side.spec.ts`, `signin-warm.spec.ts`,
  `static-cache.spec.ts`; `apps/e2e/test/assets-headers.test.ts` · Docs: architecture.md ("Sign-in speed in the
  browser"), security.md (same title), operations.md ("Measuring a sign-in in the browser"), `apps/smoke/README.md`,
  integration.md · Relates to D270 and D273 (token_first), D979 (the JWKS prefetch and the modulepreload hints), D984
  (the issuer's preflight lifetime), D263 and Q9 (the two providers), D384 (the build id), D990 (`leave`) · Number
  note: D991 was the highest on `origin/next` (`df70f57b`) and on PR 270's and 275's branches on 2026-12-09; D992 is
  in use on `feat/instant-signin-saved-copy` (pushed, not merged, on 2026-12-09); D993 was left for
  `perf/signin-api-cuts`, which merged (PR 276) with dated lines and no new number, so D993 is unused on `next`.
- What was built, what each is expected to save (the design's estimates; none measured on a deployed env yet), and how
  sure:
  1. **Marks (cut 16, browser half): saves nothing, measures.** `hana-signin:*` on User Timing in the callback page
     and the vault frame, and four pk_test_ timing names. Fixed names only.
  2. **tokeninfo beside slot 1's write (cut 10): 0.2 to 0.3 s on every Google sign-in under token_first, new and
     known browsers alike. Confidence: medium** (one round trip to the API or to Google no longer waits for the
     other).
  3. **Warm-up at Google (cut 9): 0.15 to 0.4 s, more on a new browser. Confidence: low to medium** (it saves a
     connection's set-up only where the connection was cold; the issuer's part also saves the preflight where the
     browser keeps its answer, which is not relied on).
  4. **Kept files (cut 8), for one hour: 0.3 to 0.6 s over a sign-in's page loads, within a visit and on a return
     within the hour. Confidence: low to medium** (today each hashed script, the stylesheet and the fonts cost a
     conditional request per page load; how much of that is on the critical path depends on the connection). Within
     one sign-in that helps a new browser too: `/login` loads the files once and the two callback loads ask for none
     of them again. A return after more than an hour pays the conditional requests as before, once, then has another
     hour. So most of the saving is kept and the part given up is the first page of a return after an hour. The
     callback's preconnect hints: 0.05 to 0.2 s on a new browser's first callback load, low confidence.
- Decided while building:
  1. **The relay's timing limit stays at eight keys** (`RELAY_TIMINGS_MAX_KEYS`): a partner tab opened before a deploy
     runs the old `vault.js`, which refuses a payload with more, and that would fail a pk_test_ sign-in. So the first
     leg reports two names, and the window drops measurements before it would drop a sign-in. tokeninfo and the
     slot-1 write apart are in the marks only. (As first built this was true of the callback page only: see the
     2026-12-09 review line below.)
  2. **Cut 10's one new request** (slot 1 written for an access token tokeninfo then refuses) is taken as the design
     has it: encrypted, write-once, never read, gone in 120 s. security.md has the reasoning and the tests.
  3. **Cut 9 warms every Google sign-in**, not only those known to read the second provider: which sign-ins read it
     (instant sign-in's check, a member's path, the saved copy's standing read to come) is not known before the token.
     Q9's rule ("the fallback only when the primary fails") gets this one named exception. **The issuer is warmed
     with google-match's own preflight** rather than its health line: the same address, so the connection and, where
     kept, the preflight answer are both ready; it is answered before any handler and counts against no limit.
  4. **Cut 8 is done with a `_headers` file the auth build writes**, because the Worker that serves the files
     (`apps/api`, another branch's) passes the assets binding's headers on. Checked locally against wrangler 4.151.1's
     asset server with a Worker that runs first: the rule is applied to `env.ASSETS.fetch`, the file is never served.
     Three rules by file type, so the fonts' licence texts (plain names) are not reached; the build refuses to write
     the file if a script, stylesheet or font has no content hash in its name.
- Not built, and why:
  1. **A hashed name for `vault.js`** (the rest of cut 8). The vault page's HTML names `/vault.js`
     (`apps/api/src/vault/page.ts`, another branch's area), and `deploy-check` reads the build id from that address.
     Released SDKs load the vault page, not the script, so they would not notice; but both of those must change
     together, with the check finding the script's name from the page. A loader at `/vault.js` that imports a hashed
     file saves nothing (the loader is still asked for on every load) and costs a new browser one more request.
     Keeping an unhashed `vault.js` for any length of time would let a browser run an older build than the page's,
     which the deploy's "every piece runs build X" check exists to rule out. Saving left: one conditional request per
     vault load on a known browser (about 0.05 to 0.15 s, an estimate).
  2. **The window reading `leave` in the callback page** (cut 7). Left out on doubt, as asked. (a) With instant
     sign-in on, the first notice after the relay is usually `early_found` or `early_new`, not `leave`: the callback
     would have to hand a notice it already consumed to the follow-up page (a new stored value), and those sign-ins
     would get their early lines later than today, by the page load that now happens while the notice is on its way.
     (b) "A link banner is never skipped" needs the follow-up page's banner filter (which links this browser has
     already dismissed) and its wait screen in the token-handling page. (c) "The switch off is exactly the old
     behaviour" needs the window to know the switch before it reads, a new field from the vault while PR 275 is
     changing that switch. A better route to the same saving: keep the follow-up page's load but start it earlier or
     make it cheaper (cut 8 already removes its script requests on a known browser).
- Rejected: raising the relay's timing limit (breaks tabs on the old `vault.js` during a deploy); a preconnect hint
  for the warm-up (a partner page's hint does not reach the vault frame's connections, and the vault page's HTML is
  `apps/api`'s); warming with the vault's API (cut 11, a decision); `Cache-Control` on `vault.js` or on the pages.
- Address impact: **none.** No path, key, derivation input or contract call changes; no CSP directive changes; no
  word on any screen changes; nothing a partner's page can read changes.
- **2026-12-09, the cache lifetime: decided by the Tech Lead, one hour.** PR 278's security review found that a year
  with `immutable` changes what a bad deploy costs: a wrong file served once under a hashed name (a stolen deploy
  token, a hand-edited `dist`) would stay in browsers for up to a year after a clean redeploy of the same source
  (same names), where `max-age=0, must-revalidate` had made a clean redeploy a full recovery. The Tech Lead was shown
  three options (A: a year with mitigations; B: a short time such as an hour, self-healing within the hour if deploy
  access is stolen; C: drop the cut), with B at one hour recommended, and answered: **"go with B"**. Built:
  1. The header is `public, max-age=3600, must-revalidate`, from the one constant `KEPT_SECONDS`
     (`build-auth-pages.ts`). No `immutable`. `must-revalidate` and no `stale-while-revalidate` / `stale-if-error`,
     because the rule is that nothing is used past the hour without asking the origin again; with either of those a
     browser could go on using a wrong file after the hour.
  2. **Integrity values** (`sha384`) on every page's stylesheet, module and `modulepreload` links, the links moved
     before the module's tag. Measured in the three browsers (`static-cache.spec.ts`): the module and the stylesheet
     are refused everywhere when their bytes differ; a chunk is refused in Chromium only (Firefox and WebKit don't
     apply the link's value to the module's import). Not covered: fonts, `vault.js`. One file per page would cover
     every browser but makes each page download the shared code (19 chunks, about 240 kB) again: rejected, it gives
     back what the cut saves. Import maps' `integrity` would cover chunks but needs an inline script, which the
     pages' CSP rules out.
  3. **No asset-epoch lever** (a build value that renames every hashed file). At a year it was the recovery; at one
     hour it would save at most that hour and adds a build input that must never be forgotten. The recovery is a
     clean redeploy plus one hour, and the two page-compromise playbooks (`hana-origin-compromised`,
     `api-or-cloudflare-compromised`) say to wait it out before unpausing.
  4. The residual, in docs/security.md: up to one hour of a wrong kept file after a clean redeploy; in Firefox and
     WebKit a wrong chunk is bounded by that hour only.
- **2026-12-09, a correction to the line above (PR 278's re-check at `f536e9f9`), and the Tech Lead's answer: "keep
  B".** The description of option B given to the Tech Lead, "self-healing within the hour if deploy access is
  stolen", was wrong for a party that serves its own headers. The hour is a header our own Worker sends: it bounds a
  wrong file that went out through our own deploy (a `dist` edited by hand, a build fault). Whoever else serves the
  origin (a taken domain or DNS record, the Cloudflare account, a deploy token, which also writes `_headers` and the
  Worker) chooses the lifetime of what they serve, for example `max-age=31536000, immutable` on
  `/assets/login-<the real name>.js`, and `KEPT_SECONDS` never applies to it. That exposure is older than this
  decision: the same source built to the same hashed names before D994, and a browser honoured such a header then
  too. The Tech Lead was told this the same day, told that the exposure predates this PR, and asked "Keep B (one
  hour) with the rename switch added, or change it?", and answered: **"keep B"**. So the lifetime stays one hour, and
  what the line above says is corrected as follows (the line itself is left as it was written):
  1. **Item 3 is reversed: the asset epoch is built.** `ASSET_EPOCH` (`build-auth-pages.ts`, 1) is written first in
     every script and stylesheet (esbuild's `banner`), so it is in each one's content, name and integrity value;
     raising it by one renames every script, chunk and stylesheet with no source change (`pages.test.ts` builds at
     two epochs: no name and no integrity value survives; the same epoch builds to the same names). The fonts keep
     their names (data, not script). Why it is needed after all: once someone else served a file under a name our
     source builds to, the clean page's integrity value makes the browser refuse that copy, so the user's sign-in
     page stays empty (a script) or unstyled (the stylesheet) for as long as the other party's header says, and in
     Firefox and WebKit a chunk of theirs is not refused and keeps running. New names end both.
  2. **Items 1 and 4, scoped:** "up to one hour after a clean redeploy" holds for files served with our own headers
     only. For the two compromise playbooks the hour is a minimum, not an end. What the integrity values did to the
     older exposure: before, the other party's kept copy ran silently in every browser; now it is refused (module and
     stylesheet everywhere, a chunk in Chromium), at the price of an empty or unstyled page until the rename.
  3. **Not bounded by the epoch or anything else here:** a page of theirs a browser kept (it never asks us for the
     new names), `vault.js` (one name, no integrity value), a service worker they left on either origin. Written down
     as an open issue in docs/security.md ("What a party that served a Hana origin can leave in browsers"), with the
     two things not designed: a hashed, integrity-checked `vault.js`, and a `Clear-Site-Data` answer.
  4. **Playbooks** (`hana-origin-compromised`, `api-or-cloudflare-compromised`): the "count one hour" step is
     replaced by "raise the asset epoch, build and deploy the pages again" after the clean redeploy, and a step
     naming what may still run in browsers; partners get no end time for the window.
  5. **Also from the re-check.** A refused stylesheet leaves the page unstyled with its scripts running, not empty
     (wording corrected in the docs, the build's comments and the playbooks). The warm-up's second provider gets "no
     parse work", not "no work": the browser may buffer what arrives until the 5 s cut. The build's refusal of a later
     `import()` read only esbuild's metafile, which does not list `import(someVariable)` (and esbuild 0.28.2 raises
     no warning for it, checked): the build now also searches every emitted script's text for `import(`
     (`lateImportProblem`), and stops on any esbuild warning (`warningProblem`), both tested. `deploy-check`'s
     `pages` group now reads every auth page, fetches each script and stylesheet it names (about 40 GETs) and compares
     the served bytes' sha384 with the page's value (`scripts/lib/deploy-check-integrity.ts`, tests with a fake
     origin): a file rewritten in transit fails the check instead of leaving sign-in pages empty with every build id
     agreeing; with `--skip-head` over a build from before D994 it is a note.
- **2026-12-09, PR 278's security review, the other changes.**
  1. **A regression fixed before any deploy.** In a pk_test_ app, an email sign-in after a cancelled Google retry
     (D273's interactive retry, then Cancel, then email from the chooser) failed: the parked login entry carried the
     first leg's two new names, the email page added five, nine names is one over the relay's limit, the payload was
     refused, and the user saw "couldn't be reached" with the code spent (before this branch: seven). `fitRelayTimings`
     moved to `login-storage.ts` and is applied in both places a window builds a relay payload's timings (the
     callback page, the email page); `goBack` drops the cancelled leg's names from the parked entry
     (`withoutFirstLeg`). Tests: `auth/google-cancel.test.ts` (fails without the fix), e2e `google-cancel.spec.ts`
     (the Google stub can now cancel the retry: `retryCancelled`).
  2. **The second provider's warm-up is no longer a read.** It went through the reads' code, which read and parsed
     the answer (up to 8 s of a hostile provider's body in the vault frame) before dropping it. It is now one bare
     request (`near.ts` `warmSecond`) whose body is never read, parsed or cancelled, cut off after 5 s. Cancelling the
     body was tried for the issuer's `OPTIONS` earlier and made WebKit end the request as failed, so both are left
     untouched.
  3. **The issuer's `OPTIONS`, said precisely:** on a cold preflight cache the issuer sees two requests (the
     browser's own preflight, then the vault's), and filling the browser's preflight cache for google-match is the
     purpose, not a side effect. A safelisted GET (the health line) needs no preflight but would not fill it.
  4. Docs corrected: when the vault starts slot 1's read (beside the ID token's check, used only after it passed);
     the pk_test_ login entry's `t` gains the two names; architecture.md's "Vault → NEAR RPC" row and the headers of
     `near-call.ts` and `vault/near.ts` point at the warm-up exception. Tests marked never retried
     (`slot1-never-read.test.ts`, `warm.test.ts`), and a case added where the second provider answers the warm-up
     with a different config and the sign-in's scope and links decisions stay the primary's.
- **2026-12-09, the vault's script: content-hashed, kept for the hour, named with an integrity value (branch
  `perf/vault-js-kept`, not merged, not deployed).** "Not built" item 1 above is built; the line itself is left as it
  was written. No new decision number: the lifetime is the Tech Lead's one hour (`KEPT_SECONDS`, the same constant,
  not lengthened) and the lever is the same `ASSET_EPOCH`. The choices below were made while building, for the Tech
  Lead to confirm in the PR.
  1. **What was built.** The vault build (`packages/web/scripts/build-vault.ts`) writes one module,
     `assets/vault-<hash>.js` (line 1 the build id, line 2 the asset epoch, so both are in its bytes, its name and its
     integrity value), a `_headers` with the one rule `/assets/*.js` → `public, max-age=3600, must-revalidate`, and at
     `vault.js` a **pointer**: two comment lines, the build id and the module's path and `sha384-` value, no code.
     The vault page a browser gets names the module with `integrity`; the page is still `no-store`.
  2. **Chosen: the vault origin's Worker writes the tag, the API's page does not change.** The API Worker renders the
     page but does not hold the build's files; the vault Worker does, and deploys with them as one version. So the
     API still renders `<script type="module" src="/vault.js"></script>` (byte for byte what it rendered) and the
     vault Worker replaces that one tag from the pointer in its own assets (`apps/api/src/pages/host.ts` `vaultPage`),
     refusing with a `503` page when there is no pointer or the page does not hold the tag exactly once. Why not the
     other ways: a name given to the API at deploy (a var, or a header from the vault Worker that the API renders)
     makes the page wrong whenever the two Workers are from different deploys (the page would name a file the
     assets do not have, or fall back to an unchecked tag); with the rewrite the two can be deployed in either
     order and the page always names a file of the build that serves it. The cost: the thin Worker now reads and
     rewrites the body of the most sensitive page (one exact text, once, values of two fixed shapes), and one read
     of its own assets per vault page, made beside the API call.
  3. **Chosen: `/vault.js` stays, as the never-kept pointer; the build id does not move.** The static-assets binding
     serves it with the assets' default `max-age=0, must-revalidate`. Its first line is the build-id line the bundle
     had, so every reader of the build id there (`deploy-check`'s `vault bundle` row, the admin's System status,
     including the builds of them already deployed) reads what it read. A loader there was rejected above and is
     still not what this is: no page loads the pointer, and it runs nothing. Rejected: moving the build id to a new
     address (every reader, deployed ones too, would change for no gain); keeping a second, unchecked copy of the
     whole bundle at `/vault.js` (a megabyte nobody loads).
  4. **Chosen: the build id stays in the module's bytes.** So each commit's vault has its own name, and a clean
     redeploy from any other commit reaches every browser at once; only a redeploy of the same commit at the same
     epoch keeps the name. A browser's copy does not survive a deploy of a new commit (it did not before either: the
     ETag changed).
  5. **`deploy-check`.** A new `vault integrity` read in the `pages` group (`checkVaultIntegrity`): the pointer, the
     module it names (bytes against the value, first line against the build id), and, when the manifest has a public
     test app key (`near.demoStampsPublishableKey`; sandbox-dev's Stamp Trail key), that app's vault page, whose one
     script tag must be the pointer's. **Chosen while building:** using that manifest field for the page read, since
     the vault page cannot be rendered without an app's key and no other public key is in a manifest; an env without
     one gets a note and the pointer-and-module check alone. With `--skip-head` over a deployment from before this
     change, a note (the rollback point read before the first deploy of it).
  6. **Released SDKs** load the vault page in an iframe (`{vaultOrigin}/vault?pk=…`), never the script: checked in
     `packages/web/src/client/vault-connection.ts` and in the released `@hana-id/web` 0.5.2 tarball, which names
     `vault.js` nowhere. No partner build changes.
  7. **Security** (docs/security.md, "The vault's script"): no CSP directive changed; the vault is one file, so the
     value covers all of its script in Chromium, Firefox and WebKit (measured in e2e); a kept copy that is not the
     build's, ours within the hour or anyone's with any lifetime, is refused, never run; the residual our hour adds
     is up to an hour without a vault in a browser that loaded a wrong module, after a clean redeploy of the same
     commit and epoch; the open issue "What a party that served a Hana origin can leave in browsers" loses
     `vault.js` (a kept page of theirs and a service worker remain). Both compromise playbooks' texts follow.
     Anything that rewrites script bodies in front of the vault origin now stops every vault; `deploy-check` catches
     it.
  8. **Expected saving, honestly:** one conditional request (a `304`) no longer made per vault load, for a browser
     that loaded the vault within the last hour: one round trip on the vault frame's critical path, the estimate
     above (about 0.05 to 0.15 s on a real connection), not measured on a deployed env. A first visit, and the first
     vault load after more than an hour, cost what they cost before. Measured in the e2e stack (loopback, so it shows
     the request is gone, not the time): the second load's module has `transferSize` 0 in Chromium, Firefox and
     WebKit; its load went from 2 to 4 ms to 0 to 3 ms, which says nothing about a real network.
  9. **Address impact: none.** No path, key, derivation input or contract call changes; the vault's code is the same
     source; no word on any screen changes.
  10. **After PR 283's review (2026-12-09, three low findings, one additive commit).** (a) "The page never names a
     file of another build" overclaimed: the page and the module are two requests, and while a vault Worker deploy
     spreads across Cloudflare the second can reach the other version, which has no file of that name: a `404`
     (`no-store`), the vault does not start for that one load, the SDK reports `vault_unavailable`, a reload fixes
     it. New with this change (before, `/vault.js` existed in every version), fail-closed, seconds long: now said in
     security.md's residuals, architecture.md, the comment in `host.ts` and the deploy step in operations.md.
     (b) After a compromise, never roll the vault Worker back to a build from before 2026-12-09 (it serves the tag
     `src="/vault.js"` with no checksum, so a copy another party left at that name runs again): beside "never lower
     the epoch" in both page-compromise playbooks, the open issue and operations.md. (c) `deploy-check --skip-head`
     over files from before the change still reads a vault page when the manifest names a test app key, and fails
     on a `503` (a new vault Worker over old files refuses every page); a `403` or any other unreadable page is a
     note. Address impact: none.
  11. **2026-12-09, branch `perf/signin-cuts-2` (asked for by the Tech Lead as "do the fixed crypto during the
     waits"; not merged, not deployed).** Two things are built.
     (a) **The left-hand side of the key's pairing check is computed during the NEAR wait.** `decryptCkd` gains an
     optional fifth argument, an opaque handle from the new `ckdCheckAhead(appId, networkKey)`; it uses the handle
     only for exactly that app id and key text and computes the side itself for anything else (a moved path, another
     key, a handle it did not make, none). **Chosen while building:** the handle is opaque (the value stays in core,
     keyed by the handle object) rather than a value the caller passes, so no caller can hand the check a side of its
     own making; and the vault computes it some time into the chain step, not at once. The first build computed it
     as soon as the request had left: that blocked the frame's thread for about 10 ms exactly when the `leave`
     notice and the card's early lines are written, and twelve timing tests of the early display said so.
     (b) **The follow page's own mark**, `hana-signin:follow-page` (`EMAIL_PAGE_MARKS`): set once when a load of
     `/login/email` after a Google leg starts reading the vault's notices. The audit of the sign-in's time found
     that page's load was the one stretch of the window with no mark. No timing name was added: the record is full
     (`TIMINGS_MAX_KEYS` = 48, D995 item 14).
     **After PR 293's review (2026-12-09, the Tech Lead's decisions).** (i) **The early app key and the early derive
     signature were built, reviewed and removed.** The first commit made this sign-in's app key and signed the
     counter-1 derive message at the key step. It saved about 1 ms, and it kept the ephemeral secret `a` in the
     vault's memory for the user's whole time at Google (minutes) instead of the chain step's seconds, with extra
     state to take once and drop at every end. Not worth it: both are made at the chain step again, exactly as
     before, and `keygen` and `chainPrep` mean what they meant. A test keeps it so (no app key is drawn before the
     token arrives). (ii) **The delay is 2 s** (`CHECK_AHEAD_AFTER_MS`; the first commit had 1 s): past the longest
     wait for the banners (1.5 s), so on a slow phone the block cannot land inside that wait. NEAR and the MPC take
     seconds more; a key that arrives within the 2 s is checked as before.
     **Expected saving, honestly:** small. Measured in Node on the development laptop (not in a browser, not on a
     deployed env): about 9 to 11 ms (hash to the curve about 1.6 ms, one pairing about 7.6 ms), off the time
     between the key's answer and the addresses. A slow phone is several times slower at this arithmetic (estimated,
     not measured): tens of milliseconds there.
     **Tests:** `packages/core/test/ckd.test.ts` "decryptCkd with the check's left-hand side made ahead" (the frozen
     vectors byte for byte with one pairing fewer, every refusal the same, another app id, an attacker's path, the
     first and the last byte, another key, a forged, a copied and a mislabelled handle);
     `packages/web/test/vault/signin-cuts.test.ts` (the side computed only after the delay, on the test's clock; the
     key first; a cancel; a failed chain step; an answer for another path; a moved path; no app key before the
     token), every race-looking one with `{ retry: 0 }`; `auth/email-follow.test.ts` "the follow page's own mark" and
     e2e `signin-marks.spec.ts`. **Mutation checks, by hand:** 17 single changes that still apply after the review
     (handing the side to the check, clearing the timer, the ended sign-in's guard, the delay and its value, the
     path it is computed for, every comparison in core's handle lookup, the copy of the app id, the mark's four,
     drawing an app key at the key step again): all 17 failed a test, one of them only after a test was added for it
     (a look-alike handle carrying another path's true left-hand side labelled with the victim's app id).
     **Address impact: none.** `decryptCkd` returns the same bytes with and without the handle (the vectors); no
     path, app id, derivation input or contract call changes.
- **2026-12-10: the `--skip-head` leniency above is removed (D1012).** A build from before D994 now fails both
  integrity reads, with `--skip-head` too.

