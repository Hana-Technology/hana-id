### D573. The test-app note says what the mainnet demo signs when the demo is on; the consent screen names known chains and units
- Date 2026-11-10 · Status: **confirmed by the user 2026-11-10** (the user saw the after screenshot) · Built on `fix/testing-1110` (`packages/web/src/auth/approve-page.ts` `TEST_APP_DEMO_NOTE`, `render-consent.ts`, `auth.css`; `packages/core/src/networks.ts` `evmChainInfo`; the popup messages' `mainnetDemo`) · Amends D39's note for D428 apps
- Decision: the vault adds `mainnetDemo: true` to `hana:approve-request` and `hana:consent-request` for a test app whose demo is on as it last read it (a dev testnet build only; valid only with `testApp`). The popup, itself only in a dev testnet build, then shows: "Test app with Hana’s mainnet demo on: besides test networks, Hana ID signs real transactions on Base and Stellar’s public network here, up to $9.99 each. Those always ask you first and are never signed automatically. Other mainnets are refused. The keys are test keys that can be reset or lost, so keep only small amounts at this account." With the demo off the note is unchanged. A request for a demo mainnet keeps its red banner instead. The note appears on the approval and consent screens only; login, export and email sharing never had it.
- The flag is the vault's last read, not a fresh one: it changes only this sentence. Whether a mainnet request is signed is still decided by a fresh read (D428).
- Consent screen: an EVM chain is headed by Hana's own name for it with the number beside it ("Sepolia (testnet)  EVM chain 11155111"; "Base  EVM chain 8453"), from `TEST_EVM_CHAINS` plus a short list of mainnets in `@hana-id/core` (display only, it allows nothing); a chain Hana doesn't know stays "EVM chain <id>". Never a name from the policy. Native amounts carry the chain's coin ("0.001 ETH (1000000000000000 wei)"), or "0.001 of this chain’s native coin (… wei)" on an unknown chain.
- Layout bug fixed with it: the contract's short address had the class `address`, which is the email sharing sheet's block style (padding, border, margin), so as inline text its box covered the lines around it. The chip has its own class and is an inline-block that wraps whole; the sheet's rule is now `p.address`.
- Not changed: the approval popup's own "Chain ID <n>" rows still show the number only.
- Amended 2026-12-08, **the Tech Lead's ok, 2026-12-08** (branch `feat/test-app-badge`, with D974's dated block of
  the same day): on a request window this note is no longer in view. The window has the test-app badge after the app's
  name, whose name for screen readers is "Test app with Journear’s real-money demo" (never "test money only", so this
  decision's reason, that the plain note would be false with the demo on, still holds), and the fold has the same
  facts, shorter (`TEST_APP_DEMO_DETAILS`): "Test app with Journear’s real-money demo on: real-money requests on Base
  and Stellar, up to $9.99 each, always ask you first. Other real networks are refused. Its keys are test keys, so keep
  only small amounts in this account." ("never approved automatically" is carried by "always ask you first"). A
  request for a demo mainnet keeps its red banner and why line (D428), in view, unchanged. The consent window keeps
  this note in view, unchanged (its redesign is separate).
  2026-12-08, later: the Tech Lead chose the badge's word **"Sandbox"** (D974's block of that day); the badge's name for
  screen readers here is "Sandbox: test app with Journear’s real-money demo"; the consent window stays unchanged
  (confirmed by the Tech Lead: it goes with the consent-window redesign).
  2026-12-08, **after the security review of PR 232** (the Tech Lead's ok of that day; D974's block of that day):
  the note stays in view where it is the request's own caution: on a test app's relayed NEAR call, word for word (that
  call could also run on the real network, D729, and the window shows no other line saying so for a test app), and
  for typed data naming no network a short demo-on form, "Test app, but this signature isn’t limited to test money.
  Keep only small amounts in this account." (before the badge this note was all such a window had in view about it).
  The badge's name for screen readers now names Journear Passport: "Sandbox, marked by Journear Passport: test app with
  Journear’s real-money demo"; with the demo flag off it never names the demo, a request for a demo mainnet included.
  2026-12-08, **the Tech Lead's answers** (D974's block of that day): the demo-on sentence for typed data naming no
  network is ok as written; the badge sits at the header's right edge.

