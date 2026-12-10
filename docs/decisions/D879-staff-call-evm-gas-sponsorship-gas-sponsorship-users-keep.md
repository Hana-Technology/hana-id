### D879. Staff call EVM gas sponsorship "Gas sponsorship"; users keep "free network fees"
- Date 2026-11-19 · Status: **decided by the Tech Lead 2026-11-19**, after hand-testing the staff admin portal's page at
  `/free-network-fees/<chainId>`; the reworded sentences below decided while building, to confirm; the term as seen on
  the renamed page **confirmed by the Tech Lead 2026-11-23** (hand-tested; "confirm the batch"), the split at the end of
  "To confirm" · Built: display
  text and one route only. `apps/admin/src/evm-relay.ts` (the title, the path, the steps and answers), `status.ts`
  (the tile), `public/app.js` (the page, its tools and route), `packages/console-core/src/audit-words.ts` (the
  security events' titles and the two audit labels), `packages/playbooks/src/incidents.ts` (the seven EVM relayer
  playbooks; `docs/playbooks.md` generated), comments in `apps/admin/src/env.ts`, `routes.ts`, `security.ts`,
  `apps/api/src/evm-relayer-staff.ts`, `packages/console-core/src/evm-relay.ts`; `apps/e2e/src/staff-demo.ts` (the
  address it prints); tests `apps/admin/test/evm-relay.test.ts`, `status.test.ts`, `monitoring.test.ts`,
  `apps/admin/test-spa/evm-relay.test.ts`, `monitoring-events.test.ts`, `apps/e2e/tests/admin-portal.spec.ts`,
  `admin-fixtures.ts`, `apps/e2e/test/admin-lane.test.ts`; docs `docs/operations.md` ("Gas sponsorship in the admin
  portal (D843)", the relayer's table and steps, the alerts table, "Trying the staff admin portal by hand on the local
  stack"), `docs/architecture.md`, `docs/go-live-after-freeze.md` (4.16, the alerts table, question 5), `docs/api.md`,
  `docs/security.md`, `apps/admin/README.md`, `apps/e2e/README.md`.
- Decision, in the Tech Lead's words: "instead of 'free network fees' I think 'gas sponsorship' is a clearer term for
  admin side (you can maintain free network fees for user side as it's likely clearer to non-Web3 users for this
  term)". So:
  1. **Staff side: one term, "Gas sponsorship".** A name in titles ("Gas sponsorship (Base Sepolia)", "the Gas
     sponsorship page", "Gas sponsorship: paused or slow, needs a look"), "gas sponsorship" in a sentence ("Resume gas
     sponsorship?", "gas sponsorship is switched off"). On staff pages "gas" may now be used where it makes a sentence
     clearer ("gas prices", "gas price limit", "a little ETH for gas"; the wallet is "the relayer wallet" everywhere);
     everything else stays plain (D853's style), and sentences that were already clear are not reworded.
  2. **User side unchanged.** The approval window, the sign-in pages, Passport Home, the hosted demo's card, the stamps
     site, emails to users and the SDK's `userMessage` sentences keep "free network fees" / "no network fee".
  3. **The route** `/free-network-fees/<chainId>` becomes `/gas-sponsorship/<chainId>`. The page exists only on `next`
     (`git grep free-network-fees 7243d2af`, `develop`'s head, finds nothing) and was never deployed, so no redirect
     is kept: the old address is the portal's "Page not found" and reads nothing (a test). The API routes
     (`/api/evm-relay/:chain`) are unchanged.
  4. **Not changed:** internal identifiers (`evmRelayDetail`, `evm_relay.*` audit codes, `evm_relay_*` event kinds,
     the playbook ids `evm-relay-*`, tables, manifest keys); the partner side (the to-confirm list); the NEAR relay's
     staff titles but one (item 12 below; the NEAR relay is a different feature and is deliberately NOT called gas
     sponsorship); the API's error strings to developers
     (`sponsorship_paused`'s "Free network fees are paused for now, try again later").
- Reworded beyond the term (old → new):
  1. The paused tile's line: "Nobody gets free network fees until a person fixes it." → "Gas sponsorship is stopped
     for everyone until a person fixes it."
  2. The key not loaded: "…so nobody gets free network fees. Removing the key is also how they are switched off on
     purpose." → "…so gas sponsorship is off for everyone. Removing the key is also how it is switched off on purpose."
  3. The helper program missing: "…so users' free network fees can't work." → "…so gas sponsorship can't work."
  4. `fee_cap_too_low`: "Network fees are higher right now than the relayer is allowed to pay…" → "Gas prices are
     higher right now…"; "Wait: network fees usually fall again within an hour." → "Wait: gas prices usually fall
     again within an hour."; "…ask an engineer to raise the relayer's fee limit (maxFeePerGasGwei in the settings)." →
     "…raise the relayer's gas price limit (maxFeePerGasGwei in the settings)."; the refusal "Network fees are above
     the relayer's limit right now. Try again later, or ask an engineer to raise the fee limit." → "Gas prices are above
     the relayer's gas price limit right now. Try again later, or ask an engineer to raise that limit.";
     `stuck_past_deadline`'s "If Cancel is refused because network fees are above the relayer's limit, ask an engineer
     to raise the fee limit." → "If Cancel is refused because gas prices are above the relayer's gas price limit, ask
     an engineer to raise that limit."; `no_valid_replacement`'s "…or its fee limit leaves no room for a higher fee" →
     "…or its gas price limit leaves no room for a higher fee". One limit (`maxFeePerGasGwei`, a price per unit of
     gas), one name: "gas price limit" (after the review).
  5. Fill a gap (the tool's text and its confirmation): "It costs a small network fee from the relayer wallet." → "It
     costs a little ETH for gas, from the relayer wallet." (what is spent; "ETH", not "test ETH", so it stays true on
     a main network).
  6. The page's subtitle: "Journear pays users' network fees on {network} through its relayer." → "Journear pays
     users' gas on {network} through its relayer."
  7. The tile's "affects", shown on the tile and on each of its issues (paused, low balance, budget): "Users' free
     network fees on EVM test networks (Journear pays their fees): while it is paused, nobody gets them" → per
     network, "Users' actions on {network} whose gas Journear pays: while it is paused or switched off, no new action
     there gets its gas paid" (the "Gas sponsorship" tile with no network known: "Users' actions on EVM test networks
     whose gas Journear pays: while it is paused or switched off, no new action gets its gas paid"). Scoped after the
     review: a stop on one network doesn't stop logins, the NEAR relay or other networks, and the relayer still looks
     after what it already sent; on a low-balance or budget issue it says what a stop would do, not that one happened.
  8. Not set up: "…nobody is offered free network fees." → "…gas sponsorship isn't offered to anyone."; settings
     refused: "…free-network-fee settings, so nobody gets free network fees." → "…gas sponsorship settings, so gas
     sponsorship is off for everyone."
  9. `evm_relay_balance_low`'s title: "Free network fees: the paying account is running low" → "Gas sponsorship: the
     relayer wallet is running low"; its playbook "The free network fees wallet is running low" → the same "Gas
     sponsorship: the relayer wallet is running low" (one name for the wallet, "the relayer wallet", as every other
     staff text says; after the review).
  10. Playbooks: "the relayer that pays users' network fees stopped" → "…pays users' gas stopped"; "While it is paused
      nobody gets free network fees" → "While it is paused gas sponsorship is stopped for everyone"; "reservations for
      sponsored network fees" → "…sponsored gas"; "take the app off the free-fee list" → "…off the gas sponsorship
      list".
  11. The audit labels: "Network fee relayer tool used" / "…tool result" → "Gas sponsorship tool used" / "Gas
      sponsorship tool result" (org-less rows: no partner sees them).
  12. Decided while building, after the review: the NEAR relay's billing event and playbook "Free NEAR transactions: a
      billing record is late" → "NEAR relay: a billing record is late", matching its siblings "NEAR relay daily budget
      running high", "NEAR relay account running low" and the "NEAR relay" tile. Staff only: `near_billing_late` is
      written with no organisation (`apps/api/src/near/relay-billing.ts`, the insert names no `org_id`), so the feed
      mails it to the security alias alone, and only the admin portal shows it. No other NEAR title changed.
- Tests: the admin's check that no halt or refusal sentence uses a protocol word refuses a bare "gas" but allows the
  agreed phrases ("gas sponsorship", "gas price(s)", "gas price limit"), and refuses "free network fee"; a status test
  holds the scoped "affects" line on every issue of every network; an SPA test runs every preview scenario's status
  and detail answers and rendered pages, the seven gas sponsorship playbooks and event titles and the page's own code
  against "free network fee"; the SPA test checks the subtitle and that the old path is no page; the e2e spec checks the
  tile's link lands on `/gas-sponsorship/31337`; `apps/e2e/test/admin-lane.test.ts` holds `staff-demo`'s printed
  address and the specs' `DETAIL` to the admin's own `evmRelayPath` and finds the old path nowhere in the suite.
- Rejected: a redirect from the old path (never deployed: only local copies of `next` ever served it);
  renaming the internal identifiers (display text only; a rename there touches stored audit codes and event kinds).
- Address impact: none (no path, key or derivation changed).
- To confirm: (1) the sentences reworded above, in particular "Gas sponsorship is stopped for everyone", the scoped
  "affects" line, "gas prices" and "gas price limit", and "a little ETH for gas"; (2) the audit labels "Gas
  sponsorship tool used/result"; (3) "NEAR relay: a billing record is late" (item 12, decided while building; the NEAR
  relay stays "NEAR relay", not gas sponsorship); (4) **the partner side**, not changed here: should the
  partner guide and SDK also say "gas sponsorship"? Today the partner console has no sponsorship screen or label at
  all; the guide (`docs/integration.md`) says "Gas-free actions" (section 8's heading "Gas-free actions (not live)",
  the 0.5.0 upgrade note "gas-free EVM actions", "Journear paying the network fee"), its error table quotes the users'
  sentences ("Free network fees aren't offered on this network.", …); `docs/partner-start-here.md` says "Gas-free
  actions", "Check in with no network fee" and "once Journear turns free network fees on for your app"; the SDK's
  names are `sendSponsored`, `sponsorship()`, `sponsoredChains`, `HanaSponsorError`, `SponsorshipStatus`, with reason
  names such as `chain_not_sponsored`, `app_not_sponsored`, `sponsorship_paused`, `sponsorship_unconfigured`; the
  API's `sponsorship_paused` error string says "Free network fees are paused for now". `docs/go-live-after-freeze.md`
  keeps its "gas-free action(s)" wording (its glossary's "Relayer" and the phase headings) for the same reason: that is
  the partner-side term, which the Tech Lead decides separately.
  **2026-11-23** ("confirm the batch"): of (1), the term on the page, the tile and its titles, "Gas sponsorship is
  stopped for everyone" and the scoped "affects" line **confirmed by the Tech Lead** (hand-tested); still open: the rest
  of (1) ("gas prices" and "gas price limit", shown only when gas prices are above the limit; "a little ETH for gas",
  on the rarely needed Fill a gap), (2) and (3). (4) is decided (the note below).
- **Note, decided by the Tech Lead 2026-11-23** (the Tech Lead's answers of 2026-11-23 to the coordinator's five numbered questions: "1 yes, 2 leave, 3 yes, 4 yes, 5 leave"; recorded on branch `feat/demo-plain-wording-2`): (4) **yes**, the partner guide says "gas sponsorship" too.
  Built on that branch, partner docs only: `docs/integration.md` (section 8's heading "Gas sponsorship (not live)",
  with the old anchor `gas-free-actions-not-live` kept so links still land; the 0.5.0 upgrade note "gas sponsorship
  for EVM actions (sponsored actions)"; "sponsored action(s)" wherever the feature is named to developers; a sentence
  that developers and staff say "gas sponsorship" while users see a free network fee) and `docs/partner-start-here.md`
  ("Gas sponsorship (sponsored actions, …)", "once Journear turns gas sponsorship on for your app"); the guide's
  section markers in `scripts/lib/pack-check.ts` and `packages/web/test/client/guide-gas-free.test.ts` follow the new
  heading; `docs/go-live-after-freeze.md`'s phase 4 heading "switching gas sponsorship on (gas-free actions)". Kept:
  every sentence users see (the SDK's `userMessage`, "Free network fees aren't offered on this network.", the window's
  "Network fee: Free. Sponsored by {App}.", the sample's "Check in with no network fee"), SDK identifiers, reason
  names, API codes and the `gas-free-errors` anchor. Not changed in this PR, proposed for a follow-up (developer-side
  API `error` strings in `apps/api/src/evm/sponsor.ts`): `sponsorship_paused` "Free network fees are paused for now,
  try again later" → "Gas sponsorship is paused for now, try again later"; `gas_price_too_high` "Network fees are too
  high right now, try again later" → "Gas prices are too high for sponsorship right now, try again later" and
  "Network fees are moving too fast right now, try again shortly" → "Gas prices are moving too fast right now, try
  again shortly"; also the package READMEs partners read (`packages/web/README.md` "never gas-free", "a gas-free
  action", "gas-free actions"; `packages/react/README.md` "the gas-free EVM actions of 0.5.0"; `packages/sodax/README.md`
  "never gas-free"), left because this branch doesn't touch `packages/*` sources or READMEs.


Amends: D843, D853
