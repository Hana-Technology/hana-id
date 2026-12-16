### D1099. Solana phase 1: wording approved, the address in the wallet record now, one devnet provider on testnet
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (relayed via the hana-id-decisions session: Q1 A, Q2 B, Q3 B on PR 454) · Branch: `feat/solana-phase-1` · Amends D1098 (points 4, 7 and 8) · Built: `packages/core/src/wallet-record.ts` (the v3 proofs domain), `apps/api/migrations/0052_solana_wallets.sql`, `apps/api/src/directory/record.ts` (`walletConflict`, `SolanaRefusal`), `packages/web/src/vault/wallet-record.ts`, `packages/web/src/auth/home-export.ts` and `home-page.ts` (Solana in Passport Home), `packages/web/src/auth/export-page.ts` (`exportChain: 'solana'`), tests in `packages/core/test/wallet-record.test.ts`, `apps/api/test/wallet-directory.test.ts` and `migration-0052.test.ts`, `packages/web/test/vault/solana.test.ts` and `auth/home-export.test.ts`
- **Decision.**
  1. **The wording is approved as written** (Q1 A): the approval window's Solana screens and the plain refusals, the
     detailed errors included. The three Passport Home words added with point 2, "Solana", "Solana key" and "View on
     Solscan (test network)", were approved as written by the Tech Lead on 2026-12-16 too (relayed via the
     hana-id-decisions session).
  2. **The Solana address goes into the wallet record now, in phase 1** (Q2 B), as the study's plan for it says: a
     new proofs domain version, `hana-id/wallet-record-proofs/v3` (Stellar, EVM, NEAR then Solana), so v1 and v2
     bodies keep verifying byte for byte; Solana only beside NEAR; the API lists `solana` in `GET /v1/app`'s
     `walletChains` and takes it in the record and in `exportChain`; the vault sends it only with the build's switch
     on, an SDK of 0.9.0 or later and an API that lists it; the API itself takes Solana only where the env's manifest has
     the `solana` block (`SOLANA_WALLETS` `"on"`; off, a Solana record or export label is `400 bad_request` and
     `walletChains` doesn't list it), so no client of its own can record a Solana key in an env whose vault derives
     none (the PR 454 review). Migration **0052** (`0052_solana_wallets.sql`; 0051 is PR
     453's) widens `end_user_wallets.chain` and its address length (32 to 44 for Solana only) and `user_events.chain`,
     and adds one unique index: one Solana address per user and key index. NEAR's rules (D762) apply to Solana:
     another address for the same user and key index is refused whole (`409 solana_address_mismatch`), an address
     another user of the scope lists is skipped (`solana: false`, `solana_address_taken`). The Solana row is its own
     statement after NEAR's, so before 0052 it fails alone (`no_migration_0052`). Passport Home shows, compares and
     moves the Solana address and key (only in a build with the switch on); staff and the partner console see it.
     The security review's finding 6 is folded in: the export window names `solana` to an API that lists it, so the
     `key_exported` row says which key left.
  3. **One provider is enough for the devnet check on testnet** (Q3 B), accepted as finding 1 of the review on that
     basis: testnet only, and **revisited before any mainnet Solana**: there, two providers from different companies
     must agree on the genesis hash and on the blockhash (docs/security.md "Browser Solana"; docs/mainnet-readiness.md).
- **Why.** The address on record is what Home and support find a wallet by; doing it with the migration now costs one
  D1 change instead of two. One provider is a testnet trade, not a harmless one: a Solana message
  names no cluster, so one lying provider could make the vault sign a mainnet transaction the user saw and approved as
  a test-network send, and that signature is valid on mainnet for the same address (mainnet-readiness row 7.21).
  Accepted because Solana is devnet only, behind a switch that only testnet sandbox envs can turn on, and the user
  approves every send in the window; it must change before any mainnet Solana.
- **Rejected.** Leaving the record for phase 2 (D1098 point 7, the build's first proposal). A Solana record without
  NEAR's (one more body shape for no user: every SDK that gets Solana also gets NEAR). An unlock-time resend of its own
  for Solana (it rides on NEAR's; otherwise the next sign-in records it). Requiring two providers on testnet now.
- Address impact: **none** (the record and the migration change what is stored, not how any key is derived).

Amends: D1098 (points 4, 7 and 8)
