### D381. The session key's WebCrypto `generateKey` is asked again after an `OperationError`, up to 4 attempts
- Date 2026-11-05 · Status: decided while fixing CI's Playwright flakes, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built:
  `packages/core/src/session.ts` (`newSessionKey`, `SESSION_KEYGEN_ATTEMPTS`); tests: `packages/core/test/layouts.test.ts`
  ("D381"), `apps/e2e/tests/login.spec.ts` ("D381")
- The bug: WebKit's Linux ports (WebKitGTK and WPE: GNOME Web, embedded WPE browsers, Playwright's Linux WebKit, the
  one CI runs) reject Ed25519 `generateKey` with an `OperationError` about 1 time in 100 (measured 2026-11-05 in
  Playwright 1.64.1's Linux WebKit: 29 and 28 of 3 000; the macOS build, Chromium and Firefox: 0 of 3 000). None of the
  keys it does return has a public key starting with a zero byte (0 of 5 943, where about 23 are expected), so the keys
  with a leading zero byte look like the refused ones. The vault's login (and a link, and the export window's fresh
  sign-in) makes its session key right after reading the app config, so the error ended the login at once: not a
  `VaultError`, so `api_unavailable` ("The request failed"; the demo: "Could not reach Hana's service"), and the SDK
  closed the popup it had just opened, about 100 ms after opening it. That was CI's recurring WebKit flake
  (`popup-close.spec.ts` "to Google and back, slowly" and `demo.spec.ts`'s cancelled sign-ins): the popup closed before
  its own script ran.
- Decision: `newSessionKey` asks again when `generateKey` rejects with an `OperationError`, up to
  `SESSION_KEYGEN_ATTEMPTS` (4) in all; four refusals in a row (about 1 in 10^8 there) and any other error (Ed25519 not
  supported, say) still reject as before. Each attempt is a fresh random key, so nothing about the key changes: no
  layout, nonce, path or address depends on which attempt succeeded.
- Why: a real user on a Linux WebKit browser lost about one login in 100 to an error that tells them to check their
  connection; retrying costs nothing where it doesn't fail.
- Rejected: a different error code for a WebCrypto failure (it would still fail the login); generating the key from
  our own randomness and importing it (the key must stay non-extractable WebCrypto, and an import path in WebKit Linux
  may have the same leading-zero bug); a test-only workaround (the flake is the product failing).
- Addendum 2026-11-05 (D385, branch `fix/webcrypto-linux-webkit`): the refused keys are those whose **seed or** public
  key starts with a zero byte (2 in 256, about 1 in 128): 39 of 5 000 refused, and none of the 4 961 keys returned had
  either (about 19 of each expected); four refusals in a row are about 4 in 10^9, not 10^8. The import path does have
  the bug: a PKCS#8 import of a seed starting with `0x00` fails (`DataError`, 33 of 33), a JWK import of it works. A
  key it still can't make is no longer `api_unavailable`: D385 gives it `derive_failed` with a reason, which amends the
  first "Rejected" item (the login still fails, but the error now says why).


Superseded by: `packages/web/src/vault/errors.ts`: `derive_failed` with `data.reason` `webcrypto_unsupported` / `webcrypto_failed` (D385) (was: D381: a session key WebCrypto can't make ends the login `api_unavailable` (a different code rejected))
