# Verified on 2026-12-21: `chore/watch-off-drpc`

- `docs/operations.md`: the reviewed-programs watch's provider table (Sonic's spare, Polygon's and Ethereum's second provider now Tenderly's public gateways, dRPC's hosts named as the earlier ones) and the D1188 residual line, checked against scripts/lib/reviewed-programs-record.ts and by reads that day from each new host: chain id, block number, and at a block 20 behind the head the same block hash as PublicNode, plus on Polygon and Ethereum the same Asset Manager code length and EIP-1967 implementation slot; the probe's examples checked too, none puts dRPC first (not merged, not deployed)
- `docs/security.md`: the watch's "Who the check trusts" line, the same change and checks (not merged, not deployed)
