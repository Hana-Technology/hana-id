### D191. A weaker signer policy, and the order to change the pins around a policy upgrade
- Date 2026-11-02 · Status: confirmed by the user (2026-11-02); built (`feat/email-login-5`, `pins.ts`
  `policyFindings`), deployed on sandbox-dev 2026-11-02 · Source: build of
  `docs/email-login-spec.md` "Watchdog" ("critical on any difference, pause on a weaker policy") and "Signing key
  (staged)" ("Level 1 adds `cosign: […]` and `required: 2` before its upgrade executes")
- **This overrides `docs/email-login-spec.md` line 867** ("Level 1 adds `cosign: […]` and `required: 2` before its
  upgrade executes"): the pinned `required` is raised only **after** the upgrade executed. The spec is history and is
  not edited.
- Decision: the pins are compared with `get_issuer("email")` / `get_self_issued("email")` (signers, `required` and
  `overlap_until_ms`; kids are judged per key). The chain's policy is **weaker**, and the watchdog pauses with a
  critical `signer_policy_mismatch`, when its `required` is below the pinned one, when it lists a signer the pins
  don't, when email keys are active with no signer policy at all, or when an overlap with the previous policy lasts
  longer than the contract's `POLICY_OVERLAP_MS` (10 min) plus one run interval (5 min): a `migrate` could otherwise
  keep a weaker previous policy (say 1-of-1) valid indefinitely, and `get_self_issued` shows only the end time, not
  the previous policy. An email issuer on chain with nothing pinned, or a pre-v3 email issuer, is also a critical
  `signer_policy_mismatch` (no pause). What a planned change passes through, none of it weaker, is a **warning**
  `signer_policy_transition` (no page, no pause, review L5): a pinned signer the chain doesn't list yet, the
  `set_issuer` → `mark_self_issued` gap with no key, a higher `required` on chain, an overlap of normal length. So the
  operator changes the pins around a policy upgrade in this order: pin the new signer's keys (with the current
  `required`) before the upgrade executes, raise the pinned `required` after it executed; replacing a signer: pin the
  new id first, drop the old id after. The governance diff's `email_signer_policy` includes `overlap_until_ms`.
- Why: the spec's literal order (pins at `required: 2` while the chain is still 1-of-1 for the upgrade's 72 h) would
  read as a weaker chain policy and pause every login for the whole wait. Pinning the new keys first is what matters
  (migrate installs them active at once, and an unpinned active key pauses).
- Rejected: no pause on policy at all (the spec asks for it); pausing on any difference (the planned transitions
  above would pause); a critical page for the transitions (it would repeat for the upgrade's 72 h).
- Contract note (not changed): `get_self_issued` exposes `overlap_until_ms` but not the previous policy's signers and
  `required`; a view that also returned them would let the watchdog judge the overlap's policy itself instead of only
  its length.

