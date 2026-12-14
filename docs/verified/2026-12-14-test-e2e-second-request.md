# Verified on 2026-12-14: `test/e2e-second-request`

- `apps/e2e/README.md`: the Google stub's `silentAccessError` and `accessCancelled`, the `local-e2e-second-request` env (a copy of `@hana-id/web` built with only `GOOGLE_EMAIL_FLOW` set to `second_request`, served on base + 25 behind the e2e auth origin, `routeSecondRequest`) and what `tests/second-request.spec.ts` covers, checked against `src/build.ts`, `src/stack.ts`, `src/browser-routes.ts`, `src/google-stub.ts` and the spec's runs (Chromium 30/30, Firefox and WebKit once; not merged, not deployed)
