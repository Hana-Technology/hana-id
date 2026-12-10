### D835. The sponsorship allowlist is staff-only, per app and chain, contract and selector, value 0
- Date 2026-11-17 · Status: staff-only allowlist in the manifest decided by the user 2026-11-17; its shape decided
  while building, confirmed by the user 2026-11-17 (exact calldata and `maxDataBytes` added after an audit finding, the
  same day) · Built: as D834.
- Decision: `evm.sponsor.apps` is the only allowlist: `{ app_…: { chainId: [ { address, selectors, label } ] } }`. A
  partner can't add to it: a change is a manifest edit by staff, `gen` and a deploy. At most 8 apps and 8 targets per
  app (across its chains); every app names at least one configured chain, each with at least one target; a target
  once per chain, never the relayer or a delegate; 1 to 8 distinct 4-byte selectors (no "any function", no bare
  value transfer); `label` is staff-facing, 1 to 64 characters with no control or formatting characters. There is no
  value field: sponsored calls carry 0 (core's approval subject refuses any other value). `sponsoredTarget(config,
  app, chain, to, data)` in the API's parser is the lookup the handlers will use (address in any case, the first 4
  bytes of `data`).
- Exact calldata (after an audit finding, 2026-11-17: a selector-only rule accepts trailing bytes the sponsor pays
  for): every target has a required `maxDataBytes` (4 to 8192), so a call's data is always bounded, and an optional
  `exactCalldata` (1 to 8 distinct lowercase whole-byte entries of 4 to 2048 bytes, each starting with one of the
  target's selectors and no longer than `maxDataBytes`; one shared rule, `sponsorCalldataProblem`, in both packages).
  A selector with entries matches only data exactly equal to one of them; a selector without keeps selector matching
  within `maxDataBytes`. The demo's `checkIn()` is `exactCalldata: ["0x183ff085"]`, `maxDataBytes: 4`.
- Address impact: none.

