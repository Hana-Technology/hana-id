### D558. `/home` sends `Cross-Origin-Opener-Policy: same-origin-allow-popups`, and answers its sign-in child only at `/login?mode=home`
- Date 2026-11-10 · Status: built on `feat/hana-home-h7`; **confirmed by the user 2026-11-10** · Built: `apps/api/src/pages/host.ts` (`AUTH_PAGE_HEADERS`), `home-page.ts` (`childAtLogin`) · From H7's security review (two low findings)
- Decision: `/home` alone among the auth pages sends COOP `same-origin-allow-popups`: a page on another origin that opened it keeps no handle (it can't navigate the window or watch it), and the sign-in child Home opens itself keeps its opener. The other auth pages still send no COOP: the partner page or the vault opens them and must reach them. Home also answers its child's hello only while the child's address reads as `/login?mode=home` on this origin, the mirror of the child's check of Home (D552); a window whose address can't be read gets no answer.
- Checked: the sign-in works with the header in Chromium, Firefox and WebKit (`apps/e2e/tests/home.spec.ts`), and a foreign opener's handle reads as closed.
- Address impact: none.

