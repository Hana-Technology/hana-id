# Verified on 2026-12-21: `feat/s6-b1-sonic-intent-reader`

- `docs/security.md`: the mainnet demo's new row for a swap that starts on Sonic and the upgrade watch's bullet for its reading, checked against `sodax-sonic-intent.ts`, `sodax-deposit.ts` `checkSwapDestination` and `checkSwapTerms`, `reviewed-programs.ts` `SODAX_SONIC_INTENT_READING`, the saved Intents and AddressLib sources (the deadline doesn't stop a fill; the hook path and a leftover allowance) and `sodax-sonic-intent.test.ts`; the deposit swap row's deadline sentence corrected against `Intents.sol` `fillIntent` (not merged, not deployed)
- `docs/architecture.md`: the new "A swap that starts on Sonic: the `createIntent` reader" section checked against `sodax-sonic-intent.ts`, the SDK-built fixtures and their tests (not merged, not deployed)
- `docs/sodax-sdk-integration.md`: the Sonic mainnet paragraph of section 6 checked against `sodax-sonic-intent.ts` (built, no caller) (not merged, not deployed)
- `docs/operations.md`: the upgrade watch's `affected:` line checked against `scripts/lib/reviewed-programs-check.ts` `readingsOn` (not merged, not deployed)
