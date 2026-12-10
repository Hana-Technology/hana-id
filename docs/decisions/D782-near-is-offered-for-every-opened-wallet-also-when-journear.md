### D782. NEAR is offered for every opened wallet, also when Journear has no NEAR account on record for it
- Date 2026-11-12 · Status: decided while building 2026-11-12, confirmed by the user 2026-11-12 · Built: `home-export.ts` (the third button is always there once open); tests "an account Journear has no NEAR record of … still opens, with no mismatch"
- Decision: the NEAR key comes from the same PRK as the other two, so every wallet has one whether or not an SDK 0.4.0 session ever recorded it (D755). The section shows and offers it in both cases; a NEAR account on record is compared with the wallet's own (D758) and a difference is said or stops the move under D582/D601's rules, while a missing NEAR record compares nothing, as for the other chains. The app's page above keeps saying there is no NEAR account on record from the listing; the section's own row is the wallet's.
- Rejected: offering NEAR only where a NEAR account is on record (it would hide a key the user owns, and a purged directory, the case Passport Home exists for, has no record at all).
- Address impact: none.

