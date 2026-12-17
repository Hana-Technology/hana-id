### D1094. Deploy console phase 2: a Deploy button that never answers wrangler's questions
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (relayed via the hana-id-decisions session: "all
  recommended" on the phase 2 study's five questions) · Branch: `docs/decisions-console-p2-chains` · Amends D958 1a
  and D1086 · Built: point 5's opt-in `deploy:env --strict` (PR 452, merged into `next` 2026-12-16, not yet on
  `develop`); the strict sandbox-dev rehearsal passed 2026-12-17 (`dc5f521f`, tag `sandbox-dev-2026-12-17`, no strict
  stop); phase 2 built on this branch (`feat/deploy-console-phase2`)
- **Decision.**
  1. Build phase 2: a "Deploy" button in the local deploy console that runs the same steps as `deploy:all`.
  2. The console never answers a wrangler question. Worker steps run without a terminal, with `--strict` (which turns
     the dashboard-edit, script-API-edit, var-replaces-secret and Workflow-conflict questions into a stop before any
     upload), plus two pre-checks of our own: `wrangler deployments status --json` (stop on a gradual rollout) and a
     custom-domain check (below). If wrangler would ask anything, the step stops and the page shows what is different
     and the command to finish in a terminal (`pnpm deploy:env <env> --from <step>`). No "Overwrite" button.
  3. Custom-domain takeovers are checked by comparing the manifest's web addresses with those at the last deploy tag.
  4. The terminal `deploy:all` is not changed now (whether it also moves to `--strict` and the pre-checks is a
     separate decision).
  5. Before phase 2 is built, the Tech Lead does one sandbox-dev deploy with `--strict` to check that our own tools
     don't leave a Worker in a state that makes every strict deploy stop. That needs an opt-in `--strict` on
     `deploy:env` first, which ships with the next sandbox-dev deploy.
- **Why.** The study (2026-12-16) found only the ten Worker steps need a terminal, and four of wrangler's six questions
  become a clean stop with `--strict`; D958 1a's "there is no flag" is out of date for those. Relaying questions to
  the page through a pseudo-terminal works but is fragile, types page bytes into wrangler as keystrokes and needs a
  native dependency D958 already rejected.
- **Rejected.** A pseudo-terminal relay (fragile, riskiest). An "Overwrite" button (says yes to every question in that
  run). Keeping files, pages, console and admin terminal-only (the manifest check covers them). Building before the
  rehearsal.
- Address impact: **none**.
