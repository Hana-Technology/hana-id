### D1079. ownAddresses stays out of the approval digest
- Date 2026-12-15 · Status: **decided while building; confirmed by the Tech Lead 2026-12-16 (relayed via the hana-id-decisions session: "yes, keep it as built")** · Branch:
  `feat/sodax-own-addresses`
- **Decision.** The `ownAddresses` field the vault sends beside a Sodax swap or bridge (Sodax rows piece B) is not
  part of the approval digest (`hana-id/approve/v1` binds id, kind, chain, address, origin, context and bytes,
  unchanged). Instead, the window's validator (`isOwnAddresses`) refuses the whole message unless
  `ownAddresses[signing chain]` equals the request's `address`. That is the address the digest binds, and the vault
  checks the same before sending.
- **Why.** The equality ties the signing chain's half to what is approved. The other chain's address only ever
  decides what the window shows (piece C's rows), never what is signed, and a vault that lies about it is a
  compromised vault, which is out of scope as before. Putting the field in the digest would change the digest of
  every Sodax request and make older and newer bundles disagree on what was approved during a deploy.
- **Rejected.** A new digest version that binds both addresses: more change, a bundle-mix break, and no gain against
  any attacker in scope. No equality check at all: the field could then disagree with the approved account.
- Address impact: **none**.
