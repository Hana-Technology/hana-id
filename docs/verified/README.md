# Verification notes

One note per branch (D1015): what the branch checked in each current-state doc. They replace the "Last verified"
lines every branch used to prepend to, which made most merges conflict. A new file never conflicts.

## Writing one

Add `docs/verified/<YYYY-MM-DD>-<branch slug>.md` in the branch that changes the docs. The slug is the branch name in
lower case with every run of other characters turned into one `-` (`chore/docs-per-change` is
`chore-docs-per-change`). The whole file:

```markdown
# Verified on 2026-12-10: `chore/docs-per-change`

- `docs/api.md`: what was checked against what, in one line (not merged, not deployed)
- `apps/admin/README.md`: …
```

- Line 1 is exactly `# Verified on <date>: \`<branch>\``, with the name's date and the branch whose slug is in the name.
- Line 2 is empty. Then one line per doc, each `` - `<repo path>`: <text> ``: the doc exists, appears once, and the
  text is one line of at most 1,500 characters with no trailing space.
- Nothing else; one newline at the end.
- The same branch checking again on another day writes another note; on the same day it edits its own.

`scripts/test/docs-records.test.ts` (in the docs step of `pnpm verify`) refuses a note that breaks any of this.

The docs this covers carry one fixed line instead of a date: every reference doc that `docs/README.md` lists, and the
app READMEs (`apps/admin`, `apps/console`, `apps/email-issuer`, `apps/watchdog`), and the specs still being built
(`instant-signin-spec.md`, `passkey-spec.md`, `partner-platform-spec.md`, `quiet-signin-spec.md`,
`simpler-approvals-spec.md`; `POINTER_DOCS` in `scripts/lib/docs-records.mjs`). The three partner-facing docs
(`integration.md`, `partner-start-here.md`, `platform-guide.md`) name no repository path, so theirs says only "Last
verified against code with every change." (the partner guide adds its SDK release). A note may name any existing doc,
specs included.

When a note names `docs/playbooks.md`, run `corepack pnpm --filter @hana-id/playbooks gen-docs`: the admin portal's
"last verified" date for the playbooks is the newest such note's date (`packages/playbooks/src/last-verified.ts`, a
test fails when it is stale).

## Reading them

- `pnpm docs:verified` prints every covered doc's newest note.
- `pnpm docs:verified api.md` (or any repo path) prints that doc's newest 5 entries, then its history;
  `--count 20` for more.
- `history/<doc>.md` holds each doc's old "Last verified" text, frozen on 2026-12-10: moved there unchanged, one entry
  per line, newest first. Nothing is added to it.

## A branch started before 2026-12-10

It still prepends to the old lines and appends to `docs/decisions.md`. Carry it over while merging `next` into it:

1. `git fetch origin && git merge origin/next`. It stops with conflicts in the old-form docs (and anything else).
2. `node scripts/docs-migrate-branch.mjs` (or `pnpm docs:migrate-branch`). It writes the branch's "Last verified"
   additions as its note, its new decisions as files in `docs/decisions/` (never over a number `next` already has: it
   says which to renumber with `pnpm decision:new`), its changes to older decisions into their files, its new
   "Superseded or amended" rows as link lines; it merges each doc as if the branch had left its "Last verified" line
   alone, sets `docs/decisions.md` to the pointer and stages what it resolved. `--dry-run` shows the plan first;
   `--branch <name>` when HEAD is detached.
3. Resolve what it lists as left (other conflicts, a taken number, new section text), run
   `corepack pnpm --filter @hana-id/playbooks gen-docs` if it says so, `node scripts/conflict-markers.mjs`, and
   `corepack pnpm --filter @hana-id/scripts exec vitest run test/docs-records.test.ts`.
4. Commit the merge.
