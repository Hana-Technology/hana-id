### D1016. The linked-account email-check skip is designed and parked: the gain is small and uneven
- Date 2026-12-10 · Status: **decided by the Tech Lead on 2026-12-10: parked. The design is kept on file; nothing
  is built** · Branch: `docs/linked-match-skip-design` · Docs: `docs/linked-match-skip-spec.md`, `docs/README.md`,
  `docs/roadmap.md` · Follows D1010 (the `hana-match:why-*` diagnostic) and D995 (sign-in step 4).
- **Decision.** A Google sign-in of a member of a linked wallet keeps waiting for the email issuer's `google-match`,
  as today. The design that would let it go ahead (`docs/linked-match-skip-spec.md`) stays on file, marked parked.
  The 300 ms grace for the two NEAR providers' answer (`STANDING_GRACE_MS`) stays as it is.
- **What was measured** (sandbox-dev, build `dc30cb6a`, a returning Google user, two sign-ins). The vault's marks
  were `hana-match:asked`, `hana-match:why-pin-other-root`, `hana-match:waited` both times: the account is a member
  of a linked wallet, so D995's rule made it wait. `verify` 2,423 / 1,032 ms, of which the email check (`matchRtt`)
  1,931 / 582 ms; `standing` 1 to 2 ms. `hana-match:why-slow` did not appear, so the grace was not the cause on
  either sign-in (D1010's second question is answered: no change).
- **Why.** The skip helps only linked accounts on a browser that has signed in before. Going ahead still needs both
  providers' answers (about one round trip), so the gain is about 1.5 s on the first measured sign-in and 0.1 to
  0.3 s on the second, and none when the providers answer after the grace. That is small and uneven beside the
  roughly 6 s wait for NEAR and the MPC, which quiet sign-in (D1009) already hides from the user. The design also
  adds a rule with more parts than D995's, one stored word per browser, and one accepted case of a sign-in without
  its notice.
- **Revisit only if** measurements on real linked users show the wait for the email check is usually well above
  0.6 s. The design then needs its security review and the six decisions of its section 11 first; its section 12
  holds the decision text to file at that point.
- **Rejected.** Building it now: the gain does not pay for the security review and the added rule. Changing the
  300 ms grace: the measurements show it was not what made these sign-ins wait. The design's smaller variant
  (only links made by choice) is parked with the rest; it was not looked at separately.
- Address impact: **none** (nothing is built; the design changes no path and no key derivation).
