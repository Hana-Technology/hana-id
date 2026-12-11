# Verified on 2026-12-11: `feat/passkey-p5c-home`

- `docs/api.md`: Home's gate, `POST /v1/home/login`, coverage, Home's name writes, Home's removal cancel and `PASSKEYS` checked against `apps/api/src/home/` and `home-passkey.test.ts` for a passkey Home sign-in (P5-c, D1032), with the security review's fixes: a removed passkey refused per scope, the daily share, the gate's memory of a proof
- `docs/security.md`: Hana Home identity invariants and residuals for a passkey, and where a passkey proof is taken, checked against `homeGate`, `home/login.ts`, `home/profile.ts` and `home/root.ts`
- `docs/architecture.md`: Hana Home identity paragraph checked against `homeGate` for a passkey proof
- `docs/operations.md`: the switch-on order's `("passkey", "hana-home")` step checked against `homePasskeyRoute`
