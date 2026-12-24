# Verified on 2026-12-24: `feat/logos-switch`

- `LICENSING.md`: where the nine logos are and when they are shown, against `hana-env.ts` and `render-approval.ts` (not merged, not deployed)
- `apps/e2e/README.md`: the part about the logos switch, against `stack.ts`, `browser-routes.ts` and `fixtures.ts` (not merged, not deployed)
- `docs/architecture.md`: "Logos and the names of copies" and the two lines that name it, now behind `approvalWindow.logos`: off against windows saved from the code before the logos, on against the code that had them (`logos-switch.test.ts`); the rest not checked again (not merged, not deployed)
- `docs/operations.md`: "Coin and network logos", the switch; the steps not run, it is off in every env (not merged, not deployed)
- `docs/roadmap.md`: the logos row; the other rows not checked again (not merged, not deployed)
- `docs/security.md`: the logos' rules and the "Real {symbol}" lines with the switch on and off, against `marks.test.ts`, `logos-switch.test.ts` and `approval-logos.spec.ts` (not merged, not deployed)
- `docs/simpler-approvals-spec.md`: the pointer to D1244 above its snapshot only (not merged, not deployed)
- `envs/README.md`: `approvalWindow.logos`, against `packages/env/src/schema.ts` and its tests (not merged, not deployed)
