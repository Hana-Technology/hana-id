# Hana ID

Embedded wallets from social login (Google and email), keys derived by NEAR MPC Confidential Key Derivation (CKD).
A Privy-style service: partners integrate an SDK; users log in with Google or email; the NEAR contract `hana-signer`
checks the login token on-chain and asks the MPC for the user's key, encrypted so only the user's browser can read it.

Start with `docs/README.md` (doc index): `docs/architecture.md` for how it works today, `docs/decisions/` for why.
Plan doc: an internal planning document (not in this repository).

## Rules

- Testnet NEAR only. Never deploy to mainnet or use mainnet accounts.
- Derived keys, CKD secrets, relayer keys and owner keys are full private keys: never log them, print them, write them
  outside `.secrets/` (gitignored, 0600), or commit them. Same for Google ID tokens.
- Never commit `.env`, `.dev.vars` or `.secrets/`.
- Account names come from `envs/<env>.json`. Don't hard-code `*.testnet` names in code (tests and manifests excepted).
- Anything that changes how a path or key is derived changes every user's address. Before the address freeze
  (final accounts deployed) that's allowed but must be called out; after it, never.
- `legacy/` is read-only reference code from wend-widget-demo.
- Git: remote `Hana-Technology/hana-id` (private). Work on feature branches, PR into `next`; a release PR merges `next` into `develop`; no `main` yet: SDK releases are tagged on the deployed `develop` commit (D1024).
  A gitleaks pre-commit hook blocks secrets; never bypass it (`--no-verify`).
- Target is a production MVP (mainnet, real funds): production standards everywhere, tests for every behaviour.
- Docs ship with the code. Any change to behaviour, an endpoint, a key, a flow, a command or a security property updates
  the matching current-state doc (`docs/README.md` lists them) in the same branch and adds a docs/verified entry: a
  line for that doc in the branch's note, `docs/verified/<YYYY-MM-DD>-<branch>.md` (`docs/verified/README.md`; never
  a date in the doc's own "Last verified" line). Decisions made in conversation go into `docs/decisions/` when they're
  made, one file each via `pnpm decision:new "<title>"`. Batch specs are history: don't treat them as the current
  state, and don't update them after the batch merges.

## Layout

`contracts/hana-signer` (Rust, near-sdk) · `apps/api` (Cloudflare Worker + Durable Objects + D1) · `packages/env`
(manifest schema) · `envs/` · `scripts/` (deploy, keys, admin CLI) · `docs/`.

## Commands

- Contract: `cd contracts/hana-signer && cargo test`; wasm: `cargo near build non-reproducible-wasm`
- TS: `pnpm install`, `pnpm -r test`, `pnpm -r typecheck`
- Docs records (D1015): `pnpm docs:verified [doc]`, `pnpm decision:new "<title>"`, `pnpm decision:index [D<n>]`; a
  branch from before them, while merging `next` into it: `node scripts/docs-migrate-branch.mjs`
- API dev: `pnpm --filter @hana-id/api gen <env> [--dev-vars]`, then `pnpm --filter @hana-id/api dev`
- Deploy an env (testnet, by a person): `pnpm deploy:all <env>` (one summary and one confirmation; without a terminal it
  prints `--confirm <code>`), or step by step `pnpm deploy:prepare <env>`, `pnpm deploy:migrate <env>`, `pnpm deploy:env <env>`
  (docs/operations.md "Simpler deploy")
- Upgrade the contract on a sandbox env (testnet, by people): `pnpm contract:prepare <env>`, then the steps it prints
  (`contract:propose`, `contract:approve` once per approving person, `contract:execute`, `contract:verify`; docs/operations.md
  "Upgrading the contract")
