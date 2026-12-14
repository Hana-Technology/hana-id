### D1062. Passkey linking piece 5: an env with passkeys needs an email issuer, and a stolen backup's repeated Keep is a written limit
- Date 2026-12-14 · Status: **decided by the Tech Lead, 2026-12-14 (D1059 answers 8 and 9); built on this branch, not merged, not deployed; no manifest has the `passkey` block** · Branch: `feat/passkey-link-piece5` · Relates to D1059, D1045, D1048, D1037, D961
- **Decision.** Two parts.
  1. **A manifest with a `passkey` block must have `emailIssuer`** (`packages/env` `passkeyEmailIssuerProblem`, in
     the manifest schema, so `gen` and `deploy:prepare` refuse such a manifest). The vault refuses a backup of a
     passkey wallet when the sign-in window has no channel for the member's notice (D1045 point 6), and a Google
     sign-in has that channel only through the env's email issuer. The rule keeps that refusal unreachable; the
     vault's refusal stays as the backstop. Every checked-in manifest still validates (sandbox-dev has an issuer and
     no `passkey` block).
  2. **A stolen backup's repeated Keep is accepted and written down** (`security.md` "A stolen backup can Keep again
     and again"; playbook `passkey-removal-disputed`, step "If the removal keeps being stopped"; `operations.md`
     "Removing a passkey: the API's part"). Any active sign-in may stop a removal as often as it is asked. When the
     owner has lost the passkey and holds one backup, and a thief holds the other, nothing inside the wallet ends it:
     a backup can't remove a backup, and the owner's backup becomes the acting root only once the removal is in
     force. The owner still opens the wallet; the answer is to move the money to a new wallet. No contract change.
- **Why.** The refusal's cost is the worst in the product (a person who lost the passkey finds their backup opens
  nothing), so it must not be reachable where passkeys are on. A Keep only keeps things as they are, and whoever
  holds an active backup already opens the wallet and holds its key; limiting Keep would need a contract rule and
  would hand the same power the other way (a thief asking for removals the owner may not stop).
- **Rejected.** A follow-up channel for every Google sign-in in a passkey build (a new window mode for a state no real
  env is in). A contract limit on how often a removal may be stopped (above).
- Address impact: **none**.
