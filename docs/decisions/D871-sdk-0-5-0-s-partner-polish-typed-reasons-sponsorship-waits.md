### D871. SDK 0.5.0's partner polish: typed reasons, `sponsorship()` waits for ready, `userMessage` by the error's source, closer sentences
- Date 2026-11-18 · Status: decided while building, to confirm · Built: `packages/web/src/client/user-messages.ts`
  (`SPONSOR_REASONS` exported and typed, `invalid_request` added; `SPONSORSHIP_REASONS`; `NEAR_RELAY_REASONS`; the
  types `KnownSponsorReason`, `SponsorReason`, `KnownSponsorshipReason`, `SponsorshipReason`, `NearRelayReason`,
  `UserMessageSource`; `userMessageFor`'s third argument; the new sentences in `BY_REASON`), `client/errors.ts`
  (`markSponsored`, the getters' source), `client/evm-sponsor.ts` (`HanaSponsorError` marks itself; the typed
  `reason`s; `EvmSponsorProviderErrorData`; `sponsorship()` awaits the host's `ready`), `client/client.ts`
  (`ready` for `hana.evm`), `src/index.ts`, `vault/evm-sponsor.ts` (comment only); tests
  `test/client/user-messages.test.ts`, `test/client/evm-sponsor.test.ts`, `test/client/guide-gas-free.test.ts`; docs
  `docs/integration.md` (sections 2, 8 and 13), `packages/web/README.md`. Amends D838 (`sponsorship()` before ready) and
  D861 (the sentences, by source).
- Decisions:
  1. **Typed reasons**: `SponsorshipStatus.reason` is `SponsorshipReason` and `EvmSponsorErrorData.reason` is
     `SponsorReason`, each a string-literal union of the known reasons plus `(string & {})`, so a reason a later
     release adds never breaks a partner's build. `SPONSOR_REASONS` (reason → sentence) and `SPONSORSHIP_REASONS` are
     exported, frozen; `EvmSponsorProviderErrorData` types the EIP-5792 `ProviderRpcError`'s `data`. No code or reason
     string changed.
  2. **`sponsorship()` before `ready` waits for it** (the client's `hana.ready`, so bounded by its own timeouts)
     instead of answering `chain_not_enabled` from a list that isn't known yet; a failed `ready` rejects with its code
     as a `HanaSponsorError` (`vault_unavailable`). A malformed `chainId` is still refused at once. `sendSponsored` is
     unchanged (synchronous, for the window in the click).
  3. **`userMessage` by the error's source**: the NEAR relay and a sponsored action share reason names (`gas_too_high`,
     `app_budget_exhausted`, `timeout`, `relayer_busy`, `relayer_unavailable`, `near_unavailable`,
     `directory_unavailable`, `rate_limiter_unavailable`, `rate_limited`). A `HanaSponsorError` marks itself (a module
     `WeakSet`, so no field, equality or JSON changes), `toProviderRpcError` carries the mark, and the getters pass
     `'sponsored_action'` or, for any other `HanaError`, `'near_relay'`. A `ProviderRpcError` without the mark and a
     partner's own `userMessageFor` call without the argument read a shared name as the sponsored action's (the EVM
     side's, and 0.5.0's sentence until now). On a sponsored action its own table comes first, so `invalid_request`
     reads as the vault says ("Journear doesn’t pay network fees for this action.").
  4. **Closer sentences** for what fell to the generic 4100 ("…didn’t allow this. You may need to sign in again."):
     the NEAR relay's reasons, the vault's other NEAR refusals, the sandbox mainnet demo's reasons, the API's app-setup
     refusals (`missing_key`, `unknown_app`, `scope_conflict`), `email_sharing_unavailable` (`off`, `no_address`), and
     `login_cancelled`'s `popup_closed`, `email_consent_declined` and `google_account_mismatch`. Plain by D853 and the
     shared word list (tested); the sentences are listed for the Tech Lead in the PR.
  5. The vault's comment that a partner may show a refusal's `message` as it is now says to show `userMessage` (D861).
- **Amended after PR 94's independent review (2026-11-18, to confirm):**
  1. **A NEAR relay result that may follow its send says to check first** (H1): `relayer_unavailable` (the key object
     unreachable, or failing after its send began), `near_unavailable` (on a retry), `relayer_busy` (a dropped
     transaction, a nonce lost to it), `contract_rejected`, `timeout`, `near_error` and the key object's
     `method_not_allowed` now each say to check before trying again: retrying with a new signature could run a
     transfer twice. A test reads the API's RelayResult literals (`apps/api/src/near/relay.ts`, `src/relayer-key.ts`)
     and holds every one returned without an unconditional `notSent: true` to a sentence with "check"; `near_rejected`
     (NEAR refused the transaction itself, so it was never included) is the one exception, "The network refused this
     request, so it didn’t go through. Try again." A new code there fails the test until it has a sentence.
  2. **The reviewer's sentences** for `contract_rejected`, `delegate_nonce_too_large`, `near_delegate_nonce_used`,
     `already_relayed`, `near_rejected`, the app-setup reasons, `email_consent_declined`, `google_account_mismatch`,
     `off`, `mainnet_demo_unknown_call` and `access_key_missing`; the NEAR relay's budget and off sentences say "free
     network fees", the sponsored action's own words where the meaning is the same (`app_budget_exhausted`,
     `relayer_unconfigured`). Every remaining "nothing was sent / signed / changed" was checked against where its
     reason is produced (each is a refusal before any send or signature) except `login_cancelled`'s "nothing changed",
     which keeps D861's code-level claim.
  3. **Names, not sentences, are the API** (L3): `SPONSOR_REASON_NAMES`, `SPONSORSHIP_REASON_NAMES` and
     `NEAR_RELAY_REASON_NAMES` are exported; the sentence tables are not (only `userMessage` and `userMessageFor` reach
     them), and the guide says the sentences may be reworded at any time.
  4. **Before `ready`** (L4, L5): `sponsorship()` calls share one wait, and `wallet_getCapabilities` waits too, bounded
     by the vault connection's timeouts (one frame retry, up to 15 s, then 20 s for `ready`: about 35 s); the guide
     says to show a neutral state meanwhile.
- **`wallet_getCapabilities` stays as documented (option (a), the reviewer's reasoning)**: EIP-5792's `atomic` says the
  wallet can run batches on that chain, which is true wherever the build sponsors it; whether this app's calls are
  paid for today is a different, changing question, and `hana.evm.sponsorship()` answers it. Answering capabilities from
  the API (b) would make a static capability change during the day and cost a request per call; hiding it until known
  (c) breaks pages that ask once. A possible later step: omit a chain only after `sponsorship()` has seen a permanent
  reason for it (`app_not_sponsored`, `chain_not_enabled`), never a passing one.
- Not done: no Base Sepolia `DEMO_CHECK_IN` pin (it comes with the deploy); the API's `method_not_allowed` could carry
  `notSent` (it is refused before any send), which would let its sentence say so.
- Address impact: none.

