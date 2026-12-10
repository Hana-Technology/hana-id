### D575. Hana Home moves a wallet out from a collapsed section on the app's page; nothing in the address opens or starts it
- Date 2026-11-10 · Status: built on `feat/hana-home-h8`; **confirmed by the user 2026-11-10** · Built: `packages/web/src/auth/home-export.ts` (`startHomeExport`), `home-page.ts` (`moving`, `appPage`) · Source: the spec's "Wallets and export" and "Lock-in stance" (D41), H7's review ("`?appId=` must never preselect or start an export")
- Decision: an app's page ends with one collapsed button, "Move this wallet to another wallet app". Expanding it shows what it does and D430's warning; "Sign in again to continue" starts the per-app sign-in; then the wallet's two addresses, a choice of chain, the warning again with the typed `EXPORT`, and Show key / Copy key. Continue, Show key and Copy key sit behind the approval guard; a shown key hides after 60 s (D430).
- The section always starts collapsed. The page reads `?appId=` only to choose which app's page to open (D555, D557); no parameter expands the section, picks a chain or starts a sign-in, and each step needs a real click in the page.
- Amended 2026-11-10 (H8's security review, D600): the app a link named is not offered the move at all in that page load, the user's own included.
- Amended 2026-11-10 (D677, asked for by the user; confirmed by the user 2026-11-10): collapsed, the section is a heading, one sentence and a "Show how to move it" button, like the devices section, instead of one full-width button.
- The reveal is one module shared with the export window (`key-reveal.ts`: the guard over a screen's buttons, Show/Hide, Copy, the 60 s hide, the clipboard blank), so the safeguards can't drift apart. The export window's behaviour is unchanged, with one addition (D580: a shown key hides before printing).
- Address impact: none.


Superseded by: `home-export.ts`: Collapsed, a heading, one sentence and a "Show how to move it" button (D677) (was: D575: an app's page ends with one collapsed button, "Move this wallet to another wallet app")
