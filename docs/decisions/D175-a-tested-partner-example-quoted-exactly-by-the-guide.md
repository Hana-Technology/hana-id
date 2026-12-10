### D175. A tested partner example, quoted exactly by the guide
- Date 2026-10-30 · Status: in force on `feat/identity-token-1` (`examples/identity-verify`, a workspace member) ·
  Source: build step 4; the spec's "Example verifier"
- Decision: `examples/identity-verify/src/verify.ts` is the guide's verifier (`jose` 6.2.13, ES256 pinned); its tests
  run it against a local issuer (expired, stale, wrong `aud`/`iss`/`typ`/key, `alg: none`, HS256) and fail when
  `docs/integration.md` section 15 doesn't quote the file exactly. The Playwright suite verifies real tokens from the
  local stack with `jose` against its JWKS.
- Why: the published guide always runs.

