### D1214. USDT bridge: Base and Arbitrum ends, direct moves, names and one switch-on
- Date 2026-12-21 · Status: **decided** (the Tech Lead, 2026-12-21) · Branch: `docs/d1214-usdt-bridge-answers`
- **Decision.** Amends D1204 on the USDT bridge, in five answers.
  1. Base's and Arbitrum's USDT join the demo, each only once the Tech Lead has checked its issuer page. A network whose page is missing has no USDT.
  2. USDT may also move directly between Base and Arbitrum, with no Sonic leg (any two listed members of the USDT vault, as USDC has it).
  3. The window calls Arbitrum's USDT "USDT", as Sodax's SDK shows it, not "USD₮0" as its contract says.
  4. The window says "Move USDT to Sonic" and "Move USDT to <network>".
  5. The first Sonic switch-on waits for USDT, so everything goes on together, as D1204 said. It now also waits for the issuer pages of three USDT tokens: Sonic's, Base's and Arbitrum's.
- **Why.** The USDT vault on Sonic runs the same code as the USDC vault, but the demo has no USDT on Base or Arbitrum, so the bridge has no other end until they join. One switch-on keeps D1204's plan simple for partners. A direct Base to Arbitrum move matches how USDC works.
- **Rejected.** Not the recommended choices, taken on purpose: (2) Sonic-only USDT, the recommendation, was set aside for direct Base to Arbitrum moves; (3) the name "USD₮0", the recommendation (D1204 round 2: names as contracts say them), was set aside for "USDT"; (5) shipping the USDC bridge first and USDT later, the recommendation, was set aside, so the switch-on waits for USDT and its three issuer pages. Also rejected: Arbitrum's USDT only, and no new USDT at all (bridge stays USDC only).
- Address impact: **none**.

Amends: D1204
