### D946. The two consoles' text one step larger: body and tables 14 px, ids and hints 13, page text 16, nothing under 12
- Date 2026-12-02 · Status: **built** (branch `feat/console-legibility-users-list`, not merged, not deployed;
  **deployed to sandbox-dev 2026-12-02, D950**); the scale **chosen by the Tech Lead 2026-12-02** ("+1px, 12px floor", of +1 px, +2 px with a 13 px floor, or the floor
  only) · Relates to D426, D765 (the brand's tokens) · Built: `apps/admin/public/app.css` (after the brand block),
  `apps/console/web/src/styles.css`, `apps/console/web/src/window/window.css`
- **What was found.** The Tech Lead found the consoles' text small. Measured on both local previews at 1440 px: the
  admin console's pages are 65–75% 13 px text (tables, fields, the nav) with 12 px ids and hints and 11 px table
  headers, badges and nav labels; the partner console's are about half 11–12 px. The brand's desktop scale is
  `--jp-text-xs/sm/md` 12/13/15 px; its touch scale (`pointer: coarse`) is already 13/14/16.
- **Decision.** Both consoles use the touch scale on every device (13/14/16), and every brand piece drawn at 10–11 px
  (badges, the security badge, table headers, the small avatar, the modal's footer, the count, the listbox's labels and
  footer) and the consoles' own caps labels are 12 px. Set in each console's own stylesheet, not in `packages/brand`:
  the sign-in pages, Passport Home, the demos and the popup keep the brand's scale; the partner console's popup
  previews set it back on their shadow host so they still show the popup's real sizes. The partner console's sidebar
  address now wraps instead of being cut with an ellipsis.
- Address impact: **none** (styles only).

