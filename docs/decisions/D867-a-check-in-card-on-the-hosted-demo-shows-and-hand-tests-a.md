### D867. A "Check in" card on the hosted demo shows and hand-tests a gas-free action, only where the env sponsors it
- Date 2026-11-18 · Status: asked for by the Tech Lead (a way to see and hand-test a gas-free action); everything below
  decided while building and amended after the independent review of PR 91 (below); **confirmed by the user
  2026-11-18** ("confirm D867": the card and its words as in the screenshots, only where sponsorship is set up and the
  app allowed, visible with a note and the button off when paused or the day's budget is used up, the waiting line a
  best guess with no SDK progress event for now) · Built: `apps/demo/src/gas-free-card.ts` (`startGasFreeCard`,
  `GAS_FREE_TEXT`, `availabilityOf`, `gasFreeChain`, `checkInCall`, `checkInsCalldata`, `parseCount`), `config.ts`
  (`evmSponsor`, `demoEvmSponsor`), `errors.ts` (`gasFree`, `sdkUserMessage`), `page.ts` (the card after the
  addresses; `clearError` skips a box that doesn't exist); the stack: `apps/e2e/src/stack.ts`
  (`E2E_DEMO_SPONSOR_TARGETS`, `e2eEvmSponsorVar`'s `targets`), `src/server/api.ts` (the demo's app gets them),
  `src/server/partner.ts` (`MockEvm` runs the exact check-in, counts it, answers `checkIns`), `src/build.ts`
  (`DEMO_CONFIG.evmSponsor`), `tests/fixtures.ts` (`DEMO_APP`, named "Journear demo" in every demo spec); tests
  `apps/demo/test/gas-free-card.test.ts`, `config.test.ts`, `page.test.ts`, `apps/e2e/tests/demo-gas-free.spec.ts`.
- What it is: a card "Try an action with no network fee" with one button, **Check in**, that calls
  `hana.evm.sendSponsored` with exactly one call, Journear's demo check-in (`checkIn()`, D854), as a partner would
  (docs/integration.md "Gas-free actions" now has the same button to copy).
- When it appears (otherwise it doesn't exist: not disabled, not "coming soon"): (1) the env's manifest has an
  `evm.sponsor` block: the demo bakes its chain IDs in as `evmSponsor`, and without the block the key is left out of
  the configuration altogether and the card module returns before touching the page or the SDK. sandbox-dev has no
  block, so its generated `wrangler.jsonc` and baked configuration are byte for byte those of `next` (checked: same
  SHA-256 for both; the built page differs only in the bundle's hashed name; the stylesheet is unchanged). (2) One of
  those chains is in `hana.evm.sponsoredChains` (the vault's build) and has a `DEMO_CHECK_IN` pin in `@hana-id/core`
  (today only 31337; Base Sepolia's line comes with the delegate's deploy, D854): the demo's own EVM chain first.
  (3) Signed in, `hana.evm.sponsorship(chain)` answers available, or not available for a reason that passes
  (`budget_exhausted`, `app_budget_exhausted`, `paused`, `sponsorship_paused`, `not_available`): then the SDK's
  sentence in a blue note and the button off, asked again when the user comes back after a minute. Any other answer
  (`chain_not_enabled`, `app_not_sponsored`, a reason the demo doesn't know) or no answer: no card.
- Why the chain and the address come from the build and core, not the manifest or the API: the manifest's allowlist
  is staff data the page doesn't receive (the demo doesn't know its app id), and the API's answers are hints (D855);
  the vault's chain list and core's pin are what the vault itself checks, so the card can only ask for what the window
  will show as "Journear demo check-in, checked by Journear". The manifest block is the deploy-time switch: no block,
  no card, whatever the SDK says.
- The security bar: the call is a constant from `DEMO_CHECK_IN` and `DEMO_CHECK_IN_CALLDATA`, checked with
  `isDemoCheckInCall` before every send; nothing typed, no URL parameter and no API answer reaches it, and the module
  reads nothing from the URL (tested by a source check and a test page URL full of parameters). No secret is in the
  page. No CSP change: `sponsorship()` calls the `apiUrl` (already in `connect-src`), the count is read from the EVM RPC.
  Server side, the demo's app should be allowlisted for the exact check-in only (`exactCalldata: ["0x183ff085"]`,
  `maxDataBytes` 4), as on the stack.
- The words (D853, as amended after review, below): title "Try an action with no network fee"; "Check in to
  Journear’s demo. It counts your check-ins and doesn’t move any money. The first time, it also turns on free network
  fees for your account. You approve it in the Journear Passport window first. Journear pays the network fee, so it
  costs you nothing."; stages "Approve the check-in in the Journear Passport window." and, once the user is back on the
  page (window focus or the tab shown again: the SDK reports no approval event), "If you approved it, your check-in
  takes a few seconds. If not, go back to the Journear Passport window." (true either way); "Done. You checked in.
  Journear paid the network fee, so it cost you nothing." with "See it on the public record ↗" when the chain is the
  demo's own and has an explorer; "You’ve checked in once so far." / "… N times so far." from `checkIns(address)`
  through the page's EVM provider, on the demo's own chain only. Every refusal is the SDK's own `userMessage` (D861),
  no sentence of the demo's; a rejection is a quiet grey line (the SDK's 4001 sentence), not a red box.
- The local stack: the demo's build has the stack's chain as `evmSponsor`, the API allowlists the demo's app (DEMO_PK)
  for the exact check-in, and the mocked chain runs and counts it, so a person can sign in with email, press Check in,
  approve and see the result (docs/operations.md "Trying the gas-free check-in by hand on the local stack").
- Rejected: a disabled or "coming soon" card where the env doesn't sponsor (the Tech Lead asked for absence); a
  hard-coded chain or address in the demo; a new SDK event for "approved, now sending" (a protocol change for a demo
  stage; the focus-based stage says what is true either way); reading the count through a new RPC (the page's provider
  and CSP already have the chain's RPC).
- **Amended after review** (the independent review of PR 91, 2026-11-18; confirmed by the user 2026-11-18 with D867): (1) the intro says the
  first check-in also turns on free network fees for the account, in the setup note's words (it understated the first
  time); (2) the stage after the user is back says only what is true whether or not they approved ("If you approved
  it, …"; it said "Checking you in" when nothing may have been approved); (3) the done line is "Done. You checked in.
  Journear paid the network fee, so it cost you nothing." (the colon sentence first built was the build brief's, not
  the Tech Lead's); (4) docs/integration.md's button runs after `hana.ready` with the user signed in (before that
  `sponsorship()` answers `chain_not_enabled` and the button never appears), uses `e.userMessage ?? userMessageFor(e?.code,
  e?.data)` and marks the UI helpers as the partner's own; (5) after Done the count is read again 4 s later
  (`GAS_FREE_RECOUNT_MS`) and on the next return to the page, for the same account only, and never shown lower than
  before (the page's node may lag the check-in's block); (6) the architecture text: a failed later check keeps the
  last known state (only a failed first question means no card); (7) the stack takes the check-in's address from core's
  pin (`E2E_CHECK_IN`), not a copy; (8) a test boots the page with exactly the configuration the deployed sandbox-dev
  demo bakes (`demoConfigFromVars({}, loadEnv)` over the real `envs/sandbox-dev.json`, as `vite.config.ts` does), with
  an SDK that sponsors the chains and allows the app, and checks there is no card and `hana.evm` is never read; it
  fails on purpose the day sandbox-dev gets a block (every e2e build carries one, so the e2e suite can't cover this).
- Address impact: none.

