### D297. The SPA: React 18.3.1, React Router 6.30.1, Vite 7 with esbuild's JSX; Playwright under the CSP left for C17
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-9` (`apps/console/web/`,
  `vite.config.ts`, `scripts/test/spa-build.test.ts`)
- Decision: `apps/console/web` builds to `apps/console/dist` (the Worker's assets; `deploy` builds first; the Worker
  tests serve a fixed stand-in, `test/assets`). No React Vite plugin (esbuild's automatic JSX), no modulepreload
  polyfill, no inlined asset: a build test checks one module script and one stylesheet from `/assets`, nothing inline or
  external, and no server code bundled (the SPA imports only types from console-core). `react-router-dom` 6.30.1 is the
  one new dependency (React 18.3.1 and the testing libraries were already in the lockfile).
- Playwright sign-in under the CSP in three browsers (the spec's row) isn't in this batch: the e2e stack runs the API in
  Node, and hosting the console would need D1, the `ConsoleRpc` and `AuthHandler` service bindings, the rate-limit
  binding and a stub for Google's token endpoint, which the Worker can't be pointed at (D294): new infrastructure. It
  is left for C17 on sandbox-dev or staging, against real Google; the component tests (happy-dom) and the build check
  cover the SPA meanwhile.

