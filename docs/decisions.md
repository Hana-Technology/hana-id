# Decision log

The decisions live one per file in [`decisions/`](decisions/) since 2026-12-10 (D1015):
`docs/decisions/D<number>-<slug>.md`, for example `docs/decisions/D78-the-vault-endpoints-cache-the-app-per-isolate-for-30-s-the.md`.
A reference such as "`docs/decisions.md` D78" in the code or the docs means that file.

- Find one: `ls docs/decisions/D78-*`, or `pnpm decision:index` (every decision, its title and what it amends).
- Add one: `pnpm decision:new "<title>"`. It takes the next number free in the working tree and on every branch, and
  writes the file from a template.
- How a decision file is written (its `Amends:` and `Superseded by:` lines), what the status words mean, and where the
  old single file's sections and its "Superseded or amended" table went: [`decisions/README.md`](decisions/README.md).
