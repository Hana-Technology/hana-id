### D1177. Solana mainnet sends in the staff demo: the any-app rule, one network value, the test-send tie, the proof at signing
- Date 2026-12-18 · Status: **engineering choice while building M3d** (the M3 plan's sections 1.6 and 4; the Tech Lead's D1170 and D1173 answers; switch-on stays the Tech Lead's) · Branch: `feat/solsui-mainnet-m3d-vault-solana`
- **Decision.**
  1. **The port opens Solana `mainnet`** (`isSolanaNetwork`, the approval context's guard and `mainnetOfRequest`
     together; `solsui-mainnet-pins.test.ts` gates 2 and 5 rewritten on purpose, with a test that the three agree for
     every name). Sui's stay shut until M3e.
  2. **An any-app rule in `approvalSubject`** (`solanaMainnetAllowed`), before the bytes are read: a Solana mainnet
     request goes on only with the build's `solanaMainnet` rule and either a test app under the fresh staff switch or
     the early check (`mainnetDeferred`, which `sign()` repeats in full). Else `mainnet_not_allowed` with
     `TEST_APP_NETWORK_RULE`'s words (the plan's section 7, option A: an existing line). A live app, a production build
     and a mainnet env with one provider are refused here, through the port, before `checkSolanaNetwork`'s 4200.
  3. **The vault's rule** (`solanaMainnetRules`) needs a demo build, the env's `solana.mainnet.demoSends` flag (new,
     schema `true` only, inside the mainnet block; `HanaEnv.solanaMainnetSends`; `sui.mainnet.demoSends` added for
     M3e, read by nothing yet) and the test-send check's view in place (`solanaTestSendWired` checks only that the
     mainnet view is built and was not refused at start-up; it doesn't prove `checkSolanaNetwork` calls
     `withMainnetCheck`, which a vault test pins in the same build whose rule is on). No manifest sets the flag.
  4. **One network value**: `sign()` reads the subject's context once; the provider check, the ask again before
     signing and the signer all take it, never the request again.
  5. **The mainnet path gets the mainnet view's checks twice** (before the popup, and again before the key is used,
     `recheckSolanaMainnet`), and a view refused at start-up fails closed for mainnet too
     (`solana_mainnet_check_unavailable`), as for devnet.
  6. **A mainnet USDC send needs the window's mainnet check** (`solanaMainnetPreview`), else `solana_token_check_off`.
  7. **The event's wallet proof is made at signing**, in the same `withChainKey` call as the signature, and handed back
     as public bytes for the report only (not stored with the session, not sent to the page). It proves only that the
     session controls the Solana address: it is not tied to the transaction or its signature, and the event's
     `usdMicros` is the vault's own word.
  8. **Switch-on order:** `demoSends` also waits for M3g's window pieces (the setup-fee hold, the balance line, the
     end-to-end test) and, for Sui, M3e.
- **Why.** The plan's narrowest change that makes a Solana mainnet send signable in the staff demo and nowhere else: each section 4 gate refuses alone (hand mutations in the PR), PR 557's review asked that the staff-demo scope of the one-provider view be pinned by test and its 4200 cases be tested through the port, and PR 558's that the ask again and the start-up refusal cover the mainnet path.
- **Rejected.** Putting the rule only in the D39 block (it runs for test apps alone, so a live app's request would pass); reading the network from the request at each step (a hostile page could race it); storing a Solana proof at login (every session would carry it); a new refusal line for the mainnet-off case (none approved; the existing test-app line is the plan's option A). The window's network label for a mainnet send, at first left for M3g, was built in this branch after the review (D1178). Not done here: Sui (M3e).
- Address impact: **none**.
