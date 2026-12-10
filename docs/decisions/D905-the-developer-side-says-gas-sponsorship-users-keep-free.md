### D905. The developer side says "gas sponsorship" (users keep "free network fees"); every animation of the brand's components ends at once when the system asks for reduced motion
- Date 2026-11-24 · Status: item 1 **decided by the Tech Lead** (the words of 2026-11-19 in D879, and the answer "4 yes"
  of 2026-11-23 in D879's note: the partner side says "gas sponsorship" too); the strings below, the
  `delegate_nonce_used` sentence and item 2 **decided while building, to confirm** (the list at the end) · Built:
  `apps/api/src/evm/sponsor.ts` (three `error` strings), `packages/web/src/client/client.ts`, `ethereum.ts`,
  `evm-sponsor.ts`, `user-messages.ts`, `packages/web/src/index.ts`, `packages/web/src/vault/evm-sponsor.ts` (comments
  only), `scripts/pack-check.ts` (a comment), `packages/web/README.md` (the `delegate_nonce_used` sentence),
  `packages/brand/components.css` (the reduced-motion rule), `apps/admin/public/app.css` (its copy, by `sync-brand`),
  `apps/demo/src/style.css`, `packages/web/src/auth/css/home.css` (a comment); tests
  `packages/brand/test/brand.test.ts`, `apps/e2e/tests/home.spec.ts`, `apps/api/test/evm-sponsor.test.ts`; docs
  `architecture.md`, `security.md`, `operations.md`, `go-live-after-freeze.md`, `README.md`, `apps/e2e/README.md`. No
  code, field, route, event or reason name changed; no `envs/` value.
- **1. The words a developer reads.** The Tech Lead's words (D879): "instead of 'free network fees' I think 'gas
  sponsorship' is a clearer term for admin side (you can maintain free network fees for user side as it's likely
  clearer to non-Web3 users for this term)". The admin portal changed then (D879), the partner guide and
  `partner-start-here.md` on 2026-11-23 (D879's note). This entry does the rest: the API's error texts, the SDK's type
  comments and the docs that named the feature "gas-free". The feature is "gas sponsorship", one action of it "a
  sponsored action". Everything a wallet user reads is unchanged.
- **Changed, before → after:**
  1. `apps/api/src/evm/sponsor.ts`, the `error` text of `503 sponsorship_paused`: "Free network fees are paused for
     now, try again later" → "Gas sponsorship is paused for now, try again later".
  2. Same file, `503 gas_price_too_high` (2 places): "Network fees are too high right now, try again later" → "Gas
     prices are too high for sponsorship right now, try again later" (D879's proposed follow-up).
  3. Same file, `503 gas_price_too_high` (2 places: the relayer's `fees_too_low` and a send turned away over its fees,
     where the base fee really did move after the handler read it): "Network fees are moving too fast right now, try
     again shortly" → "Gas prices are moving too fast right now, try again shortly" (D879's proposed follow-up).
  3a. After PR 132's review: the third place, `sendChecked`'s own check against the relayer's floor (`fees.ok &&
     feesTooLow(fees, baseFee)`), said "moving too fast" too, which didn't fit it. `sponsorFees` caps the fee at
     min(2 × base fee + tip, the starting cap), so the floor (9/8 of the base fee) is missed only when the base fee is
     within about 1/9 below that cap: prices too high for sponsorship, not moving. It now reads "Network fees are moving
     too fast right now, try again shortly" → "Gas prices are too high for sponsorship right now, try again later". Its
     retry stays 15 s (the neighbouring above-the-cap case sends 30 s): not plainly wrong, since the base fee can drop
     back under the floor within a block or two, so only the text changed. `apps/api/test/evm-sponsor.test.ts` ("fees the
     relayer's own floor refuses") now holds the text.
  4. `packages/web/src/client/client.ts`, the tooltip of `hana.evm` (shipped in the SDK's types): "Gas-free EVM actions
     (not live yet): …" → "Gas sponsorship for EVM actions (not live yet): …".
  5. `packages/web/src/client/evm-sponsor.ts`, the tooltip of `SponsoredCall`: "One call of a gas-free action: …" →
     "One call of a sponsored action: …"; of `EvmSponsorProviderErrorData`: "… when the gas-free action fails" → "… when
     the sponsored action fails".
  6. Source comments (in the SDK's source maps, not its types): `client.ts` "hana.evm (gas-free EVM actions, not
     live)" → "hana.evm (gas sponsorship for EVM actions, not live)" and "the same gas-free actions, never a
     transparent sponsoring" → "the same sponsored actions, …"; `ethereum.ts` "over the gas-free actions only" → "over
     the sponsored actions only", "---- EIP-5792: the gas-free actions as batches ----" → "… the sponsored actions as
     batches ----", "the calls as one gas-free action" → "… one sponsored action"; `evm-sponsor.ts` "a page asks for a
     gas-free action by name" → "… a sponsored action by name", "whether the action is free today" → "whether the
     action is sponsored today"; `index.ts` "`hana.evm`: gas-free EVM actions" → "`hana.evm`: gas sponsorship for EVM
     actions"; `user-messages.ts` "(gas-free EVM actions: the vault's …" → "(gas sponsorship for EVM actions: …";
     `vault/evm-sponsor.ts` names the renamed architecture heading (item 8); `scripts/pack-check.ts` "the gas-free
     section's EIP-5792 sample" → "the gas sponsorship section's …".
  7. `packages/web/README.md` (shipped in the SDK's tarball), Errors, new sentences after the NEAR refusals, as worded
     after PR 132's review: "`delegate_nonce_used` from the relay: nothing was sent. This nonce, or a later one, was
     already used (another tab, an earlier try, or this same action sent before). Check whether the call already ran;
     if not, build a new delegate action with a nonce above `data.accessKeyNonce` and ask the user to approve it." (The
     first version said "already used that delegate action's nonce", which is too narrow: the relay refuses any nonce at
     or below its floor, the highest it relayed or the chain's key nonce. What the code does: `apps/api/src/near/relay.ts`
     refuses a nonce at or below the key's floor before any send, answering the floor as `accessKeyNonce`, and answers a
     copy of an action it already sent the same way; D889's note.) The partner guide's NEAR table already had the row.
  8. `docs/architecture.md`: the heading "Gas-free EVM actions: the vault and the SDK (…)" → "EVM gas sponsorship: the
     vault and the SDK (…)". No link uses its anchor, but the "Popup every time" row of the same file named it in words
     ("see "Gas-free EVM actions: the vault and the SDK""); that row now names the new heading (missed at first, found
     in PR 132's review).
  9. `docs/security.md`, the sponsored action's account read: "When a gas-free action is prepared" → "When a sponsored
     action is prepared".
  10. `docs/operations.md`, the relayer's stop: "until then users can't get free network fees" → "until then gas
      sponsorship is stopped for everyone" (the staff words D879 uses).
  11. `docs/go-live-after-freeze.md`: phase 4's row "Switch EVM gas sponsorship (gas-free actions) on" → "Switch EVM
      gas sponsorship on"; "a way to try a gas-free action on a real site" (row and phase text) → "… a sponsored action
      …"; the glossary's "Relayer: … pays the network fee for a user's gas-free action" → "… a user's sponsored action";
      "## Phase 4: switching gas sponsorship on (gas-free actions)" → "## Phase 4: switching gas sponsorship on"; "###
      4.15 The first gas-free action, by hand (you)" → "### 4.15 The first sponsored action, by hand (you)"; "the
      gas-free check-in card comes with a later package" → "the demo's check-in card comes with a later package".
  12. `apps/e2e/README.md`: "Gas-free EVM actions (D838, …)" → "EVM gas sponsorship (D838, …)".
  13. `docs/README.md`, the `integration.md` row: "gas-free EVM actions, their limits and every refusal" → "gas
      sponsorship (sponsored EVM actions, not live), their limits and every refusal", as the guide's section "Gas
      sponsorship (not live)" says (after PR 132's review).
- **Not a breaking change:** every `code`, `data.reason` and field is as it was; the SDK's own error messages are
  unchanged (only comments changed there). Nothing matches on the changed texts: `git grep` finds the three API texts
  only in this file's history; the vault reads the API's `code`, never its `error` text (`vault/evm-sponsor.ts`), so
  no user ever sees them; the sample partner repo matches only its chain readers' messages (`BUSY_TEXT`); the guide
  tells partners to match on `code` and `data.reason`, never on text.
- **Left as they are, and why:**
  1. Everything a wallet user reads (the Tech Lead's rule): the SDK's `userMessage` sentences and the vault's
     `SPONSOR_TEXT` ("Free network fees aren’t offered on this network.", "Journear’s free network fees for this app
     are used up for today. Try again tomorrow.", "Free network fees aren’t available for your account right now. Try
     again later.", "This action is too big for free network fees.", "Free network fees are paused right now. Try again
     later."), the NEAR relay's "Journear’s free network fees are used up for today. Try again tomorrow."; the window's
     "Network fee: Free. Sponsored by {App}." and its one-time setup line; the hosted demo's card ("Try an action with
     no network fee", its intro and notes); the stamps site; emails. Where a partner doc quotes them (the guide's error
     table, its "What users see", `partner-start-here.md`'s "Check in with no network fee" and "they see a free network
     fee", the guide's "it turns on free network fees for their account", which retells the window's setup line) the
     quote stays.
  2. **Reader unclear:** the SDK's `NOT_OFFERED` ("Free network fees aren’t offered on this network.",
     `packages/web/src/client/evm-sponsor.ts`). It is the developer's `message` of the SDK's own refusal for a chain
     the build doesn't sponsor, but it is also that reason's `userMessage`, the vault answers the same refusal with the
     same words as its `message`, and `packages/web/test/auth/plain-words.test.ts` treats it as the SDK's one user
     sentence. Changing only the SDK's copy would give one refusal two `message`s depending on where it was refused.
     If wanted: "Gas sponsorship isn't offered on this network." as the SDK's `message` only, the `userMessage` kept.
  3. Not the old term: the SDK's developer message "calls[i].value must be 0: Journear pays network fees only for calls
     that send no ETH" and the tooltips "The chains Journear Passport pays network fees on …", "Runs `calls` … with
     Journear paying the network fee", "Whether Journear pays network fees for this app on `chainId` right now": they
     say plainly who pays; kept.
  4. The NEAR relay's "gasless" (the SDK's `near.ts`, the READMEs, the guide's "gasless calls", "a relayed action's
     free fee only in the details", the stamps README): a different feature, deliberately not called gas sponsorship
     (D879, item 4).
  5. Names, not prose: the files `gas-free-card.ts`, `demo-gas-free.spec.ts`, `guide-gas-free.ts`; the ids `#gas-free…`
     and `GAS_FREE_TEXT`; the guide's anchors `gas-free-actions-not-live` and `gas-free-errors`; the window's CSS class
     `fee-free`; the plain-words lists' `'gasless'`.
  6. Internal comments and READMEs that call the demo's card after its file ("the gas-free card", "the gas-free check-in
     card": `apps/demo/src/*.ts`, `apps/demo/README.md`, `apps/e2e/src/*.ts`, the comments of `apps/e2e/tests/*.spec.ts`,
     `apps/e2e/partner/app.ts` "Gas-free EVM actions (D838)", `apps/e2e/README.md`'s demo card paragraph,
     `docs/operations.md`'s "Trying the gas-free check-in by hand on the local stack" and its card line): read only by
     Journear's engineers and tied to the file names; renaming the prose and not the files would make them disagree.
  7. **Outside this repo:** the sample partner repo's README and `src/hana/sponsor.ts` say "gas-free actions" and cite
     the guide's old section name "Gas-free actions" (now "Gas sponsorship (not live)"). Not touched here.
  8. The SDK's `delegate_nonce_used` `userMessage` (D889's note proposes a tighter sentence): users read it.
- **2. Reduced motion in the brand package.** What moves: nothing in the logo (the mark, wordmark and lockup files
  and `markSvg()` are plain filled paths with no `<animate>`, style or script; the package has no motion in code). All
  of it is in `components.css`: the button, login provider and icon field spinners (`jp-spin`, 0.7 s, for ever), the
  loading placeholder (`.jp-skel`, 1.4 s, for ever), the radio's dot, the toasts coming and going and their 5 s bar, the
  modal's rise, the error's fade, the field's shake, the tag and list fades, the save bar's rise, and about 25
  transitions (buttons, inputs, toggles, tabs, cards, choice cards, rows, the progress bar, the strength meter, the
  slider). The package already had a rule from the design system, but it reached only elements with a `.jp-*` class
  (not the spinner inside a button, the radio inside `.jp-check`, the toggle's knob, the toast's bar, the progress
  bar's fill), only some `::before`/`::after`, and it shortened animations that repeat for ever without stopping them,
  so they flickered (PR 116's review found it on Passport Home in Firefox and WebKit; Home stopped its own placeholders).
  **Decision:** the rule now covers every `.jp-*` element, everything inside one, and their `::before` and `::after`
  (12 selectors), and ends each animation and transition at once: 0.01 ms, run once, no delay; the slider's thumb in a
  rule of its own (a browser that doesn't know `::-webkit-slider-thumb` drops only that one). A spinner is a still ring,
  the placeholder a still bar, nothing slides or fades. "End at once" rather than "remove": a piece that animates into
  its final look still gets there, and code that waits for an animation to end still hears it (none of the consumers
  does today; the stamps site's own art has its own rule). Under reduced motion a toast's 5 s bar is empty from the
  start; the toast still closes on its own timer.
- **The consumers** (each imports `components.css`; the admin portal holds a copy made by `sync-brand`, re-run here):
  the approval and sign-in windows and Passport Home (`packages/web`: their own modal rise, placeholders and tab
  transitions already stop; the tab scroll is smooth only without reduced motion), the partner console (its own rule
  for everything), the admin portal (its nav links' own rule; its `.jp-toast .bar` duration isn't marked important, so
  the rule wins), the stamps site (its own rule for all its art), the demo (its spinners had a rule; its results' fade,
  `.result` with the brand's `jp-fade`, had none: it sits inside a `.jp-card`, so the brand's rule now reaches it, and
  the demo's own rule names it too). None adds motion back; no consumer has SVG animation.
- Tests: `packages/brand/test/brand.test.ts` holds the rule's 12 selectors and its declarations, the thumb's rule, and
  checks that every rule in `components.css` that animates or transitions is a `.jp-*` element or inside one with a
  covered pseudo-element (over 30 rules; the three that repeat for ever, two spinners and the placeholder, among them), and that the logo files and
  `markSvg()` carry no animation, style or script. `apps/e2e/tests/home.spec.ts`, the test that already emulates
  reduced motion, now also builds a `.jp-btn` spinner and a `.jp-check` radio in Home and checks the spinner runs once
  in under 1 ms and the radio's `::after` too, and that the spinner turns for ever again without reduced motion (all
  three browsers; with the old rule it fails in all three). `packages/web/src/auth/css/home.css`'s comment on Home's own
  placeholder rule now says the brand's rule no longer keeps the repeats; Home's rule is kept. The admin's `gen-wrangler` test holds its copy to the brand.
- Rejected: `animation: none` (a piece whose final look comes from its animation would stay at its first frame, and
  code waiting for an animation's end would wait for ever); a rule per component (the next component would be missed);
  removing the consumers' own rules (they still cover their own classes).
- Address impact: none (no path, key or derivation changed).
- To confirm: (1) the API texts 1 to 3, in particular "Gas prices are too high for sponsorship right now" (2 and 3
  go beyond "free network fees": D879 proposed them); (2) "a sponsored action" as the name of one action in the docs
  (items 9 to 11) and "Gas sponsorship for EVM actions" in the SDK's tooltips; (3) the `delegate_nonce_used` sentence;
  (4) `NOT_OFFERED` left as the user's words (left 2); (5) the demo card's internal name left (left 6) and the sample
  repo left (left 7); (6) the reduced-motion rule: everything inside a `.jp-*` element, ended at once rather than
  removed, the toast's bar empty under reduced motion; (7) **for the Tech Lead, behaviour not changed:** under reduced
  motion a spinner becomes a still three-quarter ring. Where it is the only sign that something is happening (the
  partner console's sign-in button while it works, `apps/console/web/src/pages/SignIn.tsx`, and the email sign-in
  test's button, `apps/console/web/src/pages/app/EmailLogin.tsx`), a long wait can look stuck. The other choice is to
  keep loading spinners moving under reduced motion, slower or as a gentle pulse, and stop only the rest; (8) item 3a,
  "too high for sponsorship" with its 15 s retry kept.
- Note 2026-11-24 (D906): **answered by the Tech Lead** ("confirm all"): (7) reduced motion: the loading spinners now
  fade slowly instead of standing still (built in D906, which amends item 2's still ring); and the two developer
  messages reworded to "Gas prices are too high for sponsorship right now, try again later" (text 2 and item 3a) are
  confirmed. Still open: (1) for texts 1 and 3 ("Gas sponsorship is paused for now", "Gas prices are moving too fast
  right now"), (2) to (6), and in (8) item 3a's 15 s retry.
- Not verified: a real device with its own reduced-motion setting (only Playwright's emulation, in Chromium, Firefox
  and WebKit); the slider's thumb (no page uses `.jp-slider` today); nothing deployed.


Superseded by: `packages/brand/components.css` (and its admin copy by `sync-brand`), `apps/demo/src/style.css`, `apps/stamps/src/ui.css`: The loading spinners stop turning and fade slowly instead: opacity between full and 0.6, 2 s a cycle, ease-in-out, for ever (`jp-spin-pulse`); everything else still ends at once (D906, the Tech Lead 2026-11-24) (was: D905 (item 2): under reduced motion a loading spinner stands still (a still three-quarter ring), as every other animation of the brand's components ends at once)
