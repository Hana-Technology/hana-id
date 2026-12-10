### D306. `FILES_ORIGIN` joins `img-src` in place, on the logo pages only, in both policies; a malformed value is left out
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `packages/web/src/auth/pages.ts`
  (`LOGO_PAGES`, `imgSources`, `authPageMetaCsp`), `apps/api/src/pages/host.ts` (`AUTH_LOGO_PATHS`, `FILES_ORIGIN`),
  `src/vault/page.ts` `pageHeaders`, `scripts/pages-wrangler.ts`, `packages/web/scripts/gen-envs.ts` (`filesOrigin`)
- Decision:
  - The base policy's `img-src 'self' data:` gets the files origin appended in place, never as a second `img-src`,
    which a browser ignores. This happens in the Worker's header policy (`FILES_ORIGIN`, from the manifest's
    `files.origin` through `pages-wrangler`) and in the build's `<meta>` policy (`HanaEnv.filesOrigin`, from the same
    field through `gen-envs`).
  - It applies to `/login`, `/login/email`, `/approve` and `/export` only. An env without the dashboard blocks keeps
    batch B's policies byte for byte.
  - A test in `apps/api` builds both policies for every page, with and without a files origin, and requires the same
    directives (frame-ancestors aside).
  - If `FILES_ORIGIN` isn't an origin, the header leaves it out and logs `files_origin_misconfigured`. The page
    still works, with the stricter policy: unlike the email issuer's URL, the logo isn't needed for the page to work.
- Rejected: adding the origin to every auth page (the callback shows no image); a 503 for a malformed value (a login
  failing over a logo).

