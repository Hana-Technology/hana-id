### D677. "Move this wallet to another wallet app" collapsed: a heading, one sentence and a button, like the devices section
- Date 2026-11-10 · Status: **asked for by the user 2026-11-10** (the collapsed control "looks like a button that has a misalignment issue… maybe it should show indication that it can be expanded"); the wording **confirmed by the user 2026-11-10** · Built: `home-export.ts` (`HOME_EXPORT_ABOUT`, `HOME_EXPORT_OPEN`, `collapse`), `auth.css` (the full-width toggle's rule removed) · Amends D575 (its "one collapsed button")
- Decision: collapsed, the section shows its heading "Move this wallet to another wallet app" (the same `h3` as "Devices and auto-approve" above it), the sentence "Hana Home can show you the private key of your wallet in this app, so that you can import it into another wallet app.", and a normal-width button "Show how to move it", the same kind as "Show devices". The button replaces the section's content with the expanded screen and moves focus to its heading, as before; Close collapses it and puts focus back on "Show how to move it". The section's `aria-labelledby` now always points at a heading on screen.
- Unchanged: it starts collapsed whatever the address says; nothing but a click on that button opens it; a link-named app and an app Hana can't open still show their sentences (D600, D625) once expanded, and the collapsed sentence says nothing about the route.
- Options: a disclosure row (a chevron that turns, `aria-expanded`): rejected because the section doesn't toggle one region in place (each step replaces the whole section), and the devices section beside it uses a button under a heading.
- Address impact: none.


Amends: D575
