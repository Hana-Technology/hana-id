### D98. Hana Home: the spec's open questions answered
- Date 2026-10-29 · Status: confirmed by the user, not built; amended by D460, D464, D465 and D466 · Source:
  `docs/hana-home-spec.md` "Confirmed by the user"
- User decisions: Enterprise branded clients kept alive ≥ 2 years after a partner leaves, with a contract right to
  enable shared login at exit (Q3); no opt-out from Home access, Enterprise may choose a quieter listing (Q8); Home
  derives billed to an active partner as their own statement line, Hana pays after exit (Q12).
- Defaults approved: directory only; partner-held clients best effort; `disable_shared_login` delayed (contract
  change); keep a shared client in force; one login opens both chains' export for ≤ 5 min; no re-auth to view;
  "Sign out this device"; coarse device labels; the proposed limits; consent recording fails closed; Home signs in
  with the first shared client; `/home` on `authOrigin`; legal review before mainnet.


Superseded by: `contracts/hana-signer/src/registry.rs`; batch H6: `SetAllowShared {allow:false}`: waits the scope's delay and needs a remaining Google client (D460) (was: `disable_shared_login` turns shared login off at once, with any client left (the contract today; D98 item 4 not built))
Superseded by: `docs/mainnet-readiness.md` 9.11: Hana is an on-chain scope owner from onboarding, with contract wording saying why (D464) (was: D98 item 3: the Enterprise contract lets Hana enable shared login at exit)
Superseded by: `docs/hana-home-spec.md`; batch H2: The list from `scopes.first_session_at`, the wallet directory (D310) as a "your apps" overlay, disclosed in the privacy notice (D462, D466) (was: D98 item 1: Home's discovery is the directory only, no new user index)
Superseded by: `docs/hana-home-h6-design.md` section 3: Dropped: no owner rights over partner scopes; the council note in D464 is history only (D481) (was: D464: Hana is an on-chain owner of every Enterprise scope from onboarding (and D98 item 3's right to enable shared login at exit))
Superseded by: `docs/hana-home-h6-design.md` section 3: Dropped: it stays immediate with no remaining Google client needed; `disable_shared_login` works unchanged; `remove_client` of the last Google client keeps today's rule (D480) (was: D460: turning off shared login waits the scope's delay and needs a remaining Google client (carrying out D98 item 4))
