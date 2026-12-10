### D944. Four tests that failed by chance under load after D942, each fixed at its cause: Home's who line kept at 20 px a line whatever face draws the address (a product fix), the stalled-answer test's limit counted from the stall, the app-cache test's clock taken before the cache's first read, the consent preview's chunk loaded before the c10 tests; no retries, no longer waits
- Date 2026-12-01 · Status: **built** (branch `fix/flaky-tests-1201`, from `next` @ `83fe53dd`, not merged, nothing
  deployed); **asked for by the Tech Lead 2026-12-01** (four tests seen failing under load averages of about 10–25
  after PR 170, each passing when run again alone) · Amends D942 ("Flakes fixed at their cause": its fixes of
  `platform-guide.test.ts` "a stalled answer" and of `home-shell.spec.ts` "an email account …" were incomplete) ·
  Relates to D888 and D689 (the who line keeps its height when the address is masked), D78 (the app cache) · Built:
  `packages/web/src/auth/css/home.css` (`.home-who .mail-address`); `apps/e2e/tests/home-shell.spec.ts`;
  `apps/api/test/platform-guide.test.ts` (`timeoutsFromStall`), `apps/api/test/app-cache.test.ts`;
  `apps/console/web/test/c10.test.tsx`; `apps/e2e/README.md` · Number note: D940 and D941 are held by unmerged
  branches; on `next` the last are D942 and D943
- **Method.** Each failure's own log first (the step logs `pnpm verify` keeps in the system temp dir), then the test
  alone in a loop, with CPU burners beside it (`yes` processes, load averages 30–130), then the cause shown by making
  the slow step slow on purpose, then the fix and the same loops. **None of the four failed in the plain loops**
  (below): each needs one step to take over a second longer than usual, which `pnpm verify`'s mix (four test packages
  beside the API's workerd suite, the stacks, ~27 GB at its peak) gave and CPU burners alone didn't. Each cause is
  therefore shown by a deterministic reproduction that gives the failure's exact signature, and each fix by the same
  reproduction passing.
- **1. `home-shell.spec.ts:315` "an email account at 390 px" (and 320 px): a product fault, fixed in the product.**
  The failure (`post-deploy-1201`'s verify, base 4710, Chromium): "Expected: 42, Received: 40" at
  `expect(m.whoEnded).toBe(m.whoSignedIn)`; D942's was 63 against 60 at 320 px. The address in the bar is a `strong`
  (IBM Plex Sans 600) inside a line of IBM Plex Sans 400 with `line-height: 20px`. When the address is drawn in a
  fallback face (seen with its font late or failed to load), its 20 px inline box sits on that
  face's baseline, not the line's, and each line it is on becomes 21 px or more. The page keeps, at the end, the lines
  the line took times 20 px (`replaceWho`, `.home-who-lines-N`): 40 for 42, 60 for 63, so **the bar shrank by 2–3 px
  when the sign-in ended**, the move D888 says must not happen. Evidence: with the 600 face's request aborted
  (status `error`), 10 of 10 runs failed (42/40, 63/60). With it delayed 0.5–3 s through Playwright's routing, the
  address stayed drawn in the fallback in every run (16 px glyph boxes, not Plex's 17, and wider), even after
  `document.fonts` said the face was `loaded` and the line was laid out again 7.5 s later, and some runs failed the
  same way (42/40, 63/60; others measured 40 and 60, the lines' rounding depending on where they sat): so D942's wait
  for `document.fonts.ready` could not help. In the failing run every request went through Playwright's routing (the test
  routes the API), the stack under load. **Fix:** `.home-who .mail-address { line-height: 0 }`: the address's box no
  taller than the line's, so every line is the line's own 20 px whatever face draws it (checked in Chromium, Firefox and
  WebKit). With the font loaded nothing moves; with it missing, the address's second and later lines sit 1–2 px
  higher than before, the intended change. In review, a Thai, Arabic or CJK address with Plex loaded was not seen to grow a line
  in Chromium. The kept-lines rule is then exact; no change to `replaceWho`. A
  first attempt kept the measured height in px instead; dropped, since a fallback-drawn line's height also moved
  20↔21 px with its position on the page (the sign-in again came back 2 px taller). **Test:** two more cases of the
  same test, 390 and 320 px with the 600 face's request aborted (asserting it is `error`), and every case asserts each
  line is 20 px. With the old CSS the two new cases fail every time; with the new one all four pass.
- **2. `platform-guide.test.ts` "a stalled answer": the limit counted the API's work.** The failure
  (`post-deploy-1201`'s verify): `{ inBody: 1, early: 1 }` where `{ inBody: 2, early: 0 }` was expected, so the second
  call's attempt was already aborted when its answer arrived. The client's per-attempt limit is
  `AbortSignal.timeout(timeoutMs)`, made before the request, and the test's network runs the whole API before handing
  back the headers: under load that work took over D942's 3 s. Any fixed limit on the real clock keeps that race.
  Evidence: with 3.1 s of work added before the headers, the test fails at once (`early: 1`). **Fix:** the test stands
  in for `AbortSignal.timeout` (`timeoutsFromStall`, restored after): each signal fires its limit, a `TimeoutError` as
  the real one, counted from its stalled body's start; the limit back to 300 ms; the test also checks each of the
  three attempts went out with the caller's limit and that the one-attempt call rejects with the timeout. The client
  is unchanged. With the same 3.1 s added, it passes.
- **3. `app-cache.test.ts` "a suspension reaches unlock within APP_CACHE_TTL_MS": test timing, not a product race.**
  The failure (`verify-speed`'s verify): 403 where the second unlock expected 200. The test took `start` after
  `createShare`, but `createShare`'s own request through the vault gate is what fills the app's cache entry, stamped
  at its read (D78's rule: an entry serves for at most 30 s from the read). "Within the bound" was mocked as
  `start + 29 s`: when `createShare` spent over a second after its gate, that time was more than 30 s after the stamp,
  and the gate **rightly** read D1 again and refused (`app_suspended`). Evidence: a 1.1 s wait between `createShare`
  and `start` gives 403 `app_suspended` every time. The product honours its bound (the failure was a refusal earlier
  than the test allowed, never a late one). **Fix:** `start` taken before `createShare`; with 5 s added after
  `createShare` it passes.
- **4. `c10.test.tsx` "the policy editor checks the policy…": the preview's chunk loaded inside a 1 s wait.** The
  failure (`verify-speed`'s verify, the console's web suite): "the given combination of arguments (undefined and
  string)" at `expect(root?.textContent)` in `waitFor`, the test 1 029 ms: no preview within testing-library's 1 s.
  The consent preview is a `lazy` chunk (`Consent.tsx`); its first load in vitest is Vite transforming its graph (the
  popup's `renderConsent` and decoders, the popup's stylesheet), measured at 189–193 ms on a quiet machine and
  608–768 ms with 32 CPU burners (load average ~28), and this test is the first in the file to draw a preview.
  Evidence: the chunk's load delayed by 1.1 s (an async `vi.mock` factory) gives the same message at 1 041 ms.
  **Fix:** the file loads `ConsentView.tsx` once in `beforeAll`, so the wait times the check and the drawing; with the
  1.1 s delay kept, the file's 36 tests pass. (`labels.test.tsx` imports the labels page and its preview statically,
  so its waits were already free of this.)
- **Loops** (plain, each test alone unless said; burners are `yes` processes): before: "a stalled answer" 40/40 pass
  (12 burners, load averages to 128); the app-cache test 40/40; "the policy editor" 50/50 (16 burners, to 79) and 30/30
  (64 burners, ~100), the console's whole web suite 40/40 (8 burners) and 20/20 (48 burners, ~100); the API's platform,
  vault, identity, app-cache and guide files together (15 files, 526 tests) 3/3 runs (load 42–119, stopped there);
  Home's email cases 20/20 (Chromium, 5 workers). After: "a stalled answer" 40/40 (12 burners, load averages to
  125); the app-cache test 40/40 (beside it);
  "the policy editor" 30/30 (64 burners, ~130) and the web suite 20/20 (16 burners, ~75); Home's four email cases
  40/40 (Chromium, 8 workers, 12 burners), with the font delayed 500 ms and 3 s 10/10 each, and 16/16 in Firefox and
  WebKit.
- **Not done.** No retries, no longer waits, no test timeouts raised. D942's open item (`popup-close.spec.ts`'s
  quick-close cases on the real clock) is untouched.
- Address impact: **none.** One CSS rule and tests; no contract, key, path or derivation change.

