### D968. Mainnet launches on NEAR MPC CKD domain 6, to be confirmed at the address freeze; sandbox-dev stays on domain 2 for now; the mainnet checklist gains an item for a CKD domain retired after launch
- Date 2026-12-04 · Status: **decided by the Tech Lead 2026-12-04** ("agreed", to the three points below) · Built:
  nothing · Docs: `mainnet-readiness.md` (new row 1.25, rows 4.13, 4.14, 8.1 and 8.7, blockers 3 and 8, the
  summary), `roadmap.md` (the mainnet preparation row, a new row for the retirement path, blockers 3 and 8),
  `architecture.md` (the NEAR MPC row under "Components", the MPC row of "What decides an address"), `security.md`
  (the NEAR MPC row under "Parties" and a note after the table, the CKD master secret row of the inventory) ·
  Relates to D2, D39, D100, D404, D428, D762, D904, D965, D967 · Number note: D968 appeared on no remote branch on
  2026-12-04.
- Decided:
  1. **Mainnet launches on CKD domain 6** of NEAR's MPC, to be confirmed at the production-readiness check, which is
     the address freeze (D965): the first mainnet deploy, where `ckdDomainId` and the pinned key are set for good.
  2. **sandbox-dev stays on CKD domain 2 for now.** If it ever moves, it moves together with the move to company
     accounts (D404), or when NEAR names a retirement date for the old domains.
  3. **The mainnet checklist gains an item: what we do if NEAR retires a CKD domain after launch** (a way for users to
     move or export their wallet themselves), since NEAR can add new domains again. It is `mainnet-readiness.md` row
     1.25, decision needed (1.24 is taken by the stay-unlocked branch, PR 200).
- Also part of the plan the Tech Lead agreed to (the staging environment was already planned; not a new decision):
  staging is built on domain 6 with fresh accounts, to prove domain 6 for this product with nothing to migrate.
- What a CKD domain is here: each domain of NEAR's MPC has its own master secret and public key. `hana-signer` names
  the domain in every `request_app_private_key` call (`domain_id`, `sessions.rs:357`), and an env's pinned
  `ckdNetworkKey` is that domain's key. So the domain decides every user's key on an env, like the MPC network itself.
- Background, from two research passes on 2026-12-04 (public sources and on-chain reads; not re-checked here):
  - **A domain's key never changes.** Its key and master secret stay the same through resharing, key refresh and
    changes of participants or threshold: the protocol aborts otherwise (near/mpc at commit 40479822,
    `crates/threshold-signatures/src/dkg.rs:498-505`). Mainnet domain 2's key read the same from its creation
    (2026-01-27) to 2026-12-04.
  - **NEAR's incident.** NEAR's governance forum, thread "HSP-007 Execution: MPC Node Infrastructure Financing
    Program", post #28 (2026-11-17): an attacker reconfigured one operator's confidential VM and extracted key shares.
    The node was voted out, the active shares were "rotated" (a reshare: the key is unchanged), backups were purged,
    and operators were told to delete backups from before TDX. New domains were created inside TEEs (ECDSA 4, EdDSA 5,
    CKD 6, foreign transactions 7), and applications are "strongly encouraged to migrate". The post names no
    retirement date and says nothing specific to CKD or to testnet. near/mpc issue #5152 "Add deprecation notice to
    deprecated domains" is open, with no content.
  - **Why domain 6 for real funds.** An inference from near/mpc commit a62cb11c (a share of an earlier epoch still
    counts): old shares of one past epoch, at that epoch's threshold, could still rebuild domain 2's master secret.
    Domain 2's shares spent months on servers without TEEs, at thresholds as low as 5 of 8. For CKD, the master
    secret plus public inputs gives every user's key. So domain 6 is the better choice for real funds. Its gain is
    narrower than "generated in TEEs", though: operators can still hold backup copies outside the TEE during NEAR's
    "soft launch"; the MPC contract still has a path for nodes without TEE attestation (near/mpc issue #823); and the
    fixes made after the incident were in no tagged release on 2026-12-04.
  - **Who uses which domain**, on 2026-12-04: on testnet, 1,599 of the last 1,600 `request_app_private_key` calls
    used domain 2; the one on domain 6 was a throwaway test, answered correctly in 3.1 s. No CKD call on domain 6 was
    found on mainnet. Domains 0 to 7 are live on both `v1.signer` (mainnet) and `v1.signer-prod.testnet`, contract
    3.19.0, threshold 11 of 16.
- Why sandbox-dev doesn't move now (the repo-side points checked against the code on this branch):
  - sandbox-dev's addresses never carry over to mainnet: mainnet starts with its own final accounts and its own pinned
    key at the address freeze (D965), and `ckdDomainId` is a per-env manifest value that the deploy scripts pass to
    the contract's `new` (`scripts/lib/deploy-plan.ts`, `contracts/hana-signer/src/init.rs`). A move would only protect
    test wallets.
  - On a deployed contract, `ckd_domain_id` is stored state with no method that changes it (`lib.rs`; `migrate.rs`
    copies it as it is). A move needs a governed upgrade whose one-off `migrate` changes it, which changes every
    sandbox-dev address, shortly before the audit.
  - The wallet directory would need a clean-up. Where the vault sends a NEAR record (an SDK of 0.4.0 or later), a
    returning user's whole wallet record is refused with `409 near_account_mismatch`, because their new NEAR account
    differs from the recorded one (D762, `apps/api/src/directory/record.ts`), so none of the new addresses is
    recorded; otherwise the new EVM and Stellar rows are added beside the old ones, which stay. Passport Home's
    address-mismatch alert (D967) would fire for every wallet opened there.
  - The key would be re-pinned (`fetch-ckd-key` reads the manifest's domain) and the hosted pages rebuilt and
    redeployed. Every saved vault record would stop opening, since it is sealed to the pinned key's hash
    (`ckdKeyHash`, `packages/core/src/layouts.ts`), so every browser signs in again.
  - sandbox-dev wallets holding small real funds from the mainnet demos (D428) would need care first: their keys could
    no longer be derived after the move.
  - Partners would need no new SDK: the pinned key is checked only in the hosted pages (`packages/web`'s vault, login
    and export pages), not in the partner client.
  - An earlier recommendation in the same conversation, to move sandbox-dev now, was withdrawn for these reasons.
- Not decided here, recorded so it isn't mistaken for a decision:
  - a contract check that refuses an app key that is the identity point: approved later the same day, recorded in D969
    (in an open branch);
  - sending any of the questions below to NEAR: the Tech Lead has no NEAR MPC contact at present.
- Open: whether domain 6 answers CKD on mainnet (it has never been asked); whether and when domains 0 to 3 are
  retired; whether more domains are coming. Questions for NEAR, kept here until there is a contact
  (`instant-signin-spec.md` Appendix A holds three earlier ones):
  1. Will domains 0 to 3 be retired or stop answering, on mainnet and on testnet, and with how much notice?
  2. Is domain 6 the supported CKD domain for outside apps on both networks, and is its key published anywhere other
     than the chain?
  3. Could testnet's domains be reset?
  4. Which release contains the fixes made after the incident, and is it live?
  5. Have domain 6's shares been exported through backup services, and when is the "Hard Launch"?
  6. Will the Hard Launch or a key refresh bring another set of domains?
  7. What is the policy if a domain is compromised after apps hold funds on it?
- Before launch (`mainnet-readiness.md` rows 8.1 and 8.7): domain 6 confirmed at the address freeze; its key pinned
  from three operators and compared with a second source (NEAR's published MPC key material, D100; whether NEAR
  publishes domain 6's key anywhere but the chain is question 2); a first harmless
  CKD request on domain 6 on mainnet (a throwaway account and path), its answer checked against the pinned key.
- Address impact: **none now.** sandbox-dev stays on domain 2 and no mainnet address exists yet. Point 1 chooses an
  input to every mainnet address (the domain's master secret), final at the address freeze and never changed after.
  A move of sandbox-dev, if it ever happens, changes every sandbox-dev address.

