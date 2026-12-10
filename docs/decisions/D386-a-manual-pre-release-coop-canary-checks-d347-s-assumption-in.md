### D386. A manual pre-release COOP canary checks D347's assumption, in place of `curl -sI`
- Date 2026-11-05 · Status: **agreed by the user** (2026-11-05, "the canary: agreed", as a manual pre-release check;
  the rules and the controls below: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built: `scripts/coop-canary.ts`,
  `scripts/lib/coop-canary.ts` (`coop-canary` in `scripts/package.json`); tests: `scripts/test/coop-canary.test.ts`;
  the `google-enforces-coop` playbook (`packages/playbooks/src/incidents.ts`) · Amends D347 ("recheck (`curl -sI` on
  the authorization URL) before each release")
- Context: D347's popup-close watch reads the vault's handle on the popup every 250 ms; an enforcing
  Cross-Origin-Opener-Policy on a page of the popup's trip makes the handle read `closed` while the window is open.
  Google sends `cross-origin-opener-policy-report-only: same-origin` on its authorization endpoint, the identifier page
  and the account chooser, nothing on consent, and enforces `same-origin` on `/signin/oauth/error` (2026-11-05: `curl`, and
  Playwright in Chromium, Firefox and WebKit, where `.closed` flips about 0.5 s after the error page loads). A `curl
  -sI` of one URL misses the hops after the redirect, the User-Agents Google varies on, and what browsers do.
- Decision: `corepack pnpm --filter @hana-id/scripts run coop-canary <env>` before each release (docs/operations.md
  "Before each release: the COOP canary"), run by hand: no GitHub Actions workflow (the org's minutes, D383). It
  builds the requests with the product's own builders (`packages/web/src/auth/google.ts`: token_first's first
  request, D273's interactive retry, the silent ID-token request) for the env's first shared client and
  `authOrigin + /login/callback`, signed out, and:
  - Header check: follows each by hand (manual redirects, a cookie jar it never prints) under six browser
    User-Agents; any hop other than Google's OAuth error page with an enforcing COOP other than `unsafe-none`
    (unknown and doubled values included), or an enforcing COEP other than `unsafe-none`, fails; report-only headers
    and CORP never do. A chain that ends on the error page, on a non-200, or away from Google's sign-in page (Hana's
    callback for the silent request) fails too: the request itself is refused.
  - Browser check (apps/e2e's Playwright, headless): a localhost opener `window.open`s the first request and reads
    `.closed` every 250 ms for 10 s; `true` while the popup is open fails; a real close must then read `true`.
  - Positive controls: the same request with a redirect URI no client registers (`https://coop-canary.invalid`)
    must reach the error page with an enforcing COOP (header check) and flip `.closed` in each browser. If a control
    doesn't, the canary can't see an enforcing page and the run is inconclusive, never a pass.
  - Exit 0 pass, 1 a finding, 2 inconclusive (network, browsers missing, a control). `--headers-only` skips the
    browsers. It prints status, host and path per hop and the policy headers only: no cookie, query value or fragment.
- Why: it checks every hop and browser the product meets, and its controls show it can see an enforcing page.
- Rejected: a scheduled workflow (Actions minutes; a release is when it matters); following redirects with the fetch
  default (the hops' headers would be lost); the signed-in pages (account chooser, consent): they need a Google
  account and its cookies in the canary, which no script may hold (CLAUDE.md); report-only as a finding (Google has
  sent it since before batch B).
- Note: built as D385 and renumbered D386 at merge (D384 went to `deploy-check`, D385 to the WebCrypto errors).

Amends: D347
