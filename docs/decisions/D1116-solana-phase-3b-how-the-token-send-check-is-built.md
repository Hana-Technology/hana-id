### D1116. Solana phase 3b: how the token-send check is built
- Date 2026-12-16 · Status: **decided by the builder within D1113 (implementation choices; point 8 records an accepted gap)** · Branch: `feat/solana-token-send-check`
- **Decision.**
  1. The hold: `WindowPreview` gains an optional `holds()`; `approve-page.ts` sets Approve's `disabled` to
     `!armed || held()` and `approvePressed` refuses a press while `held()` (a throw counts as held). Only the token
     check implements it, so every other preview is unchanged.
  2. The gate: `vault.ts` `solanaTokenRules` sets `SubjectRules.solanaTokenSends` (D1115 point 5) in both `refuseEarly`
     and `sign`, only where the build has `solana` and `solana.preview`. The window picks the token check for every
     decoded `send: 'token'`, with or without providers (without: "couldn't check", Approve off).
  3. Limits: 12 s for the check, 8 s for Approve's re-check. The re-check (a result older than 10 s) runs the whole
     check again, and the press goes through only when `sameTokenCheck` says the same and it doesn't hold.
  4. What the two providers must agree on is facts, not bytes: the verdict, the setup fee, whether the account is new
     and the recipient's kind, plus the user's own SOL and token accounts byte for byte. Genesis is asked on every check
     (D1109 point 3). One retry at the later slot, then "didn't agree".
  5. The order: a recipient both readings call a mint or token account is red (lost) before anything can turn it into
     "couldn't check"; the recipient's own `preTokenBalances` entry, which a node always lists, is allowed (PR 472's
     review).
  6. An off-curve recipient with no account, or an empty System one, is amber ("This isn't a normal wallet"), like a
     multisig or a program's account; only a mint or token account is red.
  7. The setup-fee row names the listed token's symbol; an unlisted mint reads "token".
  8. "Would fail" leaves Approve on (amber, as for a plain send; the plan's 3.2), with no exact-change check and no
     setup-fee row. **Accepted gap:** a send that fails now but lands later (the user's token account funded in
     between, say) can charge a setup fee the user wasn't shown, up to the Rent minimum for 165 bytes. Recorded in
     mainnet-readiness row 7.29, to decide before mainnet.
- **Why.** In a build with providers the window's hold is the only stop before a signature (D1115 point 5), so it must
  hold in every state and be checked on the press too. Facts agree across providers whose byte encodings differ.
  Lost first because a recipient that is a token account always has its own balance entry, and "couldn't check" there
  would offer "Check again" for a send that can only lose the tokens. Holding on "would fail" would block sends whose
  failure costs only the network fee; the plan chose amber.
- **Rejected.** Only greying the button (a stale event or script could still press it); a constant setup fee (rent
  can change); comparing raw simulation answers (providers' encodings differ); red for every off-curve address (a PDA
  wallet is a real recipient); a cached genesis per page (D1109 point 3); refusing any extra `preTokenBalances` entry
  (it turned a lost recipient into "couldn't check").
- Address impact: **none**.
