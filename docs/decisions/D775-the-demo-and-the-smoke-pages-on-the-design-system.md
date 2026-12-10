### D775. The demo and the smoke pages on the design system
- Date 2026-11-12 · Status: asked for by the user (D765); the details decided while building, for the user to confirm · Built: `apps/demo` (`style.css`, `page.ts`, `result.ts`, `toast.ts`, `vite.config.ts`), `apps/smoke/src/smoke.css`; tests `apps/demo/test/toast.test.ts`, `brand.test.ts`, `page.test.ts`, `apps/smoke/test/style.test.ts`
- Decision:
  - The demo is titled "Journear Passport testnet demo", with the lockup in a sticky top bar.
  - It has one primary button per view, signing results in the confirm-and-sign layout, toasts for transient results, inline alerts for errors, a stats strip over the login timings, a wallet pill, and the guestbook message checked on blur.
  - Below 600 px the env badge leaves the top bar. The testnet alert and the footer still show the env.
  - The demo has no export flow of its own, so no 3-step export: export happens in Journear's window.
  - "Log out other devices" stays secondary with no confirm.
  - The smoke pages get the tokens, the fonts and the names, and behave as before.
- Address impact: none.

