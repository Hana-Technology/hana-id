### D625. `GET /v1/home/config` says whether email sign-in is open
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `apps/api/src/home/config.ts`
- Decision: `emailSignIn` is true only with an email issuer in the env and `("email", "hana-home")` in force on the exit list (the rule `homeGate` applies). The page offers "Continue with email" only then; an older API reads as off.

