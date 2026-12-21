### D1193. Solana and Sui mainnet: M7 sample app and three follow-ups, the Tech Lead's answers
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21, the M7 plan's questions and three follow-ups)** · Branch: `docs/d1193-m7-and-followups`
- **Decision.**
  1. **Release order.** Run the COOP check and tag `sdk-v0.9.0` on today's `develop` (3ab7bedae, the sandbox-dev deploy of 2026-12-18) now. Then release `next` to `develop`, and tag 0.10.0 after that deploy. 0.10.0 carries Solana and Sui on mainnet.
  2. **The sample's SDK.** A preview packed from `next`, with checksums. It switches to 0.10.0 once that is tagged.
  3. **When to build.** Now, against recorded data. Screenshots and live checks come after the deploy.
  4. **Routes.** The sample's swap page offers only routes Journear signs. Routes out of Solana and Sui appear as their entries are signed. Swaps also wait on Sodax's answer S1.
  5. **Sui deposits.** The sample signs them itself with `hana.sui.signTransaction`. The add-on stays as decided (D1192 point 5).
  6. **Wallet kit.** Connect and address only on mainnet. Sends stay on test networks.
  7. **Screenshots.** In the sample repo, `docs/screenshots/`.
  8. **Funding.** About $5 of ETH on Base. The demo's own swaps move it to Solana and Sui.
  9. **Sample wording** (exact):
     - a. "Journear signs on Base, Stellar, Solana and Sui."
     - b. A route not open yet: "Not yet."
     - c. "Send at least 0.001 SOL the first time."
     - d. "Sodax may charge a small fee."
     - e. Journear's mainnet demo rule line adds "Solana and Sui" once their first entry is signed.
     - f. The network pickers are labelled "From" and "To".
  10. **Sui Sodax deposits.** Signed only when both the Sui entry and the destination network's entry are signed, the same as Solana (D1192 point 3).
  11. **The Sonic hub manager.** `hubManager` (0x84173cb4dc74686fd15054edc7ade9bd3b66cb77), whose owner is a plain key, can send pause and limit messages to Solana and Sui. The upgrade watch watches its code and owner on Sonic, and any change fails. The plain-key owner is accepted as a known risk, like the Solana rate-limit key (D1192 point 1).
  12. **An expired Sodax swap.** The refusal reason becomes "a swap with no deadline, a past one, or one more than an hour away".
- **Why.** The Tech Lead answered the M7 plan's questions on 2026-12-21 and three follow-ups. The order in item 1 gives 0.9.0 the code `develop` already has, and puts Solana and Sui in 0.10.0, which `next` already requires (`UNRELEASED_SDK_MINIMUMS`). Building now against recorded data and switching the preview to the tag later needs no code change. Offering only routes Journear signs keeps the page from showing refusals. Items 11 and 12 accept or watch risks that Sodax's design carries.
- **Rejected.** Waiting for the 0.10.0 tag or the deploy before building. Offering every route and letting the refusal explain. Adding Sodax deposits to the add-on's Sui provider. Mainnet sends in the wallet kit. Funding each chain directly (over $10 in all).
- Address impact: **none**.
