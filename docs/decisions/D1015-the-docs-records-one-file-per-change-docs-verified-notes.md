### D1015. The docs' records, one file per change: docs/verified/ notes instead of growing "Last verified" lines, one file per decision
- Date 2026-12-10 · Status: **decided by the Tech Lead on 2026-12-10, the change to CLAUDE.md's docs rule included;
  built on branch `chore/docs-per-change`** (not merged) · Docs: `docs/README.md` (the index, "Where to put new
  knowledge"), `docs/verified/README.md`, `docs/decisions/README.md`, `docs/decisions.md` (now a pointer),
  `CLAUDE.md`, `.github/pull_request_template.md`, `api.md` (the admin's `GET /api/playbooks` `lastVerified`),
  `operations.md` (the docs checks), `roadmap.md` · Amends, in part, D705 and D932 (the partner guides' one short
  "Last verified" line is now fixed text).
- **Why.** Every branch prepended an entry to the same "Last verified" line of each current-state doc (up to 125,000
  characters on one line: `operations.md`, `decisions.md`, `security.md`, `architecture.md`, `README.md`, `api.md`,
  `roadmap.md`, the app READMEs and the playbooks' `LAST_VERIFIED`), and appended its decisions to the end of the
  3.9 MB `docs/decisions.md`, with rows added at the top of its "Superseded or amended" table. At least 162 of the last
  389 merges into `next` conflicted on these lines, and branches kept taking the same decision number.
- **Decision.** Each change writes new files only; new files never collide.
  1. **Verification notes.** One per branch: `docs/verified/<YYYY-MM-DD>-<branch slug>.md`, a heading
     (``# Verified on <date>: `<branch>` ``) and one line per doc it checked (`` - `docs/api.md`: what was checked ``),
     a strict form a test parses (`docs/verified/README.md`). Each current-state doc's "Last verified" line is fixed
     text pointing there; the three partner-facing docs (`integration.md`, `partner-start-here.md`,
     `platform-guide.md`) get a fixed line naming no repository path ("Last verified against code with every
     change.", the guide adding its SDK release). The five specs still being built (`instant-signin-spec.md`,
     `passkey-spec.md`, `partner-platform-spec.md`, `quiet-signin-spec.md`, `simpler-approvals-spec.md`), whose
     status lines grew the same way, get the same pointer; a merged batch's spec keeps its text. Standing sentences
     that shared a paragraph with an old line stay in the doc. The old lines moved once, unchanged, to
     `docs/verified/history/<doc>.md`, one entry per line. `pnpm docs:verified [doc]` prints the newest. The playbooks'
     `LAST_VERIFIED` (the admin portal's "last verified" date) is now the newest note's date for
     `docs/playbooks.md`, written by `gen-docs` into `packages/playbooks/src/last-verified.ts` and checked by its test.
  2. **Decisions.** One file each: `docs/decisions/D<number>-<slug>.md`, split by a script from the old file's 873
     headings (D739a included), each body byte for byte. The old file's `## ` sections (their intros, the unnumbered
     entries of 2026-11-23, the "Superseded or amended" table, the proposals list) are kept verbatim, in order, in
     `docs/decisions/history/layout.md`. The shared table is replaced by link lines at the end of the files:
     `Amends: D…` in the decision that amends, `Superseded by: …` in the one amended; its 176 rows became such lines
     where a row names its old decision (131), and stay in the frozen table either way. `docs/decisions.md` is a short
     pointer, so the code's "`docs/decisions.md` Dnnn" references still resolve. `pnpm decision:index` makes the index
     on demand (no shared index file).
  3. **Numbers.** `pnpm decision:new "<title>"` takes one above the highest number in use in the working tree, on
     every local branch and on every `origin/*` branch (old file and new files, read with `git grep` after a fetch),
     and writes the file from a template.
  4. **Checks.** `scripts/test/docs-records.test.ts`, in the docs step of `pnpm verify` in every tier: every note
     parses; every tracked doc's head line is its fixed text and no doc carries the old growing form; decision numbers
     are unique and file names match headings; every decision named in the code and the docs exists (the known gaps
     listed with their reasons); the layout names every split decision once; the table's rows agree with the link
     lines; no file keeps the template's placeholders.
  5. **Open branches.** `pnpm docs:migrate-branch` (or `node scripts/docs-migrate-branch.mjs`), run in the middle of
     merging `next` into a branch started before this, writes the branch's "Last verified" additions as its note, its
     decisions as files (never over a number `next` already has), its table rows as link lines, merges its docs as if
     it had left their "Last verified" lines alone, and stages what it resolved (`docs/verified/README.md`).
- **Proof that nothing was lost.** Rebuilding the old file's text after its preamble from `layout.md` and the 873
  files' bodies gives exactly the original 3,829,194 characters (checked once at the split, on `next` @ `6daa88dc`).
  Each history file's entries, joined, equal the doc's old text with whitespace normalised.
- **Rejected.** A generated index or a single verified log committed in the repository (every branch would edit it
  again); one note per doc per branch (more files, no gain); rewriting the code's "`docs/decisions.md` Dnnn"
  references (the pointer keeps them true).
- Address impact: **none** (docs and tooling only).

Amends: D705, D932
