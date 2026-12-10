### D748. What is submitted: the whole repository; NEAR is the judged integration; Stellar, EVM and Sodax disclosed
- Date 2026-11-11, rewritten 2026-11-13 · Status: **decided while building, to confirm; 2026-11-12: not confirmed as
  first written; 2026-11-13: the Tech Lead: the whole repository is submitted, NEAR is the judged integration, and
  Stellar, EVM and Sodax are disclosed as other chains** · Built: `README.md` "What is judged, and the other chains"
  and "Tracks", `docs/hackathon.md` "Other chains" and "Tracks, against their prompts"
- Confirmed by the user 2026-11-13.
- Decision: the submission is the repository as a whole. What is judged (Q-002: "Only the NEAR integration built in
  the window is judged") is the NEAR integration: the `hana-signer` contract (on-chain token checks, the scope
  registry, sessions, the CKD call, governance), the browser's CKD decryption, the NEAR wallet and its signing, the
  meta-transaction relay, the wallet directory's NEAR rows, the guestbook, the demo's NEAR card, Passport Home's NEAR
  key and the admin's relay tile. The Stellar and EVM wallets and `packages/sodax` are disclosed as other chains,
  built in the same window, not NEAR work. Tracks proposed: `realworld`, `games`, `open`, each with what the demo shows
  and what its prompt asks that this build does not do (no stablecoin on NEAR; every NEAR signature opens Journear's
  window, so the games prompt's "no wallet popups" is not met); the team picks the tracks for the form.
- Why: the rules judge the NEAR integration and ask for honest disclosure; claiming more would fail the screening's
  "does what the README says".
- Address impact: none.

