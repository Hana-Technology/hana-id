# Decisions

One file per decision (D1015): what was decided, when, why, what was rejected, its status, and where it is written
down. `docs/decisions.md` was one 3.9 MB file until 2026-12-10; it is now a pointer here, so a reference such as
"`docs/decisions.md` D78" means `D78-….md` in this folder.

## Adding one

`pnpm decision:new "<title>"` (add `--amends D12,D34` when it changes earlier decisions). It fetches `origin`, takes
one above the highest number in use in the working tree, on every local branch and on every `origin/*` branch (the old
single file and these files alike), and writes `D<number>-<slug>.md` from a template. Fill in its lines: a test fails
while a template placeholder (`<fill in: …>`) is left. Two branches that create a decision between their fetches can
still take the same number; the duplicate-number test fails at the merge and the later branch takes a new one with
`decision:new`.

## A decision file

```markdown
### D1016. The title, one line
- Date 2026-12-10 · Status: **decided by the Tech Lead 2026-12-10** · Branch: `feat/…`
- **Decision.** …
- **Why.** …
- **Rejected.** …
- Address impact: **none**.

Amends: D12, D34
Superseded by: D1020: the new rule, in a line
```

- Line 1 is the heading, `### D<number>. <title>`; the file's name is `D<number>-<slug of the title>.md` (D739a, the
  one split entry, keeps its letter). The name's number is the heading's.
- The body is free Markdown. A later dated note on the same decision goes at the end of its body, as before.
- **Link lines**, at the very end after one empty line, one per line:
  - `Amends: D12, D34` in the decision that changes earlier ones (it names decision numbers only);
  - `Superseded by: <what replaced it>` in an earlier decision, when a later change replaces part of it (free text
    naming the decision or the file where the rule now is).
  These replace the old "Superseded or amended" table, which every branch edited at its top. `pnpm decision:index`
  shows the links both ways (`pnpm decision:index D996` for one decision).
- Status words: **in force** (in the code), **confirmed** (decided, code in progress or not started), **deferred**,
  **superseded**, **proposed** (in a draft spec, not confirmed).

## History

- `history/layout.md`: the old single file's `## ` sections, verbatim and in the old order (their intros, the
  unnumbered entries of "Confirmed in one batch, 2026-11-23", the "Superseded or amended" table as it stood, and the
  "Proposed, not yet confirmed" list), with a `<!-- D<number> -->` line where each decision stood. Rebuilding the old
  file from it and the 873 files' bodies gives it back byte for byte (checked at the split). Frozen.
- The table's rows that name the decision they change became `Superseded by:` lines in that decision (with the row's
  three cells) and `Amends:` lines in the decision named as the source; the rows that name no decision number are in
  the frozen table only.
- The old file's own "Last verified" text: `../verified/history/docs-decisions.md`.
- Where the first entries came from: consolidated from `docs/context.md` ("Decisions", "Batch A.2 decisions", "Batch
  C decisions", "Testnet measurements"), `docs/batch-a-spec.md` ("Decisions"), `docs/batch-a2-shared-client.md`,
  `docs/batch-b-spec.md` ("Decisions", "Confirmed by the user", answered questions) and decisions made in conversation
  with the user that were not yet written down (source "conversation"). Dates marked "≤ 2026-10-26" come from the
  design conversation in wend-widget-demo, before the repo existed.
