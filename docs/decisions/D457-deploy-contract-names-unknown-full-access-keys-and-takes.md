### D457. `deploy-contract` names unknown full-access keys and takes only reproducible builds outside dev envs
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `fix/before-mainnet-sweep`
  (`scripts/lib/deploy-plan.ts`, `deploy-run.ts`) · Security sweep OPER-7
- Decision: a full-access key other than the local keychain key on the relayer, an owner account or a dev env's signer,
  and any on the council DAO: a warning in dev envs, a blocker elsewhere (no local key to compare: a warning). Outside
  dev envs a build step or a proposal of `target/`'s wasm is refused, so new code comes only from `--wasm` (D86);
  executing an already proposed hash is allowed. A first deploy compares the code hash on chain with the wasm it sent.
- Why: a forgotten full-access key or a swapped wasm replaces the contract, and with it every user's keys. Warnings in
  dev envs, because sandbox-dev may legitimately hold extra keys.
- Note (2026-11-09, independent review of `fix/before-mainnet-sweep`; `fix/before-mainnet-sweep-2`): "takes only
  reproducible builds" overstated what the check was: it only tested that `--wasm` was passed. Outside dev envs a
  `propose-upgrade` or `deploy` step now also needs the wasm's code hash in `CONTRACT_RELEASES` (`packages/console-core`):
  named by file, published first. It can't prove the file was built reproducibly (that is the release process, D86), so
  the blocker now says "a published build".

