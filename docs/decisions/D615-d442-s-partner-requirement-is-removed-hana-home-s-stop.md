### D615. D442's partner requirement is removed; Hana Home's stop replaces it
- Date 2026-11-10 · Status: built on `feat/hana-home-h9` (`docs/integration.md`); **confirmed by the user 2026-11-10** · Carries out D442's amendment
- Decision: `docs/integration.md` no longer requires an app with auto-approve and email sharing to offer a "Manage email sharing" control; it says users can stop sharing in Hana Home, and that a control calling `requestEmailSharing()` is still welcome.
- Gap: Hana Home reaches users only once it is deployed and linked (H12). Until then a user of an app whose signing is all auto-approved has only the partner's control. **Recommendation:** keep the removal (the plan asks for it in H9) and deploy H9 before any partner turns on email sharing with auto-approve; or keep the requirement until H12 if that can't be promised.
- **Amended 2026-11-10 (after H9's security review); confirmed by the user 2026-11-10:** the requirement stays. `docs/integration.md` keeps "Required if you use auto-approve" (the D442 amendment) until H12 has deployed Hana Home and linked it from Hana's own surfaces: users whose signing is all auto-approved never see Hana's popup, so until then they have no route to Home. H12 removes the requirement (recorded on H12 in `docs/hana-home-build-plan.md`). The H9 branch's removal was reverted.
- Address impact: none.

