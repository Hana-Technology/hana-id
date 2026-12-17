### D1160. SDK 0.9.0 ships with the 2026-12-17 release
- Date 2026-12-17 · Status: **accepted (the Tech Lead, 2026-12-17, in chat); prepared, not merged, not tagged, no tarballs sent, nothing published** · Branch: `chore/sdk-0-9-0`
- **Decision.** The four packages (`@hana-id/core`, `web`, `react`, `sodax`) become 0.9.0 in one commit
  (`sdk-version 0.9.0`), shipped with the 2026-12-17 release. It carries, since 0.8.0: a `4001`'s `data.reason`
  (D1156), `hana.solana` and `hana.sui` (off in every env), the Sodax Solana and Sui entry points, `@sodax/types`
  `^2.4.0`, and the SDK's early refusal of a test app's blind-hash message (D1145), on Solana and Sui too, with the Stellar base64 and Solana and Sui base58 hashes (D1147, PR 522, which merges before this).
  1. **Four minimums are now met by a released SDK**, each carried by this release: `REJECT_REASON_SDK_MIN`,
     `SOLANA_SDK_MIN`, `SUI_SDK_MIN` and `MAINNET_DEMO_ARBITRUM_SDK_MIN`, all `'0.9.0'`, unchanged. The other
     minimums are unchanged and below it.
  2. **The release notes** (`integration.md` section 2): the "Coming in 0.9.0" note becomes the 0.9.0 entry, first
     in the list, with what Journear Passport's side changed since 0.8.0 and an upgrade list.
  3. **Tests.** The reject-reason e2e spec uses the stack's own SDK (it named 0.9.0 in its hello while the packages
     were 0.8.0); specs that test an older SDK name 0.8.0 in their hello.
  4. **The tag** follows D1024: `sdk-v0.9.0` on the `develop` commit deployed to sandbox-dev that passed the canary,
     then the tarballs from the tag. The sample partner's vendored tarballs move to 0.9.0 after that.
- **Why.** `data.reason`, Solana, Sui and the Sodax Solana and Sui entries all wait on a released SDK at their
  minimum, and the Sodax work, which comes first, needs them in a release.
- **Rejected.** Waiting for more work before cutting 0.9.0: the gated features are merged and tested, and holding the
  release blocks the Sodax work.
- Address impact: **none**.
