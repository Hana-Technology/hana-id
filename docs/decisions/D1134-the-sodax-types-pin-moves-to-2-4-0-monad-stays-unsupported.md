### D1134. The @sodax/types pin moves to 2.4.0; Monad stays unsupported and unnamed
- Date 2026-12-17 · Status: **decided 2026-12-17** (the brief for this branch, relayed by the coordinating session) · Branch: `chore/sodax-types-2.4.0`
- **Decision.** `packages/sodax` is type-checked against `@sodax/types` 2.4.0 (the sample partner's version; the peer
  range moves with it to `^2.4.0`, as the package's rule ties it to the pin), and the
  verified Sodax contracts cite 2.4.0's package files (every address and role re-checked: the same as 2.2.0). Monad
  (chain 143, Sodax relay id 48), new in 2.4.0, is not supported: no name, no coin, no verified contract, no new
  wording. It is handled exactly as any chain Journear doesn't know: the window says "A network Journear doesn't know
  (no. 143)", a test app is refused on it, and a Sodax swap paying out there gets today's red reading for a chain
  Journear can't check. Tests pin each of these against an unknown chain. The reviewed-call entries and the upgrade
  watch's record keep their 2.2.0 sources until the two people of the program review re-read them at 2.4.0.
- **Why.** Naming a chain is a reviewed step (each name checked against the chain's own docs and the registries), and
  nobody has asked for Monad; keeping it unknown changes nothing a user sees. The record's own rule is that only the
  two people change it.
- **Rejected.** Naming Monad now (unreviewed wording and coin); staying on 2.2.0 (the sample partner and Sodax's
  current release are on 2.4.0); updating the reviewed-call sources here (that is the two-person review's to do).
- Address impact: **none**.
