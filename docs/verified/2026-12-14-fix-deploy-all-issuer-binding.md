# Verified on 2026-12-14: `fix/deploy-all-issuer-binding`

- `docs/operations.md`: "Simpler deploy" and "Removing a passkey: the API's part" checked against scripts/lib/deploy-all.ts (deployEnv([env, '--yes'])), scripts/lib/deploy-env.ts planSteps (plain `gen <env>` for the API) and apps/api/scripts/gen-wrangler.ts (EMAIL_ISSUER only with --issuer-binding); deploy:all and deploy:env deploy the same commands, neither binds the issuer (not merged, not deployed)
