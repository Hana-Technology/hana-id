### D431. Key export on non-testnet manifests: D41 stands until a decision before mainnet
- Date 2026-11-06 · Status: **confirmed by the user 2026-11-09: D41 stands for mainnet.** Key export stays mandatory
  and partners can't switch it off (no Privy-style partner switch), since it's a user's only exit if Hana fails ·
  Source: the 2026-11-06 brief asked to leave export off for non-testnet manifests and decide production behaviour
  before mainnet
- Decision: no gate was added. D41 (confirmed by the user) already says export is mandatory and partners can't
  disable it, and the manifest schema accepts only `network: testnet`, so no non-testnet manifest can exist today.
  Whether D41 stands for mainnet, or a Privy-style partner switch is wanted, was `docs/mainnet-readiness.md` 1.18
  (answered 2026-11-09: it stands; no partner switch and no gate are built).
- Why: a gate would contradict a confirmed decision and be dead code today.

