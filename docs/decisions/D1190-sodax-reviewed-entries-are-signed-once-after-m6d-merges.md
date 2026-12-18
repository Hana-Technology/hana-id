### D1190. Sodax reviewed entries are signed once, after M6d merges
- Date 2026-12-18 · Status: **decided by the Tech Lead 2026-12-18; not built (no entry is signed today)** · Branch: `docs/d1190-sign-after-m6d`
- **Decision.** The Sodax reviewed entries are signed in one round, after M6d (`feat/solsui-mainnet-m6d-entries`, which adds Solana's records to every bridge entry's code list) merges. The Sui entries are not signed early. When M6d is in, the Tech Lead is prompted with exact signing steps. This replaces D1183 point 4 (M6b merging first).
- **Why.** M6d changes every bridge entry's code list, so any entry signed before it merges drops back to unsigned and has to be signed again. No entry is signed today, so waiting costs nothing and the Tech Lead signs once.
- **Rejected.** Signing the Sui entries now and the rest after M6d: two rounds. Signing everything now and again after M6d: every signing done twice.
- Address impact: **none**.

Amends: D1183
