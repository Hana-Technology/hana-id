### D880. A hand-test browser: the suite's own Google stub and NEAR relay, for a person on the local stack
- Date 2026-11-19 · Status: the requirement asked for by the Tech Lead 2026-11-19 (hand-test the flows that need two
  sign-ins and the NEAR relay on the local stack); the details decided while building, to confirm; **confirmed by the
  Tech Lead 2026-11-23** as used for every hand test of 2026-11-19 and 2026-11-23 ("confirm the batch"), but for "To
  confirm" (4) · Built:
  `apps/e2e/src/hand-test.ts`, `src/hand-browser.ts` (the `hand-browser` script), `src/browser-routes.ts`
  (`routeStubs`, moved from `tests/fixtures.ts`), `src/near-relay.ts` (the relay mock, moved out of
  `tests/demo.spec.ts` and `tests/stamps.spec.ts`; `tests/demo-near-shots.spec.ts` uses it too), `src/site-apps.ts`
  (`DEMO_APP`, now with email on, and `STAMPS_APP`); tests `apps/e2e/tests/hand-browser.spec.ts`,
  `test/hand-browser.test.ts`, `test/near-relay.test.ts`; docs `docs/operations.md` ("Trying sign-ins and NEAR
  actions by hand on the local stack"), `apps/e2e/README.md`, `docs/architecture.md`. Number: D876 to D878 are taken
  on `feat/unbroken-address-copy` (not merged); D879 is left free in case it needs another, so this is D880.
- Why: in a person's own browser the stack's Google button reaches the real Google and fails, and the demo's
  guestbook and every stamp answer `503 relayer_unconfigured`: the tests supply both inside their browser context. So
  no flow needing two sign-ins (a link, its Cancel, D864; the shared-wallet question and Remove, D865; Remove at any
  age, D875; Passport Home's list with more than one line, D874) and no NEAR action could be tried by hand.
- Decision:
  1. **Test tooling only.** Nothing in any shipped bundle, Worker or contract changes; no product source is touched.
     Google is still never contacted: its three URLs are answered inside the hand browser's context, as in the suite.
  2. **The suite's routes, not a copy.** The hand browser installs `routeStubs` (the fixtures' `google` fixture installs
     the same function in every test's context) and `routeNearRelayer` for the demo and the stamps site (the specs'
     own relay), plus only its start page. `test/hand-browser.test.ts` fails if its route set differs from those or if
     a spec routes Google or `/v1/near/*` by itself, so the hand browser can't fall behind what is tested.
  3. **No security switched off.** No `bypassCSP`, no disabled web security, no relaxed origin rule: the pages run with
     their own CSPs. CSP violations and page errors are printed in the terminal (an init script reports them), never
     blocking. Playwright's inspector and pause UI are not used: a normal headed window, open until every window is
     closed (or Ctrl+C).
  4. **Test accounts** fixed by a short tag (new per launch, `--tag` to reuse): Ada (a Gmail address, for case A), Ben,
     Cleo, Dev, Eve (a made-up domain, so a link to their Google wallet waits 24 hours), Finn (nothing linked). Each flow
     has its own account, so flows don't spoil each other. Subs and addresses are made up; no key, token or secret is
     written (`.build/hand-browser-<base>.json` holds only the tag).
  5. **Time and state helpers** are the stack's existing test-only controls, called from the script's process (they
     refuse any request with an Origin, unchanged): `POST /__e2e/links/expire`, `POST /__e2e/links/age` (8 days), the
     outbox's newest code, and clearing the sign-in origin's `hana.ol.*` keys as a private window would (D875). The
     start page (a route on `http://hand-test.localhost`, not served by the stack) asks for them with a same-origin POST
     carrying its own header; nothing else is answered. The same helpers as commands (`hand-browser expire|age|code`).
     No stack endpoint was added.
  6. **The sites' apps, one definition** (`src/site-apps.ts`): the demo's `DEMO_APP` now has email sign-in on (as
     `docs/operations.md`'s other local hand tests already created it by curl), so whichever of the specs, the hand
     browser or a person creates it first on a stack (first create wins), it is the same app and the demo's **Sign in
     with email** works. The demo specs pass with it (their Google sign-ins name the method). The stamps site's
     `STAMPS_APP` is unchanged.
- Rejected: (a) **a fake Google served by the stack, selected by changing the bundles' Google endpoints by env**: a
  build-time switch for the identity provider's address is a risk not worth taking for a hand test (one wrong build
  setting would point real users' sign-ins at a server that signs any identity), and the hand browser needs none;
  (b) Playwright's inspector or `page.pause()`: its overlay and stepping get in the person's way and aren't how the
  pages are used; (c) `bypassCSP` or `--disable-web-security` to get round the pages' CSPs: the routes work under the
  real CSPs, as in the suite, and a hand test that disables them would hide the very failures it should show;
  (d) a separate copy of the routes for the hand browser: it would drift from what the specs test; (e) new stack
  endpoints callable from pages (CORS on `/__e2e/*`): any page could then move links or read codes.
- Security: nothing in production changes. The controls keep their no-Origin rule; the start page's route answers only
  its own same-origin requests, inside the hand browser's context only. Testnet/local only: the stack's throwaway keys
  stay in the stack's process.
- Address impact: none (no path, key or derivation changed).
- To confirm (decided while building): (1) six accounts and their names; (2) a new tag per launch by default (`--tag`
  to come back); (3) the demo's test app with email on for the specs too (item 6); (4) the hand browser's own spec
  runs in Chromium only. **2026-11-23** ("confirm the batch"): (1), (2) and (3) **confirmed by the Tech Lead** (used in
  the hand tests); (4) still open (test tooling the Tech Lead doesn't see).
  Seen while checking, not changed (product code): after the email's own sign-in during a waiting link (D864), the demo
  page behind the window says "Something went wrong (link_pending)…" rather than a plain message.

