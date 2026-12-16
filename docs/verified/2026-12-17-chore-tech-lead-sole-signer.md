# Verified on 2026-12-17: `chore/tech-lead-sole-signer`

- `docs/program-review.md`: "Who" and step 3 checked against `isSignedReview` in `packages/core/src/reviewed-programs.ts`: one signer, `PROGRAM_SIGNER` (the Tech Lead); a record naming anyone else or a `second` person is refused; the optional `agentRecheck` note never signs; the core test reads the procedure for the signer's line and for no second person; 494's "Adding a Sodax network" names the Tech Lead as the only signer (D1136; not merged, not deployed)
- `docs/architecture.md`: "Reviewed program calls" checked against the new gate (`PROGRAM_SIGNER`, `agentRecheck`), and the preview's Permit2 list renamed `PERMIT2_PINS_AWAITING_TECH_LEAD` (core, env, web gen-envs, api pages-wrangler and gen-wrangler, deploy-env, the probe; their tests) (not merged, not deployed)
- `docs/operations.md`: "Signing an entry", the upgrade watch's record rule, "Permit2 code hash pins", "Adding a chain to the preview" step 3 and gate A4, "Harmless notes" and the sign-in-first go-live step 3 checked against D1136: the Tech Lead alone signs or re-derives, an agent re-check is a check and not a person; the contract council's two approvals, the passkey removal's and staff four eyes left as they are (not merged, not deployed)
- `docs/security.md`: the reviewed calls' gate (only ProgramReview's own keys), the linked-member rule's merge step and the Permit2 pin lines checked against the code and D1136 (not merged, not deployed)
- `docs/sodax-sdk-integration.md`: the hub-asset line's re-read at 2.4.0 now the Tech Lead's (not merged, not deployed)
- `docs/mainnet-readiness.md`: 7.22's re-derive and owner now the Tech Lead alone; 6.7 (the code-owner setting) left for the Tech Lead to decide (not merged, not deployed)
- `docs/roadmap.md`: the three rows naming a two-person review or pin now name the Tech Lead's (not merged, not deployed)
- `docs/README.md`: the `program-review.md` row checked against the procedure (not merged, not deployed)
- `envs/README.md`: "approvalWindow" `reviewedPrograms` checked against the gate: only an entry the Tech Lead signed counts (not merged, not deployed)
