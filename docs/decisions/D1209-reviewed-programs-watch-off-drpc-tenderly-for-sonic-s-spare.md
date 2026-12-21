### D1209. Reviewed-programs watch off dRPC: Tenderly for Sonic's spare, Polygon and Ethereum
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21); built on `chore/watch-off-drpc`** · Branch: `chore/watch-off-drpc`
- **Decision.** `check-reviewed-programs` reads no dRPC host. Sonic's third provider (the spare, D1188) is
  `sonic.gateway.tenderly.co`; Polygon's second is `polygon.gateway.tenderly.co`; Ethereum's second is
  `mainnet.gateway.tenderly.co`, all operator "Tenderly", beside Sonic Labs and PublicNode as before. Amends D1131
  point 5 (dRPC as the second operator on Polygon and Ethereum) and D1188 point 1 (the dRPC spare).
- **Why.** On 2026-12-21 dRPC's free tier rate-limited the office IP for several minutes, which broke a live sign-in on
  sandbox-dev (its NEAR fallback is dRPC); the watch was the largest dRPC user among the scripts agents run (about 50 to
  100 mainnet reads a run). Tenderly's keyless gateways answered that day with the same block hash as PublicNode (and,
  on Polygon and Ethereum, the same Asset Manager code and implementation slot), and dRPC was itself a gateway that may
  route to PublicNode.
- **Rejected.** `polygon-rpc.com` (refused: its backing key disabled); `eth.llamarpc.com` (HTTP 525); OnFinality's and
  Ankr's public Sonic and Polygon endpoints (rate-limited or keyed); Blast API (shut down); `1rpc.io` (a relay to other
  node providers, so no independent operator); `cloudflare-eth.com` answered and stays a candidate for Ethereum, but
  one second operator for all three chains keeps the record simpler.
- Address impact: **none**.

Amends: D1131, D1188
