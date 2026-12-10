### D416. A retired console client leaves its sink by `admin console:remove-audience`, only once the manifest has dropped it
- Date 2026-11-06 · Status: **decided while building** (confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built: `scripts/lib/admin-console-sink.ts`,
  `isConsoleSinkView` in `scripts/lib/deploy-plan.ts` (shared with deploy-contract's sink test), deploy-contract's
  blocker naming the command; `scripts/test/admin-console-sink.test.ts`, `scripts/test/deploy-plan.test.ts`; docs/operations.md
  "Console sink scope" · Extends D238 · Number note: D416 was taken with D415 the highest on `origin/develop`
- Context: sandbox-dev's console client was replaced (2026-11-06). deploy-contract moved the old one (`…j6l32…`, still in
  `global`) and the new one into sink `s3`, but with the old one dropped from `consoleAudiences` it refuses `s3` as "not a
  Hana console sink" (a client that isn't a console audience), and `owner:call` sends only the contract's owner methods,
  not the scope-owner call `remove_client`. Nothing could take the old client out.
- Decision: a dedicated command, `admin <env> console:remove-audience <aud> [--provider google]`, rather than opening
  `owner:call` to `remove_client`: `remove_client` acts on any scope, and a general entry would let the owner remove a
  partner's client from a partner scope the owner also owns. It sends one `remove_client(sN, Near, provider, aud)` through
  the manifest's owner (a council proposal; `--approve-with` on dev envs), dry run by default, and re-reads `get_scope`
  after. It refuses an audience still in `consoleAudiences` (the manifest decides what is trusted: drop it there first), a
  client of `global` (deploy-contract moves those) or of no scope (nothing to do), a scope that isn't a Hana console sink
  by deploy-contract's own test with the retired audience allowed (`isConsoleSinkView`: owners only known Hana accounts,
  clients only console audiences, no shared login), a sink the manifest's owner isn't an `Owner::Near` of (the
  predecessor `remove_client` needs), and the sink's last client (the contract refuses it). deploy-contract's blocker for a
  Hana sink holding a client no longer in `consoleAudiences` now names the command. Afterwards deploy-contract's
  `set_console_audiences` drops the old audience from the API's list.
- Why: the stale client is harmless once deleted in Google (Google mints no token for it), but a manifest listing a
  client nobody uses, or a deploy-contract that refuses every run, both hide drift; this keeps the manifest, the sink and
  `console_audiences` equal.
- Rejected: keeping the old client in `consoleAudiences` for good (a trusted audience nobody controls the use of, flagged
  by a security review); `owner:call remove_client` (too general, above); deploy-contract removing sink clients not in the
  manifest on its own (a run that only adds or sets would then also take clients away, with no separate dry run).

