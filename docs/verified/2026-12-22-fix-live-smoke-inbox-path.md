# Verified on 2026-12-22: `fix/live-smoke-inbox-path`

- `docs/operations.md`: the live smoke sign-in helper reads the inbox file of the main checkout, against `apps/live-smoke/runner/signin/seam.ts`; the first live run on sandbox-dev, from a worktree, had failed on it before any mail was sent (not merged)
- `docs/security.md`: the same file's place, in "The live smoke test's sign-in" (not merged)
