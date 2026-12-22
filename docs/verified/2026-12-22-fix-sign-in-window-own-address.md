# Verified on 2026-12-22: `fix/sign-in-window-own-address`

- `docs/architecture.md`: the sign-in window moves between its own pages by full address (against `packages/web/src/auth/page-window.ts` `ownPage` and its callers; the WebKit behaviour reproduced with three small pages, 40 of 400 windows on the wrong origin before, 0 of 400 after) (not merged)
- `packages/web/README.md`: who can use the sandbox mainnet demo (off unless Journear switched it on for the app, as for the Sodax pilot; $9.99 each, fee included), against the partner guide's section 12 (not merged)
- `packages/react/README.md`: who can use the sandbox mainnet demo (off unless Journear switched it on for the app, as for the Sodax pilot; $9.99 each, fee included), against the partner guide's section 12 (not merged)
- `packages/sodax/README.md`: who can use the sandbox mainnet demo (off unless Journear switched it on for the app, as for the Sodax pilot; $9.99 each, fee included), against the partner guide's section 12 (not merged)
