# Security model

Who is trusted for what, every key and secret, the invariants and where each is enforced, auto-approve rules, and
known open issues.

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

Component map and flows: `docs/architecture.md`. On-chain layouts and the contract's own security notes:
`docs/contract-interface.md` ("Security notes (for reviewers)"). Browser parts (vault, auth pages, partner client)
are in `packages/web`.

## Trust roots in one paragraph

A user's key is `CKD(MPC, signer account, path)` followed by derivation v1 in the browser. Whoever can make
`hana-signer` call the MPC for a path, with an app key they hold, gets that user's key. The contract does that only
for a session opened by a Google ID token whose `sub` is the user's and whose nonce commits to the caller's session
key. So the roots are: the **MPC network** (threshold), **Google** (signs tokens), **whoever controls the signer
contract** (its code, its issuer keys), and **the code the user's browser runs** on `vaultOrigin`/`authOrigin` (Hana
serves it). Hana's API never receives S, PRK, a chain key or the session private key in any designed flow; the MPC
answer is encrypted to the browser's ephemeral BLS key `a`.

## Parties

| Party | Trusted for | Can | Cannot |
|---|---|---|---|
| NEAR MPC network (threshold 11 of 16 nodes on 2026-12-04, D968; TEEs, see the note below) | Holding the CKD master secret of the env's CKD domain; answering only `hana-signer`'s requests for the requested `app_id` | ≥ 11 colluding nodes (or a TEE break of that many): compute any user's S | Below threshold: nothing. It never learns S (the answer is encrypted to `a`) |
| Google | Signing ID tokens only for the real account | Mint a token for any `sub`, client and nonce → open a session and derive that user's key in any scope | Nothing beyond what a token gives; it never sees keys |
| Hana operator (owner, signer, relayer accounts; Cloudflare account) | Running the contract, API and pages honestly | Serve modified vault/auth bundles: at once, and every key of every user who loads them while that lasts (the page-serving trust root). On chain, only the governed paths (`docs/governance-spec.md`): the owner (the council DAO, 2 of 3) or `KEYS_UPDATER_KEY` **proposes** a Google issuer key, which waits `issuer_key_delay_ms` in public (mainnet 2 h) and which the watchdog cancels when Google doesn't publish it; only the owner posts an email issuer key, which waits at least `governance_delay_ms` and can't be confirmed early; the owner upgrades the contract by `propose_upgrade` (a code hash) and `execute_upgrade` after `governance_delay_ms` (mainnet 72 h), public and cancellable. An active forged issuer key or an upgrade is total control (mint tokens, or MPC requests for any path). sandbox-dev alone keeps the signer account's full-access key (D86): there, total control at once. Suspend apps, stop relaying, list or remove shared clients (removals at once, additions after `change_delay_ms`) | Outside sandbox-dev: change the contract's code or install an email issuer key before `governance_delay_ms`, or do either without a public event (no full-access key exists on the signer); install a Google issuer key before its delay, unless a watchdog with confirm power confirms it early (the owner and such a watchdog together install one at once, `docs/governance-spec.md` "What each party can do after this batch"). Move a scope's registered clients or owners, or block derivation for a scope with its own client, **without** an upgrade or modified pages. Read keys in normal operation |
| API Worker logic and D1 (not the pages, not the secrets) | Gating and relaying; holding shares | Deny service; with `VAULT_KEK` plus a device dump, get PRK; point a vault at another scope of the same user only together with a Google client the registry maps to that scope (the vault's login check, D56, refuses any other combination); set or widen `raw_sign`/policies (the user still approves raw requests and must accept a new `policyId`); make the vault page frameable by another origin (D1 origins) | Substitute the signer, path or CKD key (pinned in the bundles, path computed in the vault); read or swap the relayed token (end-to-end encrypted); sign without the vault |
| Partner (app owner) | Its own app config and, in own-client mode, its Google client | Own-client mode: obtain tokens with any nonce for its client and derive its own users' keys in its scope (inherent: Hana can't see Google client settings). Set an auto-approve policy (delayed; users must accept it). Through its console (C10, `ConsoleRpc.listUsers` / `getUser`, D315, D346): its own scopes' users, their User IDs (the identity token's `sub`) and Support IDs, created and last seen, connected account kinds and wallet addresses; and a user's email address only once that user shared it with one of the org's live apps (D411: the copy kept while the consent is granted, with the app and when; a search by a full shared address, exact) | Anything in another scope. In shared mode: derive keys (no token with a nonce of its choosing). Read a user's internal id `hu_…`, sub, identity key, or an address the user didn't share with one of its apps or has revoked (never selected for it; a search by sub, internal id or partial address refused), or another org's users (`not_found`, as no user) |
| Partner page (incl. XSS, malicious dependency) | Nothing | Start a login (visible popup), read addresses, queue signature requests, drive an unlocked vault within its idle/absolute limits, get requests signed that match an accepted auto-approve policy; navigate, close or focus the approval popup it opened (D99, "Approval popup opened by the partner page") | Read keys, tokens, nonces; get any other signature without a guarded Approve in a Hana popup |
| User's browser and device | Running Hana's pages; keeping the profile private | Malware or an extension in all frames: everything the user can do, including reading an exported key (on screen, or from the clipboard after Copy key, D268). A disk dump with a live share: unlock and get PRK | After logout, idle or absolute expiry or revoke: nothing (an open export window erases its key then too, and at most 5 min after deriving it, D111). A derive (the persisted session is used up) |
| NEAR RPC (manifest `rpc`, and `rpcFallback` and `apiRpcFallbacks` when set) | Liveness, honest views | Fail derives, report wrong counters or a wrong registry answer (a refused login), delay. For most reads the fallback is asked only when the primary fails, so a lying primary is not outvoted there. The API's views and transactions likewise reach `apiRpcFallbacks` (else `rpcFallback`) only when the endpoints before give no JSON-RPC answer (D435): each listed provider is trusted like `rpc` whenever the ones before it fail, and anyone able to make those fail (an outage, a block) chooses which listed provider answers, never an unlisted one. The API never puts an answer to a second provider, and never re-signs on a failed-over broadcast's error (the same signed bytes are sent again and polled by hash: one execution at most). One provider alone could also name another identity's path (a forged "member of account R" view) and forge a CKD answer for it when it knows R's secret (R's owner), which the pairing check would pass: so every path that isn't the signed-in identity's own is read on `rpc` and `rpcFallback` separately and must agree, or the login (or export) is refused (D263) | Forge a CKD result for the user's own path (pairing check against the pinned key, which was read from ≥ 3 independent providers that all agreed at one final block, D100); steer a login to another identity's path unless both providers lie the same way, or one operator runs both: on testnet that is accepted: sandbox-dev's two were both FastNear's, and since D977 (live since 2026-12-08) its second is dRPC, assumed but not verified to be another operator (dRPC routes requests to several node providers); dRPC's free plan ends a request after about 2 s with HTTP 408, which the API takes as a "not yet" and polls (no failover); on a production network the manifest must name two different operators (`rpcOperator`, `rpcFallbackOperator`), refused by the schema and `deploy-check` otherwise (D903; not in force until the schema admits another network than testnet; the names are a declaration checked in review, not proof: "FastNear" and "FastNear Inc" pass as different) |
| Email issuer (`apps/email-issuer`: its Worker, `K_sub`, its signing key) | Which email identity an address is (only it holds `K_sub`), sending codes, minting email tokens only after a code or for a Google-verified address | Everything its signing key gives (log into email-rooted wallets, D200). With its Worker: answer google-match wrongly. Case A, Google-hosted: mint an `auto_link` token joining a **new** Google user silently to an email wallet it controls, so the user's Google login opens the attacker's wallet; answer `none` for a user who has an email wallet, so their Google login opens a second wallet (D266, accepted: the vault can't check the match without the address) | Attach an email identity in a plain Google login (D139: case B needs this popup's own email step); reuse a link token for another session, join or epoch (D133); link without the contract's link counter seeing it (D200, the watchdog alerts on bursts) |
| Anyone watching the chain or mempool | Nothing | Read used tokens (openid-only claims via the API), replay `create_session` with them (the vault derives with the next counter), replay a whole combined call (burns a `max_uses = 1` login: `session_consumed`; attacker pays gas) | Derive for themselves (needs the session key; the answer is encrypted to `a`) |
| CoinGecko (the sandbox mainnet demo only, D436) | Liveness of a price; a price within the band (floor to fixed-table ceiling, per asset), no more | Nothing unbounded: lie or fail within the band (see "The mainnet demo") |
| Partner backend (identity tokens) | Verifying identity tokens as `docs/integration.md` section 15 says (`aud`, `iss`, `typ`, ES256) | Hold its users' tokens (≤ 1 h each) and what they say: `sub`, `sid`, addresses; act as a user **at itself** with a stolen token until `exp` | Use a token at Hana or another partner (`aud`, no Hana API accepts one), reach a key, map its `sub`s to another partner's or to a Google account (keyed HMAC per scope) |
| Another website | Nothing | Embed a vault with its own `pk` and log users into its own scope (legitimate) | Frame the vault for app X (`frame-ancestors`), receive `auth-params` (the popup checks `event.origin` and `event.source`), inject a token (the relay slot is written only from `authOrigin`, read only with `relayReadKey`) |
| A network's widget page opened outside the partner's pages (D934) | A partner app's settings (publishable key), which are public | With the widget's address frame-only: nothing (the vault refuses it on its own, and inside any page the app doesn't list); unmarked, as before: use the partner's app there | Appear to the person as the partner's site: the windows name the top-level page only from `location.ancestorOrigins`, else say the browser didn't |

**The MPC's CKD domain (D968).** The env's CKD domain (`ckdDomainId`) decides which master secret every key comes
from, and that secret never changes. sandbox-dev uses domain 2, NEAR's older CKD domain: after NEAR's incident of
November 2026 (one operator's key shares extracted), NEAR created new domains inside TEEs and asked apps to move, and
domain 2's shares spent months on servers without TEEs, at thresholds as low as 5 of 8. Our inference, not NEAR's
statement: old shares of one past epoch, at that epoch's threshold, could still rebuild domain 2's master secret, and
with it every user's key. So the threshold above is a weaker bound for domain 2 than the row says. Mainnet is
planned on domain 6, to be confirmed at the address freeze; its gain is narrower than "made inside TEEs" (backup
copies outside the TEE are still possible during NEAR's "soft launch", and the MPC contract still has a path for
nodes without TEE attestation). sandbox-dev stays on domain 2 for now, as a test env (D39, D968).

## What a compromise gives

| Compromised | Effect | Limits |
|---|---|---|
| One session-pool relayer key | Burn its allowance (≤ 2 NEAR default); relay session methods | Receiver and method list fixed on chain; every method still needs a token or session signature. DoS only |
| An owner-pool key | Burn ≤ 0.5 NEAR; relay owner methods | Every owner method needs an owner proof on chain; logins unaffected |
| A NEAR relay key (`NEAR_RELAY_KEYS`, full-access on `near.relay.account`, D734) | The relay account's whole balance (sandbox-dev: keep about 25 NEAR, D793), and anything that account can do | A separate account holding nothing else, no role in hana-signer, the pools or any user's key; logins, owner actions and Home unaffected. Rotate: `docs/operations.md` "NEAR relay" |
| The EVM sponsorship relayer key (`EVM_RELAY_KEYS`, D834, D849, D851; not live) | The relayer EOA's whole balance on each sponsored test chain (keep about 0.1 test ETH), and sending as the relayer | Signed batches still need each user's own signature over the calls (the delegate checks it): no user's account can be made to do anything it didn't sign; a separate EOA with no other role. Another sender using the key makes the relayer stop (`foreign_transactions`, `nonce_consumed_elsewhere`, D851). Off at once: delete the secret (`docs/operations.md` "EVM sponsorship relay (not live)") |
| The EVM read endpoint's URL (`EVM_SPONSOR_RPC_<chainId>`, D851; not live) | The provider account's quota; and, since the relayer believes this one endpoint, a lying endpoint can make the relayer stop, or record a transaction as mined that wasn't (its budget then settled wrongly) | It can't make the relayer sign anything but a verified batch or a same-nonce replacement; a contradiction later halts it (`nonce_gap`). A Worker secret only, never logged |
| The EVM delegate's deployer key (a Foundry keystore on the operator's machine, testnet only, D849) | Its own test ETH | No role after the deploy: the delegate and `CheckIn` have no owner, no initializer and no upgrade path, and their addresses are fixed by CREATE2 from the source, so the key can't change or replace them |
| `KEYS_UPDATER_KEY` (Worker secret, function-call key on the signer account) | Governance contract (sandbox-dev since 2026-10-30): **propose** an attacker RSA key (`set_issuer_key`), which waits `issuer_key_delay_ms` (mainnet 2 h) in public. v1 contract: set it at once → mint Google tokens for any `sub` → derive any user's key | The watchdog cancels a pending key Google doesn't publish within one run and deletes every updater key; an active one (the watchdog was down) makes it pause and delete every updater key (D82, D126). Full table: `docs/governance-spec.md` "What a compromise gives"; recovery: `docs/playbooks.md` `updater-key-stolen`, `forged-active-key` |
| The email issuer's D1 (a Cloudflare account member or token that can read it, or the Worker) | The user directory (D269): every recorded user's verified address, joined to their `sub`, so to their on-chain path, balance and history, and the apps they use (accepted by the user, D269) | Log in as anyone or mint a token (no key is in the D1) |
| The admin Worker (code or its Cloudflare deploy rights), for the user directory (C8b) | Read the directory through `DirectoryRpc` only while a staff member is sending it requests (each call needs a live Access JWT of the admin application, ≤ 1 h, which the issuer verifies itself and records as the actor), at most 300 identities in any 5 minutes per staff member (D951: a script can read up to 3 600 an hour and up to 86 400 in a UTC day; before D951 the cap was 500 an hour and 2 000 a day) | No write to the directory, the hints, suppressions or the audit (a service binding of reads, no D1 binding); every read leaves an `email_admin_audit` row naming the staff email, written in the read's own D1 batch; no read without a JWT; the 5-minute limit and the daily alert are the issuer's: the admin Worker can neither lift the limit nor stop the alert (the staff member's limiter object sends it from its own alarm, D951) |
| A staff member's admin sign-in (a stolen Cloudflare Access session or the staff member's unlocked laptop), for the user directory (D951) | Read the user directory through the Users screen and the Support ID lookup as that staff member. **Before D951 one staff session could read at most 2 000 records a UTC day (and 500 an hour); now up to 300 every 5 minutes, that is up to 86 400 a UTC day**, with one alert email to the security alias once 2 000 is passed and nothing that stops the reads. Accepted by the Tech Lead 2026-12-02 for the testnet stage (a determined attacker goes for the database, not the portal); to revisit before mainnet. **Calls are capped too** (after PR 183's review, the Tech Lead 2026-12-02): at most **30 look-ups in any 5 minutes**, found or not, so one session makes at most **8 640 calls a UTC day**: at most 34 560 D1 rows and 17 280 Durable Object rows written (of the Workers Free plan's 100 000 a day each); refused calls write nothing. **D1 rows read** (the Tech Lead's option a, 2026-12-03, and the review of 8959e05b): a broad search (by part of an address, a sub alone, or a filter without a full address: no index narrows it) reads about 2 × the directory's rows, so at most **5 broad searches in any 5 minutes** per staff member (1 440 a day, every Next page counted); every other call reads through an index named in its SQL (`INDEXED BY`, so the planner can't scan instead), at most about 132 rows. A staff member's worst day is about 2 880 × the directory's size + 1.04 million rows read, against the account's 5 million a day, past which D1 refuses every query on the account (email login included) until midnight UTC. With 1 million kept for everything else, one staff member stays inside up to about 1 030 identities, two up to about 330, three up to about 100: **the search index (option b, `docs/mainnet-readiness.md` 4.26) is due before the directory reaches 300, and before a third staff member is added**; until then a stolen staff sign-in can't stop email login this way, past it it could | Every read audited under the staff email (`email_admin_audit`); a search or an open naming one person needs a support reference (D410); at most 20 identities per Support ID lookup; the alert past 2 000 is claimed in the staff member's limiter object the moment the day passes it and sent from that object's alarm, needing no later read, retried for about a day and, if it never goes, logged `directory_alert_not_sent` (error) and shown on the admin's Email issuer page; the email points at `docs/operations.md` "Stopping a staff member's access at once" and says that removing the person from the Access policy alone doesn't end a sign-in they already have (a session lasts 1 h; 8 h on sandbox-dev, D437): their Access sessions are revoked in the dashboard, and the issuer, redeployed without them on `admin.staffEmails`, refuses their reads at once (it checks the list on every read); until then the stolen session reads on |
| The `access-setup` Cloudflare API token (D409; exists only while the admin's Access is set up) | Any Access application and policy of the API's Cloudflare account: loosen, bypass or delete the admin's (and the issuer's staff) application | A loosened policy alone lets nobody in: the admin Worker and the issuer verify the Access JWT themselves (`aud`, `iss`, a `sub`) and check the email on their own staff allowlist (D88), which the token can't change; no login method, team, Worker or secret edits. Worst case: staff locked out until `access-setup <env> --yes` runs again with a new token; `--check` shows the change |
| The email issuer's Worker (code or secrets) | Its signing key's powers (D121, D200), and google-match's answers: join new Google users to email wallets it controls (case A, Google-hosted, silent), or answer `none` (a second wallet) (D266). Of the API, only IssuerRpc's three read-only lookups (an app's issuer view by key or id, whether a scope has an email app): no write and no other read of the API's D1 (D434) | Never a case-B join without the popup's own email step (D139); every link bound to its session and the chain's state (D133); the link counter and the watchdog see link bursts (D200); custody: KMS and a second signer before mainnet (D121); no API D1 binding (D434) |
| Owner key (governance contract: the council DAO, 2 of 3) | Two council keys: issuer keys (delayed like the updater's), config, pause/unpause, upgrades and owner transfer (after `governance_delay_ms`, mainnet 72 h), surplus withdrawal | Every delayed action is public and cancellable by the owner; the watchdog alerts on each (`governance_change`). See `docs/governance-spec.md` and `docs/playbooks.md` `unexpected-owner-action` |
| Signer account full-access key (sandbox-dev only, D86) | Redeploy the contract at once: anything, including MPC requests for any path; total control of that testnet env | Outside sandbox-dev none exists: the manifest schema refuses `allowSignerFullAccessKey` off testnet, `deploy-contract` allows it only in `local*`/`sandbox*` testnet envs and otherwise blocks on any full-access key on the signer, and a new env's signer is created by one batch that deletes its creation key (`--creation-plan`). There the signer's only keys are updater keys, and code changes only by the owner's `propose_upgrade`, then `execute_upgrade` (anyone) after `governance_delay_ms` (mainnet 72 h). Open issue (e), fixed by the governance contract (D33, D80–D86); `docs/governance-spec.md` "Signer account full-access key" |
| D1 | App origins (→ `frame-ancestors`, parent-origin checks; a bare write of an `app_origins` row with `active_from` set skips the guarded-change delay), app scope, settings incl. bare writes of `raw_sign`/policy without the pending delay, suspensions; `share_enc` rows. The API's hourly drift detection (`changes/drift.ts`) flags such writes of origins, policies and raw signing against `guarded_changes` and the 0006 baseline (only while no later `app_changes` row ended a baseline value) as `drift` security events; it can't catch an insider who also forges those rows, and doesn't cover keys, suspension bits or deletion (a bare write of `app_keys`, `suspended_by` or `deleted_at` goes unflagged; `app_changes` has no row for it). Partner labels (D894): a bare write can put any document in force, or undo a block, a removal or a staff switch; `labels/drift.ts` flags each against `app_changes` and `label_control_log` the same way, with the same residual (forged ledger rows); the vault still re-hashes and re-parses each document with its own parser | `K_s` needs `VAULT_KEK`; a policy needs the user's consent to its `policyId`; raw requests still need approval |
| `VAULT_KEK` | Unwrap every `K_s` in D1 | Useless without a device's IndexedDB record (PRK is encrypted under `K_s` only on the device) |
| API Worker code or all Worker secrets, or the Cloudflare account | Everything: the API Worker renders the vault page (inlined config, `frame-ancestors`) and holds `KEYS_UPDATER_KEY`; the same account deploys the two page Workers that serve the vault and auth bundles | Single trust root. Mitigations: small vault bundle, strict CSP, no third-party script, narrow `frame-ancestors` |
| `vaultOrigin` | Every key of every user that loads it (PRK in memory) | — |
| `authOrigin` | Tokens of logins it handles; approve anything it shows; export keys | Must still go through the vault for PRK (export does its own login) |
| Partner origin | As "Partner page" above | Bounded by approval and the accepted policy |
| A partner's Google client (own-client mode) | Tokens with chosen nonces for that scope → that scope's users' keys | Other scopes |
| Hana's shared Google client or its Cloud project | Break isolation of every `allow_shared` scope | Own-client-only scopes |
| Leaked in-memory PRK | Every v1 chain and account under that `key_index` | Other `key_index` values; rotation is the only remedy |
| An identity signing key (the active one on the Worker, or a published standby or next key from `.secrets/`) | Forge identity tokens for any user of any app: be anyone at every partner that uses them as login evidence, while partners trust the key | No key, no signature, nothing at Hana or on chain (no Hana API accepts the token). The standby is never on the Worker (D177), so a Worker or Cloudflare leak exposes the active key only. Testnet only: staging and mainnet sign with a non-exportable AWS KMS key (next row). Recovery (playbook `identity-signing-key-compromised`): switch to a key the incident didn't touch (the standby, or a fresh one when both may be exposed), unpublish the exposed ones (partners reject them within 10 min), tell partners. A key of the attacker's own put in the JWKS (through the API Worker or the Cloudflare account) pages critical from the watchdog's pin check within one run, and fails the outside probe within the hour (D382), **if** it is served to them too: the same attacker can serve the watchdog and the probe a clean JWKS, or publish for less than a run (D210). Partners trusting the JWKS URL accept it until it is removed; partners pinning thumbprints never. A stolen key of Hana's own is invisible to both (its kid is pinned) |
| The KMS signer's AWS access key (`IDENTITY_AWS_*`, or the API Worker itself on a KMS env; none yet) | Have KMS sign forged identity tokens for any user of any app while the access key is active. The key itself can't be read or exported | Only `kms:Sign` on the active key with `ECDSA_SHA_256` and `DIGEST` (IAM policy; the key policy refuses `Sign` by any other principal, grants to everyone, key changes to all but the break-glass role). The standby isn't in the IAM policy (which also denies `Sign` on any other key), so it stays clean for the switch (D219). Only long-term credentials sign: the key policy denies `Sign` to session credentials, because the holder can always call `GetSessionToken` (no policy can deny it), its sessions keep the user's live permissions, and deactivating the access key isn't proven to end them (confirm on staging). Every signature is in CloudTrail, matched by `userIdentity.arn` (the planned reconciliation and alarms find unexplained ones; `GetSessionToken` by the signer user is an alarm). Recovery (planned playbook `identity-kms-signer-compromised`): deactivate the access key, check the `NoSessionCredentials` deny is on every key, switch to the standby, unpublish the suspect key, tell partners with CloudTrail's window and count |
| `IDENTITY_SUB_KEY` | Map partners' `sub`s (also the partner console's User IDs and so the Support IDs, D346) back to on-chain paths, so to the Google `sub` (privacy); and, on a shared scope, compute each app's own User ID and link one person's IDs across the network's apps (D919) | Funds and keys unaffected. Never rotated: a new key changes every user's `sub` (and User ID and Support ID) at every partner (a `u2_` scheme with a 90-day `legacy_sub` window if it ever leaks) |
| The ledger writer's credential (`usage_writer`: the Hyperdrive config, `.secrets/<env>/neon-usage-writer.url`) | Insert made-up usage events (any org, app, uid) and identity counts; call the report functions (C12) for any org | No read or change of any table (functions only, D141); events can't be altered or deleted, so real ones stay. Billed gas comes from settlement, which reads each `near_tx` at FINAL from chain (C12): a made-up hash never settles, and a real transaction that isn't the event's own is refused (D321: a `near_tx` another relayed event carries bills neither event, also at read time; a key outside the env's pools, or a transaction whose signer, key, nonce or receiver differ from the event's, is `unsettled` `signer_mismatch`), each refusal alerting the security alias. A flood of made-up events can only slow settlement (each unknown hash is read at most once an hour, D322) and show as unsettled. Rotate with `usage-setup roles --yes` (resets both through Neon's API, D403), then re-create both Hyperdrive configs |
| `USER_ID_KEY` | Link a known Google `sub` to its ledger uid in a scope (and so its activity); with the ledger, re-identify users; compute any user's wallet-directory internal id (D312, staff only since D346) | No funds, keys or logins. Never rotated within a contract term (a new key makes every user new in MAU and gives every user a new user id); API only, never logged |
| `FINGERPRINT_SALT_KEY` (instant sign-in, D982; optional, off everywhere) | Work out every wallet's fingerprint salt (every path is public), then test any candidate address against the entries on NEAR: tie Google accounts to wallet addresses, with a proof anyone can check against the public chain | No funds, keys, signing or logins. Replaced only on purpose (`--replace-salt-key`): each record keeps its own salt, so a new key is used only for records made afterwards, and entries already on chain stay testable with the old one; API only, never logged; leak: playbook `fingerprint-salt-key-leaked` |
| The API's D1 write to `wallet_fingerprints` or `env_settings` (migration 0040) | Make a vault show a wrong address early (until its own key disagrees, a few seconds later) and, for a `confirmed` row, send it to an opted-in partner page marked "not yet confirmed"; turn instant sign-in on | Change any key, address or signature: the vault checks each record against the entry on NEAR before showing it (a written row the chain doesn't hold is never shown), and the key it derives decides |
| The API's D1 read (the wallet directory, migration 0011; a Cloudflare account member or token that can read it) | Every recorded user's subs (Google and email), joined to their wallet addresses and so to their on-chain balances and history, per scope; with the issuer's directory, to their email (D269's cost, D310) | No key, token or signature is stored; a write could only mislead staff and partners' views, never move funds or change a login. Staff read it through `AdminRpc` and the CLI (statements off the argv, D316) |
| `IDENTITY_SEAL_KEY` (D438) | Open sealed addresses an attacker also holds (a vault's IndexedDB record, a relay slot's plaintext, an issuer answer): the address of each such session; seal an address of their choice for a session they control, so share a false "verified" address with an app, as themselves only | Only blobs they already have; a forged blob still needs that session's key to be used; no funds, keys or other users' consents |
| `EMAIL_CONSENT_KEY` (D439) | Test guessed addresses against the `email_mac` of `declined` rows (with the API D1); search a partner's shared addresses by MAC | Granted rows already hold the address; no funds or keys |
| `email_consents` (the API's D1 read, migration 0014) | Every address users shared with each app, with their User IDs | Only shared addresses (declined rows keep a MAC, no address); no subs, keys or funds |
| `home_profiles`, `name_shares` (the API's D1 read, migration 0021) | Every name users set in Hana Home (keyed by the sign-in identity's provider and `sub`), and which apps each account shares it with | Names only; no keys, tokens or funds (the `sub`s are already in the wallet directory) |
| One identity token (a partner's log, transit) | Act as that user at that partner's backend until `exp` (≤ 1 h) | That partner only (`aud`); never at Hana or on chain |
| A session key (with its vault record) | Also: mint identity tokens while the session is live | The same session's limits, its app only; a logout or revoke stops new tokens in every app of the scope (the share check, D178: a share is kept 24 h after it dies; a logout deletes the record, and with it the session key, before its share's revoke reaches the API, D949), the 1 h `exp` bounds the old ones |

## Key and secret inventory

| Key / secret | Type | Lives in | Held by | Lifetime and rotation |
|---|---|---|---|---|
| Platform key (D918) | ECDSA P-256 public key (65 bytes) and its RFC 7638 fingerprint | D1 `platform_keys` | public (the network holds the private half in its own KMS or HSM; never sent to Journear, refused with plain words if pasted) | Registered, then in force after a confirmation or 24 h; a year in force, warned 30 and 7 days before; stopped at once by an owner, staff or the emailed link. Signs nothing for Journear: nothing verifies with it until piece P3 |
| CKD master secret | BLS12-381, threshold-shared, one per CKD domain | MPC nodes (TEEs) | NEAR MPC network | Not Hana's. Never changes through NEAR's resharing; a new network or another CKD domain (`ckdDomainId`) changes every address. sandbox-dev uses domain 2, mainnet is planned on 6 (D968) |
| CKD network public key | BLS12-381 G2, public | manifest `ckdNetworkKey`; build constant of vault/login/export bundles | public | Pinned with `scripts/fetch-ckd-key.ts` from ≥ 3 independent RPC providers that must agree, with the block recorded (`ckdNetworkKeySource`, D100); never read at runtime by the pages. Providers are counted by registrable domain; on a production network also by declared operator (`ckdSourceOperators`, three different ones, D904: not in force until the schema admits another network, and a declaration checked in review, not proof). sandbox-dev's three hosts are two operators (FastNear twice, dRPC), accepted on testnet. On every network one host carries one operator across the fields that name it, and a manifest with a key twice in one object is refused (D904, after PR 133's review) |
| S (CKD secret) | 48-byte G1 point | Browser memory only | vault / export window | Zeroed by `extractPrk` (`packages/core/src/derivation.ts:46`) |
| PRK | 32 bytes | Vault memory; IndexedDB record as AES-GCM under `K_s` | vault | Zeroed at `expiresAtMs` and after the in-memory idle limit, min(the app's `idle_ttl_ms`, 2 h: `MEMORY_IDLE_MAX_MS`, D967), with no request that uses the key (each by a timer, and on the first use past it if the timer is late; after the idle limit a `'session'` record can be unlocked again while its share is alive), logout (any tab of the app), a `revoked` broadcast for its share, a newer login. Rotation: new `key_index` |
| Chain keys (Stellar seed, EVM `d`; the NEAR seed; the Solana seed, a separate ed25519 key, only with the `solana` switch; the Sui seed, another, only with the `sui` switch) | ed25519 seed, secp256k1 scalar | Derived per signature, zeroed in `finally` (`withChainKey`, `derivation.ts:149`) | vault; export window shows one on request, or copies it to the clipboard on the user's click (D268: out of Hana's control from then on, a best-effort blank after 60 s) | In the vault, same as PRK. In the export window (D111, sweep AUTH-1): zeroed and taken off the screen at the first of 5 min after it is derived (`EXPORT_KEY_LIFETIME_MS`, a timer plus a server-clock check on every reveal and copy), the vault session's end (`sessionExpiresAtMs` in the context, or `hana:export-end` from the vault on logout, revoke, expiry or a newer login), the vault frame going away, and the window closing; exporting again needs a new window and a new Google sign-in |
| BLS app key `a` | BLS12-381 scalar | Memory, one login | vault / export window | Made by `newAppKey` (`packages/core/src/ckd.ts`) at the chain step, dropped after `decryptCkd` (a bigint: dropped, not zeroed) |
| Session key | Ed25519, non-extractable WebCrypto | Vault memory; IndexedDB record in `'session'` mode | vault | ≤ the session (≤ 23 h 50 min app setting, ≤ 24 h on chain; ≤ 7 days less 10 minutes and ≤ 7 days in an env with longer sessions on, D1008) |
| `K_s` | 32-byte AES-GCM key per share | D1 only as `share_enc` under `VAULT_KEK`; vault memory briefly | API generates, vault uses | Ends with the share (idle ≤ `idle_ttl_ms`, absolute ≤ `session_ttl_ms`, revoke) |
| `COINGECKO_API_KEY` (API Worker, optional, D436) | CoinGecko API key (Pro or Demo); may be shared with other Hana projects | Worker secret; `.secrets/<env>/coingecko-api-key` if a copy is kept | the user | Only in CoinGecko's header, for a demo app in a dev env; a leak costs CoinGecko quota, nothing of Hana's |
| `EVM_SPONSOR_RPC_<chainId>` (API Worker, required for each sponsored chain outside `local*` envs: the API keeps sponsorship off and `deploy-check` fails without it, D851 as amended; D847; not live) | an RPC provider URL with its API key | Worker secret, set by the Tech Lead | the API's sponsorship reads | Never logged or answered (the client logs endpoint indexes only); the manifest's `rpc`/`rpcFallback` carry no key. Rotate at the provider, then `wrangler secret put` |
| `VAULT_KEK`, `VAULT_KEK_PREVIOUS` | AES-256-GCM, `<id>:<base64>` | Worker secrets; `.secrets/<env>/vault-kek` (and `vault-kek.previous`), 0600, the only copy | Hana | Generated and set by `scripts/vault-kek.ts init` (wrangler stdin, never printed, file never overwritten). Rotate with `vault-kek rotate`: old value → `VAULT_KEK_PREVIOUS`, new id in `VAULT_KEK`; unlocks and the hourly cron re-wrap (`apps/api/src/vault/kek.ts`, `vault/cron.ts`) |
| `relayKey`, `relayReadKey` | 32-byte AES-GCM key / read capability | Vault memory; `relayKey` also in the login popup's `sessionStorage` until `/login/callback` reads it (`packages/web/src/auth/login-storage.ts`) | vault, login popup | One login; slot lives 120 s |
| Session-pool keys `RELAYER_KEYS` | ed25519 function-call keys on `relayer`, receiver `signer` | Worker secret; `.secrets/<env>/relayer-keys.json` | Hana | Default 3 × 2 NEAR. `deploy-contract` deletes and re-adds. The watchdog alerts on each key's remaining allowance and the account's balance (D150, read-only) |
| Owner-pool keys `OWNER_RELAYER_KEYS` | same, owner methods | Worker secret; `.secrets/<env>/owner-relayer-keys.json` | Hana | Default 1 × 0.5 NEAR; allowance monitored like the session pool (D150) |
| NEAR relay keys `NEAR_RELAY_KEYS` (D734) | ed25519 **full-access** keys on `near.relay.account` (a function-call key can't sign a `Delegate` action) | Worker secret; `.secrets/<env>/near-relay-keys.json` | Hana | The account's balance is the bound (no allowance exists for a full-access key): keep it small. The hourly `near_relay_balance_low` check; a key also in a pool turns the relay off |
| EVM relayer key `EVM_RELAY_KEYS` (D834, D849, D851; not live) | one secp256k1 key, the EOA `evm.sponsor.relayerAddress` | Worker secret; `.secrets/<env>/evm-relay-keys.json` (0600, never overwritten, refused where git would track it) | Hana | Generated by `evm-relay-keys <env>` from the platform CSPRNG; only its address is ever printed. `gen` and `env-secrets` refuse it unless its address is `relayerAddress`; deploy-check's `evm` group reads its balance. The `EvmRelayer` object parses it for each critical section and zeroes it after use (never stored, logged or returned); a key whose address is not `relayerAddress` signs nothing |
| EVM read endpoint `EVM_SPONSOR_RPC_<chainId>` (D851; not live) | an https URL carrying a provider's API key | Worker secret only (`wrangler secret put`), never in the repo or a manifest | Hana | The one endpoint the relayer and the handlers read; never logged or put in an error (`apps/api/src/evm/sponsor-chain.ts`); rotate at the provider and put the new URL |
| EVM delegate deployer key (D849; not live) | secp256k1, a Foundry keystore (`~/.foundry/keystores/<name>`, encrypted) | the operator's machine, never the repo | the user (Hana admin) | Made by `cast wallet new`; `deploy-evm-delegate` never reads it: `cast send --account` decrypts it after a password prompt on the terminal. Testnet only; no role once the contracts are deployed |
| `KEYS_UPDATER_KEY` | ed25519 function-call key on `signer`. v1 contract: `set_issuer_key`, `remove_issuer_key`. Governance contract: exactly `set_issuer_key`, `propose_issuer_key_removal`, `execute_issuer_key_change`, installed only by the contract (`add_updater_key`); the API signs nothing else (`apps/api/src/relayer-config.ts` `UPDATER_METHODS`) | Worker secret; `.secrets/<env>/keys-updater.json` | Hana | 1 NEAR allowance. On the governance contract it can only propose (delayed, cancellable) and execute matured changes; a watchdog deletes it when it proposes a key Google doesn't publish. See open issue (e) and D33 |
| `WATCHDOG_KEY` | ed25519 function-call key on the watchdog's account (manifest `watchdog.account`), receiver `signer`, methods `cancel_issuer_key_change`, `confirm_issuer_key_change`, `pause`, `delete_updater_key`, 1 NEAR | Watchdog Worker secret (its own Cloudflare account); `.secrets/<env>/watchdog-secrets.json` | Hana (operator) | Created by `watchdog secrets <env> init`; rotate by adding a new key, then deleting the old (`docs/operations.md` "Watchdog service"). DoS power only (cancel, confirm a proposed change, pause, delete updater keys) |
| `WATCHDOG_STATUS_TOKEN` | random bearer token (32 bytes, base64url) | Watchdog and admin Worker secrets (the admin's from C14, uploaded through stdin with `jq -e`); same file | Hana | Read, acknowledge and send a test page: a holder can stop re-sends of an alert already paged, never a first alert or a check, and can ring the founders with a page labelled TEST at most once per 5 min (D449: a nuisance, not a way to hide or forge an alert). In the admin Worker only `src/watchdog.ts` reads it, into the `Authorization` header of its calls to `WATCHDOG_URL` (https origin, redirects refused); never in a response, a log line or the browser (D330) |
| Watchdog alert credentials (`SENDGRID_API_KEY`, `SLACK_WEBHOOK_URL`, paging app, `HEARTBEAT_URL`) | API keys / capability URLs | Watchdog Worker secrets; same file | Hana | The watchdog's own, not the admin Worker's or the issuer's (D87, D401); its SendGrid key is Mail Send only but not limited to a domain ("Email keys" below). Losing one channel leaves two (D85) |
| Watchdog's Cloudflare account | account credentials | the operator | the user | Separate login and MFA from the API's account (D86); a compromise gives the watchdog key and its alerting, caught by the dead-man's switch |
| Owner, signer, relayer account keys | ed25519 full-access (not ml-dsa-65: `docs/decisions.md`) | `~/.near-credentials/testnet/` on the operator's machine | the user (Hana admin) | Manual. Agents never ask for or handle them |
| Demo guestbook account key (`near.demoGuestbook`, D743) | ed25519 full-access, created by `near account create-account` | `~/.near-credentials/testnet/` on the operator's machine | the user | Its only power is over the hackathon demo contract: deploy other code there and rewrite its messages; no user key, address or fund depends on it. Deleted on chain by `deploy-guestbook <env> --lock` once the demo works (then the contract is final; sandbox-dev's was deleted on 2026-11-12, and the account has no access key); agents never handle it |
| Demo stamps account key (`near.demoStamps`, D796) | ed25519 full-access, created by `near account create-account` | `~/.near-credentials/testnet/` on the operator's machine | the user | Its only power is over the passport stamps demo contract: deploy other code there and rewrite every passport; no user key, address or fund depends on it. Deleted on chain by `deploy-stamps <env> --lock` once the demo works (then the contract is final; top-ups by transfer still work); agents never handle it |
| Google ID tokens | RS256 JWT | Transient; public on chain once used | user's browser, relay (ciphertext), API (in transit) | Never logged or stored; openid-only claims |
| Google RSA public keys | JWKS | On chain (issuers); API isolate cache (≤ 6 h stale on fetch failure) | public | v1 contract: hourly cron sync. Governance contract: the 15-min cron proposes and executes delayed changes, the watchdog checks them against its own JWKS copy |
| Console owner-action tokens | RS256 JWT (console audience) | Transient; `sha256` marker in a `RateLimiter` until `exp` | partner owner | Single use (nonce bound to `action_nonce`, recomputed by the API's precheck before relaying); on both paths held to the claim allow-list (no `email`/`hd`/name: it is public once relayed; `token_has_pii`, D274, D277) |
| Console step-up tokens for guarded changes (batch C6) | RS256 JWT (console audience), nonce = the origin-change or settings-change layout | Transient: verified by the API, `sha256` marker in `owner-actions:tokens` until `exp`; never logged, stored or returned; only its verified `sub` is kept (`proposer_sub`, `actor_sub`) | partner owner | Single use; ≤ 300 s old; bound to one change at one version; refused with `email` or `hd` |
| Publishable keys | `pk_test_` / `pk_live_` + base58 | D1, partner pages | public | Not secrets |
| Invite link tokens | T = HMAC-SHA256(`INVITE_LINK_KEY`, "hana-console/invite/v1" ‖ borsh(invite id)), 32 bytes | The invitee's mailbox (`<console.origin>/invite#t=…`, a fragment); `CONSOLE_DB` holds only sha256(T), set by the admin Worker's ack | the invitee | 7 days from creation, single use, email-bound; works only after every notice send was accepted. `INVITE_LINK_KEY` is the admin Worker's secret (C8), never the console's (D240) |
| Owner-grant cancel tokens | T = HMAC-SHA256(`CANCEL_LINK_KEY`, "hana-console/owner-grant-cancel/v1" ‖ borsh(grant id)) | The grant notice's recipients (every owner, the security contacts, the alias); `CONSOLE_DB` holds only sha256(T) | them | Cancels one owner grant once, by POST, until `owner_from` |
| Console session cookies (`__Host-hana_cs`) | 32 random bytes, b64url | The member's browser (`HttpOnly`, `SameSite=Strict`, console origin); `CONSOLE_DB` holds only sha256 | the member | 2 h idle, 12 h absolute; revoked on removal, role change, disable or a freeze of the member's only org. Created by sign-in (C9), a new one each time |
| Console sign-in flow cookies (`__Host-hana_pre` on the console origin, `__Host-hana_af` on the auth origin) and the start handle `f` | 32 random bytes each, b64url | The browser (`HttpOnly`, `SameSite=Lax`, 10 min); `CONSOLE_DB` holds only sha256 of each (and of the state derived from `f`) | the member's browser | One flow (5 min), cleared at its end; bind create → complete and start → callback to one browser (D291) |
| Console handoff codes | 32 random bytes | The callback's `Location` (`?h=`) for one hop; `CONSOLE_DB` holds sha256 and the verified `{provider, sub, email, hd}` (overwritten when used) | the member's browser | 60 s, single use, only with the flow's `__Host-hana_pre` |
| Console sign-in ID tokens and Google's access token (C9) | RS256 JWT (console audience), `scope=openid email` | Transient: the callback's memory between the code exchange and the handoff row | the console Worker | Never relayed, stored, logged or returned; claims held to the allow-list (with `at_hash`, D342) plus `email`, `email_verified`, `hd` (D290) |
| `CONSOLE_GOOGLE_CLIENT_SECRET` (C9) | the console OAuth client's secret | Console Worker secret; `.secrets/<env>/console-google-client.json` (Google's client JSON, 0600) | Hana | Sent only to `https://oauth2.googleapis.com/token` in the code exchange (a source check). Alone it mints nothing: an exchange needs a code Google issued to the redirect URI and the flow's PKCE verifier. Rotation: a second secret in Google Cloud, `wrangler secret put`, delete the old one (`docs/operations.md` setup step 11) |
| Guarded-change cancel tokens (batch C8) | T = HMAC-SHA256(`CANCEL_LINK_KEY`, "hana-id/cancel-link/v1" ‖ borsh(change id)) | The `change_pending` recipients' mailboxes (`<console.origin>/cancel/<id>#t=…`, a fragment); the hot DB holds only sha256(T), set by `ackNotice` | the alias and the org's security contacts | Cancels one pending change once, by POST, until `active_from`; deterministic, so a notice re-sent after a failed send carries the same working link |
| `CANCEL_LINK_KEY`, `INVITE_LINK_KEY` (batch C8) | 32 random bytes each (base64) | Admin Worker secrets only; `.secrets/<env>/cancel-link-key`, `invite-link-key` (0600) | Hana | Generated with `openssl rand` into `.secrets/`, set through wrangler's stdin (`docs/operations.md` "Admin Worker"). Never in the API or the console, never logged. A leak lets the holder mint working cancel links (DoS: cancel pending changes and grants) and, with `INVITE_LINK_KEY`, an invite link only for an invite already acked to its invitee's address (acceptance still needs that Google account). Replacing one breaks the links already emailed |
| `COINGECKO_API_KEY` (batch C12, optional) | CoinGecko demo API key (the daily NEAR/USD rate, D325) | Admin Worker secret; `.secrets/<env>/coingecko-api-key` (0600) | Hana | Read-only market data; a leak spends the key's quota. Sent as a header, never logged; without it the public endpoint is used |
| `EMAIL_API_KEY` (batch C8) | SendGrid API key, Mail Send only (D87, D401) | Admin Worker secret; `.secrets/<env>/admin-sendgrid-key` (0600) | Hana | Its own key, not the watchdog's or the issuer's, never in the issuer's subuser. A leak sends mail as any sender verified in its SendGrid account or subuser, not only `email.from` ("Email keys" below; phishing); it can't ack a notice (only the admin Worker's cron, as `system`, can) |
| Cloudflare Access application tokens (batch C8) | RS256 JWT (`Cf-Access-Jwt-Assertion`), the team's certs | Transient, per request; never logged or stored | the staff member's Access session (1 h; `admin.accessSessionDuration` up to 8 h in a dev env on testnet only, D437) | Checked on every admin `/api/*` request: signature, `kid`, `iss`, `aud`, expiry, `type = 'app'`, a `sub`, then the email on `admin.staffEmails` (D88) |
| Identity signing keys (Worker slots `IDENTITY_SIGNING_KEY`, `IDENTITY_SIGNING_KEY_STANDBY`) | P-256 private JWKs (ES256), testnet and `local*` only | The active key: a Worker secret and `.secrets/<env>/identity-signing-key.json`. The standby: `identity-signing-key-standby.json` only, kept offline, never uploaded until a switch (D177). During a rotation a `next` and a `previous` key. 0600, the only copies | Hana | `scripts/identity-key.ts`: `init`, `next`, `switch --to next|standby`, `retire --key previous|standby` (wrangler stdin, never printed, files never overwritten); public halves in the manifest's `identityToken.publicKeys` (the JWKS). `activeKid` picks the signer. Staging and mainnet: AWS KMS (next row) |
| Identity KMS keys (`identityToken.signer.keys`: `active`, `standby`, during a rotation `next`, `previous`); none yet | AWS KMS `ECC_NIST_P256` `SIGN_VERIFY`, origin `AWS_KMS`, single-region; the standby in another region (D219) | AWS KMS in D121's dedicated account; never exportable, never on the Worker. The manifest holds their ARNs and public keys only | Hana (break-glass role with MFA administers; the key policy in `docs/operations.md` "Identity token keys on AWS KMS") | Created in AWS by the operator; published with `identity-key kms-init / kms-add`, switched with `kms-switch`, unpublished with `kms-retire` (then disabled and deleted in KMS, 30 days); scheduled rotation every 12 months |
| KMS signer's AWS access key (`IDENTITY_AWS_ACCESS_KEY_ID`, `IDENTITY_AWS_SECRET_ACCESS_KEY`) | Long-term IAM user key (`AKIA…`) of the env's signer user (`identityToken.signer.credentials.iamUser`) | API Worker secrets; `.secrets/<env>/identity-aws-access-key.json` (0600) only between `aws iam create-access-key` and the checked upload, then deleted | Hana | `identity-key kms-put-aws-key` (one `wrangler secret bulk`, never printed); rotated every 90 days and on suspicion; the user can only `kms:Sign` the active key (D215, D219); never logged |
| `IDENTITY_SUB_KEY` | 32 random bytes (base64) | API Worker secret; `.secrets/<env>/identity-sub-key` (0600), with an offline backup alongside the council backup (D81) | Hana | Never rotated (it fixes every user's `sub` at every partner, which is also their User ID and Support ID, D346); never logged |
| `IDENTITY_SEAL_KEY` (and `IDENTITY_SEAL_KEY_PREVIOUS` during a rotation) | AES-256-GCM, `<id>:<base64 of 32 bytes>` | API and email issuer Worker secrets (the same value); `.secrets/<env>/identity-seal-key` (0600), by `identity-key <env> email-keys` | Hana | Seals each verified address the issuer hands the vault for the API (D438); a rotation (not scripted yet) seals with a new id while the API opens the previous for a day; never logged |
| `EMAIL_CONSENT_KEY` | 32 random bytes (base64), HMAC-SHA256 | API Worker secret; `.secrets/<env>/email-consent-key` (0600), by `identity-key <env> email-keys` | Hana | The consent rows' address MAC and the partner email search (D439); never rotated in normal operation (a new key asks every user again); never logged |
| Identity tokens | ES256 JWT, ≤ 1 h | Vault memory (and its per-app channel), the partner page, the partner backend | the user's session, the partner | Not stored by Hana: no per-token record, never logged; refused by every Hana API (`bad_token`) |
| Email issuer signing key `ISSUER_SIGNING_KEY` (signer `hana`) | RSA-2048 private JWK (RS256), testnet and `local*` only | The primary: an issuer Worker secret and `.secrets/<env>/email-issuer-signing-key.json`. The standby: `email-issuer-signing-key-standby.json` only, offline, never uploaded (D196). 0600, the only copies | Hana | `scripts/email-issuer.ts init` / `put` (wrangler stdin, never printed, never overwritten); public halves in `emailIssuer.publicKeys` (the JWKS, kid = RFC 7638 thumbprint, the watchdog's pin). On chain owner-posted only, after `governance_delay_ms`, pinned by the watchdog. **Whoever can read the Worker's secrets can mint any email user's token** (1-of-1, D121); mainnet: AWS KMS (adapter built, not wired, batch 10) |
| `EMAIL_SUB_KEY` (K_sub) | 32 random bytes | Issuer Worker secret; `.secrets/<env>/email-sub-key` (0600) plus two offline backups (D81) | Hana | **Never rotated**: it fixes every email user's `sub` and so their address; losing it locks them all out. A leak lets the holder test guessed addresses against on-chain subs (privacy), never mint. K_sup = HMAC(K_sub, "hana-id/suppression-key/v1") keys the suppressions, so they last as long as K_sub (D199) |
| `EMAIL_CODE_KEY` (K_code), `EMAIL_RL_KEY` (K_rl) | 32 random bytes each | Issuer Worker secrets; `.secrets/<env>/email-code-key`, `email-rl-key` | Hana | K_code MACs the codes in the challenge objects; K_device = HMAC(K_code, "hana-id/device-ticket-key/v1") signs owner device tickets. K_rl keys the limiters (mailbox and recipient domain). Rotating K_code kills live challenges and every device ticket; rotating K_rl resets the limit windows; neither touches suppressions |
| Owner device tickets | `dt2.` + b64url(expiry ‖ nonce ‖ HMAC(K_device, address key ‖ nonce ‖ expiry)) | The user's browser (batch 8: the popup on `authOrigin`) | the user | 30 days, bound to one exact normalized address (its K_sup HMAC); returned only by a correct code. Grants the address's owner allowance (3 code mails a day per address, all its tickets together; the ticket slot of 3 checks; ≤ 10 ticket challenges per address a day; per mailbox 9 mails and 30 owner challenges) and skips the prefix limits, app quotas, domain caps and the general pool, never a token. At most 5 live per address (a 6th revokes the oldest); revocable per address by staff (`admin/revoke-tickets`). Not stored by Hana, never logged (D198) |
| Unlock and confirmation tokens | `ug1.` / `uc1.` + 32 random bytes | The address's mailbox only (mailed by `admin/unlock`, `admin/unsuppress`, in the link's fragment); the issuer keeps only sha256 (the link record's and the grant's names); after an unlock's press, the user's browser (`hana.ug` in `localStorage` on `authOrigin`, ≤ 24 h, D866) | the user | One use, 24 h, the exact address and action they were mailed for. Nothing happens until the support page's button is pressed (a POST; a GET or a scanner does nothing). An unlock token is then one owner start for that exact address (ticket slot, then 2 checks of its own); a confirmation removes that address's suppression. Staff never see them; never logged (D198, D199, D866) |
| `SENDGRID_API_KEY` | SendGrid API key, Mail Send only (D194) | Issuer Worker secret; `.secrets/<env>/email-issuer-sendgrid-key` | Hana | Its own key, not Hana Wallet's or Wend's, nor the admin Worker's or the watchdog's (D401); rotate in SendGrid, then `put`. A leak sends mail as any sender of the issuer's subuser (Hana's user-mail subdomain: phishing, reputation), not tokens |
| Sign-in codes | 6 digits | The user's mailbox and SendGrid while it delivers (and in SendGrid's Email Activity for its retention period); the challenge object holds only HMAC(K_code, challengeId ‖ code) | the user | ≤ 10 min, single use, 5 attempts; never logged |
| Challenge id secret half | 16 random bytes, the second half of the challengeId | The client only; the object is named by sha256 of the public half | the user's session | Decrypts the address in the challenge record (AES-256-GCM, D197); the issuer holds it only during a `resend` or `verify` |
| Ledger role passwords (`usage_writer`, `usage_admin`, batch C4) | Generated by Neon (`reset_password`, D403; Neon's format, `npg_` and random characters) | Neon; their Hyperdrive configs (writer: the API's `USAGE_DB`; admin: the admin Worker's, C8); `.secrets/<env>/neon-usage-writer.url`, `neon-usage-admin.url` (0600) | Hana | Reset by `usage-setup <env> roles` through Neon's API: in the HTTPS answer and the file only, never printed, never in SQL, an argument or an environment variable; each run resets both (the old ones stop working) and checks each role logs in; a reset that fails after the LOGIN step sets the roles not reset NOLOGIN again (D412). Given to Hyperdrive by `usage-setup <env> hyperdrive` through Cloudflare's API, in the HTTPS body only (write-only there), with a Hyperdrive-only token from `.secrets/<env>/cloudflare-hyperdrive-token` deleted after (D412). Roles can only call their functions and read what D141 grants |
| Neon API key (`usage-setup <env> roles`, D403) | Neon API key (`napi_…`), **project-scoped** to the env's Neon project where the account has an organization (else a personal key, which reaches every project of the account) | `.secrets/<env>/neon-api-key` (0600, refused otherwise) while the roles are set up or rotated; in process only as the `Authorization` header of a `fetch` to `console.neon.tech` | Hana | Can change or delete anything in the project (branches, roles, passwords, data) but not the project itself or other projects: **revoke it in Neon's console after each use** and delete the file (`docs/operations.md` "Usage capture" step 2); never printed, never in an error (responses' bodies are never shown); the gitleaks config catches the file and the `napi_` shape |
| Cloudflare API token (`access-setup <env>`, D409) | Account API token with exactly "Access: Apps and Policies Edit" and "Access: Organizations, Identity Providers, and Groups Read", on the API's account only; TTL the same day, optionally IP-filtered | `.secrets/<env>/cloudflare-access-token` (0600, refused otherwise) while the admin's Access application is set up or changed; in process only as the `Authorization` header of a `fetch` to `api.cloudflare.com` | Hana (the user) | **Blast radius**: create, change or delete **any** Access application and reusable policy of the account (not only the admin's): loosen or delete the admin's policy, add a bypass, or lock staff out; the same for the issuer's staff application. It can't edit login methods or the team (Read only), deploy a Worker, change `admin.staffEmails` or `ADMIN_STAFF_EMAILS`, or mint an Access JWT, so with the Workers' own allowlist and JWT check (D88) a loosened policy alone lets nobody into the admin console or the issuer's staff routes; deleting or breaking the application denies staff access (DoS, fixed by re-running `access-setup`). It reads the login methods' and the team's settings. **Delete it in Cloudflare after each use** and remove the file (`docs/operations.md` "Admin Worker" step 1); `--check` needs only Read. Never printed, never in an error (no response body is shown; Cloudflare's error messages have the token removed); the gitleaks config catches the file by name, and gitleaks' default `cloudflare-api-key` rule a token next to the word "cloudflare" |
| `USER_ID_KEY` (batch C4) | 32 random bytes (base64) | API Worker secret; `.secrets/<env>/user-id-key` (0600) with an offline backup | Hana | `usage-setup <env> user-id-key` (wrangler stdin, never printed, file never replaced). Not rotated within a contract term; never logged; the uid is `HMAC(key, scope ‖ provider ‖ sub)[0..16]` |
| `FINGERPRINT_SALT_KEY` (D982; optional) | 32 random bytes (base64) | API Worker secret; `.secrets/<env>/fingerprint-salt-key` (0600) with an offline backup | Hana | A person, once: `openssl rand -base64 32` into the file under `umask 077` (never printed), uploaded with `env-secrets <env> --secret FINGERPRINT_SALT_KEY --yes`. Never replaced; never logged; a salt is `HMAC-SHA256(key, domain ‖ 0x00 ‖ signer ‖ path ‖ generation ‖ derivation version ‖ chain)` |
| Cloudflare account / `wrangler login` | account credentials | operator's machine | the user | Deploys the Worker: a trust root |

Rule (CLAUDE.md): derived keys, CKD secrets, relayer keys, owner keys and Google tokens are never logged, printed,
written outside `.secrets/` (gitignored, 0600) or committed; a gitleaks pre-commit hook blocks secrets. Its config
has rules for every secret shape above (NEAR secret keys, `VAULT_KEK`, `.dev.vars` lines, private JWKs (`"d"`),
Postgres URLs with a password, the secret files by name, `user-id-key` and the ledger's URL files included),
proved on generated fakes by `scripts/secret-scan-selftest.mjs` in the tests and in CI (security sweep OPER-2).

### Email keys (D194, D401)

Three SendGrid API keys, one per Worker that emails: the email issuer's (`SENDGRID_API_KEY`, user mail, in its own
subuser), the admin Worker's (`EMAIL_API_KEY`, notices) and the watchdog's (`SENDGRID_API_KEY`, alerts). Each is a
restricted key with Mail Send only, held by its Worker and one `.secrets/<env>/` file, never shared or reused.

- **Blast radius.** A SendGrid key's permissions are by API endpoint (Mail Send), not by sending domain or sender
  identity ([SendGrid: API keys](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/api-keys)): a leaked
  key sends as **any** sender its account or subuser has verified, to anyone, until it is deleted. Resend's keys could
  be limited to one domain; SendGrid's can't. So the subuser is the boundary: in production each Worker sends from its
  own subuser with only its own authenticated domain (the issuer's user-mail subdomain, the notice subdomain, the
  alert sender), so a leaked admin key can't send as the user-mail domain and the reverse. While two Workers share an
  account (sandbox-dev), a leak of either key can send as both senders.
- A key reads nothing (no Email Activity, no suppression list, no other API) and can't change settings: it can't
  read who Hana emails or turn off a protection. Revocation is immediate (SendGrid refuses a deleted key).
- No key, body or address is in a send's result or a log line (the shared adapter returns the HTTP status at most).
- Retries: SendGrid has no idempotency key, so a lost answer leads to a duplicate email, never to a notice counted as
  sent that wasn't (D401).
- **202 is accepted, not delivered.** SendGrid answers 202 and then drops, without a word to the sender, a message to
  an address on its bounce, spam-report or unsubscribe list (and a later bounce or block shows only in its activity
  feed). A notice acked on that 202, or an alert, could so be lost silently: the watchdog's alerts and the admin
  Worker's alerts and blocking notices (`apps/admin/src/mail.ts` `BYPASS_PURPOSES`: pending changes, invite and owner
  grant notices, the watcher's, the feed's security and app-change digests, nonce, rejection, settlement, retention
  alerts) set SendGrid's granular bypass filters (`mail_settings.bypass_bounce_management`,
  `bypass_spam_management`, `bypass_unsubscribe_management`; [Mail Send](https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send)),
  so SendGrid sends them whatever those lists say. Routine admin mail (an invitee's link, a statement's notice, the
  org audit digest) keeps the lists, and the issuer's login mail never bypasses them: a bounced or complaining address
  stays unmailed (D194). A bypass is not a delivery receipt either: an address that really doesn't exist still bounces,
  so the alias and the founders' alert addresses are checked in SendGrid's activity feed after setup (and the watchdog's
  other channels, D85, don't depend on email). A source test holds every admin mail purpose to one of the two lists.
- **Separate subusers where the plan allows.** The admin Worker and the watchdog send from their own subusers, never the
  issuer's: a subuser's suppression lists apply to everything it sends, so an admin notice's bounce would otherwise
  suppress a user's login address, and a bypassing alert would mail past the issuer's lists (D194 M3, D401). On a
  plan without subusers (sandbox-dev today) they share the account and its lists with each other, not with the
  issuer's subuser.

## Invariants and where they are enforced

### On chain (`contracts/hana-signer`)

- Tokens: RS256 against on-chain issuer keys, known `iss` and `kid`, `exp` against block time, `sub` without `#`,
  ≤ 7168 bytes (`oidc.rs`, `issuers.rs`). No claim allow-list on chain (deliberate).
- Nonce commitments: the session nonce binds the signer account, `scope_id`, session key, expiry, `key_index`,
  `max_uses` and salt; register proofs, client proofs and owner-action nonces bind their action and the deployment.
  Layouts: `docs/contract-interface.md` "Byte layouts".
- Scope isolation: a scope's own client resolves only to that scope (`Token is for another app`); a shared client
  only into a scope with `allow_shared`; anything else is refused. Path = `scope#provider#sub#key_index`.
- Clients are globally unique; shared and scope clients are disjoint; removed clients are quarantined for
  `change_delay_ms`; dropped shared clients are retired forever.
- Console audiences live in the console sink scope (batch C6, D93 Q7, D238; `deploy-contract`): a Hana `sN` owned by
  `Owner::Near`, the console audiences its only clients, no shared login, no app. So no partner can claim one with
  `AddClient`, and a console-client token can open no session in a scope with wallets: in `global` (where they were
  before), a console token whose nonce followed the session layout would have opened a `global` session and derived
  that user's `global` key, and a compromised console chooses the nonce at every sign-in.
- Timelocks: `AddClient`, `SetOwners`, `SetAllowShared` and shared-client additions wait `change_delay_ms`; a delay
  decrease waits the current delay; removals and `disable_shared_login` are immediate. `public_registration` is
  one-way.
- Sessions: expiry ≤ 24 h, `max_uses` 1..=500, `key_index < 2^31`, one unexpired session per key (revoked ones keep a
  tombstone), `counter == used + 1`, Ed25519 over `"hana-id-session-v1:" ‖ counter ‖ sha256(payload)`; the off-chain
  vault prefix `hana-id-vault-v1:` can never verify as a session message.
- `create_session_and_derive` is atomic up to the MPC receipt: any signer-side panic reverts the session.
- **The app key is never the identity point (D969; on sandbox-dev since the governed upgrade of 2026-12-08, with
  the toolchain step, code hash `2Vv9ihza…`).** The MPC encrypts a wallet's secret to the app key the caller sends, `(a·G1, a·G2)`, and
  NEAR's MPC contract accepts the identity (`a = 0`) on purpose, for keys meant to be public: its answer is then the
  secret itself, readable by anyone in the transaction's receipts. `derive_key` and `create_session_and_derive` refuse
  an app key whose `pk1` or `pk2` is the identity (`BLS key is the identity point`), before the use is counted and
  before any MPC request (`sessions.rs` `derive_with`, the contract's only MPC call). The MPC accepts one text per
  identity (`0xc0` then zeros, 48 / 96 bytes, base58), so the check is two exact comparisons; the API already refused
  every infinity-flagged key (`apps/api/src/bls.ts` `appKeyProblem`, APIW-4), and the browser's `newAppKey` can't make
  one (its scalar is in `[1, n − 1]`: `packages/core/test/ckd.test.ts`). **Severity: low, defence in depth.** Only a
  holder of the live session key can choose the app key (the session key signs `pk1:pk2` at every derive; a session
  isn't bound to one app key), and that holder can already get the secret privately with a key of their own, or
  publish it with a key whose `a` is publicly known (`a = 1`, any small `a`), which no on-chain check can tell from a
  random key. Before this, a direct call to the contract (skipping the API) with a valid session and the identity key
  would have published that one wallet's secret on chain for good; the realistic cause was a bug in code holding a
  session key, not an outside attacker. Today session keys are held only in the browser, by the vault
  (`packages/web/src/vault/login.ts`), the export page (`packages/web/src/auth/export-page.ts`) and Passport Home's
  export (`auth/home-export.ts`, its derive sent through `auth/home-api.ts`'s `POST /v1/home/login`), each taking the
  derive's app key from `newAppKey()` just before the session key signs it; a future client calling the contract
  directly would be another. Off-curve, non-subgroup (every small-order point) and mismatched `pk1`/`pk2` keys are
  refused by the MPC itself; none of them makes the answer readable. Contract docs: `contract-interface.md` "Security notes", "The app key is never the identity".
- Email login, contract v3 (on sandbox-dev since 2026-11-03, kept in v4; `docs/email-login-build-plan.md` batch 1):
  - Self-issued issuers (email): keys owner-posted only (never the updater key), each change waits ≥
    `governance_delay_ms`, never confirmed early; one RSA modulus once per issuer (no key counts as two signers);
    tokens are JWS JSON with ≤ 3 signatures, every one valid, from ≥ `required` distinct signers (1-of-1 `hana` at
    launch); the signer list and `required` change only by a governed upgrade, with a 10-minute overlap. Google and
    every other issuer stay compact-only. Trust: whoever makes the `hana` key sign can mint any email token, so reach
    every email wallet and every account linked to one (`docs/email-login-spec.md` "Trust statement"). Taking over a
    Google wallet with no email member needs a new link (D119); the contract counts new links per scope and in all per
    UTC hour and flags a scope (or the total) past its alarm threshold (D200; default 50 / 500, raising waits
    `governance_delay_ms`), and the watchdog pages `link_threshold_reached`. These are alarm levels: nothing is
    refused, the links go through, and the council decides whether to pause. With the email key alone a thief can also
    log into email-rooted wallets, and into Google wallets that already have an email member, without making any link:
    the counter can't see that, and the only defence is the key's custody (KMS, a second signer, D121).
  - Accounts: a member opens its root's path; an identity in no account opens the v2 path unchanged. Automatic links
    only inside a login and bound both ways (D133): the issuer's `auto_link` nonce binds the token to that session
    and to one join (session preimage hash, session identity, join, joiner, target root, target epoch, mode), and the
    session key's counter-1 signature covers the link token and its mode, so whoever submits a published login can't
    add, swap, change or strip a link. Case B (email joining a Google wallet) pending `change_delay_ms` unless the
    issuer's mode says at once; case A must be immediate; both-have-a-wallet is never merged; unlinked pairs are never
    re-matched (a cancel keeps the match, D132). Explicit links need fresh proofs of both identities and wait
    `change_delay_ms` (and the unpause floor). Every link change bumps the account epoch, which every link nonce
    commits to.
  - `opened` ("has a wallet") is set at derivation, so a copied token in a bare `create_session` can't create a
    wallet (D130); a linked identity's own path never derives (D136); after a migration from pre-v3 state every link
    waits for the owner's `accept_unrecorded_wallets` (D135). Unlinking stops future sessions only; open ones run to
    their end.
  - Only `email` can be self-issued (D134); keys a governed upgrade adds to a signer policy are checked like
    `set_issuer_key`'s (no padded duplicate as a second signer), and a "replace the signer" upgrade can drop the old
    signer's keys with no overlap (D136).
  - A bare `create_session` needs the session key's proof of possession, bound to that call's session parameters
    (D137), so a published token can't be used to occupy its session key; a replacing signer-policy upgrade must use
    new signer ids and cancels dropped signers' pending keys (D138).
  - Off-chain obligations (later batches): the vault verifies a link token and recomputes its `auto_link` nonce before
    signing the linked CKD payload; it signs a case-B join (`join = 2`) only when this same popup ran the user's
    email-code step and the link token's `sub` is the address verified there (D139), so a compromised issuer service
    can't attach an email identity to a Google wallet during a plain Google login. It can still, in case A, join a new
    Google user to an email wallet it controls, or say "no match" (a second wallet): the vault can't check which email
    identity an address is (D266, accepted; the link counter below alarms on the first). A session it meant to link is
    revoked and restarted,
    never derived with the plain payload (D137). The issuer mints the nonce with the join it decided; the API
    prechecks both and relays the split path's proof of possession (built in batch 6, "API" below); the watchdog alerts critical if
    `unrecorded_wallets` is ever true outside dev envs (D139; built, D193).
  - **Link volume counter (D200).** With a stolen email signing key alone (1-of-1 at launch) a thief can log into
    every email-rooted wallet, log into every Google-rooted wallet that already has an email member, and link their own Google account into victims' email
    wallets (case A, one Google account per victim and scope). Since D133 a link also needs the session key's signature,
    so the key alone can't join an email identity to someone else's Google wallet. Only the last of the three makes new
    links. The defence against a stolen key is its custody (KMS, a second signer, D121); the counter only detects bursts: the
    contract counts every new link (a combined login with a `link_jwt`, `link_identity`) per UTC hour, per scope
    and in total, records when a count reaches its alarm threshold (50 per scope, 500 in total per hour), and never
    refuses a link. The watchdog reads `get_link_stats` each run and alerts; the owner then pauses and removes the key.
    A refusing cap was rejected: it bounded little and anyone could burn it with one Google account and one email
    (review H2), locking real users out. The owner lowers a threshold at once; a raise waits `governance_delay_ms`, so
    a compromised owner can't quietly blind the alarm (the watchdog alerts on the scheduled raise). Fixed hours: a burst
    across a boundary splits between two windows (the view keeps the previous one).
  - Contract security notes: `docs/contract-interface.md` "Security notes (for reviewers)"; readings made in the build:
    D130, D131; review fixes D133–D138, off-chain obligations D139.

### API (`apps/api`)

- **Verify before relay.** Nothing reaches the chain unless the off-chain checks pass: RS256 + claims + recomputed
  nonce (`/v1/sessions`, `/v1/login`; `verifyIdToken` in `packages/oidc`, which also returns `email`,
  `email_verified`, `iat`, `hd`, `azp`, `amr` and `auth_time` when present and well typed, dropping a wrongly typed
  one, D201; the API reads none of them and never logs, returns or stores them, on logins and owner actions alike,
  D25, D96, checked by `apps/api/test/session-flags.test.ts` and `owner-actions.test.ts`), scope check (`checkClientScope`, `handlers.ts:384`), `session_key_in_use`,
  session signature, session-use precheck mirroring the contract's counter and `max_uses` rules (`session-use.ts:29`,
  D20), BLS key shape. The scope is always the app's D1 `scope_id`, never the client's. The scope check's reads run
  side by side (D983: `get_scope` of that D1 scope only once `get_config` names the client shared, never from the
  token) and are judged in the sequential order, so its answers and codes are unchanged.
- **Wallet directory** (D310–D317, D346, `src/directory/`, migration 0011). An address is stored for a user only on a
  **wallet record**: a signature by that address's own key over `"hana-id/wallet-record/v1" ‖ 0x00 ‖ env ‖ signer ‖
  app ‖ scope ‖ path ‖ chain ‖ address ‖ session_pk ‖ time` (core `wallet-record.ts`), **plus the session key's
  signature over the whole request** (`"hana-id/wallet-record-session/v1" ‖ 0x00 ‖ env ‖ signer ‖ app ‖ scope ‖ path ‖
  session_pk ‖ time ‖ sha256(both addresses and chain signatures)`, verified against `sessionPublicKey` before
  anything else is read or written), plus a live session on chain in the app's scope on **exactly that path**
  (`get_session`), from the vault origin, within ±5 min. So a caller can't attach an address to a user whose key it
  doesn't hold, nor attach its own address to another user's path: that needs the other session's private key, which
  only that user's vault holds (non-extractable WebCrypto). **Review finding (2026-11-04, MEDIUM, fixed on
  `feat/user-id-identity-sub`):** before the session signature, a session public key (public on chain) and a proof by
  the attacker's own wallet key were enough to list the attacker's address as a victim's wallet, a wrong payout address
  for any partner trusting the list (D311, D313 amended; tests in `apps/api/test/wallet-directory.test.ts`: no session
  signature, another key's, a tampered body, a swapped record, a replay outside the window, all refused). The session
  message's domain is no other session-key message's (`"hana-id-session-v1:"`, `"hana-id-vault-v1:"`,
  `"hana-id-identity-v1:"`: different within 8 bytes, none a prefix of another; the vault never signs caller-chosen
  bytes with that key), so it can't be replayed as one or the other way round. A record can never be another signature (D311, each point tested
  in `packages/core/test/wallet-record.test.ts`): Stellar transactions, Soroban auth entries and SEP-53 sign 32-byte
  hashes and Ed25519 binds the exact, longer, message; EVM transactions, EIP-191 and EIP-712 sign keccak256 digests,
  the record a sha256 one; the vault refuses raw Stellar bytes starting `hana-id` (D179) and its own session's record
  digest as a raw EVM request; the domain is no other Hana message's. Open issue (m) is what an approved raw EVM
  signature still allows. **NEAR (D755):** the record's third entry is the NEAR key's Ed25519 signature over the same
  statement (`chain` `"near"`, the implicit account id), and the session signature then covers the v2 proofs domain, so
  a NEAR record can't be added to or taken from a signed body. It is never a NEAR signature: the vault's NEAR key signs
  only transactions, NEP-366 delegate actions and NEP-413 messages, each Ed25519 over a 32-byte sha256 (there is no raw
  NEAR request), and the statement is longer than 32 bytes; a NEP-413-shaped proof was rejected because a partner page
  chooses NEP-413's message and recipient (tested in `packages/core/test/wallet-record.test.ts`, "the NEAR record").
  **Solana (D1099):** the fourth entry is the Solana key's Ed25519 signature over the same statement (`chain`
  `"solana"`, the base58 address), only in a body with NEAR's, and the session signature then covers the v3 proofs
  domain, so a Solana record can't be added to or taken from a signed body (v1 and v2 bodies verify exactly as
  before, pinned in the tests). It is never a Solana transaction signature: Solana signs the message bytes
  themselves, a message's first byte is its count of required signatures, a statement's is `h` (104 signatures, far
  past the 1232-byte packet), and the vault's Solana key signs only messages it decoded as a one-signer plain send
  (there is no raw Solana request and no message signing yet; when message signing comes, it must refuse text that
  starts with `hana-id`). The directory applies NEAR's rules (D762) to Solana: one address per user and key index
  (`409 solana_address_mismatch`, migration 0052's unique index), and an address another user of the scope lists is
  skipped (`solana_address_taken`); nothing hands out value on a Solana row today. The API takes a Solana record or
  export label only where the env's manifest has the `solana` block (`SOLANA_WALLETS` `"on"`, `apps/api/src/solana/
  switch.ts`): elsewhere a client of its own can't put a Solana address on a user's record before the vault derives
  one (which would make the honest vault's first record a `409` once the switch goes on).
  **Sui (D1103):** the Sui entry is the Sui key's Ed25519 signature over the same statement (`chain` `"sui"`, the
  `0x` address), sent as Sui's 97-byte serialized signature (the API checks that its key hashes to the address), only
  in a body with NEAR's, and the session signature then covers the v4 proofs domain (v1 to v3 bodies verify exactly as
  before, pinned in the tests). It is never a Sui transaction or personal-message signature: Sui signs those as
  Ed25519 over a 32-byte BLAKE2b-256 of an intent-prefixed message and the statement is longer than 32 bytes; the
  vault's Sui key signs only transactions it decoded as a plain send (no raw Sui request, no personal messages yet;
  when they come, Sui's own intent prefix `[3, 0, 0]` keeps them apart from transactions). The directory applies
  NEAR's rules to Sui (`409 sui_address_mismatch`, migration 0053's unique index; `sui_address_taken`); nothing hands
  out value on a Sui row today. The API takes a Sui record or export label only with `SUI_WALLETS` `"on"` (the
  manifest's `sui` block, `apps/api/src/sui/switch.ts`), for the same reason as Solana's; the two switches are
  separate.
  An exported NEAR key in another wallet can sign anything, as an exported Stellar key can: the residual of D179. The vault sends only addresses and signatures, in the background, once, with a 15 s abort
  (D317); the endpoint and the identity syncs never fail or slow a login (`apps/api/test/wallet-directory.test.ts`,
  `packages/web/test/vault/wallet-record.test.ts`). Identities come from the API's own chain reads after its relays
  (D314), never from a request's word. **Who sees what** (D310 point 5, D315, D346): staff (`AdminRpc.listUsers` /
  `getUser` / `findUsers`, `admin user:*`) see all three ids (the User ID `u1_…`, the Support ID, the internal id
  `hu_…`), subs, identity keys, roles and wallets, and the email through D275's `DirectoryRpc` (the admin Users screen,
  C8b, built on `feat/batch-c-8b`: below, "Admin Worker" and "Email issuer"); partners
  (`ConsoleRpc.listUsers` / `getUser`) see only their own org's scopes (`scopes.org_id` in every query), with the User
  ID (the identity token's `sub`, which they already hold), the Support ID (its short form, computable from it, so no
  new information), times, account kinds and wallet addresses, and an email address only once the user shared it with
  one of the org's live apps (NEAR's implicit account under exactly the other chains' rule since D758: a partner sees
  the NEAR account of a user of its own scopes, which an honest vault records only for a session of SDK 0.4.0 or later
  (a vault check: the API takes a three-chain body from any holder of a live session, so a client of the user's own
  can list a NEAR key it holds under its own user, within D762's one account per user and key index and one user per
  account in a scope); D411, D439: `email`, the address most recently shared, else null; a detail's `emails`,
  each with the app and when; the copy exists only while the consent is granted, so a revoke removes it), and a name
  only once the user shared it from Hana Home with one of the org's live apps in the scope (D714: `name`, read through
  the sharer's own row, so a stop or a removal hides it at once; a linked login's only while it is still a live member
  of the account): the query
  never selects the internal id, a sub, an identity key or an unshared address (the console Worker rebuilds each wallet
  through its allowlist: a known chain of the wrong form drops the user, a chain it doesn't know is left out, D758), the page cursor carries the User ID, a
  search by sub, internal id or partial address is refused (a full address matches only among shared ones), and another
  org's user is `not_found` (tested by grepping the answers about a user who shared nothing for the sub, the key,
  `hu_` and `@`). The internal id stays off partners
  because it is the usage ledger's pseudonym: with it a partner could join anything keyed by the ledger's uid. Logs carry the app, endpoint and a code only.
- **The Support ID and its lookup are staff-only reads of one user's activity** (batch C15, D276 as amended,
  D394–D397). *What a user shows*: `supportId` in the `/v1/login` and `/v1/sessions` answers and `hana_status`, the
  User ID's 40-bit short form; never the User ID, a sub, the internal id or an address (the answers are tested for each),
  and computable by anyone holding the User ID, so a partner page that reads it learns nothing new. *What a lookup
  reveals, to staff only*: for every user sharing the code, the ids, identities with their subs (and, through the
  issuer's directory, the addresses: the CLI from the issuer's D1, the admin screen through `DirectoryRpc.get`),
  wallets, the scope's apps, the user's
  vault shares' times (no share id, key or counter), the apps' changes, the ledger's ok login, session and derive
  events by uid, and the events of the request IDs given (errors included). *Who can*: `AdminRpc.supportLookup` and
  `userShares` take a `hana` actor only and have no route; `ConsoleRpc` has no such method (tested); the ledger part
  needs `usage_admin`, which the API never holds (its role only writes, D73), so a compromised API gains no read of a
  user's activity it doesn't already compute. *Audit*: the admin console's lookup writes its `audit_log` row (the
  staff Access identity, the query, a required ticket in the issuer's rule `SUPPORT_TICKET_RE`, so never an address,
  the request-ID count and the request IDs themselves (≤ 20, request-ID form, D410), the window) before reading anything and reads nothing when it can't (D396, D399); each
  address it then shows is read by the issuer only for an identity of the lookup's own matches (the route takes no
  provider or sub from the browser), under the same ticket and the staff member's read limit (at most 20 per lookup;
  300 records and 30 look-ups in any 5 minutes, D951; a lookup's reads are opened identities, never broad searches),
  and the issuer audits each as `support_lookup` naming the request (D399); the console's row has no org, so no partner's audit view or feed shows it and
  it is never emailed. The CLI's `support:lookup` is the operator's path (their own wrangler and Neon credentials, as
  `user:find`), not audited, printed to the terminal only. A code isn't a credential: nothing changes on a lookup.
  *Erasure*: after `uid-erase` (D361) the code resolves to nothing and the uids are gone from the ledger (tested).
- **Usage capture fails open and carries no PII** (batch C4, `src/usage/`). The ledger event is built at the response
  and written after it (`waitUntil`); a missing binding, a refusing, slow or hanging server, a refused event or a
  missing uid key never changes a status, body or header or delays an answer (`apps/api/test/usage.test.ts`). A lost
  event is logged (`usage_write_failed`) without the connection string or the driver's message. An event holds no
  sub, JWT, email, IP, session key, share id or path: the user is the uid, a keyed pseudonym (D96) computed after the
  response from the path the request already holds. The writer role can only call `usage.record_event`,
  `usage.record_identity_tokens`, `usage.record_email_counts` (D233) and `usage.ensure_partitions` (bounded, creates missing months only); nothing on the login path, and nothing the `no_session` waiver decides, reads Neon.
- **Replay precheck.** A cached session view never refuses on its own: it is re-read fresh first. A second request
  for the same `(session key, counter)` in the same isolate waits for the first (`session-use.ts:76`).
- **Claim allow-list** `{iss, azp, aud, sub, iat, exp, nonce, nbf, jti, auth_time, at_hash}` (`apps/api/src/claims.ts`;
  `at_hash` since D342: Google adds it to an ID token issued with an access token, the console's code flow, and it is
  a truncated hash of that short-lived access token, nothing about the person):
  always on, with no flag or option, for every Google token the API relays: `/v1/login`, `/v1/sessions`, the link
  routes (`verifyLoginToken`, D271) and `/v1/owner-actions`'s owner tokens and client proofs (D274). A token with any
  other claim is `400 token_has_pii` and nothing is relayed (`apps/api/test/session-flags.test.ts`,
  `email-login.test.ts`, `owner-actions.test.ts`; `scripts/test/relayed-tokens.test.ts` fails on a new
  `verifyIdToken` caller). The vault and the login popup apply the same list (`@hana-id/core`), and the smoke direct
  page refuses to send such a token. End to end, a Google token carrying `email` is refused by
  the login popup's callback before it is relayed (D273: only `{error: 'token_has_pii', claim}` crosses the relay),
  and the vault answers `token_has_pii` with the claim before any `/v1/login` call; nothing reaches the chain
  (`apps/e2e/tests/login.spec.ts`). A direct contract caller is still not bound by it.
- **Relayer allowlists** per pool in the Worker and in the object; gas only from `gas.ts`; receiver always
  `SIGNER_ACCOUNT`. The session pool also relays the three link methods (batch 6); no pool relays an owner,
  governance or updater method (`GOVERNANCE_METHODS`, tested).
- **Email tokens** (batch 6, `email-token.ts`, D231): checked against the manifest's email keys (never fetched, so a
  compromised issuer Worker can't change what the API accepts) and the on-chain signer policy (`get_self_issued`:
  every kid a listed signer's active key, `required` distinct signers), in the issuer's exact serialization, with
  exactly the issuer's claims (no address claim can reach the chain through the API), and only for an app whose
  `login_methods` lists `email` (`403 login_method_disabled`): until a partner turns email on, no email token is
  relayed for its app. The contract re-checks all of it.
- **Proof of possession on `/v1/sessions`** (D137): the session key's signature over `sessionMessage(0,
  "hana-id-create-v1:" ‖ sha256(session nonce preimage))` is required and verified before relaying, so a token copied
  from a published login can't occupy its session key through the API; contract v3 enforces it for direct callers too
  (v2 ignores the argument: `v2_ignores_the_create_session_proof_that_v3_requires`).
- **Link precheck** (`/v1/login` with `linkJwt`, D133, D232): the signature must be over the linked CKD payload
  (whoever relays can't attach, swap or strip a link), and the link token's `auto_link` nonce must match the join the
  contract would make from fresh chain reads; links stay closed while `unrecorded_wallets` is true or absent (pre-v3).
  The panics that remain are answered as their own errors (`panics.ts`), the text never logged.
- **Link relays** (`/v1/link*`, D232, D250, D252): from Hana pages only (never a partner page), every token verified
  and in the scope, every nonce and state rule prechecked; one relay per set of tokens across isolates
  (`link_in_flight`); adds and removals in separate windows per IP, per account root and per app, the app-wide removal
  windows only alarming, so neither a flood of adds nor another account's traffic can block a cancel of a malicious
  pending link; a global daily cap on adds bounds what links can spend of the session pool; cancel and unlink work
  whatever `unrecorded_wallets` or the app's `login_methods` say.
- **Share revocation after a link change is a convenience, not a security boundary** (review L4, D233): every success
  revokes the account's vault shares in the scope (the root path at `key_index` 0..63) so the account's other devices
  sign in again and see the change. It never protects a wallet: a share at `key_index` ≥ 64, or one left by a direct
  contract call that skips the API, keeps working until its absolute limit (≤ 23 h 50 min by default since D967; ≤ 12 h before), and a device that
  already holds the derived key keeps it (D41: export is the user's). What protects a wallet is the contract (a pending
  link's delay, a cancel, an unlink stops future sessions and, from contract layout v7, the sessions on the wallet's
  path opened before it, D1013) and, after a compromise, a `key_index` move.
- **Requests bound to fail aren't relayed twice** (D250): a pending member's session is refused before relaying (once
  links exist), and a request the chain refused for `link_pending` or `identity_linked` is answered from the isolate
  for 60 s, so a replayed doomed request can't drain the session pool.
- **Addresses never through the API** (D230): the email issuer is reached at its own URL (sandbox-dev) or by a zone
  route (production); the API serves nothing under `/v1/email/` and never forwards those bodies.
- **Owner actions** (`/v1/owner-actions` and `ConsoleRpc.ownerAction`, one path: `handlers.ts` `runOwnerAction`): OIDC
  auth only, console audience, a current owner of the scope, the owner-action nonce recomputed from the body at the
  scope's current `action_nonce` (an **uncached** `get_scope`; `owner_nonce_mismatch` 409, D236), change exists /
  unlocked, client proof for that client with the scope's client-proof nonce (`invalid_client_proof`); the token is
  reserved single-use before relaying and released only if the tx certainly didn't execute; caps per owner identity
  (2/min, 4/day: the scope's divided by `MAX_OWNERS`, so one owner can't use up its co-owners' proposals), per scope
  (10/min, 20 a UTC day) and global (20/min, 200/day) for `propose_change`, asked in that
  order and taken back from the earlier windows when a later one refuses (`hitAll`, `RateLimiter.unhit`);
  unauthenticated `execute_change` has its own per-scope window, never the owners'; the safety budget
  (`cancel_change`, `remove_client`, `disable_shared_login`) is outside all of these: 5/min, 20/day per owner identity,
  then 25/min, 100/day per target scope (only that scope's on-chain owners, verified before counting, reach it; sized
  for the contract's `MAX_OWNERS` = 5 at their cap), then a spend-bound ceiling of 100/min, 1000/day; refused without
  an owner identity (D100, D236; `ownerActionWindows`, `owner-actions.ts`). Every cap refusal writes an `owner_cap`
  security event (once per window; the owner's identity is never in it). Remaining starvation limits: in a scope, only
  all 5 owners together can fill its safety window; the global one needs ≥ 20 identities at their cap per minute (≥ 4
  attacker-owned scopes) or ≥ 50 per day plus 1000 actions the scopes' state allows (≥ 100 scopes' `MAX_PENDING`); an
  owner can always cancel on chain directly (`docs/operations.md`). The owner pool's allowance is the hard spend bound;
  the hourly cron writes `owner_allowance_low` for a key below 25% of its initial allowance (`owner-pool.ts`).
  Both tokens (the owner's and an `AddClient` client proof) are public once relayed, so both are held to the login
  tokens' claim allow-list on both paths (`400 token_has_pii`, right after each signature check, before the reservation; D274, D277): no
  owner's or partner's email, `hd` or name reaches the chain through the API. Through `ConsoleRpc.ownerAction` the
  scope must also be one of the org's in `scopes` (`not_found`) and the owner token's optional claims are checked
  strictly: a console bug can't publish a member's address on chain.
- **Origin rules** (`apps/api/src/origins.ts:81`): a Hana page (`Origin` = `VAULT_ORIGIN`/`AUTH_ORIGIN`) may call only
  its endpoints, and only for an `x-hana-parent-origin` the app allows. Partner origins: `GET /v1/app` always; the
  session endpoints only for test-scope apps in dev envs. Loopback origins and `http://localhost:*` only for
  test-scope apps (`scopes.environment = 'test'`) in dev envs. Only origins in force count (`app_origins.active_from
  <= now`; NULL, not yet announced, never matches), in the gate, the vault page and the preflight alike. Test and
  live apps never share a scope (D51): `scopes` holds one environment per scope, and migration 0006's triggers refuse
  an app or key whose prefix names the other one (the gate still refuses such a key, `scope_conflict`, after a direct
  edit). A revoked key is `unknown_app`, the same as an unknown one. These checks bind browsers only (a script can
  send any `Origin`); they never replace a token or signature.
- **Hana origins host nothing else.** Each Hana origin is its own thin Worker (D66, `apps/api/src/pages/host.ts`): the
  vault Worker forwards only `GET /vault` to the API Worker, the auth Worker serves only its four pages, both serve
  static assets otherwise and answer only GET/HEAD on their own host. In the API Worker, a request whose URL origin is
  `VAULT_ORIGIN` or `AUTH_ORIGIN` reaches only `{vaultOrigin}/vault`; every other path is a 404 with `frame-ancestors
  'none'` and no CORS (`apps/api/src/index.ts`), so no API endpoint is ever same-origin with the vault's storage. The
  manifest schema (`packages/env/src/origins.ts`, `schema.ts`) refuses a Hana origin that is an IP address, a bare
  public suffix, a single label or has a trailing dot (any env), loopback (including `localhost.` and IPv4-mapped
  127/8) outside `local*`, `apiUrl`'s own origin (any env), or `apiUrl`'s site outside dev envs.
- **CORS**: app endpoints echo only an allowed origin; preflight allows the Hana origins and the origins in force of
  active (no suspension bit), undeleted apps (`origins.ts` `preflightAllows`); vault endpoints only `VAULT_ORIGIN`; the relay only the Hana origins; `/v1/owner-actions` and
  `/v1/health` are `*`. **A preflight is only a filter, never the check** (D984): browsers may keep an allowed
  preflight for `access-control-max-age: 7200` s (Chromium's cap; Firefox up to 24 h, Safari 600 s; 600 before D984),
  on the API and the email issuer alike. The preflight's rule is wider than any one app's (any app's origin in force),
  so nothing depends on it: every real request is judged in full (the gate's origin, key, suspension and endpoint for
  that app; the issuer's one fixed origin per route and the app read through the API), and a refused partner origin
  gets no `allow-origin`. An origin taken off its app, a suspended or a deleted app is refused at its next real request
  whatever the browser cached (`apps/api/test/cors-cache.test.ts`, `apps/email-issuer/test/cors-cache.test.ts`); the
  vault endpoints' own app view keeps its bound (`APP_CACHE_TTL_MS`, below), unchanged.
- **Build id (D384)**: `/v1/health`, `/v1/email/health`, each page origin's `/.well-known/hana-build`, `/vault.js`'s
  first line (since 2026-12-09 the pointer to the vault's module, which starts with the same line) and the auth pages' `<meta name="hana-build">` show which commit runs (12 hex characters, `-dirty`). It is
  public by design and names nothing else (no time, path, user or host); the repository is private. It is a
  deploy-hygiene signal, not an attestation: whoever can deploy can set any `HANA_BUILD`, so nothing trusts it. The page Workers'
  endpoint answers JSON with the 404's headers (`frame-ancestors 'none'`, `nosniff`, `no-store`), reaching neither the
  assets nor the API. D406 adds the same public endpoint on the console, console-auth and files origins (each under
  its own headers: the console's CSP, console-auth's allow-nothing CSP, the files Worker's sandbox CSP; `no-store`;
  never reaching the console's AuthHandler, its API routes or the logo bucket) and the meta in the console SPA's
  `index.html`. The admin Worker and the watchdog get **no** such route: Access covers the whole admin origin with no
  exception, and every watchdog route keeps its bearer token. Their `HANA_BUILD` is read only through wrangler from
  the deployed version's metadata, which needs that account's Cloudflare credentials; `deploy-check` takes only that
  var from wrangler's answer (which also lists the other plain-text vars and the author) and prints nothing else.
- **Vault shares**: every lookup is `share_id AND app_id`; one share per session key; a share needs a live, used-up
  session in the app's scope; counter moves by one atomic `UPDATE`; a share whose partner origin was removed is
  revoked on next use; unlock and touch follow the app's settings as they are now (persistence `'none'` revokes the
  share; it never outlives `created_at` + the current `session_ttl_ms`), checked before the update and again inside
  it (`apps/api/src/vault/shares.ts`, `advanceShare`); `revoke-all` needs a share < 5 min old and revokes the other
  shares and moves its counter in one D1 transaction (`revokeAllFrom`), so it does both or neither and a replay
  revokes nothing; `K_s` is wrapped with AAD `share_id ‖ app_id ‖ session_pk`, so a row can't be moved to another
  share, app or key.
- **Login relay**: only `authOrigin` (and, for the follow-up slots, `vaultOrigin`) writes, only Hana origins read;
  write once (409), read once with the read key (403 without, slot untouched); 120 s then tombstone; ≤ 12 KiB, every
  plaintext ≤ 9000 bytes so one-request mode's largest payload fits (D267); ciphertext only.
- **Key exports** (`/v1/login` from `authOrigin`): 3 per hour per `(app, sha256(path))`, counted after the token and
  nonce checks and before the relay (`apps/api/src/login.ts`, D59), so starting exports can't drain the relayer
  allowance; a limiter that can't be reached refuses (503).
- **No cookies**: no response of the API Worker or the page Workers sets a cookie, and the page Workers drop a
  `Set-Cookie` from their bindings (`src/pages/host.ts` `withoutCookies`; D70). Tests:
  `apps/api/test/no-cookies.test.ts`, `packages/web/test/no-cookies.test.ts`, the Playwright `noCookies` fixture
  (`apps/e2e/tests/fixtures.ts`).
- **Rate limits** (fixed windows in `RateLimiter` objects, `rate-limiter.ts`, global and exact, unless marked *per
  location*; IPv6 keyed by /64, `ip.ts`):

  | Window | Limit |
  |---|---|
  | Relay endpoints per IP per app | plan `per_ip_minute` (free: 20/min) |
  | Key exports per user path per app | 3/hour |
  | Relay endpoints per app | plan `per_minute` / `per_day` (free: 60 / 5000), counted only after every off-chain check (D100) |
  | `GET /v1/app` per IP per app | plan `per_ip_minute`, its own window |
  | Vault endpoints | 60/min per IP per app (*per location*); 10 × `per_minute` per app; 10/min per share (share actions, *per location*). Asked in that order, one after another; the share's rows are read only after all three (2026-12-09, D78's dated line: the share row and the settings row then go side by side, so a request answered 404 `unknown_share` costs two D1 reads, not one) |
  | Login relay per IP | writes 40/min, reads 120/min (a Google login of an app with email writes about 5 slots: the token, the access token, a notice, an answer, the last word; a consent, code or proof round 2 more; so about eight such logins a minute behind one NAT, D267) |
  | Owner actions (and `ConsoleRpc.ownerAction`, its `clientIp` on the same per-IP limiter) | 10/min per IP; `propose_change` per owner 2/min, 4/day, per scope 10/min, 20 a UTC day, global 20/min, 200/day; `execute_change` its own 10/min, 50/day per scope; the safety budget (`cancel_change`, `remove_client`, `disable_shared_login`) only 5/min, 20/day per owner, 25/min, 100/day per scope and 100/min, 1000/day for all of them (D100, D236) |

  Each request's windows are asked in turn: per IP first, and the per-app window only once the IP window accepted,
  so a request the IP window refuses never uses (or holds) any of the app's shared quota. On the relay endpoints the
  app's quota is asked last, after the token, nonce, session-signature, scope and session checks and right before
  the relay (`appQuota`, D100): the key and the `Origin` headers are public, so junk that fails a check never spends
  the quota every user of the app shares (security sweep APIW-1); the per-IP window bounds what junk can make the
  checks cost. On the vault endpoints the
  per-share limit comes last, after the body check, so it counts only requests both others accepted. A limiter that
  fails refuses the request (`503 rate_limiter_unavailable`); none fails open.

  **Per-location limits (D95).** The vault's per-IP and per-share limits are Cloudflare Rate Limiting bindings
  (`apps/api/src/vault/limits.ts`): each Cloudflare location counts on its own from a cached count that syncs in the
  background, so they cost no network hop but are approximate. Trade-off: a client can pass them by up to the
  sync lag, and gets the limit once per location it reaches (an IP usually reaches one; with Smart Placement, D94,
  most requests run in the placed location anyway). That is acceptable because they are flood limits only: every
  share action also needs the session key's signature over a fresh counter (a flood can't unlock anything), and the
  limit that protects other users, the app's shared vault quota, stays exact and global on the object. If one
  client exceeding its per-IP share of that quota becomes a real problem, move the per-IP limit back to an object
  (one extra round trip per vault request). Every limit that needs an exact count (relay quotas, key exports,
  owner actions, the login relay, owner-token single-use markers) stays on the objects.
- **App cache (vault endpoints only, D78).** `/v1/vault/*` takes the app row (status, key, origins, scope conflict,
  plan) from a per-isolate cache whose entries live 30 s from their D1 read (`apps/api/src/app-cache.ts`; unknown keys
  and failed reads never cached; at most 256 apps). Nothing in the Worker writes `apps`, so the staleness bound is the
  TTL: a suspension, a revoked key, a removed origin (its shares are revoked on the first use after) or a scope
  conflict reaches unlock, touch, revoke and share creation within 30 s per isolate. It caches the origins in force at
  its read, so it never serves a pending origin early (D208). The app's
  settings (persistence, TTLs), the share rows and the signature are read fresh on every request. The relay endpoints,
  `GET /v1/app` and the vault page never use the cache, so a suspension stops logins, relays and new vault loads at
  once (tests: `apps/api/test/app-cache.test.ts`).
- **Bodies and logs**: body caps (`readJson` streams and stops at the cap; vault 4 KiB, relay 12 KiB). Logs never carry
  tokens, `K_s`, `share_enc`, ciphertexts, signatures, relay bodies, keys, CKD responses or relay ids (the OAuth
  `state`: a relay path is logged as `/v1/login-relay`, the top-level error line included; `x-hana-relay-id`,
  `x-hana-relay-key` and `relayId` are also on the logger's dropped-field list). Since D984 the pages send the relay id
  in the `x-hana-relay-id` header to one fixed URL, so it is in no URL they request; the path route
  (`/v1/login-relay/<relayId>`) still answers for pages built before. The platform's invocation records, which carry
  the request URL, stay off on the API Worker (`observability.logs.invocation_logs: false`, D100, security sweep
  APIV-3) for good, or until someone has checked how `x-hana-relay-id` and `x-hana-relay-key` appear in Cloudflare's
  request records and tail events: removing the path route alone is not enough (D984). The fixed route's answers are all `no-store`: one URL serves every slot, so no cache may keep one. Relay errors never return the RPC's or the runtime's error text (it can name the RPC URL,
  which can carry an API key): `near_unavailable`, `near_rejected` and `relayer_unavailable` answer a fixed message
  and log a code.
- **Security events are never dropped silently** (after PR 201): every `security_events` writer, and the issuer key
  sync's `issuer_key_missing` and `issuer_key_proposals`, ignores a repeat of its key only (`ON CONFLICT (…) DO
  NOTHING`); `INSERT OR IGNORE` would also skip a row a CHECK or NOT NULL refuses (a kind written before its
  migration) with no error. Such a row is now an error: a best-effort alert logs it and its request or job carries
  on (and, where it remembers a write, as the owner-cap and link-volume alerts and Neon's alert level do, it tries
  again next time); a write the event belongs to fails whole (a label version's, the hourly drift checks', which the
  cron logs). Tests `apps/api/test/event-writes.test.ts`; `apps/api/scripts/test/insert-or-ignore.test.ts` lists the
  only `INSERT OR IGNORE`s left: the NEAR relay's billing record (a write that changed nothing looks the row up, so a
  refused one is a miss) and EVM sponsorship's three billing statements (not live; see "Known open issues").
- **Admin CLI writes** (`scripts/lib/admin-apps.ts`, `admin-settings.ts`, `admin-sql.ts`; batch C3): every write is
  a compare-and-swap. Its first statement inserts its `app_changes` row only while the version the command read still
  holds (`origins_version`, `settings_version`, or for settings also every settings column as read); the version bump
  and every other statement run only if that row exists; the CLI reads the row back. The CAS is safe because D1 runs
  each query (one `--command` with all its statements) as one implicit transaction, so nothing else writes between the
  predicate and the bump and a failing statement aborts the whole write; the M1 rehearsal checks it on remote D1 (D207).
  A change made in between
  (another operator's `--auto-approve off`) is never overwritten with values planned from the old row, even when the
  other writer moved the version to the same number. Re-setting the policy in force keeps a matured pending policy as
  the stored one before clearing the pending columns, and an announcement keeps a matured pending policy or raw-signing
  value in force, so neither ever brings an older value back. The `no_session` waiver is decided inside the
  announcement's SQL from the database as it is then, and fails closed on any sign of a user in the scope
  (`first_session_at`, written at every session-pool relay attempt; the app's session marker, written once that relay
  settled (batch C4, D220); another origin ever in force; a vault share or identity row). It reads only the hot DB,
  never the usage ledger. Proposals and announcements are refused with `--remote` until the deployed API reports the batch
  C3 reads (`GET /v1/health` `hotDb` ≥ 6): an older API would treat a proposed origin as in force; announcements also
  need ≥ 9, the batch C4 API that writes the session markers the waiver reads. The CLI never puts a guarded change in force:
  origin adds, policies and raw-signing enables are staff proposals (`hana`, full `appChangeDelayMs`, refused within
  `appChangeDelayMs` of the scope's org assignment); `app:changes:announce` (only without an admin Worker, never on
  a production network) starts the clock and records that nobody was emailed. Raw signing is refused for test apps
  (D39 as amended 2026-10-28). Removals, turn-offs and suspensions are immediate. `app:resume` refuses a deleted
  app, which keeps Hana's bit for good (D225).
- **RPC writers** (`apps/api/src/rpc/`, `src/changes/`; batch C5; tests `apps/api/test/rpc-*.test.ts`), unbound until
  the console (C7) and admin (C8) Workers bind them, never reachable through `fetch`:
  - every input is validated with its strict console-core schema before anything is read; `ConsoleRpc` takes only a
    `member` actor (the emailed-link cancel only `link`), `AdminRpc` only `hana` (its cron methods also `system`);
  - every org method filters `org_id`, so another org's app or change is `not_found` and nothing is written;
  - every write is one D1 batch with its `app_changes` row first, inserted only while the compare-and-swap predicate
    holds or when its request id was used before (which then fails on `request_id UNIQUE` and rolls the batch back);
    every other statement runs only if that row exists. A replay is `already_applied`, a moved state
    `version_conflict`, and no applied change lacks its ledger row (fault injection on every statement);
  - who wrote a ledger row and who proposed a guarded change are held to a list by triggers since migration 0027
    (D916): `app_changes_actor_kind` (`member`, `hana`, `system`, `link`, `platform`) on every insert, the ledger's
    only write; `guarded_changes_proposer_kind` (`member`, `hana`, `system`, `platform`) on insert and on an update of
    the kind. A trigger is as strict as the column CHECK it replaced, but `PRAGMA integrity_check` no longer reports
    the rule: the migration test compares the lists with `ACTOR_KINDS` and `PROPOSER_KINDS`. `platform` (a network's
    platform key, `docs/partner-platform-spec.md`) can be recorded and shown, but nothing can act as it yet: the RPC
    `actor` union has no `platform` member, so `ConsoleRpc` and `AdminRpc` refuse it at their input check. Since 0027
    a ledger row can't be replaced either: `INSERT OR REPLACE` (or any insert) with a request id or `seq` already
    recorded is refused by `app_changes_no_replace` (a REPLACE's delete fires no DELETE trigger, so before 0027 it
    could rewrite a row past the append-only and 60-month rules; nothing in the code writes the ledger that way);
  - a member never touches suspension bits 1 or 2; `deleteApp` revokes every key and leaves the app suspended for
    good; staff proposals get the full delay, no waiver but `createApp`'s `no_session`, and are refused within
    `appChangeDelayMs` of a scope assignment; expedite only for an announced member proposal, with a reason;
  - member proposals (`changeOrigins`, `proposeChange`; batch C6) apply only with a step-up token the API verifies
    itself (`changes/step-up.ts`, spec "API verification", D235), in order and failing closed: RS256 signature and
    expiry (strict optional claims), `(provider, aud)` in the on-chain `console_audiences` read fresh, `iat` ≤ 300 s
    old (≤ 60 s ahead), `sub` equal to the member actor's, only allow-listed claims (no `email`/`hd`, D277), the nonce equal to the origin-change or
    settings-change layout over the request and the stored version (which must be `expectedVersion`), `sub` an
    `Owner::Oidc` of the scope on an uncached `get_scope`, then `sha256(jwt)` reserved single use until `exp` (shared
    with the owner-action tokens, so no token serves twice anywhere). A compromised console therefore proposes nothing
    an on-chain owner didn't sign for this exact change; it can still replay none of them, and what it gets is the
    notice and the delay like any proposal;
  - the `no_session` waiver is decided inside the acking statements and fails closed exactly as the CLI's does (a
    member candidate also needs the API-verified `proposer_sub`, written only by the verification above; an origin
    removed while in force, by `removeOrigins` or the removes of a `changeOrigins`, counts as a sign of a user through
    its ledger row); `loopback` only for a member's loopback origin on a test scope in a dev env on a non-production
    network;
  - the cancel link is checked as `sha256(token)` against the stored hash, single use, until `active_from`;
  - a compromised console is bounded: destructive calls (`removeOrigins`, `frameOnlyOrigins`, `rotateKey`, a
    `googleWebClientId` change) at 5 per org and 20 across orgs per rolling hour (`rate_limited`, and one `breaker`
    event per limit and hour; a call that changed nothing gets its slot back); with the global 20 full, **each org's
    first 3 of its rolling hour still pass while a global overflow of 60 a rolling hour has room** (D937, the platform's
    floor rule of D935 with a bound: console organisations aren't capped, and only a staff invite creates one), so
    four orgs filling the global 20 no longer refuse another org's first removals, and **at most 80 breaker calls pass
    across every org in any rolling hour** (the global breaker's purpose: a ceiling on mass removals across many
    organisations at once, from many stolen owner sessions or one console bug, so staff can react). The trade-off,
    accepted to keep that ceiling hard: about 24 organisations' owners (4 filling the 20, 20 more spending their 3; 80 calls whose
    batch ran: a call refused before its batch gets its slot back)
    can again refuse every other org's console removals, frame-only tightenings and rotations for up to an hour
    (before D937 it took 4 orgs and 20 calls); never their suspensions, revocations or other kill switches, and never
    staff's.
    An app's suspension (`setSuspended(true)`, D937: a pure, reversible stop) and a publishable key's revocation
    (`revokeKey`, D935, the Tech Lead's decision: stopping a publishable key is never blockable by the shared breaker)
    are outside that breaker, each held instead to 20 an org a clock hour that only that org's members' real stops
    count towards (an app already suspended, a key already revoked, not found: never counted), so a compromised
    console suspends and revokes at most 20 each an org a clock hour (up to 40 across an hour's boundary), and another
    org's calls never refuse them. Rotation stays in the breaker: it stops nothing for the 24 h grace (revoking is the
    immediate stop) but can't be undone. A hostile member can spend the 20 revocations on keys they create (console key
    creation has no quota) and so hold back the owners' console revocations for the rest of the clock hour; owners
    still suspend, and staff and the platform revoke (D935, to confirm: a console key-creation quota). Suspensions
    can't be spent that way by a member: suspending and resuming are an owner's, and a resume needs a fresh sign-in.
    Every call fits a hot-DB budget in **two classes that never charge each other** (D937): ordinary calls take per-org
    buckets (10/s, burst 40) under the global one (30/s, burst 60), with no reserve, and **no platform call reads or
    charges any of these** (D938: the platform API's calls have buckets of their own, so neither surface can refuse the
    other's ordinary calls); **kill switches** (suspend,
    `removeOrigins`, `frameOnlyOrigins`, `turnOff`, `revokeKey`, `removeLabels`, `cancelPlatformKey`, an owner
    action's safety methods) take only their org's kill bucket (1/s, burst 60: 10 of the largest, 6, at once, 10 a
    minute after) and the console's global kill bucket (10/s, burst 300), and **each org's first 5 kill switches of a
    rolling minute pass whatever the global kill bucket holds**. No token is ever given back: a kill switch that
    changed nothing has paid its own org's kill bucket. So no org's reads, writes, kill switches or no-ops can take what
    another org's kill switches need below its floor; the global kill bucket bites only when more than ten orgs use
    kill switches at their full rate at once, and then each org still has its 5 a minute. Its hard ceiling on the hot
    D1: at most min(120 N, 900 + 30 N) kill-switch statements in a first minute and min(60 N, 600 + 30 N) a minute
    after, N the organisations using kill switches; **console organisations are not capped**, so the floor's part grows by 30 a minute per
    organisation (3 600 a minute at 100, 18 600 at 600): the bound on N is staff's onboarding (only a staff invite creates an organisation; D937, to confirm). Every
    call is also held to two reads and one batch of ≤ 8 statements;
  - emailed-link cancels (unauthenticated) have their own limits, never the members' budget: per client IP (IPv6 by
    /64), then a link-read budget sized for D1 (50/s, burst 100), both before the token is read. A cancel whose token
    verifies on a pending change is never refused after that. Residual: denying a valid link cancel takes a sustained
    50 bogus reads a second from at least 600 IPv4 addresses or IPv6 /64s (5 a minute each); the owner and Hana staff
    can still cancel in the console;
  - a replayed request id is `already_applied` only for the same write (kind, app, actor), otherwise `conflict`;
    `ackNotice` takes only the admin Worker's cron (`system`); the console never acts for `org_legacy`;
  - `relayerKeys` returns public keys only; RPC logs carry the method, request id, outcome and code, never the input;
  - the legacy `apps.publishable_key` is kept on the app's oldest unrevoked key or an unusable tombstone, so a reader
    of the column and `status` (`apps/email-issuer` until it moves to `app_keys`, D206) never accepts a revoked,
    rotating or deleted app's key (D225).

- **Identity token** (`src/identity/`; `docs/identity-token-spec.md` "Invariants"; tests in
  `apps/api/test/identity.test.ts`):
  - a token is minted only for a session live on chain (`get_session`, a refusal re-read fresh) and, in an app that
    keeps logins, whose share is live (judged as unlock judges it), in the app's scope, while the contract isn't
    paused (an unreadable config refuses), with a fresh (±60 s), single-use session-key signature over the identity
    message, which binds the signer, the app, the parent origin and the wallet proofs. The single-use marker is
    `sha256(sessionPk ‖ issuedAtMs ‖ nonce)`, reserved only once the session is known live (D176);
  - a session key whose share belongs to another app never mints, whatever this app's persistence, and dead shares stay
    as tombstones for 7 days (the longest on-chain session from contract layout v6; 24 h before D1008), so a revocation in one app of a scope reaches all (D178);
  - no tenant can use up what others share: per session key, per account root, per app (its own windows, never the
    vault endpoints' quota) and per scope before a global breaker set ≥ 10 × any app's ceiling; the global soft line
    only alerts (D176);
  - a mint writes nothing to the share: no counter moves, `idle_until` doesn't slide, and the vault doesn't count it as
    activity (D55, D112);
  - `exp ≤ iat + 3600` and never past the on-chain expiry, the share's idle limit or its absolute cap; less than 30 s
    left mints nothing;
  - every address in `wallets` is proven by a signature of its own key over a message bound to this session key and
    app: the session's holder controls it (not proof that it is the Hana-derived wallet of that `sub`; D179). The vault
    never raw-signs bytes starting `hana-id` or its own wallet-proof digest, so an approved raw signature can't serve
    as a proof; the claim set is exactly the spec's (`buildIdentityClaims` throws on anything else);
  - `sub` depends only on (scope, root provider, root sub): never the login method, client, device or `key_index`, and
    never the Google `sub` in the clear;
  - the signature is checked against the published key for its `kid` before the token is answered, whichever signer
    made it; the JWKS comes from the manifest's public keys alone and refuses a private member; every key it publishes must
    be pinned in `watchdog.pinnedIdentityKeys` (the schema, D211), and the watchdog, on its own account, pages critical
    for a published key it doesn't pin, any private member, a discovery document whose `issuer` or `jwks_uri` differs, or
    an answer it can't judge (`packages/jwks/src/identity.ts`, shared with the outside probe; D210, D213, D214). This
    detects a key served to everyone; it can't see one cloaked from the watchdog and the probe (D210);
  - the KMS signer (`src/identity/kms.ts`, `signers.ts`; tests in `apps/api/test/identity-kms.test.ts`) sends only the
    32-byte digest (no claim reaches AWS), one `Sign` per mint with no retry, under a 3 s deadline and a 4 KiB answer
    cap; it accepts only an answer for its own key ARN and algorithm and a strict DER signature (D216–D218); any other
    outcome, and any missing or malformed configuration, is `503 identity_signer_unavailable`, never a fallback to a
    Worker-secret key; AWS credentials, requests and signatures are never logged;
  - no Hana API accepts an identity token: `verifyIdToken` refuses `typ: hana-identity+jwt` or `iss` =
    `IDENTITY_ISS` first (`400 bad_token`), and the contract takes RS256 issuer keys only;
  - logs carry the app id, outcome, code, kid and timings, never a token, `sub`, `sid`, address or body.

### Platform keys (D918; `apps/api/src/platform/keys.ts`, migration 0028; tests `apps/api/test/platform-keys.test.ts`, `migration-0028.test.ts`)

A key in force authenticates the platform API's requests (D927, "Platform API" below); these hold for the credential's life:

- **Only public keys.** The registration takes a PEM `PUBLIC KEY` or a public JWK; anything private (a `PRIVATE KEY`
  block, a JWK with `d`) is refused before any sign-in and never echoed or stored; the point is checked on the P-256
  curve twice (console-core's arithmetic and WebCrypto's import). Logs and the ledger name the key by its id and
  fingerprint, never its value.
- **Who registers, accepts, confirms.** An on-chain owner of **each** scope (`confirmStepUpScopes`: the nonce bound to
  the env, the signer, the org, the scopes, the fingerprint and the label, with its own domain per kind, then the
  owner read uncached for every scope, then one reservation), or staff, whose key is unusable until an owner accepts it
  or a second staff member (another Access subject and another email) approves it, held by the table's CHECKs too.
  ConsoleRpc's confirm and accept take only a member actor; AdminRpc has no confirm or accept; the writers refuse any
  other actor kind themselves; the platform API has no route that does (its two routes, D927, read the key and stop it). A platform key can confirm, accept or register nothing.
- **Four eyes on a real-money setup** (`four_eyes`, written once: on every network but `testnet`, a missing or unknown
  one included): the confirmer's console user, Google `sub` and email (without dots and `+tags`) differ from the
  registrant's, in the commit predicate and table CHECKs (a four-eyes confirmation must carry its email key, a staff
  acceptance too); an owner since before the registration, without a break (the console's check: the API holds no
  roles; a demotion or a removal restarts it). The acceptance screen runs the same person checks before any sign-in.
  An org with one owner waits the 24 h. What it can't catch: one person with two genuine Google accounts, both owners
  long enough; two owners who collude; a compromised console server (it could skip the email and owner-since checks,
  not the user and `sub` checks).
- **No early key.** A key is in force only once announced (`notified_at`), at `unconfirmed_active_from` ≥ the
  announcement + its stored `min_delay_ms` (≥ 24 h outside `local*` testnet envs, always on mainnet), or earlier only
  with a confirmation: CHECKs and triggers refuse any other writer, against the database's own clock (an announcement
  never more than 5 minutes back, its wait from the database's now less 2 minutes; `active` without a confirmation
  never before its date). Nothing waives it.
- **No row replaced.** An `INSERT OR REPLACE` (which deletes the row it collides with and fires no DELETE trigger) is
  refused on `platform_keys` (any of id, public key, thumbprint, request id, or a link hash already held) and on
  `platform_orgs` (the freeze and the switch can't be reset that way).
- **Revocation is immediate** and cancels, in its own batch, every waiting web address the key proposed; an expiry,
  the switch-off and a freeze do the same (any key of the org), and the switch-off and the freeze cancel the org's
  waiting keys. A cancelled, revoked or expired key never comes back (trigger). Switching the platform back on needs
  every key working or waiting named as reviewed, checked in the commit and by the table's trigger, never while frozen.
- **An owner's stop is never refused by the console's shared budget or breaker** (confirmed by the Tech Lead, D928;
  the figures of its own limits still to confirm, D918 7a), and goes ahead
  if its own limiter errors (logged at error level): it has limits of its own, per member and per org, on objects nothing else draws on, checked before any database work; a repeat
  that changes nothing is answered from the key's marker without the database; a global ceiling refuses only no-ops;
  a burst of stops is an alert. One org's calls can't hold back another org's stops.
- **7 days after a security-contact change**, no registration, acceptance, approval or confirmation (M5), and a
  waiting key's announcement is held back (it is never sent to a list just changed); the key's page says until when.
  Its lapse runs 7 days from the hold's end, and at most 28 days from its registration however often the contacts
  change.
- **The freeze mirror** (`platform_orgs.frozen`; D918's second-review state machine). The console's `orgs.status` is
  the truth. A freeze of the mirror is always written and restarts `frozen_at`; an unfreeze, by anyone, needs the
  console read as active just before it and is refused while `frozen_at` is less than 10 minutes old (console-core
  `mirrorUnfreeze`, in the API's plan read and commit predicate; the hourly check's is also a compare-and-swap on the
  version it listed). The staff route freezes the mirror, then the console, then the mirror again, and unfreezes the
  console, reads it, then the mirror. The hourly check reads every page of both lists and, for each difference, the
  console again before its write (where the list said frozen it freezes unless that read says active, and also when
  the console can't be read: tightening wins on uncertainty; an unfreeze needs a read saying active); a frozen org
  without a mirror row is fixed and logged at error level; never loosened
  from a short read; a backlog over 10 logged at error level. **Invariants**, proved over every interleaving of two
  staff members and one check with any one call failing, the console unreadable at each step among them
  (`apps/admin/test/freeze-mirror-interleavings.test.ts`): the
  mirror is never unfrozen while the console is frozen beyond one check, and never without an error-level log; it is
  never frozen while the console is active beyond the grace plus one check, and always repairs without a console
  write. **Remaining windows, which the platform API's request check inherits** (it reads the mirror, D927): a staff freeze whose mirror writes
  both fail, or a call that stalls more than 10 minutes between its read and its write, can leave a frozen org's keys
  accepted until the next hourly check (logged at error level); after a freeze whose console half failed, or an
  unfreeze within 10 minutes of a freeze, the keys stay off up to about 70 minutes. The console's own routes enforce a
  freeze at the point of use (its `orgs.status`), independent of the mirror; the API's writers read the mirror.
- **What the database holds, and what it leaves to code.** Held by CHECKs and triggers on `platform_keys` and
  `platform_orgs`: the life cycle's moves, no early key (by the database's clock), a key's year (`expires_at` =
  `active_from` + 365 days, both fixed once in force), no replace and no row moved to another org, four eyes' people
  (user, `sub` and email key), the switch-on's review (key expiry by the database's clock) and the frozen refusal, a
  freeze's time. Left to the API's writers and their commit predicates: who may act (actor kinds), the owner's
  on-chain check, owner-since (the console), the 7-day contact rule and the lapse, the quota, the unfreeze's grace and
  the switch-off (staff only). A future rebuild of either table must create 0028's triggers again (named in its
  header; a test checks them after the last migration).
- **People's addresses stay within the org.** The console names a key's registrant, acceptor and confirmer only from
  the org's current members ("a former member" otherwise); four eyes reads a departed registrant's address for its
  comparison only, never returning it. The admin Worker's notices name people from that org's `listMembers` only.

### Platform API (D927; `apps/api/src/platform/request.ts`, `routes.ts`, `ip-limit.ts`, migration 0032; tests `apps/api/test/platform-request.test.ts`, `platform-ip-limit.test.ts`, `migration-0032.test.ts`, console-core `platform-request.test.ts`)

A network's backend's requests to `{API}/v1/platform/…` (spec A2, A3; findings M2, M3, M4, L1, L2, L5, L8). Piece P3:
authentication, admission, the key's own credential and its self-revoke; the app operations are piece P4's (next
section).

- **No bearer secret.** Each request is signed with the key's private half (the network's KMS; we hold only public keys)
  over the env's `ENV_NAME` and `SIGNER_ACCOUNT`, the method, the one parsed path and query, the key id, the timestamp,
  a single-use nonce, the `Idempotency-Key` and the body's sha256: a logged or captured request can't be altered, sent
  to another env, or used again. Plain ES256, raw `r ‖ s`; both S values accepted (replay is stopped by the nonce, not
  by the signature's form); DER, padded or other alphabets fail the header's form. Vectors from an independent
  implementation (node:crypto and its own BigInt ECDSA) include a high-S one that verifies and a DER one refused.
- **One parse.** The path and query are matched in full against exact rules (no empty, dot or encoded segment, no
  trailing slash) on the runtime's own parse of the URL, which is also what the message is built from: nothing is
  normalised, and a request signed over a path the parser would resolve differently fails. Dot segments never reach the
  Worker (the URL parser resolves them first); one that escapes `/v1/platform` reaches another route, not the platform.
- **First of all, the per-IP flood brake (check 0, D943).** Every request under `/v1/platform` is counted on the Rate
  Limiting binding `PLATFORM_IP_LIMIT` (100 per 10 s per IP subject, IPv6 by /48) before its body is read, before any
  D1 read, any Durable Object and any signature work, so a flood costs one Worker invocation and one binding call a
  request. Its refusal (`429`, `platform:ip:requests`, `retry-after: 10`) is decided from the address and the path
  alone and is the same bytes whatever the request names: no oracle, and the identical 401 of everything after it is
  unchanged. Past it, the self-revoke's path has 20 more per 10 s per subject (`PLATFORM_REVOKE_IP_LIMIT`). A missing
  or malformed `cf-connecting-ip` counts in one shared `other` window, so a garbage value opens no fresh one. **Fails
  closed**: a binding missing or failing is `503 rate_limiter_unavailable`, except the self-revoke's path, which still
  asks its allowance (so 20 per 10 s stays its bound) and, if that fails too, goes on to the checks below (the
  established rule for the stop, and those checks still bound it). **IPv6 /48 neighbours:** an IPv6 caller is counted
  by its /48, and cloud hosts give customers /56 or /64 blocks out of shared /48s, so a stranger in the same /48 can
  use up a network's 100 per 10 s and its 20 revokes; unlike check 1 there is no per-key overflow. Hence a dedicated
  IPv4 address, or IPv6 only from a whole /48 the network holds. **What it is not:** an
  exact count. Cloudflare's text: "The Rate Limiting API provides an approximate limit. Counts are eventually
  consistent: each check uses a local count, and updates reach other running instances in the background. Requests
  can exceed your configured limit before those updates arrive"; the limits "are local to the Cloudflare location that
  your Worker runs in … These counts do not combine into one worldwide limit". A burst can briefly overshoot, a flood
  spread over locations gets 100 per 10 s in each, and every refused request still runs the Worker (an invocation and
  a log line). The exact quotas are the per-key windows and buckets after it. It stands in for the Cloudflare zone
  rule, which `workers.dev` can't have (no zone); see the gate below.
- **Before any signature work**: the per-IP window, the `Origin` refusal (never for browsers, no CORS), the method,
  path, route, header size (16 KiB), body rules (16 KiB, JSON, no encoding; streamed, never buffered past the limit),
  and the authentication headers' forms; then the ±60 s clock. A malformed request costs no D1 read.
- **No oracle in the answer.** Every authentication failure (unknown, stopped, expired, waiting or never announced
  key, a bad or malformed signature, another env's request, a missing or malformed header) answers the same status,
  body and headers byte for byte. An unknown or not-in-force key is verified against a fixed dummy point hashed to the
  curve (nobody knows its private key; a key's own point is used only when it is in force and imports, F7), so check 5
  always costs one import and one verification. **What stays observable, honestly** (F2, F5, N4): an id on the
  isolate's list of announced keys costs one D1 read and any other id none; past a full IP window an unlisted id's 401
  comes at once, faster than a verification (it says only "not on the list", which the 429 there used to say
  outright); and past a full IP window a listed id's
  overflow fills (a 429 after 20 requests naming it from one subject) where an unlisted one keeps getting the 401. So
  someone who already holds a key id can learn whether it is still announced here; ids are 96 random bits, so nobody
  else learns anything. A known key's failure counter runs after the answer, on its own failure object, and stops calling it once
  the minute's alert has fired. The reason is in the request log only; failures are never stored in `platform_calls`.
- **The per-IP window counts only requests not admitted** (M2): failures and refusals after a valid signature (switch
  off, frozen, replay, rate limited) use it; an admitted request gives its slot back. Its subject is an IPv4 address
  or an IPv6 /48 (F5). When it is full: an id not on the isolate's list of announced keys gets the one 401 at once, with
  no body read, no D1 read and no verification, so the work stays bounded (N4); a listed id goes on under that key's own overflow window **for that IP subject** (20 a minute, N1), so an
  attacker on another address spends nothing of a victim's; past that, a self-revoke's signature is checked against
  the listed point, CPU only, and a valid one always goes on to check 5 (which still decides: a key stopped since the
  list was read fails there); failed ones are counted, 60 a minute per key and subject, past which revokes from that
  subject are refused unchecked (the CPU bound). **Why it matters:** Cloudflare gives every Worker's cross-zone
  subrequest the one `CF-Connecting-IP` `2a06:98c0:3600::103` (Cloudflare's HTTP headers reference), so every backend
  on Workers shares one subject. **The true residuals:** someone who knows a key's id and sends from the **same IP
  subject** can hold that key's ordinary calls out of that subject for a minute at a time, and its self-revoke too
  with over 60 forged revokes a minute; and any tenant of a shared egress address can use up that address's 100
  requests per 10 s (the flood brake; later the Cloudflare edge rule's Block too) for every backend behind it,
  self-revokes included once their own 20 are used. So a production backend needs a dedicated egress IP (`api.md`
  "Platform API", `operations.md`, the guide's section 11). The key works from any other IP; owners and staff stop it
  in the portals whatever happens here; the attacker's failures raise `platform_auth_failures`.
- **The gate before the platform is switched on for any organisation (D943), in two stages.** (a) On an environment
  served from `workers.dev`: the in-Worker flood brake above must be **deployed**. (b) When the API is on a domain the
  company owns, and **before mainnet**: the zone-level Cloudflare rate-limiting rule as well, with the same
  expression (`starts_with(http.request.uri.path, "/v1/platform")`) and numbers (by IP, 100 per 10 s, Block 10 s),
  which stops a flood at the edge before the Worker runs (`operations.md` "Platform API").
- **The nonce** is held on a pinned object per key until timestamp + 120 s (past which the timestamp is refused
  anyway), at most 300 fresh nonces a minute per key (its size bound); a replay is `409 request_replayed`, before the
  key's quota is charged, so a replayed capture can't burn the network's quota. A valid self-revoke is outside the
  cap, so a thief filling it can't hold back the network's own stop (F1).
- **The platform's own breaker** (M3): web address removals (D935: the only platform call that signs people out) are
  counted on `platform:breaker:org:<org>` (10) and `platform:breaker:global` (30 a rolling hour), apart from the
  console's `console:breaker:*`. **No org's kill switches are blockable by other orgs (D935):** each org's first 5
  removals of its rolling hour pass whatever the global count (every admitted one still counted on both lists), so
  three orgs filling the global 30 don't refuse a fourth's; suspensions and publishable key revocations are stops
  outside the breaker, each held to the org's own clock-hour quota (60 suspensions; 20 revocations, since a revocation
  can't be undone; only those that change something count); the cancel counts towards none of these. A refusal's
  `retry-after` is when the call would pass (L1, L3). **What the global breaker is for:** a ceiling on removals across
  every network at once (many keys stolen together, or one bug in a client every network runs), so staff can react
  before partners' users are signed out everywhere; with the floor it is at most 10 × N and 5 × N + 30 removals a
  rolling hour, N ≤ 20 the orgs with the platform switched on (below): at most 130.
- **What a stolen platform key can do in an hour**, at most: suspend every app in its reach (10 by default; suspend
  and resume up to 60 times); revoke 20 publishable keys (they can't come back: new ones are made); make 10 removal
  calls, each removing every web address of one app (signing its users out), so all the addresses of its 10 apps;
  cancel every web address the organisation's platform keys asked for that still waits (up to 30). Every one only on
  its own org's platform-created test apps. **And, accepted (D935, L1):** whoever holds one of an
  org's two keys can spend the org's kill bucket (below) with no-ops, about 13 a minute, and so hold back the other
  key's API kill switches; the owners stop the stolen key in the portal, and the portal's and staff's stops never use
  that budget.
- **Two budget classes that never charge each other (D935, after PR 161's second full review).** An **ordinary**
  platform call takes its cost from its org's bucket (`platform:bucket:org:<org>`, 8 statements a second, burst 40: 520
  a minute) and the platform's global bucket (`platform:bucket`, 10 a second, burst 60: 660 in a first minute, 600 a
  minute after), with no reserve, and **never from any of the console's buckets** (D938). Before D938 it also needed
  the console's global bucket at its cost plus 30 and took its cost from it: that floor kept the console at least half
  its burst whatever the networks did, but the reverse wasn't protected (three organisations' console members reading
  at full speed held that bucket low and refused every network's ordinary calls: 0 of 300 admitted). Now the console's
  protection is the platform's own global bucket, which holds every network's ordinary calls together to 10 statements
  a second, whatever the number of organisations; and the console can't refuse the platform's (tested in
  `surface-buckets.test.ts`: 3 and 10 organisations' console floods leave networks' ordinary calls exactly as with no
  console traffic; 20 networks flooding leave the console's reads and its whole burst of 60, where before it had 34).
  A **kill switch** (remove, cancel, suspend, a publishable key's
  revoke) takes its cost from its org's **kill bucket** (`platform:kill:org:<org>`, 2.5 statements a second, burst 44:
  about 13 kill switches of the largest cost, 11, a minute, 4 at once) **and nothing else**: no other org's calls,
  ordinary or kill, can slow it, and it never slows anyone's ordinary calls (tested: a victim's kill switches at their
  full rate, 17 in its first minute and 13 after, beside 5 and 19 orgs flooding ordinary calls, real kill switches and
  no-ops; its ordinary calls exactly as many, 295 of 900 tries of cost 5 in 3 minutes, as under an ordinary flood alone).
  **No tokens are ever given back**: a no-op kill switch pays its whole cost from its own org's kill bucket (it hurts
  only that org); only a removal that changed nothing gets its breaker slot back, and quota units come back only when
  no ledger row was written. No reserves, shares, negative balances or refunds remain (an earlier design of this PR had
  them; PR 161's reviews found each could be gamed).
- **The hard ceiling: at most 20 organisations** (`MAX_PLATFORM_ORGS`, a code constant; to confirm, D935). Staff's
  switch-on refuses a 21st (`conflict`, in the plan read and in the commit predicate, so two switch-ons racing can't
  pass it); the limiter backstops it: at most 20 distinct orgs' kill buckets in any minute (`platform:kill:orgs`), a
  further org's API kill switches refused (`kill_orgs`, failing closed for that org only, logged `kill_orgs_full` at
  error level; the portal's and staff's stops are unaffected). **The platform's load on the hot database, at most:**
  ordinary calls 660 statements in any first minute and 600 a minute after; kill switches 20 × (44 + 150) = 3 880 in a
  first minute and 3 000 a minute sustained; together 4 540, then 3 600 a minute (60 statements a second), on the one
  hot D1 the console and the API also use, beside the console's own budgets (ordinary 30 statements a second, now apart
  from the platform's: **both surfaces' ordinary calls together at most 2 520 statements in a first minute and 2 400 a
  minute after**, where before D938 the platform's were inside the console's 1 860 then 1 800; and the console's kill
  switches, D937). Tested at N = 20
  over idle-then-burst minutes. Requests refused before admission (a failed signature, a replay, a switched-off org)
  are bounded by the per-IP and per-key failure windows, as before.
- **One monotone clock per limiter object (D935, H1).** Every bucket, window, breaker list and stored `at` is reckoned
  on the object's clock: the greatest of its own `Date.now()`, every time it used before and the caller's time. A
  caller's time only moves it forward: a stale one (a `now` taken before a slow upload) can't move a bucket's `at` back
  and be credited the same refill twice, nor pick an older window. (Before, a 10 s stale kill switch took the platform's
  bucket from 25 to 60 at one instant; one org alternating stale and fresh calls was admitted 1 540 statements in a real
  second; 6 orgs 4 620 in a minute: each tested now within its bound.) Undo calls (`unhit`) touch only the window still
  current. **The amount budgets are the one exception (D956):** `spend` (the NEAR relay's and EVM sponsorship's app
  and env day budgets, and the sponsorship's daily failure slots) counts in the window of the caller's time (never one
  past the object's clock), the window its settlement (`giveBack`, `charge`) names with that same time, so a
  reservation timed just before 00:00 UTC that reaches its object just after it is counted and settled in the day it
  was timed in. That window takes counts, within its own max, until 5 s (`CALLER_CLOCK_LEAD_MS`) after it ends on the
  object's clock, then refuses (`closed`; the callers answer `503 rate_limiter_unavailable` with `retry-after: 1`,
  never a used-up budget; the retry is timed afresh) and is deleted; settlements to it after that do nothing. A caller's
  time cut by the 5 s lead clamp is refused the same way, never counted at the cut time, so a reservation and its
  settlement can't name different days. What `spend` admits keeps every day's total within its budget (`charge` adds
  what a relay burnt beyond its reservation whatever the total, so a day can end above its budget by those overruns, by
  design); the grace only lets requests timed before a midnight use that day's unused remainder for up to 5 s after it
  (the worst case over any span shorter than a day − 5 s stays the fixed window's 2 × the budget; a full 24 h span can
  add what was left of the day before, drawn in its 5 s). Before, the
  reservation counted in the new day while its give-back named the old one (the new day erred high by it) and a
  charge above it was dropped. A caller's time ahead of the object's own `Date.now()` moves it at most 5 s (after PR 161's third review,
  M1: logged `caller_clock_ahead` at error level), so no time, however far ahead, can poison an object; the tests lift
  this clamp through `LIMITER_TRUST_CALLER_CLOCK`, honoured only with ENV_NAME `sandbox-test`, which no manifest uses
  and no generated config sets (tested). Markers that guard something checked fresh elsewhere take a `notAfter` (L1):
  the platform's nonce (timestamp + 60 s), session proofs, Home's request counters, owner and step-up tokens are
  refused, not marked anew, once the object's clock is past it (a stall between the check and the marker can't turn a
  replay into a new request), answered with each route's existing stale or expired code (`reserveFresh`); probes that
  only look for a marker read it (`marked`) and write nothing. A manifest in `envs/` may not be named `sandbox-test`
  (`parseManifest`). A property test (random admits and settles, stale and future
  times, clock jumps, costs 0 to 1 000, 24 orgs) holds every bucket at or below its start plus its refill on the
  object's clock less what it gave. **The platform handler** reads the body within 5 s (else `400`, the same for every
  key id, before any signature work) and reads its clock again once the body is in: the timestamp window is checked
  again then, and every limiter and record uses that time. A valid self-revoke has no admission: at most 10 a minute
  per key (N3), and the first that lands stops the key.
- **Each key's kill-switch reserve (D935).** A kill switch (remove, cancel, suspend, a publishable key's revoke) that
  the key's ordinary windows (60 a minute, 2 000 a UTC day) refuse is counted instead on the key's own `kill:minute`
  (10) and `kill:day` (100), in the same call on the key's object (atomic: parallel requests can't both take the last
  slot), and given back with the ordinary charge's rules. Split across an org's 2 keys, that is at most 20 more a
  minute and 200 more a day per org, still under the org's kill bucket, the breaker and the stops. Fails closed on a
  limiter error, as every ordinary platform call does.
- **Who may authenticate**: a key in force here (announced, its date passed, not expired, not revoked) of an org whose
  switch is on and which isn't frozen, read from the API's mirror. **The freeze's lag, honestly:** the mirror follows a
  console freeze at once through the staff route, but if both of that route's mirror writes fail (an error-level log,
  the route answers 502) the org's keys keep authenticating until the next hourly check freezes the mirror, up to about
  an hour (D918's I1); the console's own freeze still refuses its members at once. Revoking the key or switching the
  platform off is immediate and doesn't depend on the mirror.
- **The self-revoke (L5)** works with the switch off and while frozen. Only a **valid** one (a JSON object with at most a
  valid `reason`) skips the key's and the platform's limits and the nonce cap, since it can stop the key once; it is
  held to its own window (10 a minute per key, N3), so while a revocation can't land (a D1 error) valid ones can't pile
  up rows and nonce markers, and only valid ones (which stop the key) fill it; if one doesn't stop the key (a race
  lost, an error) it is charged to the key's windows afterwards. An invalid one is an ordinary call,
  held by check 8, so a key's holder can't use it to write unbounded `platform_calls` rows (F1). A valid one goes ahead
  if a limiter errors (logged at error level): a replay could only stop the same key. Every other request fails closed
  (`503 rate_limiter_unavailable`). Its ledger request id names the key (F4), so one Idempotency-Key stops each key.
- **Published private keys refused** (F8): the P-256 generator, its double and the test vectors' key can't be
  registered as platform keys outside `local*` test envs.
- **Reach.** P3's two routes and P4's nine (next section); no route registers, accepts, confirms or brings back a key,
  confirms a web address, or calls ConsoleRpc or AdminRpc (a test walks every route and a path named after every RPC
  method, with every RPC method spied).
- **Records** (L7): every admitted call in `platform_calls` (append-only, 13 months, no signature, nonce or body); what
  wasn't admitted only counted and logged. `platform_auth_failures` and `platform_quota` events for staff.

### Platform app operations (D929; `apps/api/src/platform/ops.ts`, `routes.ts`, migration 0033; tests `apps/api/test/platform-ops.test.ts`, `migration-0033.test.ts`; deployed on sandbox-dev since 2026-12-01, switched off for every organisation)

Piece P4 of `docs/partner-platform-spec.md` (A1, A4, A5, A8, A9; findings H1, H2, L3, L4, L15, L16, M7): what a
network's backend may do with its platform key, and what holds it there. **Address impact: none** (no key, path,
address or existing ID changes; an app created here gets its own User IDs as any app on a marked scope does, D919).

- **The reach (H1), in the SQL of every call.** Only apps the key's org created through the platform, on a test scope
  the key names, not deleted. It is a predicate on the writer itself (`Writer.reach`, `changes/cas.ts`), which every
  plan read (`planApp`, `planChange`) and every commit row (`commitOnApp`, `commitOnChange`) adds, so no reused writer
  can forget it, and a write not on one app (`commitOn`) refuses a writer that has it. The commit predicate also holds
  the key in force (by the request's clock and, for its expiry, by the database's) and the org's switch on and, but
  for a kill switch, not frozen: the scope given to another org, the switch off, the key revoked or expired or the
  org frozen between the read and the batch make the write write nothing. A live app, a staff-created app (the
  network's own site), an app on a scope the key doesn't name and another org's app answer the same bytes as an app
  that doesn't exist (tested for every route). **What the reach rests on:** `apps.created_by_kind` (fixed by 0026's
  trigger; 0033 also refuses a replacing insert that changes it) and the key's scopes (fixed by 0028). A bare D1 write
  can still insert any row; the triggers stop a write changing what an existing row means.
- **The cancel (H2)** finds only a waiting web address a platform key of the org proposed (`g.kind = 'origin_add' AND
  g.proposed_by_kind = 'platform'`, in the plan read and the commit): a member's, staff's or policy change is
  `not_found` to the platform.
- **Web addresses (M7, N3).** The live-scope rules on every scope; each a platform proposal (the key's id as
  proposer); **at least 24 h from its announcement in every env but a `local*` test env**, unless an owner confirms
  it (P10, not built: until then nothing can). **What the database holds and what code holds** (after PR 157's
  review, N1): the 24 h figure is code's: the proposal records its wait in `platform_origin_waits.min_delay_ms` from
  the env (`platformMinDelayMs`: 24 h, a `local*` test env's own delay), and the database holds only that it is at
  least 60 s (it can't tell a `local*` env from another). From then on the database holds the rest, whoever writes:
  the earliest time is written once by the ack, at least that recorded wait after the announcement and from the
  database's now, and 0033's triggers refuse an `active_from` on the change or the gate's
  `app_origins` row before that time (matched by app and web address, so clearing `change_id` doesn't help), a
  replacing or re-inserted gate row, a waiver, an expedite, a second or back-dated announcement (5 minutes' grace), a
  change recorded `active` before its time (2 minutes' skew), a shorter wait, a changed proposer or web address, a
  deleted or replaced waiting proposal or wait, a cancelled one brought back. The CLI's `app:changes:announce` refuses
  a platform proposal (only the admin Worker announces those); `AdminRpc.expediteChange` refuses every non-member
  proposal. **Residual:** the 2-minute and 5-minute clock tolerances (negligible against 24 h); the admin Worker's
  announcement email still states the env's own delay for these (the wait line is P10's, with the Confirm link), so
  until P10 an email on a dev env says "in a minute" while the change waits a day: the platform switch stays off until
  P10 (the spec's gates).
- **Suspension (L4).** `apps.partner_bit_by` says who holds the partner bit: the platform's suspend holds it only
  when it was clear; a member's suspend always leaves it a member's (taking the platform's over, with a ledger row);
  the platform resumes only its own, and a take-over landing between its read and its batch makes its resume write
  nothing. NULL with the bit set (every suspension before 0033) reads as a member's (fail closed). Journear's bits are
  never the platform's.
- **Idempotency (L3).** A write's ledger request id comes from the org and the Idempotency-Key (unique for the
  ledger's 60 months); `platform_requests` (its insert wants a ledger row of that key with that id; never updated,
  replaced or deleted within 7 days) tells a retry (the first result again) from another call (`idempotency_conflict`)
  and another key (`conflict`) for 7 days.
- **Look-alike names (L15)** on the same scope only (any creator: the network's own site's name too); the refusal
  never names the other app, and no answer gives the ledger's sequence.
- **Quotas** (A5) per org, kept low: 2 creations an hour and 5 a UTC day; 20 web addresses an hour and 30 a day; 20
  publishable keys an hour and 50 a day (revoked keys are kept: churn is bounded, and with two `app_keys` indexes no
  platform read and no key write grows with an app's revoked history, after PR 157's review, M1; the console's and
  staff's own app read, `getApp`, still lists every key, open in D929); 30 waiting (checked in a create's and a
  proposal's plan read, `429 platform:waiting_origins` before any quota unit, and in the batch: PR 160's review, M1); 10 apps (staff raise
  `platform_orgs`); 60 suspensions and 20 publishable key revocations that change something a clock hour (D935). A quota is taken after the write's checks and given back only when nothing committed. The kill switches (remove, cancel, suspend, key revoke) work while
  frozen and spend only their org's kill bucket (and, past a key's windows, its kill-switch reserve); only the remove
  is counted by the platform's breaker (10 an org, 30 across orgs a rolling hour, each org's first 5 past the global
  count), its slot given back once when it changed nothing (D935).
- **Revocation, the switch-off and a freeze** cancel every web address the key (or the org's keys) proposed that
  still waits, in their own batch (D918's `cancelPlatformProposals`), tested against what these operations write.
- **What it can't reach** (tests: the import allowlists of `routes.ts` and `ops.ts`; the route walk): registering,
  accepting or confirming a key; confirming, expediting or waiving a web address; policies, raw signing, settings,
  labels, the mainnet demo; staff or member functions; ConsoleRpc or AdminRpc.

### Platform screens (D930; `apps/api/src/platform/activity.ts`, the console's `activityRoute`, the admin's platform queue; tests `apps/api/test/platform-screens.test.ts`, `apps/console/test/platform-screens.test.ts`, `apps/admin/test/platform-notices.test.ts`, `apps/admin/test-spa/platform-screens.test.ts`, `apps/e2e/tests/platform-screens.spec.ts`; deployed on sandbox-dev since 2026-12-01, the platform switched off for every organisation)

Piece P5 of `docs/partner-platform-spec.md` (A11; findings L7, L14, H3's warning). **Reads only, no new reach.**
`ConsoleRpc.platformCalls` answers a member the calls of the org named by the console's own membership check (the
route matrix lets any member read, as the Audit; a member already sees every app of the org); it never carries the
caller's network (`ipPrefix` is staff's). `AdminRpc.platformCalls` and `platformQueue` take staff only (a member or
the system actor is refused). The console's `keyLabels` come from `listPlatformKeys` of the caller's own org; another
org's key never gets a label. Every app name, label and web address on these screens is rendered as text (React's
escaping in the console, `h()` text nodes in the admin), an internationalised web address with its plain form beside it
and a flag. A page of activity reads at most 1 000 rows (a bounded window, not an index on the app). What fails before
the signature verifies is still only counted, never shown (L7). The one email per platform request keeps one cancel link
per web address (each its own HMAC token, each change acked with its own hash), and is acked only after every send was
accepted, as every notice. Its date is a **lower bound** ("no sooner than"): the wait starts at the ack, after the sends,
so no copy (one from an earlier, failed attempt included) states a time later than the real one, and none claims an exact
time. A notice that keeps failing ahead of a request can't hold that request back: a request cut by a full page is read
again whole (a wider page), and only one still cut waits, logged `request_cut`. **What P5 doesn't do** (P10's): owners as recipients of a platform proposal's email, its
Confirm link and the owner's confirmation; until then nothing brings a platform web address into force sooner, and
the screens say it waits 24 hours.

### Owner confirmations and four eyes on shared wallets (D931; `apps/api/src/changes/confirm.ts`, migration 0034, console migration 0007, `apps/console/src/confirmations.ts`; tests `apps/api/test/origin-confirm.test.ts`, `migration-0034.test.ts`, `apps/console/test/confirmations.test.ts`, `migration-0007.test.ts`, `scripts/test/ledger-check.test.ts`, `admin-apps.test.ts`; deployed on sandbox-dev since 2026-12-01)

Piece P10 of `docs/partner-platform-spec.md` (A15, A7, A11; D914, D917). A web address the platform proposed, or one
Journear staff add to a platform-created app or to any app of a scope marked as shared (**four eyes**), waits at least
24 hours after its email (every env but a `local*` test env), unless a second person confirms it; then it is in force at
once. **Nothing a platform key sends confirms anything** (no platform route; `ConsoleRpc.confirmOrigins` takes a member
actor only, its input can't even name a platform actor), and staff never confirm a platform proposal.

- **Who.** A console `owner` of an active org (the console checks the role, read fresh, when the action is built and
  again in the step-up's callback) who is an **on-chain owner of the app's scope**, checked by the API itself just before
  the batch (`confirmStepUp`: an uncached `get_scope`; `not_owner` otherwise), with a **fresh Google sign-in** verified by
  the API (signature, a console audience in force, `iat` at most 300 s old, the session's own `sub`, no claim outside the
  allow-list). For a staff proposal under four eyes, also a **second staff member**: another Access subject **and**
  another email (dots and `+tags` aside) than the proposer's, with a reason of at least 20 characters
  (`AdminRpc.confirmStaffOrigins`), held in code, in the commit predicate and by the database. The proposer is never
  the confirmer, and an owner signed in with the proposing staff member's email is the same person (refused too).
- **The token is bound** to exactly the set: the step-up's nonce is the `origin.confirm` layout
  (`hana-id/console-origin-confirm/v1`, its own domain: no origin-add, settings, label, key or owner-action token stands
  in for it) over the signer, the env, the org, the app, the scope and the sorted change ids with their web addresses
  (independent vectors). It is single use (reserved in `owner-actions:tokens`, after every other check, so a refusal never
  uses it up) and the database holds it too: `origin_confirmations.token_sha256` is the token's sha256 (the reservation
  key, never the token), and one token confirms one set (a second request with it is refused by trigger).
- **One set, all or nothing, no time-of-check gap.** 1 to 20 web addresses of one app and one proposing request; each
  an announced, waiting, unconfirmed `origin_add` with no waiver; for a platform proposal the key in force with the app
  still in its reach (its org, a scope the key names, a test scope, platform-created) and the org's switch on; the org
  not frozen; the app not deleted nor suspended by Journear (bits 1, 2). All of it is in the plan read **and** in the
  commit predicate (the count of qualifying changes must equal the list's length), so a cancel, a key revocation, a
  switch-off, a freeze, a staff suspension or a deletion landing between the read and the batch makes the confirmation
  write nothing (`version_conflict`); whichever lands first wins. A change of another org or another app answers one
  identical `not_found`, word for word as one that doesn't exist.
- **In the database too** (migration 0034; `ledger-check` holds the ledger tables' shape, so no column of
  `guarded_changes`): `origin_confirmations` is the only record that lets `active_from` move earlier than a recorded
  earliest time, and only to the confirmation's own time. Its insert trigger wants the confirmer's own ledger row
  (`origin.confirmed`, same actor and `sub`), a confirmation never back-dated by the database's clock, no notice yet,
  and a change that may be confirmed now by that person (the rules above that the database can see, the key by its
  revocation and expiry); one row per change, never replaced, fixed but for its notice (written once, with the removal
  link's hash and exactly 7 days), never deleted while its change exists. 0033's three earliest-time triggers are
  replaced by versions that allow exactly that one earlier time. `staff_origin_waits` holds a four-eyes staff
  proposal's wait like 0033's platform waits (written by the proposal's `INSERT … SELECT`, so a scope marked between the
  read and the batch is not missed: a staff `origin_add` on such an app without its wait is refused by trigger); no
  waiver, no expedite, announced once with its earliest time, never early, never back, never deleted while waiting.
  Every rule is tested against bare D1 writes. What it can't stop: a writer with full D1 write access can insert a
  ledger row and a confirmation row together (the database holds the shape of a confirmation, not who wrote it).
- **Requests.** A GET never confirms: the email's Confirm link opens a console page behind the sign-in; the confirm is
  a console `POST` step-up under the console's CSRF rules. The cancel link stays one click. Limits: 20 confirmations a
  clock hour per member and 40 per org; staff in buckets of their own (20 per staffer, 100 across staff), never an
  org's (after PR 159's review: a staffer naming an org can't lock its owners out); each attempt counted before anything
  is read, failing closed. A scope is marked as shared only once no staff web address of its apps is still waiting
  (code, commit predicate and trigger), so none stays on the plain path.
- **Records.** One `origin.confirmed` ledger row per confirmation (the member and the step-up's `sub`, or the staffer),
  listing every change; the console's `audit_log` row with the step-up's id; the confirmation rows. The platform's view
  shows `confirmedAt`, never who. The staff queue lists every confirmed web address for 7 days.
- **The confirmation's notice** goes to the security alias, every security contact and every owner, naming who
  confirmed (and, for a staff proposal, both people), with a one-click removal link per web address (`originRemove`, an
  HMAC of the change id under `CANCEL_LINK_KEY`; only its sha256 stored, armed before the first send so a delivered link
  works even while another recipient refuses, the notice acked after every send and retried, at most an hour apart, until 7 days after the confirmation):
  its page's preview
  and its `POST` take the token in the body (never a URL), a GET removes nothing, it works 7 days, once, and the token is
  held in the removal's commit predicate.
  **Clocks** (after PR 159's second review): the link's start and end (`links_at`, `removal_until`) are written from
  the API Worker's clock, the clock its expiry is compared on, so one link is never judged on two clocks (an e2e lane
  runs its API clock ahead of SQLite's), and a skew between the Worker's and D1's clocks neither shortens nor lengthens a
  link. The database bounds the start against its own clock only from below (no more than 5 minutes back): this
  assumes a Worker's clock is not more than 5 minutes behind D1's, as Cloudflare's are not; one that is fails closed
  (the arming is refused, noted as a failure and retried). `notice_at` (when everyone was told) is the database's own
  time, written inside its statement.
- **The `local*` guard.** The 24 h minimum's exception holds only for an env whose name is `local…`, whose network is
  `testnet` **and** whose API URL is a loopback http URL (`isLocalTestEnv`, failing closed: anything else, a missing
  value included, waits the 24 h); the manifest schema requires a `local*` env to have exactly those, so a deployed host
  is never `local*`; and the stamped deploy wrapper (after PR 159's second review) resolves **one** config (the `-c`
  file, else the first of `wrangler.json`, `wrangler.jsonc`, `wrangler.toml` in the current directory, wrangler's own
  order), refuses it if it is for a `local*` env or can't be read as JSON (TOML and missing refused), and passes exactly
  that file to wrangler as `-c <absolute path>`, so wrangler neither walks up to a parent directory's config nor
  follows a `.wrangler/deploy/config.json` redirect. Its arguments are an allowlist: one `-c`/`--config`, `--dry-run`
  and the deploy script's `--require-migrations`; anything else is refused (`--var`, `--define`, `--env`, `--cwd`,
  `--secrets-file`, `--script`, a positional entry, a second `-c`), and the migration check runs on that same config,
  so `pnpm run deploy -c other.jsonc` checks and deploys `other.jsonc`. After PR 159's third review it also reads the
  config as wrangler would: it refuses an `env` section (wrangler deploys a section's vars when `CLOUDFLARE_ENV` or
  `--env` names it, and with no such section it warns and deploys under that env name) and a `__proto__`,
  `constructor` or `prototype` key at any depth (`JSON.parse` keeps `"__proto__"` as a plain key, wrangler's parser
  makes it the prototype); it refuses `CLOUDFLARE_ENV` (which picks the config's env section, not just the account)
  and `WRANGLER_CI_OVERRIDE_NAME` (the Worker's name) when set in its environment or in a `.env`/`.env.*` file in the
  app's or the config's directory (wrangler loads `.env` and `.env.local` from the directory it runs in), and runs
  wrangler with both removed from its environment. **What it is**: a guard against an operator's accident (a stale
  config, a leftover variable, a mistyped argument), not a defence against someone who can edit the deploy machine,
  its files or its environment, who can run wrangler directly. **Not covered**: a `wrangler deploy` run directly,
  outside the wrapper (it skips the guard and the migration check), and wrangler's other environment variables (the
  account, the API base URL, logging); the deploy runbook uses only the apps' `deploy` scripts.
- **Migrations before code** (after PR 159's reviews, L2): the API's and the console's `deploy` scripts pass
  `--require-migrations <binding>:<file>` to the deploy wrapper, which (`packages/env/src/require-migrations.ts`, on
  the config it then deploys) refuses the deploy unless the remote D1's recorded migrations include the latest one the
  code reads (the API's 0034, the console's 0007; a test holds each to its folder's latest; the file must be in the
  config's `migrations_dir`, since wrangler answers "No migrations to apply" for one it doesn't know), failing
  closed when the config, the binding or wrangler's answer can't be read. An API before 0034 would otherwise break every
  cancel while announced web addresses still came into force.
- **The CLI** adds no staff web address on a platform-created app or a shared wallet and never announces a four-eyes
  staff proposal (the admin portal and its Worker do, with the wait and the Confirm link); it creates an app on a
  shared wallet with no web address.
- **Four eyes' "a different person"** compares console users, Google `sub`s, Access subjects and emails through
  `personEmailKey` (lower case, dots and a `+tag` removed from the local part; no domain aliases, no Unicode folding),
  and relies on the Access policy listing distinct people (a to-confirm point of D931).
- **Residual risks.** The accepted risk of A15 (one owner's Google account taken over, with a stolen platform key, puts
  an attacker's web address in force at once; the notice, the removal link, the queue and the off switches bound it).
  The on-chain owner is read seconds before the batch, not inside it (as for every step-up write). The role is the
  console's check (the API doesn't hold roles): a compromised console server could skip it, not the on-chain owner or
  the token. An org's members can use up its 40 confirmations an hour (the web addresses still come in after their 24 h).
  On a production env a confirmation is faster than a member adding a web address by hand (the spec's open point).

### Console Worker (`apps/console`, batches C7 and C9; tests `apps/console/test/*.test.ts`, `web/test`)

- **Route** (C9, branch `feat/batch-c-9`): on its own `workers.dev` name in a dev env only, else a Custom Domain on
  `console.origin`; never preview URLs (config tests, D294). console-auth likewise on `console.authOrigin`.
- **Its own origin only**: any other host is 404. Every response, assets included (the Worker runs first), carries the
  spec's CSP (`default-src 'none'`, `script-src`/`style-src`/`connect-src`/`font-src 'self'`, `img-src 'self' data:
  <files.origin>`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`),
  `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `X-Content-Type-Options: nosniff` and HSTS
  (2 years, subdomains); `/api/*` also `Cache-Control: no-store`. Only `/api/*` sets cookies (an asset's `Set-Cookie`
  is stripped), and only the console's `__Host-` ones. The SPA build has no inline script or style, nothing external,
  and bundles no server code (a build test, D297). Its stylesheet carries exactly one `data:` URI, the brand's select
  chevron (an SVG image, within `img-src 'self' data:`; D765), and its only font files are the brand's Archivo and IBM
  Plex (Fontsource's Latin builds) under `/assets/`, never a `data:` font, with the three OFL licences beside them (a
  build test); the CSP didn't change. It keeps nothing in browser storage and injects no HTML (a source
  check); copy buttons write only public values (App ID, publishable keys, ids, snippets) to the clipboard. The local
  preview harness (`apps/console/preview`, D421) runs only in `vite serve` on 127.0.0.1, imitates none of the console's
  checks, and nothing of it is in the build (a build test).
- **A session that ends mid-task** (D424): `GET /api/me` answers the session's 12 h absolute end (`sessionExpiresAt`,
  a time the member's own session row holds; no cookie, hash or id). A request answered 401 after the page had a
  session waits in the tab's memory (never browser storage) until the member signs in again in another tab and
  presses Try again, which sends the same request with the new session's cookie and the same CSRF headers; a move to
  another page drops it. The SPA asks `/api/me` on its own only when the session has ended or its absolute end is
  near (at most 5 minutes), so it never stands in for activity against the 2 h idle limit.
- **CSRF on every non-GET request**, whatever the path: `Sec-Fetch-Site: same-origin`, `Origin` exactly
  `console.origin`, `x-hana-console: 1` and `content-type: application/json`, else `403 csrf`. The one exception is the
  logo upload's raw body, which must be exactly `application/octet-stream` on that path (D300): not a CORS-safelisted
  type either, so it still needs a preflight the console never answers. A GET never changes anything (the emailed
  links' pages only POST).
- **Ids in the SPA's addresses** (D952): React Router decodes a route param (`%2F` becomes `/`), so before D952 an
  address like `/orgs/org_a/apps/..%2F..%2Forg_b%2Fapps%2Fapp_2` put `../../org_b/apps/app_2` into an API path, which
  the browser resolved to another console endpoint, with the member's session. Assessed (D952): the server held
  throughout (every org route checks the member's role in the org its path names, and the API finds an app, change,
  key, scope or label only within that org, so a steered path is authorised exactly as that member for that resource);
  no POST could be steered (writes are sent only on a button press, to fixed suffixes with ids from the server's own
  answers, and a steered org prefix lands on the same org for the page's reads and its writes); and every GET is a read
  the member could open by typing its address. What remained was the page's labels: another organisation's app shown
  under this organisation's name and role (writes from it refused `not_found`), and, for a member of several
  organisations, the sidebar's organisation picker naming another organisation than the one the page reads and writes.
  Low. Now every param (`:org`, `:app`, `:changeId`, `:grantId`, `:keyId`, `:id`, `:scope`, `:month`, `:labelId`) is
  checked against the shape the server issues (console-core `id-patterns.ts`, which the server's own schemas are built
  from; the Worker's route regexes that still spell a shape out are held to it by `apps/console/test/id-patterns.test.ts`)
  in one layout route around every route (`CheckIds`, `apps/console/web/src/route-ids.tsx`); a malformed or encoded
  one shows "There's no page here" (on an emailed link's route: that page's own title and "This link is incomplete")
  and nothing is fetched, not even the session, and the address's fragment is dropped from the address bar and
  history at once, so an emailed link's `#t=` token is never kept whatever its id. Every API path with a value in it
  is built by `apiPath` (`web/src/api.ts`), which `encodeURIComponent`s each value into one segment and refuses an
  empty or dot one, and a query by `withQuery`; the request helpers (`getJson`, `postJson`, `postBytes`, `useApi`)
  take only the branded `ApiPath` they return, so a path built by hand doesn't compile. A source scan stays as a
  second line, and another fails on a route param without a shape (tests `apps/console/web/test/route-ids.test.tsx`).
  A page that throws while it draws shows one plain "Something went wrong" card (`web/src/boundary.tsx`), never the
  error's text.
- **Logo uploads** (C11; backend only, routed by C10 for owners): type by magic bytes (PNG, JPEG, WebP; never SVG),
  ≤ 512 KiB, one well-formed static image ending where its format says (polyglots, APNG and animated WebP refused,
  D302), the decoder's type and size held against the header, 128–2048 px, aspect ≤ 1.25; then re-encoded through the
  Images binding to a 256 × 256 PNG that the console itself checks, strips to its image chunks (no EXIF, text, ICC or
  time) and decodes again (D303). Stored content-addressed; the pointer through `ConsoleRpc.setLogo` (CAS,
  `app_changes`, feed); 10 uploads a minute per org. A compromised console can still write any PNG it likes to the
  bucket: the files Worker serves it sandboxed, and the feed shows the change.
- **Emailed-link confirms** (no session, `link` actor): the guarded-change cancel goes to `ConsoleRpc.cancelChangeByLink`
  (the API checks the token, D228, D229); the owner-grant cancel compares sha256(token) with the stored
  `cancel_token_hash` inside the write's guard: single use, refused once `owner_from` passed, a wrong token, an unknown
  or unannounced grant all `forbidden` alike. Both are limited per IP (10 a minute, IPv6 by /64) before the body is
  read, with bodies capped at 4 KiB (1 KiB when chunked), counted as a stream and cut off at the cap, never buffered whole.
- **Invites fail closed** (D240, D241): created with no token hash, so no link works until the admin Worker's ack
  (`system` actor only) after every notice send was accepted; an owner invite to an existing org also needs its
  grant's notice (with the cancel link) acked before acceptance. The console never holds `INVITE_LINK_KEY` or
  `CANCEL_LINK_KEY` and no answer carries a token or a token hash (source check and tests).
- **The passkey gate** (spec §Deferred, D242; testnet exception D698): a second partner org is refused
  (`passkeys_required`) while passkeys haven't shipped, counting open new-partner-org invites; checked inside the
  insert, so concurrent issues can't race past it. On testnet only (the console's `NETWORK`, from the manifest's
  `network`, exactly `testnet`; missing or anything else keeps the gate) it is lifted: partner console accounts there
  have Google sign-in as their only factor, and every wallet holds test funds only. Mainnet keeps it
  (`docs/mainnet-readiness.md` 7.8). Off testnet, acceptance checks it again in its own batch, so partner invites
  collected while a config said `testnet` add at most one partner org (`passkeys_required`, nothing written).
- **Every write is one D1 batch with its audit row first** (D243), inserted only while the write's guard holds, every
  other statement gated on it; a replayed request id fails on `audit_log (request_id, action)` UNIQUE and writes
  nothing. Acceptance is one batch the same way: two concurrent acceptances give one member, and a refused one writes
  no user, org, member or audit row.
- **Roles**: the last usable owner can't be removed or demoted; a pending owner (inside the grant's wait) is a viewer;
  a new owner of an org with an owner waits `ownerGrantDelayMs` (missing or out of range: grant writes refuse); removals,
  demotions, disables and freezes of a member's only active org revoke sessions at once. A freeze pauses pending
  memberships (D343): no grant matures or is recorded while the org is frozen (a waiting grant must be announced again
  and wait the full delay after the unfreeze), and no invite is announced, acked or accepted (an announced one must be
  announced again).
- **Sessions**: looked up by sha256 of a 32-byte cookie (`__Host-hana_cs`, `Secure; HttpOnly; SameSite=Strict;
  Path=/`), a doubled cookie name refused, 2 h idle and 12 h absolute, its user not disabled; a new id at every sign-in;
  the role and the membership (with the org's `required_hd` against the session's `hd`) read from `members` on every
  request; any org the member can't use is `404`, like an unknown one.
- **Sign-in** (C9, D290–D293): the Google code flow with PKCE S256 on a separate origin (`console.authOrigin`, served
  by console-auth, which serves no script, asset or page: CSP `default-src 'none'; frame-ancestors 'none';
  form-action 'none'; base-uri 'none'`, `no-store`), so an XSS on the console can't start an implicit flow for the
  redirect URI and read its fragment (the client has no JavaScript origin either). The implicit-flow guard: the
  callback redirects only for a valid `code` and `state` of a started flow bound to this browser's `__Host-hana_af`,
  and every success `Location` ends with `#`. Each step is single use and cookie-bound: the start handle (marked
  started), the state (the flow marked used in the lookup, with the auth-origin cookie), Google's code (exchanged once,
  with the client secret and the verifier), the handoff (60 s, with the console-origin `__Host-hana_pre`); a wrong or
  missing cookie consumes nothing, and a flow finished in another browser fails. The ID token comes only from the
  console's own exchange (fixed Google endpoints, never config) and is checked for signature, `iss`, `aud`/`azp` = the
  console client, the flow's nonce (its own domain, so an owner-action, step-up or origin-change token can't serve),
  `exp`, `iat` ≤ 120 s; it is never stored, logged or returned. The claim allow-list by scope (D290, D342): `openid` exactly
  the API's (which holds `at_hash`); sign-in's `openid email` adds only `email`, `email_verified`, `hd`, with a verified
  address required; in both an `at_hash` must equal the hash of the access token from the same exchange. The membership rules run at completion, after the pre-flow cookie; invite
  acceptance is one D1 batch. `/api/auth/*` and the auth origin are limited to 10 a minute per IP. The handoff row's
  identity and the flow's PKCE verifier are overwritten once used.
- **Fresh sign-in** (C10, D354): every write the spec marks "fresh sign-in" is a Google code flow (`scope=openid`, held
  to exactly the claim allow-list) whose nonce commits to one stored action: the origin-change or settings-change layout
  (the API recomputes it and verifies the token itself), the contract's owner-action layout at the scope's
  `action_nonce` (the API's precheck and the contract check it), or the generic step-up layout, which includes
  sha256 of the session cookie, so a token for one action, session or purpose serves no other (login nonces are random
  and server-held). The callback requires the token's `sub` to be the session user's, the action unused and unexpired
  (5 min), the session that created it live and the member still an owner of an active org; the action is consumed
  once whatever the outcome, and console-only kinds consume, change and audit in one guarded batch (a lost race writes
  nothing). The token is never stored, logged or returned. What a fresh sign-in proves is unchanged ("What a fresh
  sign-in doesn't cover", spec): a live Google session confirms in one click. The action page's way back (D711) is no
  open redirect: the request names only a page from the kind's allowlist (and an app the console checks is the
  action's own, or this org's on the action's scope); the console builds the path from ids and stores it with the
  action, and the SPA links it only when it is one of its own action pages (`/orgs/…/apps/…/<tab>`, `/orgs/…/scopes/…`,
  `/orgs/…/members`, ids of `[A-Za-z0-9_]` only), else the kind's default page. A URL, `//host`, `..` or an unknown
  page is refused by the console (`400`) and ignored by the SPA (tests with hostile values in both).
- **Partner write routes** (C10, D356): a viewer (a pending owner included) is `403` on every owner route; a frozen org
  keeps only cancels and kill switches; member changes by an owner reach existing members only (adding is by invite);
  `required_hd` can only be set to the acting owner's own Workspace domain (D355). Every write is the CSRF rules plus a
  `SameSite=Strict` session.
- **Client proofs pasted into the console** (D350, D351): checked before the owner signs anything (signature, `aud` =
  the client being added, the client-proof nonce at the scope's `action_nonce`, the claim allow-list), and accepted
  only after the warning that the proof becomes public on chain with the signing account's `sub` for that client. The
  helper is a download (`Content-Disposition: attachment`), never a page the console serves for display, and uses
  Google's implicit flow with `scope=openid` (GIS tokens always carry `email`).
- **What partners see of on-chain owners and end users** (D353, D357): on-chain owners as members (address) or "a Google
  account that isn't a member", never a `sub`; a SetOwners is built server-side from the org's owners, so no `sub` is
  ever sent to or typed in the SPA. The Users screen's answers are rebuilt field by field from an allowlist (User ID,
  Support ID, times, account kinds, wallet addresses, and the addresses the user shared with the org's apps, each with
  the app's id and name and when, D411), so no `sub`, identity key or other field can reach a partner even if the API
  sent one; an unshared address never reaches the console (the API selects only granted consents). The screen is on
  per env from the manifest's `console.usersScreen` (D702: sandbox-dev only; a mainnet env needs its own decision).
- **What it keeps about people**: members' and staff emails (display), Google subs (owner match), invitees' addresses
  on the invite row only (deleted 90 days after the invite ends; never in `audit_log`, whose details are allowlisted per
  action; a refused sign-in of someone with no account is audited by the sha256 of the address Google verified only),
  sessions' /24 or /48 network data (90 days). Logs carry ids and codes only (a refused token claim by its name). The
  partner views show no staff Access subject or address, no Google `sub` and no network prefix (D296; a statement's
  issuer is `hana`, D371); nothing in the
  console reads the email issuer or its user directory, so partners never see an end user's address (D269; a source
  check). `STATEMENTS` is read only by code (no `put`/`delete`, a source check).

### Admin Worker (`apps/admin`, batch C8, on sandbox-dev since M4; tests `apps/admin/test/*.test.ts`, `test-ops/`, `scripts/test/`)

- **Two checks on every `/api/*` request, failing closed** (D88, D278): Cloudflare Access at the edge, then the Worker
  itself verifies the Access JWT from the header only (signature against the team's certs, never stale; `kid`, `iss`,
  `aud`, `exp`/`nbf`, `type = 'app'`, a non-empty `sub`, so no service token) and requires its lowercased email on
  `admin.staffEmails`. 401 for any token problem, 403 `not_staff`, 503 while the AUD tag is `UNSET` or the certs are
  unreachable. A cookie or another header never counts. `GET /api/me` answers the verified token's `exp` (seconds,
  `accessExp`: when the sign-in ends, for the SPA's warning; D424), never the token or another claim beyond the
  email and `sub` it already answered.
- **An ended Access session is seen, not followed** (D424): the SPA sends every `/api/*` request with `redirect:
  'manual'` (one `fetch`, a source check), so Access's redirect to its login page is an `opaqueredirect` the page
  reports as an expired sign-in; the request waits in the tab's memory (nothing in browser storage) until Try again
  sends it again, unchanged, after the staff member signed in in another tab (the same `CF_Authorization` cookie).
  The Access flow, its session length and cookie settings are unchanged.
- **The Access application is made from the manifest** (`scripts/access-setup.ts`, D409; tests
  `scripts/test/access-setup.test.ts`): one self-hosted application on `admin.origin`'s host, session **1 h** on every
  env, production included (the manifest may set `admin.accessSessionDuration` up to `8h` only in a dev env, `local*`/
  `sandbox*`, on testnet: the schema and `access-setup` refuse it elsewhere, D437; sandbox-dev uses 8 h, so a stolen
  sandbox staff session lasts longer there; the Worker and the email issuer check the token's `exp`, with no age
  limit of their own), cookie HttpOnly + SameSite=Lax, Allow policies only, none with a service-token rule; `sandbox*`: exact `admin.staffEmails`
  addresses, Google required and the only IdP; other envs: the GitHub team `hana-admins` of `Hana-Technology` plus
  those addresses with Google (D88). `access-setup <env> --check` exits 1 on any difference (emails, session, IdPs,
  policies and their order, cookie settings, team domain, AUD). On `sandbox*` it keeps Zero Trust on the free tier
  (D408): at most 50 staff emails (a warning above 10), never an include but an exact email, Google the only IdP, a
  live breach of either reported as drift; no other Zero Trust feature is touched.
- **Its own origin only**, the console's CSP and headers on every response, no cookie set, `/api/*` `no-store`; CSRF on
  every non-GET (`Sec-Fetch-Site`, `Origin`, `x-hana-admin: 1`, JSON), since Access's cookie travels on a cross-site
  POST. `preview_urls: false`; `workers_dev` only for a dev env's workers.dev origin (a config test).
- **The staff actor travels into every write** (`{kind: 'hana', id: <Access sub>, email}` → `app_changes`,
  `audit_log`); a request body can't set it or the request id. The admin Worker holds no D1 binding (a source check):
  everything goes through `AdminRpc` and `StaffRpc`, and its only SQL is on Neon's `ops` schema as `usage_admin`.
- **Blocking notices ack only after every send was accepted** (D279): one message per recipient, a provider 2xx with
  a message id each; a failure, a skipped send, an unreadable contact list or a missing key leaves the change, invite
  or grant unannounced (so not in force, the link not working, the wait not started). Only this Worker's cron, as
  `system`, can ack (the API and the console refuse a `hana` actor). The link keys never leave this Worker; the
  databases keep sha256(T) only.
- **The feed and the watcher are independent of the console**: app changes and security events still go out with the
  console Worker down; the watcher reads the chain itself (`get_scope`, uncached), so a compromised console can't
  suppress an on-chain proposal's email. Cursors advance only after accepted sends (at least once, never a gap).
- **Monitoring latency per env (D872, amended after review)**: the blocking notices go out within about 5 minutes on
  every env (the 5-minute trigger, every run; they need no Neon). The security feed and the on-chain watcher run every
  5 minutes by default; with `admin.opsEveryMinutes` 15 (testnet only, with `usage.neonPlan`; the manifest refuses it
  on any other network, with no override) they run at `:00`, `:15`, `:30` and `:45`, and a quarter hour that didn't
  run or failed is caught up once by the next 5-minute run. The real bounds: a security event or app change is emailed
  within one interval plus the runs a backlog needs (each run's budget of 40 calls, the feed's pages); the watcher reads
  15 scopes a run (`WATCH_SCOPES_PER_RUN`), so a change on a scope is seen within ceil(scopes / 15) intervals: with 40
  scopes that is 3 runs, 15 minutes at 5 and 45 minutes at 15. A quarter-hour run that fails twice (its own and the
  catch-up) waits for the next quarter hour. sandbox-dev sets 15 (Neon's free plan). Until its next admin deploy,
  sandbox-dev's deployed admin Worker runs notices, feed and watcher every 30 minutes (its triggers changed by hand on
  2026-11-19, `docs/operations.md` "Neon compute on the free plan"), so there the bounds are 30 minutes and 3 × 30.
  **Whether a cancel is still possible after the email depends on the env's delays**: with production-length delays
  (`appChangeDelayMs` and `ownerGrantDelayMs` at least 24 h on mainnet, and the contract's change delay) the email
  comes long before the change takes effect. On sandbox-dev those delays are 60 seconds (`appChangeDelayMs`,
  `ownerGrantDelayMs`, the watcher's on-chain changes too), so the watcher's or the feed's email can arrive after the
  change has taken effect: this was already so at 5 minutes and is longer at 15 or 30. (The blocking notices are not
  affected: a guarded change's clock starts at its notice's ack.) If Neon's free allowance runs out, the feed and the
  watcher stop until its next period (the notices don't): the System status tile and `neon_compute_high` at 70% and 90%
  warn before (in the month counting began, only from what was counted); the watchdog's own alerts don't depend on
  Neon.
- **Emails**: plain text and HTML, links only to `console.origin`, never an approve link; partner text escaped and
  stripped of control characters, one-line subjects (no header injection). The partner invite (D672) and the security
  notices partners receive (D700: the pending change, the invite notice, the owner grant, the login-methods change, the
  on-chain proposal and change) use the shared designed layout (`@hana-id/brand/email`): a fixed heading and preview
  line (never an app's, organisation's or person's name), the one action a button (the cancel link or a console page)
  with the same URL as unlinked text, the inviter named by role only, no member id or staff address in the invite; every
  string escaped again in the layout, which also drops bidi and invisible characters and refuses a non-https button
  URL. **One remote image**: the Journear lockup on the env's files origin (D685, D765), the same URL for every mail, nothing per
  recipient. **No auto-linking in the HTML part**: every paragraph, table value, list item, warning and preformatted
  JSON is written with each `.`, `/`, `#`, `?` and `=` in its own element, so a client doesn't turn an origin, a name or
  a URL in a policy label into a link. Residual: the text part can't be styled, so a plain-text client may still link
  them (D687). A time that isn't a valid one makes the render throw, so that mail isn't sent and its notice stays
  unacked. The feed's three digests (app changes, console activity, security events; partners' security contacts
  receive them) use the same layout since D704: fixed headings, one entry per row in plain words with its code, every
  value unlinked (the title and code, ids, targets, the details in words, where a member-chosen string holding a
  separator is quoted so it can't pose as another field), no link at all; the text part keeps the
  codes, the exact ISO time and the JSON; a row whose time isn't valid is
  shown raw and flagged (logged at error level as a count) instead of throwing, so one bad row can't stop a source's
  cursor or the security events' marking for every org. **A digest says how many rows it holds** (the intro and "End
  of the N rows.") and its HTML part stays under 90 KB as rendered, below Gmail's 102 KB clip: rows that would pass it
  are left out of the HTML part only and counted there ("M more rows are not shown here: see the plain-text part …"),
  so padding (delimiter-heavy or quote-heavy details, long targets or ids, each costing far more in HTML than its
  length) can't push a row out of sight unannounced; the text part holds every row. Cuts never split a surrogate pair.
  The statement notice and the staff alerts keep the plain HTML (D674 as amended).
- **No NEAR key**, no Google client, no D1. **Logs** carry route patterns, ids, codes and counts only: never an email,
  a `sub`, a JWT, a link token or its hash (log allowlist; a source check and a log test).
- **The Users screen (C8b; D275 as confirmed 2026-11-05, D388–D392; tests `test/users.test.ts`, `scripts/test/
  gen-wrangler.test.ts`)**: the directory is reached only through `ISSUER` (the issuer's `DirectoryRpc`, no D1
  binding: a config test), and only by `users.ts` and the audit route (a source check: no cron, feed or notice reads
  it; it sends no email about it: the daily alert past 2 000 records is the issuer's own, D951). The routes are POST (no address, sub or code in a
  URL or log line). **Every read that names one person carries a support reference** (D410), refused before any call
  without one: opening a user; a search by `sub` or by a full address (checked here and again by the issuer, console-
  core `searchNamesIdentity`); and `POST /api/users/find` (a wallet, User ID, internal id or Support ID; a sub is
  refused there), which also writes the console's org-less `users.find` audit row first and reads nothing when it
  can't. Browsing (a part of an address, the account kind, an app, unverified claims) stays ticketless, bounded by the
  read limits (300 records, 30 look-ups and 5 broad searches in any 5 minutes, D951) and audited with the term's keyed hash: a long enough substring can still list one address (accepted,
  D410). The request's own Access JWT is forwarded for the issuer's check. The detail joins the wallet directory and
  the chain read live (a failed read is "chain unavailable", never a guessed path) inside one 40-call budget. The SPA
  keeps the search and an opened user in memory: the detail is the fixed path `/users/open`, the history entry holds
  only an opaque number, so no provider, sub or address reaches the URL, history, or the edge's and Access's request
  logs (a source test and DOM tests); it opens nothing on its own, shows Google's unverified claims with the CLI's
  warning, and has no export or select-all.
- **The System status page is read-only and holds nothing back** (D425; tests `test/status.test.ts`,
  `test-spa/status.test.ts`): `GET /api/status` behind the same two checks, GET only, `no-store`; it writes nothing,
  acts on nothing and alerts nobody. Its three health RPCs are authenticated as their entrypoints' other methods
  (`AdminRpc.systemStatus`, `StaffRpc.health`: `hana` actor only, a strict schema; `DirectoryRpc.health`: the staff
  request's Access JWT, verified by the issuer before anything is read, no directory row, no audit row, not counted)
  and answer build ids, timings, counts and timestamps only, never an email, sub or name. The answer carries no secret
  (a test greps for the watchdog token and the link and email keys): the admin's keys are named present or missing,
  the relayer pools' keys are public keys, the watchdog's bearer stays server-side. The NEAR relay tile's facts
  (D784–D786) are amounts, a UTC day, the manifest's public account name and public keys: the API derives the public
  keys from `NEAR_RELAY_KEYS` in `nearRelayKeys` and compares them with the account's full-access keys itself, so no
  secret leaves that function, none is logged, and the answer lists only the public keys missing on chain (a test greps
  the answer and every log line of the status build, on each path, for every relay secret and its prefix); the spend
  is a RateLimiter read with no write method behind it, under a 2.5 s deadline (a stalled object can't hold the
  status answer), and the admin shows the account, codes, day and keys only when well formed (text only in the SPA)
  while judging from the raw answer: a malformed missing key still counts, an unparsable balance is Unknown. Its outbound reads are the public
  build endpoints `deploy-check` reads and NEAR's `block` on every endpoint the API can use, shown by label only, never
  a URL (a provider's URL can carry an API key; D435's note), with a deadline, a read cap, no redirect followed and no
  credential; what they answer is reduced to a status, a time and a well-formed build id. The SPA writes it as text,
  and an issue's link becomes a link only when it is one of the console's own paths. The answer is shared between
  staff for 30 s (it holds nothing per person).
- **The feed's first run emails no history** (D344): a cursor with no row starts at the source's current position,
  silently; unnotified security events still go out.
- **Security & monitoring (C14; D330–D338)** is a view: it never alerts and never acts on chain. The watchdog is
  called server-side only with the bearer (above), its answers capped per route (1 MiB `/status`, 2 MiB `/alerts`,
  512 KiB `/actions`, 64 KiB an ack) under an 8 s deadline that covers the body, and reduced to bounded plain text
  (controls and bidi overrides replaced, lengths cut) before the SPA writes it as text. Its one write is the ack,
  forwarded with the Access identity as `by` (the body can't set it); an ack stops only an alert's re-sends. The
  governance part is the API's snapshot (`AdminRpc.governance`), not independent of Hana's main account; the watchdog
  beside it is the independent party. The pending-upgrades view (both consoles) is public chain data only.
- **Billing (C12; tests `apps/admin/test-ops/settlement.test.ts`, `statements.test.ts`, `apps/api/test-usage/reports.test.ts`)**:
  a relayed event is billed only when settled final for itself, its `near_tx` carried by no other relayed event, its
  `relayer_pk` one of the env's pool keys and of the pool its endpoint relays from (a Hana Home derive from the Home pool,
  every other event from the session or owner pool, D590) and the transaction at FINAL signed by `RELAYER_ACCOUNT` with
  that key at that nonce, to `SIGNER_ACCOUNT` (D321); one SQL rule (`usage.classified`) decides it for every report, ledger CSV and
  statement, so they agree for the same `as_of`. A statement is frozen: its files are written once under new keys
  (bucket lock), its row is insert-only for every role (trigger), its month's rates can't change, and every download
  (admin, console) re-hashes the file against Neon before serving it. A rate is replaced only through
  `usage.override_rate`, which writes an append-only audit row in the same transaction (the admin role has no direct
  `UPDATE`). The admin role still can't update or delete an event, a settlement or a statement.
- **Daily nonce cross-check** (D323; the session, owner and Home pools' keys, D591): each pool key's latest landed nonce must have a relayed ledger row, else
  `nonce_unexplained` to the security alias (a lost write, or a signer other than the API: a leaked relayer key). It
  proves the newest transaction of each key is in the ledger, not that none in the middle of a day is missing. A nonce
  on a whole multiple of 10^6 with no ledger row is taken as a key re-added on chain (NEAR starts a new key at
  `(height - 1) * 10^6`), a new baseline, explained and counted in the run's `rebaselined` (D456's note): a
  `deploy-contract` swap no longer raises the alert. A holder of a leaked key could aim one last transaction at such a
  nonce to pass this check; it would still have to spend the key's allowance, which the watchdog alerts on.
- **Retention (C13; D360–D369; tests `apps/api/test-usage/retention.test.ts`, `apps/admin/test-ops/retention.test.ts`,
  `apps/api/test/rpc-retention.test.ts`, `apps/console/test/retention.test.ts`, `scripts/test/uid-erase.test.ts`)**: the
  admin role changes the ledger only through the owner's retention functions (it still can't update an event or
  delete an `app_users` row, a settlement or a partition itself); each function computes its D90 cutoff from the
  database's clock. The retention RPCs take the cron's `system` actor only and clamp `before` to their period in SQL
  (60 months by the triggers' own clock; 24 months for `user_events`, D433, whose Home rows `uid-erase` also finds in a scope with no directory row, D543; 30 days after an app's deletion), so a
  caller can't purge a younger row. The audit purges keep what drift detection reads (D364). An erasure deletes the
  user's `user_events` (key exports, mainnet demo signatures) by internal id and by each wallet address of theirs,
  before their wallet rows, and re-counts them to zero (D433). The erasure record (`ops.erasures`) holds a ticket, an operator
  and counts, never a uid, a sub or an address, and is append-only for the owner too. An erasure reads the account
  from the chain (a failed read stops it) and never writes to the chain: wallets and paths are unchanged (D366).
- Residual: a compromised admin Worker can send anything to anyone through SendGrid, ack notices without sending them,
  ack every watchdog alert (silencing the re-sends, never the first page) and act as any staff member through the RPCs
  (trust boundary 3 in the spec's model); with the admin role it can also insert settlements (bill a real event's
  gas for a made-up amount before settlement does), issue a statement or override a rate, all of which leave their
  rows and audit trail; it can run the retention purges early (never past D90's cutoffs) or stop them (the screen and
  the overdue email show a month without a complete run); the feed's and the notices' at-least-once delivery can
  repeat a message: SendGrid has no idempotency key, and the Worker's memo of accepted messages lives in one isolate
  (D401). A repeat, never a notice acked unsent: a send counts only on SendGrid's `202`.

### Email login console views (build plan batch 9, D444–D448)

- The issuer's counters and link counts are counts only, per app and day: no address, sub, identity key or token. `email_daily`'s
  refusal and alert counters stop at 1,000 per app, metric and day, so an attacker can't turn refused requests into unbounded D1 writes.
- The issuer's alert mails (D446 as amended 2026-11-09): at most one a UTC day per kind, code, app and subject, and at most 5 a day per
  kind. The subject is 12 characters of the mailbox's or domain's limiter key (an HMAC, never an address), used only in that once-a-day
  key: it reaches no mail, log line or metric name through this path, so tripping a limit on an attacker's own mailbox or domain no longer
  uses up the day's mail for a real target, and one kind can't starve another. Residual: within a kind, an attacker who trips five
  distinct mailboxes or domains just after 00:00 UTC still uses up that kind's mails for the day; the counters and error logs keep
  recording every occurrence.
- The SendGrid webhook is one D1 batch (one query of the free plan's 50 per invocation, however many events; D446 as amended): the
  suppressions, the counts per app and metric and the events' dedupe keys commit together or not at all, and the complaint-rate read is
  in the same batch. A redelivered or retried event finds its key (`email_webhook_events`: the SHA-256 of `sg_event_id`, or of the
  event's own fields if it has none; no address) and adds nothing. Residual: a batch's events are one per address, as before, and an
  event redelivered after its key was purged (7 days, against SendGrid's 24-hour retry window) would count again.
- Turning email login on or off is in force at once for a scope whose client already exists (D444, accepted). The out-of-band signal
  is a mail of its own (D444 as amended 2026-11-09) to the alias and the org's security contacts from the admin Worker's 5-minute feed:
  what changed, which app, and how to undo it (any owner, the app's Email login page, no fresh sign-in). It rides the feed's cursor, so
  it is at-least-once and within the run's call budget; it gives notice and adds no delay. It covers `settings.changed` rows with
  `loginMethods`, whoever wrote them (a console owner or Hana staff), since the row is written by the API.
- `ConsoleIssuerRpc` is bound only by the console Worker (a gen test checks every Worker's bindings) and has no route. Its
  `clientProof` keeps the staff route's checks and audits every mint (`email_admin_audit`, `partner-console`), 20 per scope a day;
  a proof binds one scope and action nonce, and only an on-chain owner's token can use it (the contract checks it). A
  compromised console Worker could mint such proofs and read any app's mail counts, nothing else of the issuer's.
- `deliverability` answers for one app id the console took only after `ConsoleRpc.getApp` confirmed it is the caller's org's.
- Email can be turned on only by a fresh sign-in, off at once by any owner of an active or frozen org; users can sign in with email
  only when the app's setting and the scope's on-chain client both exist.

### Email issuer (`apps/email-issuer`, on sandbox-dev since 2026-11-03)

| Invariant | Where |
|---|---|
| **The issuer binds no D1 of the API's** (D434, replacing D251's read-write `APP_DB`): it reads apps only through the API Worker's read-only `IssuerRpc` entrypoint (service binding `API`), whose three methods (`appByKey`, `appById`, `scopeHasEmailApp`) prepare SELECTs only and answer an app's issuer view only (id, name, scope, active, email on, plan limits, its Google web client, and whether a passkey sign-up's backup is on, from the `PASSKEYS` var, D1034; no key, origin, setting, session or user data; the entrypoint reads `this.env.DB` and the `PASSKEYS` var only, the switch from `src/passkey/switch.ts`, which imports no code). A compromised issuer Worker can't write the API's tables, and can read only those answers; it takes no clock from the issuer (a key's grace runs on the API's time). Only the issuer binds `IssuerRpc`; inputs are strict (`bad_request`); a failed or malformed answer fails the request closed (`503 api_unavailable`, nothing minted or sent) | `apps/email-issuer/scripts/gen-wrangler.ts`, `apps/api/src/rpc/issuer.ts`, `apps/api/src/issuer-apps.ts`; `apps/email-issuer/scripts/test/api-read-only.test.ts`, `apps/api/scripts/test/issuer-rpc-source.test.ts`, `apps/api/test/rpc-issuer.test.ts`, `apps/admin/scripts/test/gen-wrangler.test.ts` (only the issuer binds IssuerRpc; only the API binds its D1) |
| The app gate's lookups (IssuerRpc, run in the API) follow the API gate's model (D233): a key in `app_keys` not revoked or still in its grace, an undeleted app, active only with no suspension bit; the legacy `apps.publishable_key` is never read (source check `apps/api/scripts/test/hot-db-reads.test.ts`, no allowlist) | `apps/api/src/issuer-apps.ts`, `src/apps.ts` (the client); `apps/api/test/rpc-issuer.test.ts`, `test/codes.test.ts` |
| The app lookup is never cached: it decides every gate answer (unknown, revoked or deleted key; suspended app; email off). D983: google-match's gate may start the scope's `get_scope` beside it, only after the per-IP limit and the key's shape, and only for the scope id remembered from the last gate that passed for that key in this isolate (a key → scope id map, at most 1000 entries, forgotten on any refusal or failure); the early answer is used only when the lookup names that same scope id, an early read that had failed by the lookup's answer is read again (one failing later is the answer, so a failure is never slower than before), and a refused request answers at once, exactly as before (one dropped, read-only `get_scope` at most per key after its app changed). The not-yet-looked-up key chooses which remembered id is read: a stated amendment of D979's rule, acceptable because only ids that passed the gate earlier can be chosen | `src/handlers.ts` `emailApp`, `src/early-scope.ts`; `test/google-match.test.ts` ("D983") |
| Only the issuer computes `sub` (`@hana-id/email` `emailSub` over `normalizeEmail().email`, `+tag` kept, D159); mail goes to that normalized address, byte for byte | `src/handlers.ts` `handleStart`, `handleVerify`, `handleGoogleMatch` |
| Every token's nonce is computed by the issuer from the commitment with the pinned signer, so a token serves only its purpose (never a register proof or another app's client proof); the commitment's scope must be the app's | `src/commitment.ts`, `src/layouts.ts` (checked against `email_fixture.json`) |
| An `auto_link` token commits to the join read from the chain at minting (D133); it is minted only for Google-hosted case A with `link`, case B with a `linkTicket` bound to the same `sub` and this Google identity, or a case-A code challenge google-match prepared with Google's verified address (D195); never while `unrecorded_wallets` | `src/decide.ts` (the contract's `auto_link` rules), `handleGoogleMatch`, `handleVerify` |
| Never into an account whose root is a passkey (D1061, a rule the contract doesn't have): such a join is never linkable, so no silent token, no code challenge and no case-B ticket exist for it; the decision is still reported, and `verify`'s case-B answer says `root: 'passkey'`. A Google or email root's answers are unchanged, key for key. Every `get_identity` view the judgement reads must report the identity key the issuer computes for that provider and `sub` (else `502 near_unavailable`, nothing minted), so a lying RPC can't name a passkey root's key as a backup's own and steer the join; the views are read through one provider (failover only), as before. The contract still takes such a token (pinned by a contract test), so this issuer is the gate; the API's precheck and the vault refuse one too | `src/decide.ts` `judge`, `handleVerify`; `test/passkey-root.test.ts`; `apps/api/src/link-precheck.ts`; `contracts/hana-signer/src/tests/email/passkeys/auto_link.rs` |
| Every signature verifies against the published key before the token leaves; every token is an `email_issuance` row before it is signed | `src/jws.ts` `mintJws`, `handlers.ts` `mint` |
| Codes: 6 digits by rejection sampling; stored only as an HMAC; compared in constant time; 5 attempts and single use counted atomically in the challenge object; each check reserved in the mailbox limiter before the comparison (refused while locked, refunded on success), so parallel guesses can't outrun a lock (D198) | `src/keys.ts`, `src/challenge.ts`, `src/rate-limiter.ts` `reserveGuess` |
| Brute force is bounded per mailbox whatever the number of requesters: ≤ 25 failed checks per UTC day (18 open to anyone + an owner slot of 4 + a ticket slot of 3; ≈ 0.91% a year against a 6-digit code), ≤ 35 challenges a day; worst case W ≤ min(5·C, 25). Unlocks add at most 2 checks each (≤ 3 in 30 days): ≈ 9,199 a year, ≈ 9,273 in the worst case, ≈ 0.92%. A targeted owner without a device ticket is locked out at most until the UTC day ends (the accepted trade-off); one with a ticket keeps 3 codes a day and the ticket slot; the trip is logged, and staff can unlock (`admin/unlock`: ticket-referenced, audited first, 1 a day and 3 in 30 days per mailbox; mails a one-time grant to the address and clears nothing, so neither the asker nor an attacker gains anything) (D198) | `src/rate-limiter.ts` `reserveGuess`, `admit`, `trySend`, `issueGrant`; `test/limits.test.ts` (many requesters), `test/review.test.ts` (device tickets) |
| Mail volume: per mailbox (and per requester inside it), per recipient registrable domain (100 + 2 per distinct verified mailbox a day over 7 days, at most 2,000 a day, a verified challenge's places given back, at most 20% per requester prefix, listed consumer providers exempt, ticketed and unlock-grant starts not counted, so a few requesters can't lock a company's domain out), per app (plan `per_minute` and `per_day`), per IP and IP prefix (IPv4 /24, IPv6 /56 and /48: 200 starts a day each), and a global budget split into a staff pool (1%, ≥ 5) and a general pool, with an owner pool of 30% of the budget beside them (fresh tickets below its half and ≤ 20% of it per app; aged tickets and grants uncapped per app; refusals fall back to the app's general share), in which an app's share follows its plan (2% of `per_day`), with the last 20% only for apps under half their share; `dailySendBudget` required outside `local*`. Testnet only (D793): `emailIssuer.tighterLimits` lowers the per-IP `start` and `resend` windows, the per-mailbox-and-requester code windows and the per-prefix `start` day (it is applied as the lower of it and the env's own limit, so it can't loosen one, and needs no network gate); `emailIssuer.appShares` gives up to 8 named apps their own share in place of the plan's, capped at the general pool, the 20% reserve still applying, so it moves mail between apps but never raises the env's budget, and the Worker reads it only when `NEAR_NETWORK` is `testnet`. A malformed value (or the shares off testnet) is ignored with one `config_ignored` warning per isolate naming the var, never its value. The requester's limits are counted first, so refused mailboxes can't spend a partner's quota or the budget. **A valid device ticket or unlock grant never waits on the IP prefix limits, an app's quota, a recipient domain's cap or the general budget pool**; owner allowances are counted per address and per mailbox (3 / 9 mails, 10 / 30 challenges a day; the mailbox totals never block the untagged address or a grant); fresh tickets fill the owner pool only to half and 20% per app; a stock of 7-day-old sock-puppet tickets can still use it up for a day, at most 0.3 × the budget (the residuals, D198) | `handleStart`, `src/rate-limiter.ts` `reserveBudget`, `src/domain.ts`, `src/ip.ts` `ipAggregates`; `test/limits.test.ts`, `test/review.test.ts` |
| A request without a usable client address is refused (`400 missing_client_ip`, logged), never pooled into one bucket | `handlers.ts` `route`; `test/review.test.ts` |
| Enumeration: `start` answers the same 202 (or the same 429, always `retry-after: 900` for a mailbox-level refusal) for every valid address; a suppressed address takes the same limiter path, only the mail is skipped; an invalid device ticket is ignored | `handleStart`, `handleResend`, `tryLater`; `test/limits.test.ts` |
| No address, code, `sub`, token, device or link ticket, unlock or confirmation token, access token or key in any log line (typed fields only). The verified address is stored readably in one place, on purpose: the user directory (`user_emails`, D269), written after a successful `verify` and after google-match's and google-record's checks (best effort, never failing a login; its failure logs the app and scope only; a write that lands late never restores an older address, `email_verified`, `hosted` or scope: the newest `last_seen_ms` wins), read only by Hana staff through `admin user:list` / `user:find` and the admin console's Users screen through `DirectoryRpc` (below) (no route serves it; the CLI never puts the statement, which can hold the searched address, in a process argument: a 0600 file in `.secrets/tmp/` passed as `--file` for the local D1, D1's REST API with the operator's wrangler credentials for the remote one; wrangler's log file, metrics and error reports off; the rows go to the terminal only); partners never see it. A Google row with `email_verified = 0` is only that account's claim to the address (anyone can put any address on a Google account), so the CLI lists it apart under an UNVERIFIED warning, never as the owner. Accepted (D269): anyone can make google-record or google-match write rows for their own Google account and any active app, including apps it never logged in to (`Origin` is forgeable server to server); harmless to matching and linking, which read `email_hints` and never the directory, it affects only the accuracy of the staff view. No other table holds an address; a live challenge (≤ 10 min) holds it encrypted under the challengeId's secret half, which only the client holds (D197). SendGrid also keeps addresses (outside Hana's control): its activity feed for its retention period, and its suppression lists until an address is removed | `src/log.ts`, `src/directory.ts`, `src/challenge-id.ts`, `scripts/lib/d1.ts` `issuerD1Execute`, `PRIVATE_WRANGLER_ENV`, `scripts/lib/admin-users.ts`; `test/privacy.test.ts` greps every flow and checks the address is in `user_emails` and no other table; `test/directory-verify.test.ts`, `test/directory.test.ts` (both arrival orders); `scripts/test/d1-private.test.ts`, `scripts/test/admin-users.test.ts` |
| Suppressions per exact address (keyed by K_sup, from K_sub), limits per mailbox (address without `+tag`): a bounce on `victim+x@` never suppresses `victim@`. Only signed events of the issuer's own categories count; a bounce lapses after 30 days, a complaint stays until the address's holder confirms a staff `admin/unsuppress` from a mailed link by pressing its page's button (audited, capped, D866); more than 5 complaints in 24 h is logged (D199) | `src/keys.ts` `suppressionKey`, `mailboxKey`; `src/webhook.ts`; `handleUnsuppress` |
| Webhook: headers (timestamp ≤ 10 min, signature shape) checked before the body is read; ECDSA P-256 over timestamp ‖ body with a key imported once; 120 per 10 min per IP | `src/webhook.ts`, `handleWebhook` |
| The Google access token is checked (tokeninfo aud/azp and sub = the ID token's; another account's token is `google_account_mismatch`), used for userinfo, never stored, logged or revoked (D265: revocation would end the user's whole grant to the client, and on the shared client other apps' too; the token is email-scope only and expires within the hour); tokens never in a URL. google-match per IP: 120 per 10 min (D267); google-record runs the same checks (`checkGoogleSignIn`), 120 per 10 min in a window of its own, and answers no match data (D270) | `src/google.ts`, `handleGoogleMatch`, `handleGoogleRecord` |
| CORS: `start`/`resend`/`verify` only from `authOrigin`, `google-match` and `google-record` only from `vaultOrigin`, no credentials. Staff routes only behind Cloudflare Access plus the staff allowlist (D88), JSON only, any `Origin` refused (with the Access cookie SameSite=Strict, no cross-site request reaches them), a support `ticket` in every audit row, the row written before the action; certs failures negatively cached 30 s (D199) | `handlers.ts` `route`, `staffGate`, `src/access.ts`; `test/adapters.test.ts` |
| **`DirectoryRpc`** (C8b; D275, D388–D392): a named entrypoint with no route, bound only by the admin Worker (config tests: no other Worker binds the issuer or its D1). Every call verifies the staff request's Access JWT itself against the **admin** application (`ADMIN_ACCESS_*`, `@hana-id/oidc`: type `app`, `iss`, `aud`, expiry, a `sub`) and its email on `ADMIN_STAFF_EMAILS`, failing closed (`access_unavailable` without config or certs) and reading nothing before; that email is the audit's actor (the input has no actor field). The module only SELECTs `user_emails`, `user_email_apps` and `email_admin_audit` and INSERTs its audit rows, touches only `DB`, `RATE_LIMITER`, its vars and `EMAIL_RL_KEY`, and imports no signer, key, challenge or mail module (a source check over its import closure). Each `search` and `get` takes its rows from the staff member's read limits first (D951: at most 300 records and 30 calls in any 5 minutes, of which at most 5 broad searches (console-core `isWideDirectorySearch`: no index narrows them), one sliding window in the staff member's RateLimiter object, all checked in one synchronous call, refused past any with which one and when to try again, before any D1 query; only the rows returned stay counted, every call stays counted; the window runs on the object's own clock, never a time the caller sends) and writes its audit row in the same D1 batch as the read (a failed insert returns nothing); the ticket is required to open one identity and to search by `sub` or by a full address (D410: refused before the token, the limit or a row), optional to browse; a `get` is audited as `user_view` or, for the Support ID lookup's email join, `support_lookup` with the lookup's request id (`purpose`, D399), so the issuer's audit says why each address was read; `detail` holds the filters and the address term only as 12 characters of HMAC under K_rl, never the address. The UTC day's count never refuses (so the alert is the only signal of a slow bulk copy): when a settled read takes it past 2 000, the staff member's limiter object claims the day's alert in its own storage and sends it to `SECURITY_ALIAS` itself from its alarm (`src/directory-alert.ts`, `kind: 'alert'`, bypassing suppression lists), with no later read and no other Worker in the path; each try is recorded before it is made, so one try runs at a time (only one alarm runs at a time; what can overlap is a read arriving while the alarm waits for SendGrid, and it sees the recorded try): **not exactly once**, since a duplicate is possible if the object stops between SendGrid accepting the email and recording it; a failed try is made again after 1, 2, 4, 8, 16, 32 minutes then hourly, 30 tries (about a day), `directory_alert_stuck` (error) from the 6th failure (about 30 minutes) and at once for `misconfigured` (no alias or key, SendGrid 401 or 403), with the Email issuer page's `alert:directory_daily:retrying` ("NOT SENT YET, STILL TRYING") counted at that point and taken off when it is sent, and `directory_alert_not_sent` (error) plus `alert:directory_daily:not_sent` after the last; a take that passes 2 000 also has the alarm check the day a minute later, in case its settle never arrives. `readCount` answers the caller's own counts only (the staff identity is the JWT's; no parameter names anyone), counts nothing and writes no audit row. No partner-facing source names it or the directory's tables (a source check) | `src/directory-rpc.ts`, `src/rate-limiter.ts` `takeDirectoryRows`, `settleDirectoryRows`, `directoryAlerts`, `src/directory-alert.ts`; `test/directory-rpc.test.ts`, `scripts/test/directory-rpc-source.test.ts` |
| **The staff email in the limiter object** (D951, after PR 183's review): the staff member's `RateLimiter` object (`staff-dir:<sha256 of the email>`) holds their email **in plain text** in its own storage, as the audit does: `directory:who` (who the object counts for, so its alarm can claim the alert without a read) and each day's alert state `directory:alert@<day>` (the mail names the staff member). Nothing else in it is personal: the read state is times and counts. Retention: the alarm deletes the read state 2 days after its UTC day, the alert state 3 days after it, and `directory:who` with the last of them, so the object holds the email **at most 3 days after the staff member's last read**, then nothing. No route or command reads it; only the object's own code does | `src/rate-limiter.ts` `alarm`, `takeDirectoryRows`; `test/directory-rpc.test.ts` ("the staff address is kept only while the object needs it") |
| Client proofs only for a scope read from `get_scope` now, at its current `action_nonce`, with an active email app | `handleClientProof`; `test/adapters.test.ts` |
| Case B: `verify` returns no `idToken` when a hinted Google identity has the wallet (no second wallet even if the popup misbehaves); a non-Google-hosted hint counts only within 180 days of that Google identity's last login with the address (older ones pruned), and its case B joins only after 24 h, with link notices (D119; the stale-account residual risk and the alternative in D199); a `linkTicket` binds the app, the `sub` and the hinted Google identities (D199) | `handleVerify`, `handleGoogleMatch`; `test/google-match.test.ts` |
| Each purpose's mail says what the code does (sign in, add this email, allow another sign-in method, remove one, link Google), so a code phished for one action doesn't read as a sign-in (D199) | `src/mail.ts`; `test/review.test.ts` |
| User mail is `multipart/alternative`: the text part as before, and a designed HTML part (`@hana-id/brand/email`, D670) saying the same sentences: tables and inline styles only, no script, form or style sheet, and **one remote resource, the logo** (D685, below). **A code mail has no link and no button**: the auth host and the app's name are written with each dot in its own element, so clients don't link them, and the code is one selectable token; a notice, unlock or confirm mail has one button to its `authOrigin` URL and that URL again as text. The HTML part's heading, title and preview line are fixed words per purpose, never the app's name (D687). The code is never in the subject; it is kept out of the preview line on a best-effort basis (D671: a client that previews the text part or more than about 300 characters still shows it). Every string is escaped in the layout, which also drops what the display-safety rule refuses, by Unicode class (D688); app names pass `displayAppName` first, which also applies the app-name rule (D686 as extended by D765, `brandNameIn` in `packages/console-core/src/names.ts`: no name that looks like a web address or holds "Hana" (at a word's start), "Journear" (anywhere, inside a word too) or "Passport Home", in any case, accent, alphabet, look-alike letter, digit substitution or with its letters split; since D891 not "Passport" alone or in a form that reads as the wallet ("My NEAR Passport", "Passport Wallet", "Admin Passport", "Verified Passport", "Passport | Acme", `passportProblemIn`), no imitation letters (Lisu, Cherokee, Coptic, IPA, phonetic and small-capital blocks, a word mixing Latin with another alphabet: `lookalikeLettersIn`), no check mark, shield or lock (`APP_NAME_BADGES`), no listed claim word after sentence punctuation (`sentenceClaimIn`), no vouching word as the last word (`vouchingWordIn`); "{Brand} Passport" and "Passport" with the partner's own words ("Passport Travel") are allowed; such a stored name is shown as "an app"), and Hana Home's mails name no app (D620). SendGrid's click, open and subscription tracking stay off for every message (`@hana-id/sendgrid`), so no link is rewritten through a third party. On testnet the HTML part opens with the env banner (`ENV_LABEL`, D419); the text part and the subject are D419's | `src/mail.ts`, `packages/brand/src/email.ts`, `packages/console-core/src/names.ts`; `test/mail-html.test.ts` (each purpose's text and HTML snapshots, look-alike and address-like names, hostile names, no link, the logo the one image, the code's place, tracking off, size), `packages/brand/test/email.test.ts`, `packages/console-core/test/names.test.ts` |
| **The mail logo is not a tracker** (D685): the designed mails' one image is the Journear lockup PNG at `{files.origin}/brand/journear-mail-logo-<sha16>.png` (148 × 44 CSS px, drawn at 296 × 88; `Content-Disposition: inline; filename="journear-passport.png"`; on a light plate), the same URL for every recipient and mail (no query, no token; a query string is ignored), served by the files Worker from bytes built into it, with no cookie, a year's immutable caching and cross-origin CORP. The Worker writes no log line for it and its platform invocation logs are off, so Hana keeps no IP, user agent or URL of a fetch. What an open reveals: to Hana, nothing per recipient or message (Cloudflare's dashboard counts requests in aggregate); to a mail client's image proxy (Gmail, Apple Mail Privacy Protection, Outlook), that the mail was rendered, which it knows anyway; proxies and caches mean one fetch can serve many opens. With images blocked the mail shows its `alt`, "Journear Passport", as text, the same words | `apps/files/src/index.ts`, `rules.ts`, `scripts/gen-wrangler.ts`; `apps/files/test/files.test.ts` (headers, no cookie, no log, no bucket read, query ignored), `apps/files/scripts/test/files.test.ts` (invocation logs off) |
| **The support links (D866)**: an unlock or confirm token works only (a) as a POST from `authOrigin` (CORS, `Origin` required, JSON), after the page's one button: a GET, a link scanner or a mail preview changes nothing; (b) for its own action: its prefix, its record's name (`g:` / `u:` + sha256) and the record's `action` must agree, so an unlock token is refused by `/confirm` and the reverse (`link_invalid`); (c) within 24 h (`link_expired`), once (a confirm is used up atomically in its object; an unlock's grant by the one start it lets through: `link_used`); (d) for the exact address it was mailed to (the grant holds the address's K_sup key; a `+tag` of the same mailbox gets nothing); (e) within 10 presses per 10 min per IP and 10 an hour per token. A token is 32 random bytes, compared only through the hash that names its records (an unknown token finds no record; nothing is compared byte by byte). The unlock clears no lock and no counter: it lets that one start through as D198 designed (≤ 2 checks of its own past the ceiling); with a device ticket in the same start, the active grant decides, so the bound is the same. Every press writes its audit row before the grant changes, until one was written (no simultaneous first presses can skip it). A staff mail's place in the cap comes back only when the provider clearly refused it. Known limit: a mail scanner that runs scripts and presses buttons could press Confirm; accepted, since it only resumes mail to the address the link was mailed to (the suppression protects sending reputation, and that address's holder asked support for it). Each record holds the address only encrypted under a key derived from the token; the answer names that address, which only the token's holder can ask for. The press is audited (`staff` `email-link`, the staff row's ticket), never the token or the address | `src/handlers.ts` `handleUnlockLink`, `handleConfirm`, `linkPress`; `src/support-link.ts`; `src/challenge.ts`; `src/rate-limiter.ts` `activateGrant`; `test/support-links.test.ts` |
| The issuer's token layouts are checked in the real contract: tokens minted by the issuer's code (session, auto_link case A and B, link_account) pass `hana-signer`'s unit tests | `scripts/gen-contract-fixture.ts`, `contracts/hana-signer/src/tests/email/issuer_tokens.rs` |

### Per-app User IDs (D919; partner-platform spec piece P6; migration 0030; deployed on sandbox-dev since 2026-12-01)

What it gives: on a scope marked as shared, each app created after the mark (`apps.user_ids = 'app'`) gets a User ID
of its own for each person, so partners of one network no longer get a ready-made join key, and a partner whose
backend forgets to check `aud` can't take another partner's token as one of its users (finding L12). What it doesn't:
the wallet is the same on every app of the scope, and its addresses are in every token's `wallets`, so partners who
compare addresses still match users (D913 question 6). Where each property is held:

- **No new secret.** `appSub` is HMAC-SHA256 under `IDENTITY_SUB_KEY` (the existing Worker secret, `.secrets/<env>/
  identity-sub-key` for the CLI) with its own label `"hana-id/idt-app-sub/v1"`, over the scope, the app id and the
  scope-level sub's 16 bytes. Without that key nobody can compute an app's ID, turn one app's ID into another's, or
  tell that two apps' IDs are one person's; the scope-level sub (which a `'scope'` app on the same scope holds) is not
  enough. A leak of the key already mapped every sub; it now also links each person's per-app IDs (the key table).
  Nothing logs a sub, an app sub or the key (`identity_bad_user_ids` names the app only).
- **The mode is fixed and set from the mark.** Written once by the create's `INSERT … SELECT` of `scopes.app_user_ids`
  (`AdminRpc.createApp`, `admin app:create`); 0030's triggers refuse an insert whose mode isn't the mark's (the
  default on a marked scope, a missing scope row, a replacing insert or an upsert of an existing app), any later change,
  and a scope change for an app whose mode isn't `'scope'` (by an update, a replacing insert or an upsert); and, after
  PR 148's review, a hard delete of such an app or of any app on a marked scope, so a delete-then-insert can't move it
  or turn an app of before into an `'app'` app. `createApp` and `app:create` hold the mark they read in their write, and
  record the mode in the `app.created` ledger row. So no existing app's IDs can change by a write the API or the CLI
  makes, nor by a plain D1 statement short of dropping the triggers.
- **Fail closed.** A mode that is neither `'scope'` nor `'app'` (impossible past the CHECK) refuses the mint (`503
  config_unavailable`) and gives no Support ID and no `end_user_apps` row; the core function throws.
- **Address impact: none.** The derivation's inputs are the on-chain path (scope, provider, the login's own sub, key
  index) and the MPC: nothing of an app, its mode or any User ID is relayed or read there (`app-user-ids.test.ts`
  compares what `/v1/login` relays for one person on an app of before, before and after the mark, and on a new app;
  the e2e test pins the addresses this stack derived before the change).
- **`end_user_apps` is personal data** (which partner sites of a network one person uses): written only for an app of
  a marked scope (the statement reads the mark itself; a trigger refuses any other row), no Google sub, email or
  address in it, purged with the person and 30 days after the app's deletion, erased with the person by `uid-erase`
  (which also resolves a per-app User ID or Support ID to the person, in one scope, refusing an ambiguous Support ID).
  It is read for the network's owners and for staff only, as "Linking one person across a network's apps" below says.
  Each write rewrites both IDs from the env's key (as `end_users`), and its CHECK takes any `u<digit>_` prefix, so the
  documented `u2_` re-key after a key leak neither leaves stale IDs for people who sign in again nor fails the batch.
- **A join key Passport Home hands out, now labelled** (PR 148's review; D925): Home shows the person's scope-level
  Support ID, the code every `'scope'` app on the scope and the network hold; a person who reads it to an `'app'`
  partner gives that partner a 40-bit match against them. On a marked scope Home labels it "Journear Support ID": "Give
  this only to Journear support, not to an app’s support team. If an app’s support team asks for your Support ID, give
  them the one that app shows you." (confirmed by the Tech Lead, D928). By the user's own action, and the addresses already
  match. Removing the join key instead (Home showing each app's own Support ID) is a later improvement to confirm.

### Linking one person across a network's apps (D925; partner-platform spec piece P7, B6, L9; deployed on sandbox-dev since 2026-12-01)

The one place the mapping between a person's per-app IDs is revealed: to the owners of the org that owns a marked
scope (the partner console) and to Journear staff (the Support ID lookup). Owners only, never the network's backend
(D913 questions 4 and 5); the network may not give one partner another partner's ID (N7), which the console says
beside every list of the IDs. The rows below include PR 153's review.

| Invariant | Where |
|---|---|
| Owners only: the console's route matrix refuses a viewer (`403`) before anything is counted or read; the audit row that gates the answer is inserted only while the member is an owner now (`ownerNow`), not disabled, within the org's `required_hd` and the org not frozen, read in the insert itself, so a member demoted, disabled or moved out of the domain, or an org frozen, between the request and the answer gets no answer, and an unguarded row (no target, `forbidden` or `org_frozen`) says a look-up ran unanswered | `apps/console/src/writes.ts` (`users/link`, `owner`), `src/users.ts` `linkRoute`, `ownerGuard`; `apps/console/test/user-linking.test.ts` |
| A frozen org gets no look-ups: a freeze is staff's containment (the playbook's step), and a look-up removes pseudonymity; each refusal is recorded | `writes.ts` (`frozenOk: false`, `recordsFrozen`); `linkRoute` |
| The org, the mark and the app in the statement: one SELECT finds the person only among the org's own marked scopes (`scopes.org_id`, `app_user_ids = 1`), by an app's code only for a live app of that org on the person's scope, and lists only such apps; the API takes `member` actors only and is reachable through no route, publishable key, platform key or end-user session | `apps/api/src/directory/link.ts` `linkStatement`; `rpc/console.ts` `linkUser`; `apps/api/test/user-linking.test.ts` |
| No oracle: another org's person, an unmarked scope, a deleted app's code and a code nobody holds give the same `not_found` and words from the same statement (the same index probes, then the same audit write); whole values only (a User ID's exact text, a Support ID's 8 characters with Crockford's look-alikes), no prefix or LIKE | `parseLinkQuery` (console-core `linking.ts`), `linkStatement`; tests above |
| A Support ID (40 bits) two people of the org hold is refused (`ambiguous`), never resolved to one; only the org's own people count, so the refusal says nothing about other orgs. Guessing: the codes an org's people hold are its people × (1 + the apps each used), so at 1 000 look-ups a day a random code finds one of them with odds of about people × (1 + apps per person) × 1 000 / 2^40 a day (10 000 people on 10 apps: about 1 in 10 000 a day), and only the org's own people, whom its Users screen already lists | `consoleLinkUser`; tests above |
| The audit can't be made misleading: `purpose: 'panel'` only by the person's scope-level User ID (any other code is a search), refused and recorded otherwise | `consoleLinkUser`; tests above |
| Audited before it answers: `users.link_view` (target the person's audit reference `lr1_…`, a keyed hash of their scope-level User ID under `IDENTITY_SUB_KEY`, never the ID; the matched app, what opened it, the kind of code; a refusal with its code and no target); never the code typed; a row that can't be written means no answer (`500`). Staff find the owners' look-ups of a person by the reference a Support ID lookup shows (the audit's `target` filter takes references only, from a POST body, never a URL) | `linkRoute`; console `AUDIT_DETAIL_KEYS`; console-core `linkAuditRef` |
| Erasure doesn't touch the audit: `uid-erase` removes the person's directory rows; the audit's rows keep their reference, actor and time (to confirm, the Tech Lead), so the 60-month audit holds no end-user ID and an org's owner can't hide whom they looked up by asking for an erasure | `scripts/lib/uid-erase.ts` (unchanged); `docs/operations.md` "Retention" |
| Limited before the read: 10 a minute a member in the console (a flood limit; a run of refused look-ups writes one row a member an hour, console migration 0006's index), then 60 an hour and 300 a UTC day a member (`console-link:<member>`, across orgs), 1 000 a day an org (`console-link-org:<org>`); a look-up that finds nothing counts. Past 30 a member in an hour, 200 an org in a day or 500 an org in a week, one `link_lookup_volume` event per window (each look-up past it tries the write until one succeeds and marks it, so a failed write doesn't lose the alert) (a member's under no org, naming the org that crossed it; staff see every org it touched in the audit by actor), emailed to Journear security, with a playbook (`link-lookup-volume`) | `linkRoute`, `admitLinkLookup`, the RateLimiter's soft fixed windows; tests above |
| Bounded answer and cost: the person's scope-level IDs, which code matched, and per app (at most 100, cut in the SQL down migration 0031's index, so a person on 120 apps costs what one on 100 does) its id, name, User ID, Support ID and two times; never a sub, an email, an address, an internal id or an identity key; the console rebuilds it field by field and never shows the audit reference | `linkStatement`, `userLinkView` |
| Staff: the Support ID lookup and the Users search resolve an app's own codes too; every match is listed (staff tell collisions apart by scope and app), each saying whose code it is, with the person's per-app IDs and audit reference; audited before it reads, as every staff lookup (D396) | `apps/api/src/directory/support.ts`, `read.ts` `searchClause`; `apps/admin/src/support.ts` |
| The person is told: Passport Home's page of their wallet on a marked scope used by two or more apps says the company behind these apps can see which of them they use (D913 question 10); someone else's listing never says whether a scope is marked | `apps/api/src/home/apps.ts`, `packages/web/src/auth/home-page.ts` `HOME_TEXT.sharedSeen`; `apps/e2e/tests/home-shared-wallet.spec.ts` |

Residual: an owner sees every person of the org's marked scopes on every app of the org (per-app access for members
doesn't exist); the limits bound how fast, the audit and the alerts say who and when; harvesting below every alert
threshold (under 30 an hour per owner, 200 a day and 500 a week per org) stays possible and is in the audit. A scope
moved to another org gives that org's owners its whole history. The timing of a found-but-other-org code and a
missing one differs by the cost of a few index rows, inside D1's own network latency. The CLI's `support:lookup` and
`user:find` (the operator's path, no audit) still read the scope-level codes only; `uid-erase` resolves an app's own
(D919).

### Profile names (D714; migration 0021; live on sandbox-dev since 2026-11-12)

| Invariant | Where |
|---|---|
| A name reaches a partner (its identity tokens, its console) only for an app the user shared it with from Hana Home; nothing is shared by default | `apps/api/src/identity/name.ts` `mintName`, `directory/read.ts` `NAME_SHARED` |
| Every Home read and write of a name or a share is keyed by the verified Home identity, or by the User ID root.ts computes from it; a member's account is confirmed on chain before a write (D661) | `apps/api/src/home/profile.ts` |
| A linked login's share stops when it is unlinked and doesn't come back by itself after a new link (`LIVE_NAME_SHARE`); residual: an unlink whose directory sync failed (D661's case) counts until the account's next sync | `identity/name.ts` |
| A name is one display-safe line of at most 50 code points per part (no control, format, bidi, zero-width, private-use or variation character), checked on write, again when read, and before signing | `packages/core/src/identity.ts` `normalizeProfileName`, `buildIdentityClaims` |
| Names are shown as text only (Home, the partner console, the admin), and never logged by the API, the CLI or the admin | the three UIs; `uid-erase` prints counts only |
| The page's `getProfile()` is the token's unverified payload: a partner backend must verify the token before trusting it | `docs/integration.md` section 15 |
| Erasure: `uid-erase` deletes the account's shares of the scope's apps, and each identity's name with every share of it once the identity is seen in no other scope; the retention job deletes a deleted app's shares after 30 days | `scripts/lib/uid-erase.ts`, `apps/api/src/changes/retention.ts` |

### Email sharing (D411, D438–D443; live on sandbox-dev, migration 0014)

| Invariant | Where |
|---|---|
| A partner gets an address only after the user chose "Share email" for that app on Hana's sheet (the app's name and the exact address shown); "Not now" and a closed window never record a grant; `off` gives no email at all, whatever was granted | `apps/api/src/identity/email.ts` `mintEmail`, `handleEmailConsent`; `packages/web/src/auth/share-page.ts`; `apps/api/test/email-sharing.test.ts` |
| The address an app gets is one the issuer verified (Google's userinfo with `email_verified`, or a code at that address), sealed for that app, session key and session expiry; the API refuses another app's, session's, an expired or tampered blob | `packages/email/src/sealed.ts`, the issuer's `handlers.ts`; `packages/email/test/sealed.test.ts`, `apps/email-issuer/test/sealed-email.test.ts` |
| The vault frame and the partner page never see an address: the vault holds only the blob; the sheet reads the address from `/v1/identity/email-consent/preview`, which refuses any Origin but `AUTH_ORIGIN`, with a single-use `preview` proof; no window message carries an address | `apps/api/src/identity/email.ts` `authApp`; `packages/core/src/protocol.ts`; `packages/core/test/email-sharing-protocol.test.ts` |
| A decision binds to the account through the session (the identity token's proof over its own action payload, the share and the on-chain session as a mint checks them), never through a page's word; signed for one action, valid for no other | `emailConsentPayload`; `apps/api/test/email-sharing.test.ts` "the session proof" |
| "Share email" is guarded like Approve (D36); the sheet accepts requests only from the authenticated vault, the vault only the hello and answer of the window it expects (the login popup's own window, or one the partner page opened, on the auth origin) | `share-page.ts`, `vault/email-share.ts`; `packages/web/test/auth/share-page.test.ts`, `test/vault/email-sharing.test.ts` |
| A revoke works with the setting off and while paused, and removes the copy at once; no address is logged anywhere | `revokeAll`; log tests in `apps/api/test/email-sharing.test.ts`, `apps/email-issuer/test/sealed-email.test.ts` |
| A partner's email search matches a full address exactly, among addresses shared with that org's live apps only | `apps/api/src/directory/read.ts` `searchClause`; `apps/api/test/email-sharing.test.ts` |

Residual: an app on its own Google client can read the address from Google whatever the user chooses (D42; the sheet
says so); an app keeps what it already received (the sheet says so); identity tokens already issued keep the address
until they expire (≤ 1 h); another tab's cached token likewise.

### Hana Home identity (H1, D473, D474; `homeGate`, called by `GET /v1/home/apps`)

| Invariant | Where |
|---|---|
| A Home identity is a token whose nonce commits to a Home key only the page holds: `homeNonce`'s domain differs from the session nonce's, so a Home token can never open a session on chain and a public session token can never be a Home identity | `packages/core/src/home.ts`, vectors `packages/core/test/vectors/home-v1.json`; `apps/api/test/home-identity.test.ts` |
| Only a shared or exit Google client in force (retired and still-pending ones refused) or the email issuer's Home audience `hana-home` while `("email", "hana-home")` is in force on the exit list (D494; refused on an older contract, an empty list or a pending entry) makes a Home identity, never a scope client: a partner-held client can't mint one for its users. No scope can hold `("email", "hana-home")`: the contract's audience-shape rule (below). Shared, exit and scope clients are kept disjoint on chain | `homeAudienceRoute`; `registry.rs` `assert_client_available`, `assert_client_shape`; `lib.rs` `set_shared_clients`; `exit.rs` |
| Every request is bound to the Home key: each call is signed over its method, path, query and body with a counter marked single use until the identity ends, so a seen token is useless without `hk`'s signature and a fresh counter | `homeGate` steps 8 and 10; `apps/api/test/home-identity.test.ts` |
| `Origin === AUTH_ORIGIN` first; a refused origin gets no CORS headers | `homeGate`, `handleHomeConfig` |
| `x-hana-home`, tokens, `sub` and path hashes reach no log line and no error body: a refusal is a fixed `{error, code}`, the request log has only the typed fields, and `log()` drops those field names at runtime | `apps/api/src/log.ts`; "secrets" tests in `apps/api/test/home-identity.test.ts` |
| **A passkey (P5-c, D1032).** With `PASSKEYS` not exactly `on`, a passkey proof in `x-hana-home` is a malformed header and one in a derive's body is refused by the token check, exactly as before (byte for byte), and nothing is read from the chain. With it on, a Home identity may be the passkey's **ordinary** proof whose `aud` is exactly `hana-home`, whose nonce is the Home nonce, made on the request's own `Origin`, while `("passkey", "hana-home")` is on the exit list in force: an app's `passkey:<scope_id>` proof, a registering proof, a proof for another Home key and one made on another listed Journear address are never a Home identity. Form, `aud` and nonce are checked from the bytes before any chain read; the record is read (both providers) only after the Home key's signature | `homeGate` steps 4'–8' (`home/passkey.ts` `homeProofProblem`, `verifyHomePasskey`); `apps/api/test/home-passkey.test.ts` |
| A Home derive with a passkey opens only the same passkey's wallet (the Home sign-in's `sub`), only where it already has one (`opened` or an active member; an unread `opened` refused, as the contract's `Nothing to open here`), only through `("passkey", "hana-home")`, with the session key's signature over the passkey CKD payload (which covers the proof) and a session-nonce proof with the relay's margin; nothing is relayed otherwise. A passkey's Home sign-in gets no more than an app's window would: one wallet per derive, the exit session's limits (one use, 20 minutes), and no route that asks for a removal | `home/login.ts`; `home-passkey.test.ts` "POST /v1/home/login with a passkey" |
| Home's two relaying routes keep the passkey brakes: the address's block before a passkey identity is read from the chain (`passkeyBrake`), an open-relay slot for the address and one from the wallet's own pool (not an app's, so no other wallet fills it), a verifier mismatch keeping the address's slot for an hour and logged (`passkey_verifier_mismatch`; Home has no app to stop). A passkey derive always counts in the smaller daily share Home keeps for identities it doesn't know (D540's 20%), so passkey wallets, free to make, can't spend the day's derives other users' exports and rescues need. A passkey Home sign-in writes no directory row, gets no Support ID and keeps no name (`403 passkey_no_name`; the Tech Lead's decision, 2026-12-11; D972 choices 8 and 18). The wallet directory's rows for a passkey's wallet, with the passkey's `sub`, are the vault's wallet record's (D1047) | `homeGate`, `home/login.ts` `settledHomePasskeyRelay`, `countHomeDerive`, `home/profile.ts`; `home-passkey.test.ts` |
| **A removed passkey gets nothing of its former wallet from Home** (security review of PR 349). Its record stays and its own path is still the wallet's, so before any Home route acts on a scope for a passkey (the scope's devices list, the name state for an app, the three stops, the fingerprint withdrawal, the derive) the chain is asked, on the first two RPC providers, which must agree, uncached, whether its removal there is in force: `409 sign_in_removed` if so, `503 near_unavailable` (the derive `502`) if the chain can't say; the withdrawal does nothing behind its usual answer. A waiting removal changes nothing, as on chain; one due by the Worker's clock counts as in force. The list that needs no scope shows a passkey nothing (no directory row) | `home/root.ts` `assertSignInKept`, `scopeRoot`, `overlayRoots`; `home-passkey.test.ts` "a passkey whose removal is in force" |

Residual of the passkey route (P5-c, D1032): a passkey with a record and no wallet can sign in to Home (it then sees no
wallet: the design's "This passkey has no wallets yet"); a removed passkey still signs in to Home (a removal is per
scope, the gate has none) and is refused at each scope; the gate remembers a verified proof in its isolate for up to
60 s (`home/passkey.ts`, never a refused one, never past the proof's end), so an emergency removal of a passkey address
reaches a Home sign-in within about two minutes; and the removal of `("passkey", "hana-home")` from the exit list
lingers up to 60 s in the cached `get_config`, as for Google.

Residual: a retired shared or exit client's token, including the email Home audience after an emergency removal (D483, D494),
keeps passing for up to 60 s (the per-isolate `get_config` cache), and a retired client can never be claimed by a scope. Workers Logs' invocation records, which carry headers, stay off on the API Worker
(D100); keep it that way, since nothing should rely on the platform redacting `x-hana-home` by name. A limiter call's row
reads don't grow with the single-use markers its object holds (D475), so a stream of signed requests can't turn one
identity into a free-tier row-read burn. Expired markers are deleted by the object's alarm, and a call that writes a marker answers
only once that alarm is armed; if it can't be armed, the marker (that call's own, never one written since) is taken
back and the call fails, or for a platform key's once-an-hour `last_used_at` hint answers not marked (D956,
2026-12-07), so no marker is left with nothing to delete it. Passkey sign-in's IP block is then not set, logged.

**Conditions on later batches** (H1's independent security review, 2026-11-09; each is on its batch in
`docs/hana-home-build-plan.md`):

- The Google route is safe only while the shared client's sole redirect URI is `{authOrigin}/login/callback`: any other
  origin on that client could receive a user's token with a nonce for its own Home key. Nothing on chain or in the API can
  see a Google client's redirect URIs, so this is a manual check on the Home deploy checklist.
- `/login?mode=home`: only a same-origin opener at `/home` may supply the nonce. **Met by H7 (D552)**: see "Hana Home's page" below.
- Each sign-in makes a new `hk`. `homeMessage` doesn't carry `expiresAtMs`, so a message signed in one sign-in would verify
  in another under the same `hk` once its counter's marker has ended: a batch that reuses `hk` must add `expiresAtMs` to
  `homeMessage`.
- H10: if the email route signed a caller-supplied nonce, an owner could obtain a `hana-home` token carrying
  `client_proof_nonce` for their own mailbox. **The contract now refuses it (H6)**: the audience-shape rule
  (`registry.rs` `assert_client_shape`) makes `("email", "hana-home")` no scope's client at registration, propose or execute,
  even with a valid proof, and before the exit list is set. H10 still computes the nonce itself (a defence in depth).

### Hana Home's page (H7, D550–D556; `{authOrigin}/home`, `/login?mode=home`; live on sandbox-dev since 2026-11-10, linked from nowhere)

The page is Hana code on the auth origin, so it is inside the single trust root with the other auth pages. Partner-supplied
strings shown on that origin are its main new risk.

| Invariant | Enforced by |
|---|---|
| Only a same-origin opener at `/home` can supply a Home nonce: `home` mode takes `hana:home-params` only with `event.origin === authOrigin`, `event.source === window.opener` and `opener.location.pathname === '/home'`, and takes no `hana:auth-params`; the partner, vault and export modes take no `hana:home-params` | `packages/web/src/auth/login-page.ts` (`fromPreparer`, `onMessage`); `test/auth/login-page.test.ts` "/login?mode=home" |
| The child never sends Google a nonce it can't account for: it recomputes `homeNonce` from the message's key, end and salt for the pinned signer (a session nonce, another key or another end stops it), asks for `scope=openid` only, and stores only the relay key | `checkHome`; the same tests |
| The page takes messages only from its own sign-in child (its hello, answered once), drops `window.opener` at load, refuses to run framed, and acts only on trusted clicks | `home-page.ts` `onMessage`, `button`; `test/auth/home-page.test.ts` "start", "sign-in"; header `frame-ancestors 'none'` (`apps/api/test/pages-host.test.ts`) |
| The message to the child carries the Home public key and the relay key, never a token or the private key; the Home key is non-extractable | `core` `hana:home-params` (strict fields); `home-api.ts` `newHomeIdentity` |
| A partner's words can't pass for Hana's on the auth origin (D557): an app's name is shown only if it passes the display-safety rule (else "Unnamed app"), cut to 60 characters, never as a heading (each view's headings are fixed, Journear's own words: "Wallet details", "App details"; a row's button is named by its own text), and `/home?appId=` opens a wallet's page only when the app is the user's own; any other linked app sits below the user's own list under Hana's notice | `home-api.ts` `homeAppName`, `home-page.ts` `appPage`, `loadFirst`; `home-page.test.ts` "a name with …", "a long name", "an app’s name is never a heading", "a partner’s link …"; `home.spec.ts` |
| A page on another origin that opened `/home` keeps no handle on it: `/home` sends `Cross-Origin-Opener-Policy: same-origin-allow-popups` (D558); Home answers its child's hello only while the child reads as `/login?mode=home` on this origin | `host.ts` `AUTH_PAGE_HEADERS`, `home-page.ts` `childAtLogin`; `pages-host.test.ts`; `home.spec.ts` "keeps no handle"; `home-page.test.ts` "answers no hello from its child at any other address" |
| Partner-supplied strings (app names, origins, logo URLs, a search term echoed back) are text only: no markup is built from a string, no partner string becomes a link, an origin that isn't one is dropped, and a logo is shown only from the files origin this build pins | `home-page.ts` (the `dom.ts` helpers, `appLogo`), `home-api.ts` `parseHomeApps`; `home-page.test.ts` "partner strings are text only" |
| Per-user values are shown only on the user's own listings and only in their expected form (a Support ID of the Support ID's form, one address per chain of that chain's form); the outbound links are a fixed StellarExpert or NearBlocks URL with an address worked out on the page (D967, below) | `parseHomeApps`; the same tests |
| D967: on Passport Home (its rows, a wallet's header, search results and the Security tab's list of apps), an app's name shaped like a wallet address reads "Unnamed app", and a website whose host has a label of that shape is left out of Home's lists (a device's reads "Unnamed website"). Since the Tech Lead's decision of 2026-12-04, the same holds for the requesting app's own name in the sign-in window (Google and email, its follow-up screens and the callback's), the approval and consent window, the export window (and the "Confirm it's you" sign-in it opens) and the email-sharing window: it is never shown there: the header ("From …"), the "Signing in to … at {website}", "For your wallet in … at {website}" and consent "… at {website}" lines and the headings (the approval's headline, the email-sharing sheet's heading and so its document title) say "Unnamed app", and a sentence says "This app" or "this app" in plain words (D970, the Tech Lead 2026-12-07: "You can go back to this app", "This app usually signs these…", "These are this app's words, not Journear's.", "Sponsored by this app.", "Approvals made under these rules go to this app."; the same words the windows already used for an app with no name, once "the app"; `app-name.ts` `shownAppName`, `appTitle`, `appAtStart`, `appInLine`), beside the website (`originText`, which every one of these windows shows next to the name). Only what is shown changes: the request, its digest and the answer are the vault's as before, so such an app still signs in and asks for approvals. The partner is told when saving such a name: the app-name rule the API, the console's Branding page, the platform API and the operator CLI apply (`appNameProblem`) refuses it with "The name can't look like a wallet address. Add spaces or choose another name."; a name stored before it is never rewritten (it reads "Unnamed app"), and mails name such an app "an app" (`displayAppName`). The shape, once the text is NFKD-decomposed and every combining mark of any script taken out (so full-width forms count as the characters they stand for, an accented letter as its base letter, `é` as `e`, and marks put between an address's characters, such as a Thai vowel or tone mark or U+0301 after each, don't split it): 40 hex digits in a row once everything but Latin letters and the digits 0–9 is taken out (an EVM address with or without `0x`, so also a NEAR implicit account's 64, whole or in groups split by spaces, any punctuation or symbol (`,` `·` `|` `–` `+` `-` `.` `/` and the rest), emoji, or letters or digits of any other script, Greek and Cyrillic included: none of them can be an address's character); a Stellar account (`G` + 55 base-32), contract (`C` + 55) or muxed account (`M` + 68) written whole in either letter case, or in capitals once the same characters are taken out (in groups); and any run of 40 or more letters or digits in any script, once the letters (since 2026-12-04, not the digits) of the scripts written without spaces between words (Han, Hiragana, Katakana, Thai, Lao, Khmer, Myanmar, Tibetan, Hangul) count as spaces: so a Thai, Japanese, Chinese or Korean name of any length passes (Latin and digits inside it still count, and the grouped checks join Latin across it), while an address written whole with its letters swapped for lookalikes of any other script (Cyrillic `а`, Lisu `ꓮ`, Cherokee `Ꭺ`) or its zeros for those scripts' own zeros (Han `〇`, Thai `๐`, Myanmar `၀`) is refused, as is a 40-letter run of Armenian, Coptic or any other such script. The same rule also names the other apps that share a wallet in the sign-in and approval windows (`shared-wallet.ts`). The rule is one function, `hasAddressShape` in `@hana-id/console-core/address-shape` (a subpath with no imports), which the pages (`app-name.ts`) and the app-name rule (`names.ts`) both call. See the known limits below for what it doesn't cover. Since the security review of PR 232 (the Tech Lead's yes, 2026-12-08), a name holding the test-app badge's words ("Sandbox", "test app", "testnet", "test money", "test network") is refused and shown the same way (`test-app-words.ts` `testAppWordIn`; "The test-app badge" below) | console-core `address-shape.ts` `hasAddressShape`, `names.ts` `appNameProblem`; `app-name.ts` `homeSiteShown`, `homeAppName`, `shownAppName`, `windowAppName`; `render-approval.ts` `sponsorText`, `render-labels.ts` `labelBox`, `render-consent.ts`; `app-name.test.ts`; `home-api.ts` `parseHomeApp`; `home-devices.ts`; `login-page.ts`, `email-page.ts`, `callback-page.ts`, `approve-page.ts`, `export-page.ts`, `share-page.ts`; `home-page.test.ts` "a name with …", "names real apps use", "a host label holding an EVM address in groups", "the rule’s accepted false positives and known gaps", "an app name or website shaped like an address"; `other-apps.test.ts`; "D967 (2026-12-04)" in `login-page.test.ts`, `email-login.test.ts`, `callback-follow.test.ts`, `approve-page.test.ts`, `export-page.test.ts`, `share-page.test.ts`; console-core `address-shape.test.ts` (with "no rule is slow", moved there from `home-page.test.ts` 2026-12-07); email issuer `adapters.test.ts` |
| The identity (key, token, `sub`) is in memory only: nothing in storage, a URL, a cookie or a log; a reload signs out | `home-page.test.ts` "keeps the sign-in in memory only"; `apps/e2e/tests/home.spec.ts` |
| Back and Forward inside Home (D893) keep nothing: the page never changes its address (`pushState` with no URL); each entry it adds holds one opaque string, `home:{16 random characters made for this sign-in}:{step number}`, nothing of the person, a wallet or an app; which view a step is lives in memory only. Signed out (or after a reload) the page ignores every entry; a sign-out or another account gets a new tag and goes back to the first entry, so an earlier account's entries show nothing of it; Back and Forward send no request | `home-page.ts` (`addStep`, `onPopState`, `newSteps`); `home-page.test.ts` "Back and Forward inside Home (D893)"; `home.spec.ts` (three browsers) |
| Each sign-in makes a new key; an ended sign-in's key and token are dropped | `newHomeIdentity`, `endSession`; "signing in again … uses a new key" |
| The sign-in's end is told from `expiresAtMs` and from any 401; the screen stays; no request is ever sent again by the page itself, after an error or after a new sign-in; another account's sign-in (another method or another id, D559) clears the screen and an answer still on its way for the first account is thrown away; a request overtaken by a new sign-in shows nothing (D553, D559) | `checkSession`, `request`, `signedIn`; `home-page.test.ts` "the sign-in’s end" |
| A refusal is shown as a fixed sentence chosen by its code, never the API's own message; the code and request ID shown are restricted to their plain forms | `homeProblem`; `home-page.test.ts` "API refusals" |
| D967: nothing of an address the page has only from the API's list (the wallet directory) is in the page: no character of it in any text, attribute, accessible name, title or link. Until the wallet is opened on the page in this sign-in, each chain on record is named, "hidden until you open your wallet", under a line saying why, with "Show my addresses"; where the page can't open the wallet (no way in, a partner's link, coverage not read yet) the line says what to do instead and there is no button. Once open, the wallet's three addresses, worked out in the browser from its own key, are shown in full with Copy and the link, whatever the record holds (a chain missing from the record included); never the record's. Where the record differs and the page goes on (the identity's own path and the API's own answer), the page says so and tells the person to use the addresses shown or contact the app's support team with the Support ID, or, on a wallet several partners' apps share (D925), Journear support with the Journear Support ID, as that wallet's Support ID box says (D970, the Tech Lead 2026-12-07; the stopped message says the same) (partners are asked to forward such a report to Journear at once: `integration.md` section 4, "Support ID"); where the difference stops the opening (a root's path, or an answer the page looked up on NEAR), nothing is shown. The worked-out addresses are public values, kept in the page's memory for the sign-in and cleared with the screen (sign-out, another account) | `home-page.ts` `appPage`, `showAddresses`; `home-export.ts` `sameAddress`, `offFor`; `home-page.test.ts` "D967"; `home-export.test.ts` "D967"; e2e `home-addresses.spec.ts` (three browsers: no run of 4 characters of an address on record in the markup or the accessible names) |
| D967: "Show my addresses" opens the wallet for its addresses alone, with every check of the move on the way in (a real click, the fresh sign-in in a child window, the same account, never from a link, the coverage read on NEAR, the path, the pairing check, the refused differences) and nothing after it: the PRK is zeroed as soon as the three addresses are worked out, before anything is drawn; it is never stored, no 5-minute timer starts, no key screen, key button or key word is drawn, and the typed `EXPORT` step isn't part of it. Any key afterwards ("Move wallet", Back, Forward) takes a new sign-in and derive. Leaving the tab the flow is drawn in (either tab) stops it in any state; the page going away (`pagehide`) puts the Addresses tab's line and button back and the move section, collapsed, back on "Move wallet". Each "Show my addresses" is one Home derive (`POST /v1/home/login`, one MPC request relayed by the Home pool), under the move's own limits: 3 an hour per wallet, 10 an hour and 20 a day per person, 10 an hour per IP, and the env's daily ceiling (`HOME_DERIVES_PER_DAY`, 500 by default) | `home-export.ts` `open` (`forAddresses`), `renderAddresses`, the `pagehide` listener; `home-page.ts` `showView`, `flowTab`; `apps/api/src/home/login.ts` (the limits); `home-export.test.ts` "the addresses-only path", "afterwards any key takes a fresh sign-in", "the page hidden (pagehide) during …", "a flow in any state stops when the tab it is drawn in is left" | `home-export.ts` `open` (`forAddresses`), `renderAddresses`; `home-export.test.ts` "the addresses-only path", "afterwards any key takes a fresh sign-in" |
| D967: a difference between the record and the wallet's own address, on either path, is reported to Journear's staff once (`POST /v1/home/address-mismatch`: the wallet, which chains differ, whether the page went on or stopped, the path and whose answer; never an address or anything of a key). The page neither waits for the report nor changes with its answer | `home-export.ts` `open`; `home-api.ts` `reportAddressMismatch`; `home-export.test.ts` "exactly one report", "the report failing"; "Hana Home's address mismatch report" below |
| Listing and viewing derive no key and read no chain: the page calls NEAR and `POST /v1/home/login` only after the user expands "Move this wallet" (or presses the Addresses tab's "Show my addresses", D967) and presses "Sign in again" (D550, D575) | `home-page.test.ts` (its harness fails on any NEAR read); `home-export.test.ts` "nothing starts from the page’s address" |

Known limits: an app's names are the API's word. An address in the list is too, so since D967 nothing of it is shown
until the wallet is opened here (above), and then only the wallet's own. What remains: a compromised API or database can
hide a wallet's addresses (list none) or block the opening (refuse the derive), so the full address never appears; it
cannot show one. The staff report of a difference is a signal, not a proof: a compromised API can drop or forge it, and
any signed-in person can send one for their own wallets (one a wallet, day and outcome).

The address-shape rule for app names (D967) covers Home's app names and websites and, since the Tech Lead's decision of
2026-12-04 (D970), the requesting app's own name in the sign-in, approval, export and email-sharing windows (above), with the
partner told at save time. Not covered, by the same decision: the partner's auto-approve policy label on Home's Security
tab and in the approval and consent windows (`home-devices.ts`, `render-consent.ts`, `approve-page.ts`: a label may honestly need to name an address or
a contract, and it is always shown as the partner's words, beside the app's name and website); device labels
(`DEVICE_LABEL_RE`: the browser's own description, never a partner's); and email-sharing entries (the user's own email
and the app's name, which the rule already covers). Staff and partner screens (the admin portal, the partner console)
show the stored name as it is, since their readers need the real one. Not caught by the rule where it applies (each held
in `home-page.test.ts` "the rule’s accepted false positives and known gaps"):

- a Stellar address in groups written in small or mixed letters (`ga7q ynf7 …`, `GA7Q ynf7 …`). Taken out of their
  separators, the words of an ordinary name in small letters are as long a base-32 run, and a partner can choose an
  address with few digits, so no count of digits tells the two apart; capitals only are checked in groups. A host is
  always in small letters and a label holds at most 63 characters, so a Stellar address in a website is caught only
  written whole in one label;
- an address whose groups are split by Latin letters (`2c75 x 36e3 …`) or, for Stellar, by digits it doesn't use (`0`,
  `1`, `8`, `9`): Latin letters and 0–9 are kept, since they can be an address's own characters;
- an address in groups with some of its characters swapped for lookalikes NFKD leaves alone (a Cyrillic `а` for `a`):
  the grouped checks take them out, which leaves the run short (written whole, the address is refused by the run rule
  whatever the script of its lookalikes, unless a lookalike is a letter of a script written without spaces, whose
  letters count as spaces: a Hangul `ㅇ` for `0`. Since 2026-12-04 those scripts' digits don't count as spaces, so a
  Han `〇`, Thai `๐` or Myanmar `၀` for `0` is refused again, as it was before PR 205);
- a NEAR named account (`alice.near` reads as any name), and a shortened address (`0x2c75…5c23`);
- an address split across two names or two host labels.

Refused though not an address (accepted false positives): a name whose words are all hex letters and digits reaching 40
once everything else is out, words of other scripts between them included and accented letters read as their base
letters (`Add-Face 2025-1000 Cafe.Bead Deaf_Fade 1234 Decade`, `Bead 咖啡 Cafe 珠 Fade …`, `éééé éééé …`, or 40 digits in
groups such as a list of numbers); a name in capitals with
56 letters and digits 2–7 after a `G`, `C` or `M`, separators out (`GALAXY QUEST MOBILE GAMES AND PUZZLES FOR THE
WHOLE FAMILY TO ENJOY`); a word of 40 letters or more in a script written with spaces
(`Donaudampfschifffahrtsgesellschaftskapitänsmütze`). Such an app reads "Unnamed app"; it stays listed. Every check is
linear in the text's length (a test holds the work on 5,000 hostile characters to the length, not its square).

The sign-in child's relay key sits
in the child's `sessionStorage` between `/login` and `/login/callback`, as in every login. The shared client's redirect URI
stays a manual check (the deploy checklist).

### Hana Home's export (H8, D575–D584; `home-export.ts`, `key-reveal.ts`, `export-path.ts`; live on sandbox-dev since 2026-11-10)

The one place outside the export window where a private key can appear. Same trust root (the auth origin's pages), same
safeguards, from shared code.

| Invariant | Enforced by |
|---|---|
| Nothing in the page's address opens, preselects or starts it: the section starts collapsed on every app page, and a sign-in needs a real click on "Sign in again to continue" (D575) | `home-export.ts` `view`, `begin`; `home-export.test.ts` "nothing starts from the page’s address" |
| The app a link named is never offered the move in that page load, the user's own included: a link can come from anyone, with "press Move this wallet and paste the key" (D576, D600) | `home-page.ts` `linkScope`, `homeExportRoute`; "?appId= of the user’s own app …", "an app reached by a link …"; `home-export.spec.ts` |
| A wallet whose address differs from the record is not shown when the path is an account root's or when the answer was looked up on NEAR by its transaction (two lying providers and a forged answer would otherwise pass the pairing check); on the own path with the API's own answer it is shown with a warning (D582, D601) | `awaitToken`; "on a linked member’s path a different address …", "an outcome recovered from NEAR …" |
| D967: the same steps also open the wallet for its addresses alone ("Show my addresses" on the Addresses tab), with every check above on the way in and none of the key's life after it: the PRK is zeroed in `open` right after the three addresses are worked out from it and compared with the record (`made.fill(0)`, then `wipeAll`), never assigned to the page's `prk`, so no timer starts and nothing can show or copy a key; the CKD secret is zeroed in `open`'s `finally`, each chain key inside `withChainKey`, the token and the child's relay key and salt as on the move path. The typed `EXPORT` step and the key screens aren't part of it; a key afterwards takes a new sign-in and derive | `home-export.ts` `open` (`forAddresses`), `renderAddresses`; `home-export.test.ts` "D967" |
| D967: a difference from the record, on either path, is reported to Journear's staff once, whatever the page did with it (shown with the warning, or stopped); the report holds no address and nothing of a key, and the page doesn't wait for it | `open`; `home-export.test.ts` "exactly one report", "the report failing" |
| The secret is also erased when the tab is frozen (D603) | the `freeze` listener; "is erased when the tab is frozen" |
| The address is the vault's: the path is the identity's own or, for a linked member, its account root's, built by the one rule (`pathIdentity`), with `key_index` 0 and the pinned signer and CKD key | `export-path.ts`, `home-export.ts`; `home-export.test.ts` "golden" (the frozen `derivation-v1.json` vectors, own path and member) and "NEAR: the third key …" (`derivation-v1-near.json`, own path and member) |
| The NEAR key (D779) goes through exactly the Stellar and EVM path: the same derive (no new request or label), the three steps, the typed `EXPORT`, the checkbox, the guard, the 60 s hide, the clipboard blank and the erase; its seed and its 64-byte `seed ‖ public key` buffer are zeroed inside the Show or Copy that made them; its screens add fixed notes only (D780), no link and no partner string | `chainSecret`, `nearNotes`; `home-export.test.ts` "NEAR: the third key of the opened wallet"; `home-export.spec.ts` (the real API: the key opens the login's implicit account, and the page holds no `ed25519:` secret before Show or after Lock) |
| A root's path is used only when `rpc` and `rpcFallback`, each read alone, agree with the first view and show an account root; a disagreement, a missing provider or a pending link opens nothing and relays nothing (D263, D579) | `exportPath`, `confirmPath`; "the two NEAR providers" |
| An answer for any other path is never used: the pairing check against the pinned CKD key is for the path the page computed | `decryptCkd`; "never uses an answer for another path" |
| The child fixes one use and key index 0 itself, recomputes the session nonce, takes the message only from a same-origin opener at `/home`, and asks Google for a fresh sign-in; no account id is put in an address (D577) | `login-page.ts` `checkHomeDerive`; `login-page.test.ts` "per-app" |
| The token must be for the account Hana Home is signed in as, checked in the page before anything is sent, and again by the API | `awaitToken`; "Google signed in as another account" |
| The Google client is checked on NEAR by the page itself before the child is answered | `checkRoute`; "stops before Google when …" |
| One derive per sign-in, never re-sent by the page (D581) | `resendableUntil: 0`; "refusals" (one request each), "a request that never got an answer" |
| PRK is zeroed 5 minutes after the derive (timer and server clock), on "Lock now", on leaving the wallet's page (by "Your wallets" or the browser's Back, D893: the same `leave`) or its "Move wallet" tab (another tab, which since D901 also sends the browser back one entry, or Back to the tab it was entered from; D895: the same `leave`, called by the page), on sign-out and on `pagehide`; Forward shows the page with the move flow collapsed, never a key; the CKD secret is zeroed once PRK is taken; a chain key is zeroed inside the Show or Copy that made it (D580) | `wipeSecret`, `lock`, `chainSecret`; "the secret’s life" (the tests watch the buffers being overwritten), "D893: is erased on the browser’s Back"; `home-export.spec.ts` "D893: the browser’s Back out of an open wallet" (three browsers), "D895, D901: leaving “Move wallet” by …" (another tab, Back, "Your wallets", a browser that refused the entry; checked to fail without the tab change's `leave`) |
| Continue, Show key and Copy key act only on a guarded click; Show key and Copy key also stay disabled until the user ticks the `.jp-check` box (`EXPORT_ACK`) with their own click (a scripted change unticks it, unticking hides a shown key, the erase disables the box; D765); a shown key hides after 60 s, on blur, on a hidden tab and before printing; the box is `translate="no"`, has no `aria-live`, and is blank in print | `key-reveal.ts`, `auth.css`; "the guard and the auto-hide"; `export-page.test.ts` |
| Copy never puts the key in the page; a copied key is blanked after 60 s and when the wallet locks, where the browser allows | `keyReveal`; "Copy key writes …" |
| Nothing is written to storage, a URL, a log or a message; the only message is the child's parameters (public values and the relay key); the API receives the token and public keys only | "writes nothing to storage …", the source checks in `home-export.test.ts` and `export-page.test.ts` |
| A refusal is a fixed sentence chosen by its code, with the code and request ID, never the API's message | `home-problems.ts`; "refusals read as Hana’s own sentences" |

Known limits (accepted, as for the export window): the derive's `key_exported` row (chain NULL, every chain, D781) is
best effort, written in the background after the answer, and absent for an outcome the page recovered from NEAR (open
issue (t)); the key's text can't be zeroed, only made unreachable (a replaced
text node, a blanked clipboard where the browser allows it); a screenshot, a screen recorder, an extension that reads
the page or the clipboard, and clipboard history are outside the page's control; whoever can sign in as the user can
export. The per-app step is **not a re-authentication**: Google sends no `auth_time` even with `max_age=0`, and with the
account chooser it can be one click, so anyone who can use the user's Google session on the device can open the wallet
of every app from Home (the export window reached one app's); the page's words no longer claim otherwise (D604). The
address comparison (D582, D601) is a check against a lying RPC only: a compromised API controls the record too, and
where there is no record nothing is compared. A derive that ran but whose answer was lost (a dropped connection after
the relay) spends one of the wallet's 3 an hour and the one-use session with nothing shown; the page says so and the
user signs in again. The `bigint` scalar of the ephemeral CKD key can't be zeroed either, only dropped. Coverage `exit` and `email` can't be moved out from Home yet (D578). The wallet stays open for its 5 minutes even
if Home's own sign-in ends meanwhile (D580).

### Hana Home's address mismatch report (D967; `POST /v1/home/address-mismatch`, migration 0037; on sandbox-dev since 2026-12-08)

A signal to staff that Journear's record of a wallet's address differs from the wallet itself (a bug in recording
addresses, or someone writing to the API's database). It carries no address and nothing of a key.

| Invariant | Enforced by |
|---|---|
| Only a Home identity (`homeGate`: the auth origin, a fresh token naming the Home key, its signature over the exact body, single use) with an active directory row in the scope can report; anything else answers one 404, so a scope can't be probed | `apps/api/src/home/mismatch.ts`; `apps/api/test/home-mismatch.test.ts` "no wallet of the identity", "authentication" |
| The body is exactly `{scopeId, chains, outcome, path, source}`: a scope id of its form, 1 to 3 distinct chains of `stellar`, `evm`, `near`, and three fixed words; at most 512 bytes; an address or any other field is refused | `parseMismatchReport`; "validation" |
| At most one event per identity, wallet, UTC day and outcome (its id derived from the four; `ON CONFLICT (id) DO NOTHING`, so a `stopped` after a `shown` is kept, and the kind's CHECK still refuses the write before migration 0037: 503, never a silent 200), on top of the per-IP (10/min) and per-Home-key (5/min) limits; the Support ID in it is read from the directory, never taken from the request | `handleHomeMismatch`; "at most one event …", "before migration 0037", "the per Home key limit" |
| Nothing personal is logged: no `sub`, identity key, Support ID or address | "nothing personal in a log line" |

Known limits: a report is not proof of a real difference. Any signed-in person can send one for their own wallets (two a
wallet a day at most), and a compromised API or database can drop reports or write false ones; staff compare the record
with the wallet first (playbook `home-address-mismatch`). A person who signs in again on another day reports again; an event is emailed by the admin feed with the others, so a feed that is
down delays it.

**With instant sign-in (D982).** Where the page went on (the own path with the API's own answer, where only the MPC
could have made the key), the same difference also sends, per differing chain, `POST /v1/home/fingerprint-withdraw
{scopeId, chain, address}`: the wallet's own address on that chain, worked out in the page (a public value; the
record's address is never sent back). The route (`apps/api/src/home/fingerprint-withdraw.ts`) takes the same Home
identity gate (its own per-IP 10/min and per-key 5/min windows), reads the wallet from the identity's path as the
chain stores it (nothing for a pending member), and withdraws that chain's fingerprint row only if its address differs
from the reported one; an established record's withdrawal counts toward D986's holds like the vault's (`source:
'home'`, never "sent to a page"). Fire and forget: the page never waits on it, never shows it, and fails for nothing
it answers (`packages/web/test/auth/home-export.test.ts` "D982"). Not covered: a fingerprint row that is wrong while
the directory row matches the wallet (Home sends only where it sees a difference; covering it would send a full
derived address on every open); the vault's own check catches that case at the next sign-in. Not sent where the page
stopped (a root's path, or an answer the page looked up on NEAR): there the derived address may be the wrong one, and
withdrawing a true established record is final; the D967 report still tells staff, and a truly wrong record is
withdrawn by the vault's own check at the next sign-in.

### Passkey proofs in the contract (D964, D966; piece 2: `contracts/hana-signer/src/webauthn.rs`; reached by one funnel since piece 3)

The contract's check of a passkey proof is the one that counts: a wallet's key is derived only for an identity this
module accepted. Since piece 3 (2026-12-09, layout v6; on sandbox-dev in the v7 code since 2026-12-14, with passkeys off) one function reaches it, where a
session is opened; [Passkeys in the contract's sign-in](#passkeys-in-the-contracts-sign-in-layout-v6-piece-3-on-sandbox-dev-since-2026-12-14-switched-off)
says what stands around it. No existing sign-in, path or address is touched.

**What it verifies**, in this order; any failure is a refusal and nothing is returned:

| Invariant | Enforced by (`webauthn.rs`; tests in `src/tests/webauthn/`) |
|---|---|
| A proof has one text and one byte form: `passkey:` + canonical base64url without padding, at most 4,096 bytes; one borsh structure with every length inside its bound before its bytes are read; nothing left over | `proof_bytes`, `decode_bytes`; `proofs.rs`, `properties.rs` (every prefix is refused as cut short, every extension as left over, every single-bit change of a valid proof is refused) |
| A registering proof's key is the one byte form of a real key: ES256 a compressed point with X below the field prime and on the curve; RS256 exactly 2048 bits, odd, exponent exactly `01 00 01`. Two byte forms of one key would be two wallets | `key_problem`; `identity.rs` (the 35 refused forms of `passkey-v1.json`, a seeded check of "on the curve" against Euler's criterion) |
| An ordinary proof is verified under the record's key and no other, and the record must hash to the `key_id` the proof named and have the identity rule's byte form (an RSA record with another exponent could be forged against; "on the curve" is left to the signature check, where a key with no point verifies nothing) | `verify`, `record_key_in_form`; `proofs.rs` (a reader that answers with any other key, or with a malformed key under its own fingerprint, is refused) |
| An ES256 signature is 64 bytes with `r` and `s` in range and `s` in the lower half, checked before the host call. The host function accepts both twins of a signature; the contract accepts one | `es256_sig_problem`; `signatures.rs` (the 70 upper-half Wycheproof signatures are refused while the host alone accepts each) |
| `now < expires_at_ms ≤ now + 1 hour`, and the 32 reserved bytes are zero | `verify`; `proofs.rs` (each boundary, the largest u64 included) |
| The passkey signed this proof's own claims: the challenge is rebuilt from `aud`, the end time, the nonce and the reserved bytes, and for a registering proof also the passkey's id and key, under a domain string that differs by form. An ordinary proof cannot be passed as a registering one or the reverse | `challenge`; `identity.rs` (both forms against the shared vectors), `proofs.rs` (form, key and id swaps) |
| The browser's statement is read by one exact grammar, never by a general JSON reader: a repeated known field, `null` for a known field, a lone surrogate, more than 8 levels, a byte-order mark or anything after the object is refused. It must be a sign-in (`webauthn.get`, never `webauthn.create`), carry the expected challenge, name an allowed address, and come from a top-level window (`crossOrigin` absent or `false`, `topOrigin` absent) | `parse_client_data`, `check_client_data`; `client_data.rs` |
| The authenticator's statement carries the hash of a passkey domain **paired with the address the browser named**, with "user present" and "user verified" both set and "backed up" only with "can be backed up" | `check_auth_data`; `signatures.rs` (all 256 values of the flags byte; a domain on the list paired with another address is refused) |
| The signature covers both statements: ES256 through the host's `p256_verify` over SHA-256 of `auth_data ‖ SHA-256(client_data)`, always exactly 32 bytes; RS256 through the contract's existing `verify_rs256`, which accepts one form of a signature | `es256_verify`, `rs256_verify`; `signatures.rs` (Project Wycheproof: 262 and 197 P-256 cases, 259 RSA cases), and the same on a real node (`contracts/integration-tests/tests/webauthn.rs`) |
| The identity is computed from the key the signature verified under, never taken from the proof or the caller | `verify` (`sub` is `hex(key.id())`); `proofs.rs` "a refused proof proves nothing and an accepted one only its own identity" |
| The contract and the TypeScript verifier agree on accept or refuse for every input tried, and on the identity of every accepted one | `differential.rs` (1,200 fixed inputs; 40,000 on 2026-12-09), and the same corpus on the wasm in the sandbox |
| No input makes the module panic, read out of bounds or run unbounded: every index is behind a length check, the JSON recursion is at most 8 deep, the proof is at most 4,096 bytes | `properties.rs` (`property_4_no_input_makes_the_parser_or_the_verifier_panic`), `client_data.rs` (deep and long inputs); no `unsafe`, no `panic!`, `unwrap` or `expect` in the module (`guards.rs`) |
| No passkey refusal text is, contains or is inside another refusal text of the contract, so the API can tell a refusal of the passkey check from every other (`passkey-spec.md` "To confirm" 26) | `guards.rs`; it found one clash, fixed on both sides: `aud_invalid`'s text contained `Invalid aud` |

**What it does not verify, on purpose** (`passkey-spec.md` says why for each):

- **Attestation.** Nothing says what kind of device made the passkey. "User verified" is the authenticator's own
  word; a software authenticator can set it. Passkey identities are free to make (the spec's "Abuse").
- **The sign counter** and everything after byte 37 of the authenticator's statement (extensions, attested
  credential data): covered by the signature, not read. A copied passkey cannot be told from the original.
- **`aud`'s meaning and the nonce's meaning.** The module returns them; that `aud` is a registered passkey audience
  and that the nonce is this session's or this link's is the funnel's and the registry's check, as for a token.
- **Replay.** A proof verifies as often as it is presented until it expires (at most an hour). What stops a replay
  is what the nonce commits to (a session key that can open one session, an account epoch): piece 3.
- **`cred` in an ordinary proof.** The signature does not cover it; it only names the record.

**What piece 3 must hold for this verifier to mean anything** (built 2026-12-09; how each is held is in the next
section, and each is still a place a reviewer should look):

1. A record under `(cred, key_id)` is written **only** from a result whose `registering` is true, with that
   result's key. An ordinary proof never writes. Then a record's key is always one whose holder signed for that
   `cred`, and a record that exists always passed `key_problem`.
2. The record reader is the contract's own storage and nothing a caller supplies.
3. The pairs of passkey domain and address come from owner-set state under the governance delay.
4. A text that starts `passkey:` is never read as a token, and no token can ever claim the provider `passkey`.
5. Not paused; the refusals panic with `Refusal::message` and nothing else.
6. Whatever the session key signs covers the proof's exact text.

*(2026-12-09, after the security review of PR 287.)* The full list, thirteen points piece 3 must satisfy with a test
each, is in `passkey-spec.md` "What piece 3 must do that the module cannot". It adds to the six above: the block
time as `now_ms` and never a caller's value; the nonce checked against the purpose's preimage in every accepting
method, because the challenge holds no signer account, scope or session key; `aud` in the registry with the
preimage's scope; a nonce committing to the identity key for every use of an ordinary proof that is not
session-bound; replay (a proof verifies again for up to an hour: single-use session keys and account epochs stop it,
the module does not); the reserved provider name; the address list's shape rules and timelock; and the abuse limits
(anyone can force about 17.5 TGas with a self-made RS256 proof; any key holder can write unlimited `(cred, key_id)`
records and RSA list entries under any `cred`). And one reading the result does not allow: **`Verified.cred` is
never evidence of which passkey signed.** For an ordinary proof it is chosen by whoever wrote the proof and covered
by no signature; for a registering proof it is signed but never checked against the authenticator's real
credential id. The identity is `key_id` / `sub` only; the field's own comment says so.

**Residual risks and open points of the module itself:**

- **It is new cryptographic parsing code in the contract's most sensitive path, not yet reviewed by anyone but its
  author's tests.** An independent security review is owed before piece 3 merges, and the audit's follow-up review
  covers it (decision 2, D966).
- **The JSON scanner is hand-written.** It is held to the TypeScript scanner by shared vectors, a fixed corpus and a
  generator, and to `serde_json` in one direction (it accepts nothing `serde_json` refuses). A difference between
  the two sides that no generated input reaches would be an input the API relays and the contract refuses (the
  relayer pays; the alarm counts it), or the reverse (a proof a direct caller can use that the API would not relay,
  which harms nothing: the contract's verdict is the one that counts).
- **The "on the curve" check uses the general big-number crate**, not constant-time code. It handles public keys
  only, so there is nothing secret to leak; its cost (3.2 TGas) is public and bounded.
- **The trust in NEAR's host function.** ES256 rests on `p256_verify` being a correct P-256 check. It is tested here
  against Wycheproof on a real node, and the contract adds its own form checks in front; a fault in the host
  function itself would be a fault in every passkey wallet, as a fault in `ed25519_verify` would be in every session.
- **The host function reads only the first 32 bytes of a longer digest** (measured; the documentation says it stops
  the call). The contract passes exactly 32 bytes through a fixed-size argument, so it cannot reach this; a later
  SDK that took a slice would make it reachable.
- **A proof that fails only at the signature costs as much gas as one that passes** (17.5 TGas for the largest
  RS256 proof): the bound on what a free identity can make the relayer pay per call. The API's own verification
  before the relay is what keeps such proofs from being relayed at all.
- **The fuzzing is seeded, not coverage-guided** (`passkey-spec.md` "To confirm" 30).

### Passkeys in the contract's sign-in (layout v6; piece 3; on sandbox-dev since 2026-12-14, switched off)

What the contract holds around the verifier since piece 3 (`contracts/hana-signer/src/passkeys.rs`, and the changes
to `sessions.rs`, `issuers.rs`, `registry.rs`, `exit.rs`, `lib.rs`, `migrate.rs`; D1001 to D1004). The reference is
`contract-interface.md` "Passkeys (v6)". Unit tests are in `src/tests/email/passkeys.rs`, sandbox tests in
`contracts/integration-tests/tests/passkeys.rs`.

| Invariant | Enforced by; tests |
|---|---|
| A passkey proof is accepted only where a session is opened. Every other method that takes a token (the three link methods for either party, `link_jwt`, an owner's token, a client proof, a register proof) refuses it | `verify_token` asserts the text is not a proof (`A passkey proof is not accepted here`); only `open_session` calls `verify_session_proof`; the unit tests of each refusing method; `guards.rs` (one caller of `webauthn::verify`) |
| The time a proof is judged at is the block's, and the addresses are the owner's list in force at that time; no argument of any method reaches either | `verify_passkey`; the unit tests of the time and of the pairs in force |
| A record is written only from a verified **registering** proof, under the place worked out from the key it carries, only if nothing is there. Nothing overwrites or removes one, and no method takes a key or a record as an argument. So a record's key is always one whose holder signed for that `cred`, and it always passed the key rules | `record_passkey`; the record tests (written once; a second key under the same `cred` is another identity and leaves the first record alone); the same on a real node |
| A refused call leaves nothing: no record, no session, no list entry, no charge | one receipt, the charge made last; the sandbox test of refusals compares every storage entry before and after |
| The proof is tied to this deployment, this scope and this session key by the nonce (the session's preimage), and to the app by the registry (`("passkey", "passkey:<scope_id>")` must be a client of the scope the preimage names). The challenge a passkey signs holds none of them | `open_session` (the token's own checks, unchanged); the nonce and `aud` tests |
| A copied proof is useless without the session key: both session methods need the session key's signature over a payload that holds SHA-256 of the proof's whole text. A token's payload is never accepted for a proof, nor a proof's for a token | `passkey_ckd_request_bytes`, `passkey_create_proof_bytes`; the payload bytes against `passkey-proof-v1.json`; the session-signature tests |
| Replay: the same call again fails on the session key in use; the proof for another session key fails on the nonce | the replay tests (unit and sandbox) |
| No token of any issuer can claim a passkey identity: the provider name `passkey` can't be an issuer, a self-issued issuer, a shared client or a console audience, and `migrate` refuses a state that uses it | `set_issuer`, `verify_token`, `set_shared_clients`, `set_console_audiences`, `assert_passkey_name_free`; the reserved-name and migrate tests |
| A passkey client belongs only to its own scope (`passkey:<scope_id>`), needs no proof because nothing outside could prove it, waits the scope's timelock, and needs a passkey address in force | `registry.rs`; the registry tests |
| Through Passport Home's exit client a passkey opens only a scope where it already has a wallet. Without that rule anyone could write a wallet mark in every scope for free | `open_session` (`Nothing to open here`); the exit tests (unit and sandbox) |
| A new passkey address waits the governance delay (it widens who can ask existing passkeys to sign), and the watchdog pages critical on the waiting addition and on any change in force (`governance_change`: `pending_passkey_origins`, `passkey_origins`); dropping one is immediate and can only stop sign-ins. The call names the whole list its caller read (`expected`) and is refused if the list on chain is another one when it runs, so a council proposal that runs after another change can't undo it unnamed. An address must be `https` (or `http://localhost`), with no path, on its passkey domain or under it, so a "related origin" on another domain needs an upgrade | `set_passkey_origins`, `origin_shape_problem`; the timelock tests and a table of shapes |
| Storage a passkey proof adds is paid by the caller unless it is a sponsor; a token sign-in is charged nothing | `charge_bytes`; the charge tests, and the sandbox test with real balances |
| The upgrade changes no stored entry but the root struct, no path and no session | `from_v5`; the byte-exact unit tests; the sandbox upgrade of a deployment in use |
| An existing token identity's path is byte for byte what it was | `existing_token_logins_ask_the_mpc_for_exactly_the_paths_they_always_did` (written before the change and unchanged by it) |

**ADDRESS IMPACT: none for any existing wallet.** A path is `{scope_id}#{provider}#{sub}#{key_index}`, built by the
same line of code from the same four values for a token as before. A passkey identity derives under
`{scope_id}#passkey#{hex of SHA-256("hana-id/passkey-sub/v1" ‖ alg ‖ key)}#{key_index}`. It cannot equal a token
identity's path: the provider segment `passkey` can only come from a verified passkey proof (the row above), and a
provider name can't contain `#`.

**What it does not do, and what that means:**

- **No backup, no link, no removal for a passkey wallet.** The link methods refuse a passkey proof, and the sign-up
  backup and `retire_root` are not built (`passkey-spec.md` "Notes from the build of piece 3"). A passkey wallet made
  on this contract has exactly one way in. This must not reach users: the `PASSKEYS` switch stays off.
- **Anyone can write records.** A registering proof needs only a key pair, so anyone can add `(cred, key_id)`
  records and RSA list entries under any `cred`, each for about 0.002 to 0.006 NEAR of their own (a direct caller)
  or within the API's first-time limits (a sponsored one). A record under someone else's `cred` gives no access: the
  identity is the key's own fingerprint. The RSA list under a `cred` can be made long by a stranger; entries keep
  their order, so a real passkey recorded first stays first, and the view answers at most 100 a call.
- **A direct caller of a passkey proof pays for every byte the call stores** (changed after the security review of
  PR 292, D1002): the record, the wallet mark while it is missing, and the session itself (its record and queue
  entry, about 282 bytes) at every session. Before the change a second and later session was free once the wallet
  mark existed, and a proof costs nothing to make, so a stranger could have filled the signer's storage (each
  session held up to 7 days) for the price of gas alone. Now each costs them about 0.0028 NEAR, kept by the
  contract. A caller who opens sessions without deriving is charged the mark's 73 bytes each time too: more than
  they cause, never less. **A token session is charged nothing, as before**; it needs a real token from a
  registered sign-in method for each session (one token opens one session: its nonce commits to the session key),
  which is the limit there.
- **Expired sessions leave in order, from the head of one queue** (`prune`: three per new session, or
  `prune_sessions`, which anyone may call). A session at the head that has not ended keeps every later one stored
  after it has ended, until the head ends. Under v5 that was at most 24 hours; **under v6 it is up to 7 days**,
  and **both kinds of session can be the head**: a direct caller's passkey session (paid for, above) and a direct
  caller's token session (free, one per real token). Sessions opened through the API end within 24 hours, so in
  normal use the head moves daily; one 7-day session opened directly holds a week of ended sessions in storage.
  Nothing is lost and no one is locked out by it; what it costs is the signer's balance, which is why
  `mainnet-readiness.md` rows 4.25 and 4.27 size that balance for "every session may live 7 days" and ask for an
  alert on it. Not changed here (it would change how every session is stored): a prune that skips a live head.
- **A 7-day session and the API's "one share per session key"** (the security review of PR 292, D1004). The API's
  only check that a session key has one server share is the share's row, and a revoked or ended share's row was
  deleted 24 hours after the share was made (`SHARE_TOMBSTONE_MS`; **7 days since D1008**, below). With a v6 contract a caller of the contract
  itself can open a 7-day session. Had the API made a share for it at once, this would follow: the share is revoked
  (the user signs out of that device, or the partner's session length ends it), the row is pruned a day after its
  creation, and the same session key creates a share **again**, for up to six more days: a sign-out and the app's
  session length both defeated (identity tokens and the vault's unlock, not funds: the key itself was already the
  session holder's). **Closed in the API, whichever order things are deployed in:** `checkChainSession` and the
  share's own session read refuse a session that ends more than `MAX_SESSION_MS` (24 hours) ahead (`403
  session_too_long`), so no share is ever made for a session that can outlive its row, and every route that takes
  an on-chain session refuses a longer one until its last 24 hours. Tests: `vault.test.ts` (the scenario, with the
  clock moved), `identity.test.ts`, and `session-expiry-margins.test.ts`, which states the rule "the tombstone is
  never shorter than the longest session the API accepts". `/v1/derive` and `/v1/sessions/revoke` are not guarded:
  they relay the contract's own calls and keep no state of the API's, and a revoke must always go through.
- **Sessions of up to 7 days through Journear: what holds a sign-out for the whole week** (D1008, 2026-12-10; built;
  switched on for sandbox-dev by D1074, 2026-12-15, live from its next deploy, every app still at 23 h 50 min until
  it is raised, and none is raised before D1077's unlock check is deployed there; on in no other env). Two numbers, raised in one change and held together by tests:
  - **The row of a signed-out or ended sign-in is kept 7 days after the sign-in, in every env**
    (`SHARE_TOMBSTONE_MS` = `LONG_MAX_SESSION_MS`, `apps/api/src/vault/cron.ts`), whether or not the env has longer
    sessions on. It is the longest session the contract can hold from layout v6, so no row is deleted while the
    session it belongs to can still be live, whichever of the API, the contract and the switch is deployed first
    and whenever the switch is turned on or off. For the whole 7 days the same session key gets `409 share_exists`
    on a second share and a refusal at the identity token's mint (`410`), and after the row is gone the session on
    chain has ended, so `spentSession` and `checkChainSession` refuse it as expired.
  - **The longest session the API accepts is per env**: 24 hours, or 7 days where the manifest has
    `longSessions.enabled` (`maxSessionMs(env)`, `apps/api/src/validate.ts`; the var `LONG_SESSIONS = "on"`; testnet
    `local*`/`sandbox*` envs only until a decision for mainnet: the schema refuses it off testnet, both
    generators refuse it in any other env, and at run time the API and the email issuer read the var only where
    `ENV_NAME` is `local*`/`sandbox*` and the network is testnet (`longSessionsOn`, D1074), so a var set by hand on
    any other Worker is ignored; on in sandbox-dev). The figure is the API's own constant, not read
    from the chain: it equals the contract's `MAX_SESSION_MS` from layout v6, and the API asks for at most that
    less 60 seconds, so it never asks for more than a v6 or later contract allows; under v5 or earlier the contract
    refuses the sign-in (the relayer's gas), which is why the switch goes on only after the upgrade. It bounds a new session's end (`/v1/sessions`, `/v1/login`: at most the
    figure less 60 seconds) and is the `session_too_long` guard's figure. It is never above the tombstone: the
    test "the tombstone covers the longest session of every env" fails if either moves alone.
  - **What a 7-day session changes for a thief.** A stolen session key, or a stolen unlocked browser profile, is
    good until the session's end: up to 7 days less 10 minutes after the sign-in on an app set that long, instead
    of 23 h 50 min. The Tech Lead accepted this trade on 2026-12-09 (D999). The limits that end it earlier are
    unchanged: the user's sign-out of that device or of every device (Passport Home), the app's idle limit, the
    2-hour limit on the key in an open tab's memory, a change of the account's sign-in methods, and the owner's
    `set_sessions_valid_from_ms`, which since D1077 also stops the unlock (about a minute after it executes; "The
    owner's end every session" under "How long a browser stays unlocked"; **no app is raised above 23 h 50 min on an
    env before that build is deployed there**; on sandbox-dev, where `longSessions` is on since D1074, it is not deployed
    yet, and the deploy is the Tech Lead's). A partner's console member can still raise their own app's length
    (audited, `apps/api/src/rpc/console.ts`), and the idle limit can go as high as the session length. Revoking on chain (`revoke_session`) works for the session's whole life.
  - **Auto-approve consents do not follow** (decided 2026-12-10): a consent ends at most 23 h 50 min after it is
    given (`MAX_CONSENT_MS`, `packages/core/src/policy/validate.ts`), less if the policy's `maxConsentMs` or the
    session's end is sooner, whatever the session's length. Until D1008 only the vault applied that cap; **the API
    now refuses a longer one too** (`400 bad_expiry` "The consent must end no later than its policy allows":
    the consent's end against `now + maxConsentMs` of the policy in force, with 2 minutes for the vault's clock,
    `CONSENT_CLOCK_SLACK_MS`), so a changed vault script cannot store a week-long consent. A user with a 7-day
    session is asked to allow auto-approval again each day.
  - **An app's stored length above the env's limit** (the switch turned off again) is served as the limit
    (`effectiveSettings` clamps `sessionTtlMs` and `idleTtlMs`), so the vault never asks for a session the API
    would refuse. Sessions opened while it was on are then refused by the guard until their last 24 hours
    (`operations.md` "Turning it off again").
  - **A dead share's row holds no key** (hardening asked for by the security review of PR 302). The row must stay
    7 days; the wrapped share key in it (`share_enc`: `K_s` under `VAULT_KEK`) need not, and with a 7-day row it
    would have sat in D1 seven times longer after a sign-out. So every statement that gives a share its revoke
    time also sets `share_enc` to an empty blob, in the same statement (`BLANK_SHARE`, `apps/api/src/vault/shares.ts`:
    `markRevoked`, `advanceShare`'s revoke, `revokeAllFrom`, `revokeAccountShares`, Home's sign-out; a test reads
    the sources and fails on a revoking statement without it), and the hourly cron empties it on shares that ran
    out (`blankEndedShares`: past `abs_expires_at` or `idle_until` by a minute, both of which only move while a
    share is live, and on any row revoked by an older API). After that, someone who has both the database and
    `VAULT_KEK` gets nothing from a signed-out device's row; before it, they got `K_s`, which opens that device's
    saved record if they also hold the device's profile. **Not covered:** D1's own history (Time Travel: 30 days on Workers Paid, 7 on Free)
    still holds the old value, and a share that ran out keeps its key for up to an hour until the cron runs. A
    live share is never blanked. Readers: the unlock answers a blank, dead row by the share's state (`410
    share_revoked` or `share_expired`, as it did) before looking for a key; the KEK re-wrap and its "unknown key"
    count pass blank rows by, as does the rotation's "rows left under the old key" count
    (`scripts/lib/vault-kek.ts`). A blank on a row that is not dead is `500` and `vault_share_unreadable`, as any
    unreadable share. Tests: `apps/api/test/share-blank.test.ts`, `apps/api/scripts/test/share-blank-sources.test.ts`.
  - **Passport Home** shows a sign-in as a device by the same rule the share actions enforce (the app's stored
    length), not the served one, so a longer sign-in still running after the switch is turned off stays visible
    and can be signed out. The apps it reads for a scope count an ended sign-in for 24 hours after the sign-in,
    as before (`HOME_ENDED_APP_LISTED_MS`), not for the row's 7 days.
  - **Rolling the API back below this build reopens the gap** while a longer session can be live: `operations.md`
    "Rolling the API back below this build".
  - Tests: `apps/api/test/long-sessions.test.ts` (a signed-out and a ran-out sign-in refused at every day of the
    7, with the switch on and off; the mint; the settings write and view; the served settings; the consent caps),
    `session-expiry-margins.test.ts`, `migration-0046.test.ts`.
- **Gas a stranger can make the relayer spend** is unchanged in kind: the largest proof costs the signer 21.7 TGas
  accepted and 19.4 refused at its last check, about a Google login. The API's own check before the relay is what
  keeps bad proofs from being relayed.
- **The longest session is 7 days for every sign-in method** (D999), from the moment a deployment runs v6. The API
  still asks for at most 24 hours less a minute unless the env's manifest turns longer sessions on (D1008, above; on
  in sandbox-dev since D1074, from its next deploy, with no app raised yet), so nothing a user does through Journear
  changes until an app's length is raised. Someone
  calling the contract directly with a valid token or proof can open a 7-day session: a stolen session key, or a
  session opened with a forged issuer key, is then good for up to 7 days instead of 1, bounded as before by
  `max_uses`, by revocation and by the owner's `set_sessions_valid_from_ms`. The incident playbooks that said "up to
  24 h" say "7 days once the contract is layout v6" since D1008. Sessions opened by v1 code are still judged by the 24-hour bound
  they were opened under (`V1_MAX_SESSION_MS`).
- **`migrate` refuses for good** when a v5 state has an issuer named `passkey`: v5 has no method that removes an
  issuer. No env is known to have one; it is checked before proposing (`operations.md`).

**Where a reviewer should attack first:** (1) `open_session` in `sessions.rs`: that every check a token passes is
passed by a proof too, and that writing the record before the nonce and registry checks is safe only because a
refused receipt reverts; (2) `record_passkey`: any path to an overwrite, or to a record whose key did not sign its
`cred`; (3) the two passkey payloads and the branch that chooses them (`webauthn::is_proof`): a proof accepted under
a token's payload or the reverse; (4) `verify_token`'s refusal of a proof, for each caller; (5) `origin_shape_problem`
and the timelock folding (`passkey_origins_at`, `fold_matured_passkey_origins`); (6) `migrate`'s name check and the
v5 struct copy; (7) the charge: a refund on a call that later panics, or a caller made to pay for nothing.

### Removing a passkey in the contract (layout v7, D1013; on sandbox-dev since 2026-12-14, unreachable)

What the contract holds since the removal's contract part (`contracts/hana-signer/src/retire.rs`, and the changes
to `links.rs`, `sessions.rs`, `fingerprints.rs`, `passkeys.rs`, `migrate.rs`). The reference is
`contract-interface.md` "Removing a passkey (v7)"; the design and its review are `passkey-spec.md` "Removing a
passkey: the design of its own piece" (D1005). **It gets its own security review before merge.** Unit tests are in
`src/tests/email/passkeys/retire.rs` and `retire/more.rs`, sandbox tests in
`contracts/integration-tests/tests/passkeys.rs`.

| Invariant | Enforced by; tests |
|---|---|
| No path and no key derivation changes: a wallet's path is its root's before and after a removal, and a backup of a removed passkey derives the key the passkey did | the path is built from the account's stored root, which nothing here writes; the sandbox tests compare the MPC's request path and answer before and after; the upgrade tests derive with sessions opened before each step |
| Only the root passkey or an active member of its account can ask for or cancel a removal, each proof works once, and a proof for one action or one actor can't serve another | `removal_actor`: the `link_change` nonce binds the signer account, the scope, the action, the root, **the actor's own key**, the epoch and a salt; every request, cancel and voiding bumps the epoch; unit tests of each cross-use (the cancel bytes for a request, the root's bytes under a member's token, a stale epoch, a waiting member, a stranger) |
| A passkey proof acts on an account only as an ordinary proof made for that scope's client: a registering proof, a proof for Passport Home and a session's proof are refused | `verify_account_proof` (`A registering proof is not accepted here`); the scope comes from `session_scope`, never the exit list; the nonce is a `link_*` preimage whose domain string no session nonce has; `guards.rs` counts the callers of `verify_account_proof` and `verify_passkey` per file |
| A passkey can never be the NEW identity of a link or a `link_jwt` | `verify_token` still refuses a proof (`A passkey proof is not accepted here`); unit and sandbox tests |
| A removal needs an active backup when it is asked and when it takes force; no stored removal is or comes due without one; a wallet is never left with no sign-in; a recorded removal always has a backup that no unlock floor sends back to waiting | `retire_root` (`A wallet must keep one sign-in`); `removal_at` (not in force without an active member); `after_member_left` (a waiting removal is voided, the last member under a removal in force or due can't leave); `settle_backups` at the two moments; the invariants under random sequences, after every call: some sign-in can open the wallet's path, no stored removal is or comes due without an active backup, a recorded removal has a backup active for good; the unit test of the route that was found |
| "In force" is the same answer for every reader at a given time, and no refusal depends on whether a call recorded it | one pure function, `removal_at`; `note_removal` only stores what it returns; unit tests compare every view and refusal before and after the recording, and after a refused call |
| A recorded removal is final; one not yet recorded can only go back to waiting through a pause and unpause (the unlock floor), never forward | `removal_at` reads `in_force_at_ms` first; the pause tests |
| Once in force the passkey opens no session anywhere and acts on no link | `open_session` after `settle` (`assert_not_removed`, for the app's client and the exit client alike); the three link methods and the two removal methods; unit tests per method; sandbox through the app and through Home |
| Sessions opened before a removal took force, or before an unlink on the wallet or in its millisecond, can't derive or write fingerprints | `session_cut_off` in `use_session` and `record_wallet_fingerprints`; a path of an unexpected shape is refused (`Corrupt session path`), never skipped; unit and sandbox tests, a session of each kind |
| The removal wait is never shorter than the link wait | both setters (`set_retire_delay_ms`, `set_change_delay_ms`) compare against the other's value in force and its waiting value; a decrease of the removal wait waits the governance delay, and the watchdog pages critical when one is scheduled or the wait changes (`governance_change`: `pending_retire_delay`, `retire_delay_ms`); unit tests |
| The upgrade reads and rewrites nothing stored before it | `migrate` appends 19 bytes to the root struct; unit tests of the bytes (v6 → v7, v5 → v7 equal to v5 → v6 → v7); sandbox upgrades of a deployment in use, every other storage entry compared byte for byte |

**Residuals and limits (each known and written down):**

- **A removal does not take the wallet's key back.** Whoever opened the wallet was sent its key. The removal stops
  new sessions by the passkey and the sessions opened before it; a thief who already derived the key keeps it. The
  user-facing line for this is decided in the design (S2) and is not built.
- **A removal does not evict a thief who holds the passkey.** While the removal waits the passkey is still the
  root: whoever holds it (a stolen unlocked device, a copied synced passkey) can cancel the removal at once
  (`cancel_retire_root`) or unlink the backup at once (`unlink_identity`, which also voids the removal), as often
  as it is asked again, and can open the wallet and move the money the whole time. This is D1005's design, on
  purpose: the same power is what lets the real holder stop a removal asked by a stolen backup. A removal helps
  only against a passkey that is lost, or copied by someone who is not watching; against one who is, the answer is
  moving the money to a new wallet.
- **A self-unlink by any member ends every session on the wallet once.** `unlink_identity` by a member for itself
  is allowed (as before v7) and writes the same cutoff as an unlink by the root: every session on the wallet's
  path opened before it, or in its block, is refused, the root's and the other members' too. Nothing is lost and
  each signs in again; a member can do it once (it is then out of the account). A holder of any one sign-in can
  therefore sign the wallet's other devices out one time.
- **Someone who holds a backup can remove the passkey after the wait** (7 days in production). The wait, the
  cancel by either side and the notices are the defence; the notices are not built, and a request sent straight to
  the contract with a Google backup notifies nobody (`mainnet-readiness.md` 4.30, blocks mainnet).
- **The two cutoffs differ at their boundary** (decided by the Tech Lead, 2026-12-10, D1013). The unlink cutoff
  refuses a session opened before the unlink **or in its millisecond** (its block): the unlinked member could
  otherwise open one in the block of its own unlink and keep it. So another sign-in to that wallet in the same
  block is refused once and works from the next block. The removal cutoff refuses only sessions opened strictly
  before it took force: the passkey can open none at that moment, so such a session is a backup's.
- **An unlink ends every session on the wallet's path**, the remaining sign-ins' too. Through the API nothing
  looks different: it already revokes the wallet's shares after an unlink, so those devices sign in again. A
  session used without its share meets the contract's refusal, which the API has no error code for yet.
- **A waiting removal can be voided by a `cancel_link` just after an unpause** (left as built by the Tech Lead's
  decision of 2026-12-10, D1013), while members that never signed in
  since their wait are waiting again under the unlock floor. It fails safe: the removal has to be asked again.
- **Under a removal in force a backup that never signed in is active for good, so it does not wait again after an
  unpause** (decided by the Tech Lead, 2026-12-10, D1013 "Found after the review"). Found after the review of PR
  322: with the passkey removed, the backup that signed in gone and the only backup left one that never signed in,
  a pause and unpause sent that backup back to waiting, and nobody could open the wallet for one link wait. Fixed:
  when a removal's taking force is recorded, and when a member leaves under a removal in force, every member
  active at that moment is marked active for good. The accepted cost is that the unlock floor's second wait no
  longer applies to such a backup. A link still waiting at that moment is not marked and waits as before; the
  mark gives its holder nothing a sign-in of its own would not.
- **The sign-up backup is built in the contract, at the API and in the email issuer** (D1030, the next section; the
  API's part behind `PASSKEYS`, D1034): until the sign-in window offers it (piece 6-4), a passkey wallet has no backup until its holder adds one with the
  link wait; a passkey lost before that still loses the wallet (the condition on real users' passkey wallets in
  `passkey-spec.md` stands).

**Where a reviewer should attack first:** (1) `removal_at` and every reader of it: a path where two readers of the
same block disagree; (2) `verify_account_proof` and the five methods that reach it: a proof accepted for an action, scope or
actor it was not made for, or a registering proof reaching a link; (3) `after_member_left` and `has_active_backup`:
any sequence that leaves a wallet with no sign-in, or that voids a removal an attacker wants voided at no cost; (4)
`session_cut_off`: a session that escapes a cutoff, the path parsing, and the strict "before"; (5) `acting_root`:
who gains the power to unlink, and whether a waiting member can; (6) `open_session`'s order (settle, record, the
refusal) for a removed root through the exit client; (7) `migrate`'s v6 struct copy and the chain from v5.

### The backup chosen at sign-up in the contract (D1030; on sandbox-dev since 2026-12-14, unreachable)

A passkey's combined login may carry a backup's token (Google or email) as `link_jwt`; `signup_link` makes it a
member of the passkey's new account **active at once**, where a link made later waits `change_delay_ms` (24 hours in
production). That is the one place a passkey wallet gains a sign-in with no wait, so the rule that matters is that it
can't be used outside the sign-up. How the contract holds it there (`links.rs` `signup_link`, `sessions.rs`
`open_session`), each with a unit test in `src/tests/email/passkeys/signup.rs`:

- **Only while the wallet is being made by this call.** The passkey's identity must have no wallet mark, no link
  record and no account record in the scope (an emptied account still counts; records are never deleted), and the
  call is the combined login, which derives in the same receipt and so writes the mark. A passkey whose wallet was
  ever opened in the scope, or that is in any account there, is refused (`A sign-up backup needs a new wallet`): a
  later backup is `link_identity`'s, with its wait. A seeded random walk over sign-ups, bare sessions, sign-ins,
  later links and unlinks checks that a member is active in the call that added it only in a call that found the
  passkey new and left its wallet opened.
- **Bound to this sign-up.** The token's nonce is `signup_backup` over this deployment, this scope, the SHA-256 of
  this session's nonce preimage (so this session key, expiry, key index, uses and salt) and the passkey's identity
  key: a token made for another session, passkey, scope or deployment, or for any other purpose, is refused (`Link
  token nonce doesn't match`). The session key signs `"hana-id-ckd-passkey-v1:" ‖ sha256(proof) ‖ 0x01 ‖
  sha256(link_jwt) ‖ pk1 ‖ ":" ‖ pk2`, so whoever sees the sign-up (pending, or failed in public) can't add a
  backup of their own, swap one, or strip the user's: each fails `Invalid session signature` and the whole receipt
  reverts. A mode can't be sent with it (`A sign-up backup takes no link_immediate`).
- **Replay.** The same call fails `Session key already in use`; once the session has ended its nonce names an expiry
  in the past; any new sign-up of the passkey finds its wallet.
- **The backup itself:** a token, never a passkey proof; of a client of the scope through the registry, never the
  exit list (and an exit session, Passport Home's, carries no link at all); no wallet of its own and in no account,
  as a member or as a root (`Sign-in method already has a wallet`, `Sign-in method is already linked`). Pausing
  stops it with every sign-in. Links wait for the owner's acceptance of pre-v3 wallets, as every link does.
- **What "at once" gives up, as `passkey-spec.md` weighed it** (D966 decision 6): the backup holder's waiting day.
  Someone who read a victim's mailbox once can attach that email to a fresh passkey wallet of their own with no
  wait; what remains is the member's notice before the wallet opens at every sign-in with that email (D961, not yet
  wired for a passkey root's member: `passkey-spec.md` 6.4, `memberWords`), the notice mail (the email issuer sends
  it to the address when it mints a `signup_backup` token, D1034), and the member's own unlink.
- **Google tokens too, active at once** (PR 347's security review, low). An immediate `auto_link` takes only a
  self-issued (email) token; `signup_link` takes any issuer the scope lists, Google included, with no 24-hour wait:
  that is what D1028 row 1 decided ("a backup that is active at once without a third prompt"). The consequence:
  someone who obtains a victim's Google token carrying a nonce they chose (a compromised partner page, or a client
  shared with another app) can make that Google account an active backup of their own passkey wallet, but only if the
  victim's Google account has no wallet and is in no account in that scope. The same trust model as an immediate
  `auto_link`, now covering Google; the victim's own wallet, anywhere, is never reached.
- **A link freeze doesn't stop sign-up backups** (the same review, info). The member is written `active: true`
  (`links.rs` `signup_link`), so the unlock floor an owner's pause and unpause sets for new links
  (`changes_unlock_floor_ms`) is not applied, as for an immediate `auto_link`. It can't matter: the passkey has no
  wallet yet, so there is no existing wallet whose freeze to honour.
- **Removal and the root's power afterwards are unchanged:** a sign-up backup is active, so it can ask for the
  passkey's removal at once, and that removal still waits its own 7 days; once in force the backup holds the root's
  power (`acting_root`) and, as the last sign-in, can't leave. The passkey can unlink its sign-up backup like any
  member, and then gets no new one at once.
- **Who pays:** a passkey's direct caller is charged the account and the member's record with the rest; sponsors
  nothing.

**At the API** (`POST /v1/login`, `apps/api/src/login.ts` `precheckSignupLink`, `link-precheck.ts`
`precheckSignupBackup`; D1034; behind `PASSKEYS`, which only sandbox-dev's manifest sets, D1068). The API only refuses early; the contract
decides. Each with a test in `apps/api/test/passkey-signup-backup.test.ts`:

- **Only a passkey sign-up carries a backup, and only with the switch on.** With `PASSKEYS` off (and on Passport
  Home's route) a passkey login with `linkJwt` answers byte for byte as before the change (`passkey-login.test.ts`
  "byte for byte", run against the old code too). A Google or email login keeps its link rules (an email token only).
- **Refused before anything is relayed:** `linkImmediate` with a backup (any value); a `linkJwt` that is no token (a
  passkey proof included); a token that is not genuine, not of a client of the app's scope, an email token for an
  app without email, or a Google token whose kid is not active on chain; the export window; a session signature
  that doesn't cover the token's hash (a backup added, swapped or stripped); links not open; a passkey that has a
  wallet, is in an account or roots one; a nonce other than this session's and this passkey's `signup_backup`
  nonce; a backup with a wallet, in an account as a member (waiting or active) or as a root; a chain that can't be
  read.
- **Relayed as the contract takes it:** `link_jwt` alone, never `link_immediate` (the contract refuses any value of
  it with a passkey proof). A contract refusal after the API passed it is answered with its link reason and is never
  a passkey verifier mismatch, so a race over a backup can't stop an app or block an address. The panic cache's key
  includes the token's hash, so one backup's refusal is never another's answer.

**At the email issuer** (`signup_backup`, D1034; `apps/email-issuer/test/signup-backup.test.ts`): the nonce is
computed from typed fields (the sign-up's session and the passkey's identity key, both shape-checked, no field a nonce
could be passed in), so a code for this purpose yields a token that serves that one sign-up's backup and no session or
other link route (its domain is no other nonce's). Its code mail has its own words (D199), and the address is told at
minting, only that address, whether or not the sign-up then lands. **The gate** (the review of the issuer part): the
purpose is taken only for an app whose `IssuerRpc` view says `signupBackupOn` (the API's `PASSKEYS` on and the app
naming `passkey`, `apps/api/src/issuer-apps.ts`), checked at `start` and again at `verify`, so a switch turned off
or an app's passkey removed in between mints nothing and mails no notice; a missing field (an older API) is off.
**Accepted risk (D1030, the review of PR 352):**
login CSRF, someone getting a victim to prove their email or Google account for a nonce the attacker chose; the
sign-in window must show the backup's email or Google account to the person before the backup is sent (piece 6-4).

**Where a reviewer should attack first:** (1) `signup_link`'s first assertion and the claim that the combined login
always derives in the same receipt (a path that opens the session and keeps the link but doesn't derive); (2) the
order in `open_session` (settle, the removal checks, then the link) for a passkey that is somehow in an account; (3)
the nonce preimage against the TypeScript builder and the vectors; (4) a backup identity in an unusual state (a
former root with an empty account, a member that left, an identity with a bare session on its own path, which D136
already refuses to derive once it is a member).

### Removing a passkey at the API and the email issuer (D1021; built, unreachable in every env)

The contract decides everything about a removal (the section above). What the API and the issuer add, and what they
do not:

- **Off until the contract can do it.** The four routes (`api.md` "Removing a passkey") exist only with `PASSKEYS`
  on and a contract of layout v7. On v5 or v6, or with the switch off, they are unknown paths: nothing is read past
  the cached `get_config`, nothing relayed, no mail. The issuer refuses the two removal actions as it refuses an
  unknown action, and its notice route is an unknown path. Tests hold each of these to the exact answer of an
  unknown path.
- **The API is a relay with a stricter door, never an authority.** It verifies the proof as the contract will, reads
  the chain and refuses what the contract would refuse, so the relayer does not pay for it. A proof it accepted and
  the contract refused is counted as every passkey mismatch is. It adds nothing the contract would not allow, and a
  direct caller of the contract is bound by the contract alone.
- **Home may cancel, and a backup may ask from Home (the Tech Lead's decision of 2026-12-11, D1042; before it, "Home
  may cancel, not ask").** Home's cancel takes only the passkey's ordinary proof for `passkey:<scope_id>`. Home's
  request (`POST /v1/home/link/retire`) takes only a fresh ID token of the very Google or email identity Home is
  signed in with, over the `retire-root` nonce: never a passkey proof (a passkey Home sign-in is `403 backup_only`),
  an email proof only when the email issuer's Home route minted it (D1046: its signed `jti` is `home-retire.` and 22
  base64url characters, a form no other issuer route mints; anything else is `403 not_home_proof` before any relay,
  so an email proof made in an app's window, behind that app's key, origin and stop, can never skip that gate here),
  never another account's token (`403 home_account_mismatch`), and a Google token only for a shared Google client.
  Home uses no app key for it (D902). A `hana-home` proof is refused for both actions. Everything after the proof is
  the app route's own code, so Home's route allows nothing the app's route does not: the contract's rules, the
  wallet's 3 an hour and 6 a day (one count for both routes), one relay per proof, the notice mails. The ledger
  records it under its own kind, `home_link_retire`, never as a cancel. What it gives a
  thief is what an app's window already gave: someone who holds a backup sign-in can ask, the owner is told, the
  wait runs, and the passkey can keep itself. These are promises of Journear's API and pages, not of the contract
  (which can't tell which page made a proof).
- **Home's page never shows a removal on the API's word.** "Remove this passkey" (`home-passkey-remove.ts`) asks
  first, opens Google's window in the click, checks Google's answer itself (the client, the nonce it built, the same
  `sub` as Home's sign-in) before sending anything, sends one request, and then reads the wallet's ways to sign in
  again on both NEAR providers: "Removal started" only when both show this sign-in's own removal waiting; anything it
  can't confirm is "We couldn’t check the removal". The token is held only until the request is sent; the relay keys
  and the salt are zeroed; nothing goes to storage, a URL or a log.
- **The code mail can't say otherwise.** The issuer computes the token's nonce from the declared action and picks
  the mail's first line from the same value. A page that declares a cancel and wants a removal gets a token the
  contract refuses; a mail that reads as a removal carries a code that can only remove.
- **Who is told, exactly.** After a relayed request, every other active **email** sign-in of the wallet gets one
  mail. A **Google** sign-in and the **passkey** itself have no address at Journear and are told only at their next
  sign-in and in Passport Home. An email sign-in that has not signed in since the issuer's migration 0006 has no row
  in the identity-key index and gets no mail (logged). A request sent **straight to the contract with a Google
  token** tells nobody (`mainnet-readiness.md` 4.30).
- **The notice is decided by the chain, not by the caller.** The API sends the issuer a scope and the passkey's
  `sub` only. The issuer reads the account from two RPC providers, which must agree, takes the members and the asker
  from that read, and finds each address in its own database. The API never holds an address. The notice route
  answers no request from outside (a client address or an `Origin` makes it an unknown path); if it were reached, it
  could only send the true notice of a real waiting removal, once.
- **The mail names nobody.** No address of another sign-in, no `sub`, no identity key, no app. One link: Passport
  Home on the auth origin.
- **Limits.** A wallet's removal requests: 3 an hour, 6 a day, on top of the link-change windows. Each request costs
  at most one mail per email sign-in (two when an email sign-in asked: one when its code is issued, one when the
  request is on chain), from the mailbox owners' own budget pool.
- **A cancel can't be held shut by someone else** (review of PR 332, finding 6). A cancel counts in no window that
  requests, unlinks or other wallets fill: it is counted per waiting removal, epoch and sign-in that cancels (5 a day,
  D1022), which only that sign-in's own good cancels of that very removal reach. Per sign-in, because a cancel the
  API accepts can still be refused by the contract with the removal left waiting (the API tolerates 60 s of clock
  skew past a token's `exp`, the contract none): whoever holds one sign-in uses up only their own five, never the
  passkey's or another backup's. It is not counted per
  wallet: a wallet-wide number could be used up by whoever sends removals straight to the contract and bursts good
  cancels through the API each time, leaving the owner's next cancel refused. A refused hit is never counted. The app's
  staff stop of passkey relays does not apply to it, and its open-relay slot comes from the wallet's own pool, not
  the app's. What is left is the caller's own: the address's link-change window, and for a passkey proof the
  address's block after refused proofs and the address's open-relay slots, which protect the relayer and which a
  backup's token or another network is not held by. `api.md` has the full table.
- **The notice's binding follows the passkey switch** (D1069, amending D1021): `gen` writes the API's `EMAIL_ISSUER`
  binding whenever the manifest has both the `passkey` block and `emailIssuer`, so a plain `deploy:env` or
  `deploy:all` no longer drops it and leaves every removal silent (`no_issuer_binding`). Removals are reachable only
  with the switch on, and the block needs `emailIssuer` (D1062), so no passkey env is without it
  (`apps/api/scripts/gen-wrangler.ts` `issuerBindingOf`; `gen-wrangler.test.ts`).
- **A notice at issue never silences the real one** (review of PR 332, finding 2). Notices are told apart by the
  request's own time on chain, not by the epoch: a code asked for and left unused sends its notice, and the removal
  made later at the same epoch sends another.
- **Known gaps of the notices, all recorded as mainnet blockers** (`mainnet-readiness.md` 4.30 to 4.33): a removal
  sent straight to the contract is seen by nobody (no chain watcher); a notice is tried once; Google sign-ins, the
  passkey itself and email sign-ins not seen since migration 0006 get no mail; and the mail's button opens Passport
  Home, where a reader who has only the email sign-in can't cancel (Home's cancel takes the passkey's proof only).
- **A cut-off session's key is not reused.** `unknown_session` with `sessionKeyInUse: true` tells the device to make
  a new session key (`api.md`).
- **Staff read, never write.** `admin <env> passkey:removal:show` makes view calls only; the playbook
  `passkey-removal-disputed` tells staff never to promise an undo.
- **Not logged, not returned:** a token, a proof, a `sub`, an identity key, a path, an address. Tests search every
  log line of the flows for them.
- **Address impact: none.** No path or key derivation is read or changed.

### Removing a passkey: the burst alarm (D1060; built, unreachable in every env)

One taken-over backup asking is the owner's to fight (the notices, the wait, the cancel). Many at once is ours to
notice. Phase 1 (`apps/api/src/removal-alarm.ts`, migration 0049) counts what the API relays; phase 2, for mainnet,
is a contract counter.

- **What it counts.** Across the whole env, every removal request (`retire_root`) and every cancel
  (`cancel_retire_root`) the API relayed, by any of the four routes, counted after a relay that succeeded or may have: a refusal
  before the relay, a contract refusal and a relay certainly not executed count nothing. A cancel is **disputed** when the
  sign-in that cancels (its identity key) is not the one that asked (`retirement.requestedBy` on chain when the API
  checked it), and a relay whose outcome is unknown (a timeout, a NEAR error after sending) counts too, since it may
  have executed: an honest removal is almost never cancelled by another sign-in, and the attacker can't hold the
  victims' cancels back, so its levels are low. Plain cancels are counted and shown, with no level of their own (a
  cancel is the owner defending).
- **Levels, per env in the manifest** (`removalAlarm`; `envs/README.md`). Testnet: requests warn at 10 an hour or 30 a day,
  alarm at 30 an hour or 100 a day; disputed cancels 3 and 10 a day. Mainnet: requests warn at 5 an hour or 20 a day,
  alarm at 20 an hour, 50 a day or 150 a week; disputed cancels 2 and 5. Provisional until real traffic exists. A
  value the API can't read is the mainnet block, never off.
- **What it does.** A count reaching a level writes one `passkey_removal_burst` security event for that counter,
  level and window (fixed UTC windows: the clock hour, the UTC day, the limiter's 7-day week; the event's id is the
  window's, and the limiter marks it written, so it is one row however many requests pass the level, and a failed
  write is retried by the next count). The admin feed emails it to the security alias only (no org: the count is the
  environment's), with the kind's title and its counts; the admin's Security & monitoring view links the playbook
  `passkey-removal-burst`. On testnet that email is the whole delivery, not a page. Each level is judged on a sliding
  estimate (this window's count plus the previous window's times the share of this window not yet elapsed), so a burst
  split by a window's edge (29 + 29 across an hour, 99 + 99 across UTC midnight) still reaches the level; the window
  and its start are the limiter's own clock, never the request's start time (review of PR 390). A burst that goes on
  into the next window is reported again in it.
- **Fails loud.** If the limiter can't be reached or an event can't be written, one `passkey_removal_burst` event with
  `counter: unavailable` says so, at most once an hour (to the alias).
- **One person can reach a level.** A wallet's own requests (3 an hour, 6 a day through Journear) and the cancels of
  them by its other sign-ins, or a few wallets of one person, can bring an env-wide count to a level, and that
  window's alert is then spent: the playbook says to check the per-app and per-wallet log lines first.
- **Never a refusal and never a pause.** It refuses nothing (a cancel must never be something anyone can fill), and
  it never pauses the contract: a pause also stops every `cancel_retire_root`, so it would take away the owners'
  defence, and after the unpause each waiting removal waits at least the link wait again. A pause is the council's
  call (the playbook says when). A limiter or database failure is a log line; the route's answer is the same.
- **Counts only.** The event and its log line (`passkey_removal_burst`) hold counts, levels and window times: never
  an app, a wallet, a root, a `sub`, an identity key, an address or a path. Which app the requests came through is in
  the existing `passkey_removals_high` log line.
- **What it can't see.** A removal sent straight to the contract (a Google token for the right client and nonce, or
  the passkey's own proof, with the sender's own gas). The person this alarm is for, someone using many stolen
  backups, is the one most able to skip the API: phase 1 is a testnet answer. **Planned for mainnet** (D1060): a
  contract counter (`removal_stats` totals and a `get_removal_stats` view, layout v8) read by the watchdog with its
  two-RPC cross-check, added in the next contract upgrade that happens anyway, never in an upgrade of its own
  (`mainnet-readiness.md` 4.34).
- **Inert while passkeys are off.** The routes don't exist, so nothing counts.
- **Address impact: none.**

### Passkey proofs at the API (D972; `POST /v1/login`, `apps/api/src/passkey/`, migration 0039; on sandbox-dev since 2026-12-08, switched off)

The API checks a passkey proof before it relays it, so the relayer does not pay for a proof the contract would
refuse. **Only the contract's check counts** (not built yet: `passkey-spec.md` pieces 2 and 3; *2026-12-09: piece
2, the verifier, is built and called by nothing, the section above; piece 3 makes it the check*); the API's protects the
relayer's NEAR, the MPC's work and the contract's storage, never a wallet. The whole path is behind the Worker's
`PASSKEYS` var, which only the manifest's `passkey` block sets (passkey-spec.md piece 6, P5-a); only sandbox-dev's
manifest has one (D1068), for a staff-only test app first.

| Invariant | Enforced by |
|---|---|
| With `PASSKEYS` not exactly `"on"`, a passkey proof is refused before it is read; `gen-wrangler` sets the var only from a manifest's `passkey` block (testnet only, its passkey domain the auth origin's exact host), and of the checked-in manifests only sandbox-dev's has one (D1068). There the public demo gets no passkey: its app's `login_methods` stay `google,email` and its scope gets no passkey client (D1068 point 1), so `GET /v1/app` never lists `passkey` for it and `POST /v1/login` refuses its passkey proofs; the demo page also draws its passkey button only when its own `GET /v1/app` lists `passkey` | `verifyPasskeyLogin`; "the switch" tests; `gen-wrangler.test.ts` "writes PASSKEYS = "on" only from the manifest's `passkey` block"; `packages/env/src/passkey.test.ts`; `apps/demo/test/page.test.ts` "the passkey button needs the app to offer passkeys too"; e2e `demo-passkey-button.spec.ts` |
| `GET /v1/app` lists `passkey` only with `PASSKEYS` on, the app's `login_methods` naming it and the scope's own `passkey:<scope_id>` client in force, beside Google; otherwise its answer is the one without passkeys, field for field (P5-a) | `handlers.ts` `handleAppConfig`; `test/passkey-app-config.test.ts` |
| With `PASSKEYS` on, a passkey proof at `POST /v1/login` is taken only for an app whose own `login_methods` names `passkey` (`403 login_method_disabled`, D1 down `503 config_unavailable`), checked before the app's stop, the address block and any chain read: the scope's passkey client in force (another app's in a shared scope, or staff's) never signs users in to an app that did not choose passkeys, nor charges first-time sign-ups to its limits. Removing a passkey is not gated on it (as removing email is not) (P5-a) | `login.ts`; `passkey-login.test.ts` "the app's own login_methods"; `retire.test.ts` "is not gated on the app naming passkey" |
| Only staff put `passkey` in an app's `login_methods` (D1069; the console sets only its Google and email part): `admin app:settings <app> --passkey on` is refused unless the manifest has the `passkey` block, the env is a dev env on testnet, the app is `pk_test_` and Google is among its methods, and for an app on a scope the manifest's `demoScopes` lists unless `--allow-demo-scope` (printed, and recorded as `demoScopeOverride: true` in the row); `off` always works. One guarded write (version and column as read) with an `app_changes` row `passkey.login_on` / `passkey.login_off` that names the reason, which the partner reads, never `settings.changed` (the feed would mail it as email turned off) | `scripts/lib/admin-settings.ts` `planPasskeyLogin`; `scripts/test/admin-settings.test.ts` "app:settings --passkey" |
| A scope's passkey client is added by a command that first reads, without sending, that the env's own auth origin pair is in force in `get_passkey_config` (not waiting, not another pair) and the contract is not paused, and sends only `AddClient {passkey, passkey:<scope>}` with no client proof, signed by a NEAR owner of the scope (D1069). Before any read it refuses an env that is not a dev env on testnet, a manifest without the `passkey` block, and a scope the manifest's `demoScopes` lists (the public demo's) without `--allow-demo-scope` and a reason; an override is printed and recorded first, as a scope-level `app_changes` row `passkey.demo_scope_override` read back before anything is sent | `scripts/lib/admin-passkey-client.ts`; `scripts/test/admin-passkey-client.test.ts` |
| No page on an SDK of 0.7.0 or earlier (which refuses one) is sent a message naming a passkey: the vault offers the window a passkey only for an SDK of 0.8.0 or later with the env's switch on (piece 6-1, the next section), and reports a wallet's members as Google or email only; a passkey asked for by name (`hana_login`, piece 6-3) is refused `login_method_unavailable` unless every lock is open, and `hana_linkAccount` never takes one; `hana.account()`'s `passkeyRemoval` key goes only to 0.8.0 or later (an older SDK refuses an answer with an extra key) | `TOKEN_LOGIN_METHODS` in core's request checks, `passkeyOffered`, `readAccount`; `packages/web/test/vault/passkey-method.test.ts`, `passkey-signin.test.ts` "the gate" and "hana.login({method: \"passkey\"})"; `packages/core/test/passkey-login-method.test.ts`; the e2e `passkey-old-sdk.spec.ts` (a page naming 0.7.0 on an app and stack with passkeys on) |
| A passkey proof is taken at `POST /v1/login`, at the removal routes (`retire.ts`), as the acting side at the three link routes (below), and at Passport Home's gate and derive (`hana-home` only, P5-c, D1032); `POST /v1/sessions` and every other route still refuse it | `toCreateSession`'s `passkey` option, set by `toLogin` alone; "POST /v1/sessions never takes a passkey proof" |
| **The link routes with a passkey** (piece 6, P5-b; contract v7, D1013): `/v1/link`'s `accountJwt` and `/v1/link/cancel`'s and `/unlink`'s `jwt` may be the passkey's **ordinary** proof for `passkey:<the app's scope>`, carrying the same nonce's 32 bytes a token would; `newJwt` is always a token. Only with `PASSKEYS` on **and** a v7 contract (`get_config` lists `retire_delay_ms`); otherwise the body is refused with the words from before passkeys, and with the switch off nothing more is read. Before any relay: a registering proof (`422 registering_proof`), a `hana-home` or another scope's proof (`403 scope_mismatch`), a broken signature (`401`), an unknown passkey (`409 passkey_not_set_up`), a nonce for another action, epoch or salt (`422 link_mismatch`), and a passkey whose removal is in force (`409 sign_in_removed`, retire.rs `assert_not_removed`) are refused. An **add** is gated like a sign-in: the app's `login_methods` must name `passkey` (as an email token needs `email` there), the app's stop applies, and the open-relay slot is the app's. A **cancel or unlink** is not (as email's removal and `retire.ts` are not): a hostile link can be cancelled and a hostile backup removed after a partner turns passkeys off or staff stop them, and its slot comes from the wallet's own pool, which other wallets' relays can't fill. Every route: the address's block after refused proofs, its open-relay slots, and a contract refusal of the proof settled as a sign-in's (mismatch event, block, the app's automatic stop) | `links.ts`, `passkey/relay.ts`; `test/passkey-links.test.ts` (every refusal asserts nothing was sent; "off" asserts the byte-identical answers and no reads) |
| `/v1/link/unlink` judges who holds the root's power as the contract does (security review of PR 348): once a passkey root's removal is in force, the oldest active member (`acting_root`: lowest `effectiveAtMs`, lower identity key on a tie), so the owner's remaining backup can remove a hostile one; an unlink that would leave no other active member is refused before a relay (`422 last_sign_in`, `after_member_left`), so it is never paid for. Before v7, or with no removal in force, the root alone, as before | `links.ts` `actingRoot`, `precheckChange`; `test/passkey-links.test.ts` "unlink under a passkey removal in force" (ties, a waiting member, a removal only waiting) |
| A passkey login carries a `linkJwt` only as the backup chosen at sign-up, only with `PASSKEYS` on, never with `linkImmediate`, and only for a passkey with no wallet, link or account in the scope and a backup with none either, under the `signup_backup` nonce of this session and passkey; with the switch off the answers are those from before, byte for byte (D1030, D1034; "The backup chosen at sign-up in the contract", "At the API") | `toLogin`'s `signupBackups`, `precheckSignupBackup`; `passkey-signup-backup.test.ts`; `passkey-login.test.ts` "byte for byte" |
| Nothing is relayed unless the proof verifies with the core verifier (the one the shared vectors hold equal to the contract's), for the audience `passkey:<the app's scope>` and the nonce of this very session | `verifyPasskeyProofFor`; one test per refusal, each asserting no transaction was sent |
| The verifier's three inputs each come from their one source: the passkey domains and addresses from the chain (`get_passkey_config`, ≤ 60 s old, dropped after a mismatch), an ordinary proof's record from the chain on two RPC providers that must agree, the time from the Worker's clock with a 60 s margin on both sides | `passkey/chain.ts`, `PASSKEY_RELAY_MARGIN_MS`; the disagreement and margin tests |
| The session key signed the passkey CKD payload, which covers the proof's exact text: a session key opens a session only with the one proof its vault chose | `passkeyCkdPayload` in `login()`; "the plain CKD payload is refused 401" |
| The identity's `sub` is computed from the key the proof verified under, never taken from the request; the registry check uses the provider `passkey` and that audience | `LoginToken` built in `verifyPasskeyLogin`; the registry test |
| First-time passkeys are limited per IP address and per app, counted when a relay is attempted, so a proof the contract refuses still uses the limit; existing users are never counted | `hitPasskeyFirstTime`; the first-time tests |
| A proof the API accepted and the contract refused with one of its own passkey refusals (`PASSKEY_VERIFIER_PANICS`: generated from `Refusal::message` in the contract's source, less the two about a proof's time and the two about the contract's address list, 33 texts; D1003) raises `passkey_verifier_mismatch`; three from an address block it for an hour. A refusal about the proof's web address or passkey domain is settled by a second look at the contract's list, taken before the address's open-relay slot is given back: it counts as a mismatch only when the API had accepted the pair from the list in force, two RPC providers each answer from a block at or after the refusal's, they agree, and both hold the pair in force (a real difference between the two address checks stays visible and counted); any doubt, an address the owner just dropped included, is written as the same event with `counted: false` and a reason, and counts against nobody. Any other refusal (the session's times, the registry, a link state, a pause, the proof's time, a text the API does not know) never counts. The contract uses no passkey refusal text for anything else, and none sits inside another refusal's text | `isPasskeyVerifierMismatch`, `passkeyAddressVerdict`, `recordPasskeyMismatch`, `recordPasskeyAddressRefusal`; the mismatch tests; `passkey-verifier-panics.test.ts`, `signer-panics.test.ts`; the contract's `guards.rs` |
| **Only the contract's passkey check can stop an app** (D1003; until 2026-12-09 nothing could: the list was empty). Five listed refusals for one app in a clock hour write a stop that lifts by itself after an hour and never replaces a person's stop. A person's stop (a row with no `expires_at`) holds until deleted | `recordPasskeyMismatch`, `passkeyStopped`; "five refusals by the contract's passkey check … through the handler", "a refusal about the proof's time, or one this API does not know, is no mismatch", "the automatic stop, with a list of its own", "a stop a person writes"; `migration-0039.test.ts` |
| The first ES256 check runs at the Worker's startup only where `PASSKEYS` is on, and can never stop the Worker from starting: a wrong answer or a throw is logged once and the check falls back to first use. It uses a throwaway test key and a fixed label, nothing of a user | `passkey/warm.ts`; "the first ES256 check is made when the Worker starts" |
| Requests sent side by side cannot outrun those counts: every passkey relay takes a slot per address (3) and per app (20) before it is sent; a mismatch keeps the address's for an hour and never the app's. A slot is a lease of 180 s from the reserve, longer than its relay can be waited for (a 150 s deadline passed to the relayer, plus 5 s), and settled on every path (a throw; a caller who hangs up: the settle runs in a chain held by `waitUntil`, about 30 s), so abandoned requests hold an address's or an app's slots for 180 s at most and never more than 3 and 20 are open | `reservePasskeyRelay`, `settledPasskeyRelay`, `RateLimiter.lease`, `relay`'s `notAfterMs`; "an open-relay slot is a lease" tests, `relayer.test.ts` "a relay with an overall deadline"; "six at once from one address" |
| A passkey refusal its request never heard (a hang-up past `waitUntil`'s allowance, the deadline's timeout after the send) is still recorded, once: the relayer queues the failure in `passkey_late_outcomes` before it answers, and the minute's cron reads the outcome from the chain, judges it with the request's rules and records it with `late: true` unless the request took the row first (D972 T8, D1097). No row holds a proof, token, key, `sub`, IP address or the contract's text | `passkey/late-queue.ts`, `passkey/relay.ts` `claimOnTime`, `passkey/late.ts`; `test/passkey-late-outcomes.test.ts`, `test/migration-0051.test.ts` |
| A stopped app and a blocked address are refused before anything is read from the chain | `passkeyStopped`, `passkeyIpBlocked` ahead of `verifyPasskeyLogin`; "refused before the chain is read" |
| A new session's end is at least 60 s from now and at most 24 h less 60 s, **for every sign-in method** at `POST /v1/sessions`, `POST /v1/login` and `POST /v1/home/login` (D973; first built for passkeys only), and a waiting passkey address counts 60 s after its time: nothing the contract would refuse on the block's time is relayed | `toCreateSession`'s `SESSION_EDGE_MARGIN_MS`, `PASSKEY_ORIGIN_MARGIN_MS`; `session-expiry-margins.test.ts`, the email, Home and passkey edge tests |
| Nothing of a proof is logged, stored or sent back: not its text, the key, the `sub`, the fingerprint or the credential id. What a passkey sign-in stores: its `passkey_seen` row (a hash); the usage event every login writes (the keyed user id, as for tokens); for a key export the `key_exported` row (an internal id); events hold the app, the public transaction hash and counts. **No wallet directory row from the login itself** (`end_users`, `end_user_identities`, which keep a `sub` in clear) and so no Support ID. The directory does hold the wallet's user, its wallets and the passkey as its root row, `sub` in clear (the Tech Lead's decisions, D1047): from the vault's wallet record after any sign-in on the path, the passkey's own included, and from a backup's sign-in | "nothing of a proof reaches the logs or an answer"; migration 0039's CHECK on `key_hash` |
| The limiters fail closed: D1 or a limiter that cannot be reached refuses the request, nothing is relayed | `503 config_unavailable` / `rate_limiter_unavailable` in `login()` |

Known limits, all open while the switch is off:

- **What counts as a mismatch is a positive list** (D1003, 2026-12-09; it was "none of the refusals the contract
  has today"). `PASSKEY_VERIFIER_PANICS` is generated from `Refusal::message` in the contract's `webauthn.rs`
  (`apps/api/scripts/passkey-verifier-panics.ts`; a test fails when it is stale, and the generator throws on an arm
  it cannot read rather than skip it). So a refusal written in a form no generator reads can no longer count by
  accident, and a new text the API does not know counts as nothing until the list is regenerated: after a contract
  upgrade that changes a passkey refusal, an API with the old list would miss real mismatches (the tests fail on the
  branch that changes the contract; deploy the API first, `operations.md`). The older generated list of every other
  refusal (`signer-panics.ts`, which reads every module of the contract and leaves out only test items) is kept and
  held current: a test uses it to show the two lists share no text and that no text of one sits inside a text of
  the other (`Invalid aud` does not hide "The passkey proof has an invalid aud").
- **What an outsider can do to the stop** (the review of PR 213, then the Tech Lead's decision of 2026-12-07; the
  stop is on since 2026-12-09, D1003). As first built, a request whose session ends a second from now was accepted by the API, refused by the
  contract on the block's time, and counted: five such requests stopped an app for everyone. Closed in three layers:
  the API refuses such a session itself (60 s from each of the contract's edges); a refusal that is not about the
  proof never counts; every passkey relay takes an open-relay slot before it is sent (3 per address, kept by a
  mismatch; 20 per app, always given back). To stop an app
  someone must find five proofs in an hour that the API accepts and the contract's passkey check refuses with one
  of its listed texts, from at least two addresses (one address gets three an hour); that is a real difference
  between the two verifiers, and the stop then lifts by itself after an hour. A refusal about a proof's time is not
  listed: a relay may run 150 s while a proof needs only 60 s left, so slowness alone could produce one.
- **A stop lifts after an hour, and a real difference is still there**: someone who has found one can spend five
  failed transactions an hour per app until a person writes a stop with no end (`operations.md` "Passkey brakes").
  The relayer's cost in that time is bounded by the app's relay quota and the per-address block.
- **The first-time limit can be used up** by a script to block **new** passkey sign-ups for an app for the rest of the
  hour (`passkey-spec.md` "Abuse"; the bot check is not built). Existing users are not affected. Per address it is
  30 an hour (the Tech Lead, 2026-12-07: an office or a mobile network shares one address); per app 100 an hour and
  500 a day, to be confirmed with each partner at onboarding.
- **Paid refusals that are no mismatch.** A proof is not single-use at the API: a valid one can be sent again with the
  same session key and be refused by the contract ("Session key already in use"), at the relayer's cost, within the
  app's relay quota and the address's per-minute limit, exactly as a Google or email token can today. The
  refused-request memory answers only link-state refusals from memory.
- **Two record reads per request.** An ordinary proof whose claims, browser statement and authenticator statement are
  right for this session reaches the two uncached `get_passkey` reads before its signature is checked (the record
  holds the key). Anyone can build one. The limit is the app gate's per-address limit (plan `per_ip_minute`, 20 a
  minute on the free plan); a stopped app or a blocked address costs no read.
- **An app's open relays (20)** bound how many passkey sign-ins it can have in flight at once; a busy app would see
  `429` "try again shortly". The figure is the build's.
- **Slots nobody settles** (the automated review of PR 213's second push, then the reviewer's re-check). As first
  built a slot was an hourly count, so requests abandoned mid-relay could hold an app's 20 for the rest of the hour;
  the first fix's 90 s lease was shorter than a relay can last (measured from the request's start, and one relay
  could run for minutes: 20 s per endpoint for the broadcast and for each poll over up to three endpoints, a second
  attempt, a second key), so an address could have more than 3 relays open. Now:
  - **The bound.** A passkey login's relay is over 150 s after its slot was taken (`PASSKEY_RELAY_DEADLINE_MS`,
    passed to the relayer as `notAfterMs`: no send, retry or key failover starts after it, and the wait for the
    broadcast's answer, the outcome wait and each poll are cut to fit), and the login handler has its answer at
    most 5 s later whatever the relayer object does (`RELAY_DEADLINE_GRACE_MS`). The lease is 180 s from the moment
    the slot is taken. So **at any moment one address has at most 3 passkey relays being waited for, and one app at
    most 20**; no slot ends while its own relay is still being waited for. (A transaction given up at the deadline
    may still land on chain, as after every relay timeout; nothing waits for it.) Google, email and every other
    relay pass no deadline and behave as before (tested).
  - **What can still be left unsettled, and for how long:** (a) a request cancelled, or its Worker evicted,
    between the reserve and the relay's start (the app's quota check, milliseconds); (b) a relay still unanswered
    when `waitUntil`'s allowance after a hang-up runs out (about 30 s), or whose Worker is evicted mid-relay;
    (c) a limiter that cannot be reached at the settle. Each holds its slots until 180 s after the reserve, then
    they free themselves. One address holds at most its own 3, so 3 of an app's 20; filling all 20 takes 7
    addresses each abandoning 3 requests every 180 s, and it ends 180 s after they stop.
  - **Late outcomes are recorded (D972 T8, built in D1097; migration 0051).** Until then a refusal went unrecorded
    in two cases: (b) above, when the relay's answer reached nobody, and a relay that ended in the deadline's
    `timeout` after its transaction was sent (settled as "no verdict"; the transaction could land later, refused).
    Now the relayer object writes a `passkey_late_outcomes` row in D1 for every passkey relay that ended in a
    failure naming a transaction that may have run, before it answers (`passkey/late-queue.ts`). The request's own
    wait takes the row when it hears a refusal (`claimOnTime`) and records it as before. The API's minute cron reads
    what is still `pending` a minute on (`passkey/late.ts`): it reads the transaction's outcome from the chain,
    judges it with the request's rules (an address refusal looked at again on both providers), takes the row with a
    conditional UPDATE, on a mismatch holds the address's slot an hour from then (as on time), and records the event,
    the address's count and the app's count with `late: true`. **The cron never gives a slot back** (leases end by
    themselves after 180 s): a hold the request already placed under the same lease is never lifted by a later,
    weaker verdict, and a second look that could not read the address list is no verdict yet (the row waits for the
    next run, never filed as uncounted on a read failure). After the security review of PR 453. **One record per refusal:**
    whoever takes the row records it; the relayer's write lands as `ON CONFLICT DO NOTHING`, so it can't reopen a
    row already taken; two cron runs take a row once. **What the row holds:** the public transaction hash, the
    relayer key's public key and nonce, the relayer's answer code (never the contract's text, which can echo the
    request) and the API's ticket: the app, the request id and endpoint, the proof's passkey domain and web
    address, whether that pair was in force, and the lease with the two limiter objects' Durable Object ids. No
    proof, token, key, `sub` or IP address (tested). The relayer judges nothing: the brake's logic stays in the API.
  - **What is still not recorded, and how it shows:** a relay whose relayer object was evicted or reset before it
    answered (nothing is written; the slots free themselves after 180 s, as in (b)); a row the relayer could not
    write within 3 s (`passkey_late_unqueued`, error: recorded only if the request heard it); an outcome still not
    readable 24 h after its write (`passkey_late_outcome_unread`, error); a ticket this API did not write
    (`passkey_late_outcome_unreadable`, error, never acted on). When the request's claim can't be written (D1 down)
    the request records the refusal itself (`passkey_late_claim_failed`, warn), so the cron may count it a second
    time: stricter, never laxer. The request waits at most 3 s for its claim's write. **The cron's calls are
    bounded:** one read of each transaction a run (no polling, `wait_until: NONE`, judged only from EXECUTED_OPTIMISTIC on; a row the budget skips is never given up for it) and at most 20 outbound calls a
    run, or one row's worst case when that is more (21 with four endpoints; an RPC call counted once per configured
    endpoint, a limiter call once), so it can't use up the run's 50 subrequests that the
    floor refresh and the other jobs share (`operations.md` "The API cron's call budget"); rows that don't fit wait,
    untouched. **A late record counts at the moment it is written**, not at the refusal's: a mismatch recorded late
    keeps the address's slot for an hour from the record, and late records land in the clock hour of the record, so
    refusals from earlier (a backlog after an RPC incident, a transaction that landed late) can together reach an
    address's block or an app's automatic stop in one hour. That is the stricter side. Between the refusal and the
    cron's run (about 1 to 2 minutes), an address can still have up to 3 unrecorded mismatches.
  - **The ticket's limiter id is a pseudonym of the IP address.** `lease.ipLimiter` is the Durable Object id of the
    address's limiter, derived from `ip:<address>` (an IPv6 address by its /64): not the address, but the same for
    every row from that address (or /64), so rows can be linked to each other, and anyone who can compute the
    namespace's ids from an address can match them. It is kept 7 days with its row.
  - The address's slot after a **recorded mismatch** is kept on purpose for an hour, so one address gets at most 3
    recorded mismatches an hour however it times its requests.
- **A waiting passkey address is read as an addition** to the list in force. If the contract piece makes a waiting
  change a replacement list, the API would go on accepting an address the contract dropped; each such proof would be a
  paid refusal and count as a mismatch (`passkey-spec.md` "To confirm" 26).
- **The view shapes are assumed** (`passkey/chain.ts`); a contract that answers differently makes every passkey
  sign-in fail closed (`502`), never open.
- **The record needs two RPC providers to agree** (kept, the Tech Lead, 2026-12-07), so an ordinary passkey sign-in
  fails while either is down or throttled. Two reliable providers must be chosen before the switch goes on;
  sandbox-dev's second is the rate-limited public testnet RPC (`operations.md` "Passkey brakes").
- **The per-isolate caches** (the settings, the refused-request memory) are per Worker instance, as every view cache.
- **CPU**: an isolate's first ES256 check costs 10 to 30 ms on a laptop, above the free plan's 10 ms a request. It
  is now made at the Worker's startup where passkeys are on (14 to 28 ms there, inside the startup budget; a
  request's first check then measured 0 to 2 ms). A run on a deployed free-plan Worker is still the confirmation
  (`passkey-spec.md` "To confirm" 25).

### Passkey sign-in in the vault (passkey-spec.md piece 6, PR 6-1; `packages/web/src/vault/passkey.ts`, `login.ts`; built, unreachable in every env)

The vault's own check of a passkey's answer before it sends anything (`architecture.md` "The vault's passkey sign-in").
The contract's check is still the one that counts; the vault's keeps a proof that would open the wrong wallet, or a
removed passkey's, from being sent at all, and makes the wallet's key the MPC's answer for a path the vault worked out.

| Invariant | Enforced by |
|---|---|
| Unreachable unless every lock is open: the env's build has `HanaEnv.passkey` (`rpId` the auth origin's exact host), the app's `GET /v1/app` lists `passkey`, the page's SDK is 0.8.0 or later, no method or `passkey` was asked for by name (`login({method: 'passkey'})` with a lock shut is refused `login_method_unavailable`). Otherwise auth-params are today's and a relayed `{passkey}` is refused `token_invalid`; the `passkey` stage, a passkey wallet's saved session and its `hana.account()` reach only such an SDK (an older page leaves the record alone) | `passkeyOffered`, `readRelay`, `recordHeldBack`, `readAccount`; `passkey-signin.test.ts` "the gate" (SDKs 0.0.0, 0.5.2, 0.7.0; the switch off; the app not listing it) |
| No claim is taken from the window: the vault builds the proof from its own audience `passkey:<scope_id>`, the end time it sent and the session nonce, from the answer's parts only. A challenge built from anything else fails | `checkPasskeyAnswer`; "a proof for another session, another audience or an end time the vault did not send" |
| Every chain read the decision rests on is made on both NEAR providers and must agree: the passkey domains, the scope's passkey client, the record (every candidate), the RSA list, the identity. One provider (or one down) refuses every passkey; the manifest refuses the switch without `rpcFallback` | `both()`, `readPasskeySettings`; the disagreement, provider-down and one-provider tests; `packages/env/src/passkey.test.ts` |
| A read that failed (a network error, an HTTP 429 or 5xx, an error answer) is made once more on the same provider after a pause of 300 ms plus up to 1.2 s at random, never on the other in its place, and within the read's own limit (the NearView's, 8 s or shorter): no retry when the pause and 1 s don't fit, the time left measured again after the pause (a throttled timer), the retry given only that. Never retried: an answer, whatever it says (a disagreement stays `providers_disagree`, `path_disputed`), a malformed answer (`NearMalformedAnswer`) or a shape the parser refuses, an ended sign-in. Both providers' answers, agreeing, are still required: a retry can only turn a failed read into an answer to be judged, never let one provider decide. The same holds for D263's `confirmPath` (the vault and the export window) and a passkey wallet's account at the link gate | `path-check.ts` `retryAfterPause` (the vault's `retriedViews`: the passkey check, `confirmed`, the link gate; `homePasskeyProof`, the export window's passkey step, `exportPath`), `near-call.ts` `independentViewValue`; `view-retry.test.ts`; `passkey-signin.test.ts` "a provider’s failed read is made once more"; `passkey-link-account.test.ts`, `linking.test.ts`, `export-path.test.ts`, `home-passkey.test.ts` (the 429 tests) |
| Exactly one record, filed under its own key, is the proof's: two ES256 candidates with records, or a record whose key is not its place's, is a doubt; RSA entries that don't verify are skipped (anyone may add one), at most 20 read. The verifier is given only that record, only under its place | `findRecord`; "a record filed under another key's id", "skips other keys listed under the same id", "reads at most 20" |
| The proof is the core verifier's (the shared vectors hold it equal to the contract's), on the server-corrected clock, and must name this env's passkey domain and auth origin's exact address, even where the chain lists another | `verifyPasskeyProofFor`; "a statement from another web address, even one the chain lists"; "without user verification" |
| The wallet opened is the passkey identity's own (`{scope}#passkey#{sub}#0`, `sub` from the verified key): the identity must be `own` with no root on both providers; a removal in force sends nothing; a waiting one is shown before the wallet opens. The key is decrypted under the pairing check for that path only (no moved path) | `checkPasskeyAnswer`, `passkeyLogin`; "a passkey identity that the chain calls a member", the removal tests, "a key for another path fails its check" |
| Always the combined `POST /v1/login`, never `/v1/sessions`; the counter-1 signature covers the proof's exact text (`passkeyCkdPayload`) | `LoginChain`'s `passkeyProof`, `runSplit`'s refusal; "the split flow is never used", the signature check in the first sign-in test |
| The vault's frame can't ask for a passkey: `Permissions-Policy: publickey-credentials-get=(), publickey-credentials-create=()` on it and on every page but `/login`, `/home`, `/export` (`(self)`) and `/login/email` (`get=(self)`, `create=()`: 6-4's backup proof, never a new passkey); no vault code calls WebAuthn, and no bundle calls a Signal API | `pageHeaders`, `AUTH_PAGE_HEADERS`; `vault-page.test.ts`, `pages-host.test.ts`; `build.test.ts`, `pages.test.ts` |
| Nothing of an answer or a proof is logged, stored or sent to the page: a `passkey_check` carries a kind, a date or a refusal code only. The decoded byte parts (a registering answer's key included) and the claims' nonce are zeroed once each answer is checked, and the parts already decoded when a later one fails to decode; the session nonce when the loop ends | `passkey.ts` `decodeAnswer`, `checkPasskeyAnswer`'s `finally`, `passkeyLogin`; "the partner page hears nothing about a passkey but the progress stage" |
| A waiting removal is checked again after `keep`: one in force, or within a minute of it (`PASSKEY_REMOVAL_MARGIN_MS`), sends nothing and is told to the window as removed, so the relayer never pays for a sign-in the contract would refuse | `passkeyLogin`; "waiting, but it took force … while the notice was read" |
| A passkey wallet's `hana.account()` (its members and `passkeyRemoval`, piece 6-3) is read on both providers and must agree; a disagreement or one provider down is `api_unavailable`, never one provider's answer, so a lying provider can't hide or invent a removal | `readPasskeyAccount`, `passkeyRemovalOf`; `passkey-signin.test.ts` "hana.account()'s passkeyRemoval" |
| An RSA answer reads the list's records one at a time on both providers and stops at the first that verifies: a list padded by others costs reads only up to the real key's place | `findRecord`; "skips other keys listed under the same id" (its read count) |

Known limits, all open while the switch is off:

- **A registering answer for a passkey that already has its wallet opens that wallet** (the contract does the same:
  `record_passkey` leaves an existing record alone; it is the same key, so the same `sub` and wallet). The design's
  "checks the sub has no wallet" is not a refusal here: a sign-up retried after its first try landed must open it.
- **`not_ready` can't tell a sign-up that never landed from a forged challenge or a lying pair of providers**: each
  ends with no record found, nothing sent, and the window's retry.
- **An RSA passkey listed after 20 other entries under its id** reads as `not_ready` (`passkey-spec.md` "To confirm"
  18); entries are never removed, so a determined writer can push one id's real key out of reach.
- **Strings can't be zeroed.** The answer's base64 text, the relay's decrypted payload and the proof's text stay in
  the vault's memory until garbage collection. None is a long-term secret: an answer and a proof are single-session
  public signatures, bound to this session's key and nonce, and expire within 10 minutes.

### Passkey sign-in in the sign-in window (passkey-spec.md piece 6, PR 6-2, D1035; `packages/web/src/auth/passkey-page.ts`, `passkey-device.ts`, `passkey-store.ts`; built, unreachable in every env)

The window's part of a passkey sign-in (`architecture.md` "The sign-in window's passkey step"). The vault's and the
contract's checks are the ones that count; the window's job is to ask the device only for a challenge it built
itself, on the right domain, and to keep the relay's keys to itself.

| Invariant | Enforced by |
|---|---|
| Two locks: the passkey buttons (sign in and create, D1083) exist only when the vault's checked auth-params offer `passkey` (with its end time and a follow-up key) **and** this build's `HanaEnv.passkey.rpId` is exactly the auth origin's host; never in export mode or a link task. Otherwise `/login` is today's page message for message: no follow-up key kept, no API call | `login-page.ts` `passkeyOn`, `passkeyBuild`; `passkey-page.test.ts` "two locks" (no domain, another host, no offer, a preselected Google) |
| The device signs only challenges the window built: the ordinary one from `passkey:<scope>`, the vault's `passkeyExpiresAtMs` and the session nonce the window recomputed from the same checked parameters; the registering one also names the id and key read at creation in this window (or saved here by it). Nothing in a message, URL or server answer is ever signed | `passkey-device.ts` `signInChallenge`, `registeringChallengeFor`; `passkey-device.test.ts` (equal to core's builders, any change of the session changes it), `passkey-page.test.ts` (the client data's challenge), `apps/e2e/tests/passkey-window.spec.ts` (the vault's own `checkPasskeyAnswer` passes a real Chromium sign-up and sign-in) |
| `rp.id` is the env's passkey domain; `userVerification: "required"`, `residentKey: "required"`, `attestation: "none"`, ES256 then RS256; a random 32-byte user handle; the name W26 has the product and the time only | `createOptions`, `getOptions`; pinned in `passkey-device.test.ts`, `passkey-page.test.ts` |
| Every device call starts from a click in the window (the chooser's own click for the first sheet), and the window is the only page that asks: the vault's frame has `publickey-credentials-*=()`; every other auth page but `/login`, `/home`, `/export` too, except that `/login/email` may ask (`get=(self)`, `create=()`) for a backup's proof (6-4) | `startPasskeyStep` (calls WebAuthn before drawing); 6-1's `Permissions-Policy` tests |
| The answer goes to the vault only through the login relay, encrypted under the relay key, as the Google token does; the login entry is taken (single use) at the first answer; the relay key and the follow-up key then live in this page's memory only and are zeroed when the step ends, leaves or hands over (stored again only for `/login/email`'s follow-up mode, with the notice read here) | `passkey-page.ts` `send`, `dropKeys`, `handOver`; `passkey-page.test.ts` "sign in", "handed to the email step's follow-up mode" |
| `/login` reaches the API (the login relay) only in a build with a passkey domain: its CSP's `connect-src` lists the API with `PASSKEYS=on` (the manifest's `passkey` block sets it) and nothing otherwise | `apps/api/src/pages/host.ts`, `packages/web/src/auth/pages.ts`, `scripts/pages-wrangler.ts`; `pages-host.test.ts`, `pages.test.ts`, `pages-wrangler.test.ts` |
| A new, empty wallet is made only from a click of its own: **Create a passkey**, on the chooser or the by-name screen from the start (D1083) or after "No passkey here?", always with "This makes a new, empty wallet." (W7) on the same screen; `excludeCredentials` lists the passkeys this browser made here, so a device that holds one refuses and the window says W8 with **Sign in with a passkey**. Residual (`passkey-spec.md` threat 18): a person whose passkey is on another device, or whose browser forgot its list, gets a new, empty wallet; W7 is the only guard and the old wallet is untouched. Before D1083 a create came only after a sign-in sheet that found none or was closed; that guard is gone | `login-page.ts` `passkeyButtons`, `passkey-page.ts` `promptCreate`, `showExists`; `passkey-page.test.ts` (the chooser's two buttons, excludeCredentials), `apps/e2e/tests/passkey-window.spec.ts` |
| `localStorage` (`hana.passkeys`) keeps public values only, `{id, alg, key}`, at most 20, newest first, each checked on read; it feeds `excludeCredentials` (a device refuses a second passkey here) and the "not ready yet" Continue. Losing it costs only those | `passkey-store.ts`; `passkey-device.test.ts` "the saved passkeys" |
| No refusal is shown with detail: a device error's name (never its message) becomes a `webauthn_*` code, and a `passkey_check` carries a code; the window shows either only on its support line, "Error code (for support): …" (D853's form), never in its own words. No Signal API call anywhere | `deviceErrorCode`, `reportCode`; `passkey-page.test.ts` (the SecurityError and W22 screens); `pages.test.ts` (no Signal API in any bundle) |
| Every sheet has a WebAuthn `timeout`: the time left before the proof's end time (`passkeyExpiresAtMs`) less 30 s, held to 30 s … 300 s; once that time is gone the window stops ("Sign-in stopped", `passkey_expired`) instead of asking for a proof the vault would refuse. The step reads the vault's notices for at most 10 minutes from the login entry's time, as the email step does | `promptTimeout`, `sheetTimeout`, `PASSKEY_FOLLOW_LIMIT_MS`; `passkey-device.test.ts` "how long a sheet may wait", `passkey-page.test.ts` "time" |
| Nothing of an answer is logged or kept: the user handle is zeroed after `create()`; the challenge nonce inside the builder | `passkey-device.ts`, `passkey-page.ts` |
| "Use another way" after a check (D1035 item 8) is a fresh sign-in by Google or email: the vault takes `{choice: 'other'}` only as the answer to a `not_ready` `passkey_check`, where the window offers it (after a removal in force or waiting, in the login's first slot and after a member's notice it is `token_invalid`), drops every part of the passkey attempt (answers, proof, identity, removal read, the passkey nonce, the attempt's follow-up channel) and checks the leg's token as a first answer against the login's own session nonce; a passkey answer on the leg is refused | `vault/login.ts` `PasskeyOther`, `passkeySwitched`, `readRelay`; `passkey-signin.test.ts` "Use another way after a check", `linking.test.ts` (a member's notice) |
| Only the window can send `other` or fill the leg: the answer slot is named by the login's follow-up key and its value sealed under the relay key with the slot's AAD (a value under any other key is no answer); the leg's first slot and follow-up key are HMAC-SHA256 of the login's follow-up key and the notice slot (`hana-id/relay-switch/v1`), so the API and the page can't name them, and a token in any other slot is never read | core `passkeySwitchLeg`; `links.test.ts`, `passkey-signin.test.ts` ("only from the window", "never read"), `apps/e2e/tests/passkey-window.spec.ts` (Google's real callback writes the leg's slot) |
| The leg's entry is the login entry made again: the same relay key, the login's nonce for Google, its time (no limit grows); the step's keys are zeroed once it is stored | `login-page.ts` `other`; `passkey-page.test.ts` "Use another way after a check" |

Known limits, all open while the switch is off:

- **The export window's passkey step is its own** ("Key export of a passkey's wallet" below, D1041): `/login` in export
  mode offers no passkey.
- **Strings can't be zeroed.** The answer's base64 text and the relay keys' copies in `sessionStorage` (for the
  hand-over only) follow the existing login entry's rules.

### A passkey wallet's backup added later (passkey-spec.md piece 6, PR 6-4, D1038; `packages/web/src/vault/login.ts` `BackupAfterword`, `packages/web/src/auth/email-page.ts`, `backup-offer.ts`; built, unreachable in every env)

A backup is a link: once in force, the new sign-in opens the passkey's wallet. The risk is a link the wallet's owner
didn't mean, or one proved by something other than the wallet's own passkey. The vault decides; the window only
shows and relays (`architecture.md` "A passkey wallet's backup added later").

| Invariant | Enforced by |
|---|---|
| Offered only after a passkey sign-in with an **ordinary** proof (never the sign-up's own run), to a wallet already opened, whose account has no member (active or waiting), with room for every notice it needs, and while no signing call of the page waits or waited for this sign-in; the account is read again before the proofs are sent | `PendingLogin.passkeyLogin`, `readBackupOffer`, `BackupAfterword.run`; `passkey-backup.test.ts` "the offer" |
| The new sign-in is proved by its own token for the vault's `link_new` nonce (Google, through Google's own account chooser: `prompt=select_account`, no hint, which the Tech Lead accepted as showing the account, D1038) or the issuer's `link_new` commitment (email, the address typed), judged by the vault as any link's; one that already has a wallet here or is in another wallet stops it (`has_wallet`, `already_linked`) before anything is sent | `BackupAfterword.run` (`TokenCheck`, `identity`, `account`); `passkey-backup.test.ts` "every doubt stops it" |
| The wallet's side is proved by **the wallet's own passkey** for the exact `link_account` commitment (root and new identity keys, epoch, salt): the vault checks the answer with `checkPasskeyAnswer` under that nonce's 32 bytes, on both providers, and requires an ordinary proof of the same `sub`; only then `POST /v1/link`, whose API check (P5-b) and the contract's judge it again | `BackupAfterword.run`; `passkey-backup.test.ts` (another nonce, another passkey: `token_invalid`, nothing sent), `harness.ts` `checkPasskeyLink`, `apps/e2e/tests/passkey-backup.spec.ts` |
| The device signs only a challenge the window built from the commitment, this build's signer and the login's scope (`linkAccountChallenge`), for that credential only (`allowCredentials`), from a click | `email-page.ts` `showBackupPasskey`; `email-backup.test.ts` "taking it" |
| `/login/email` may ask for a passkey, never make one: `publickey-credentials-get=(self), publickey-credentials-create=()` | `AUTH_PAGE_HEADERS`, `PASSKEY_GET_POLICY`; `pages-host.test.ts` |
| A `/v1/link` with no refusal is never taken as success or failure blind: both providers' `get_account` of the root, up to three reads; a waiting member everywhere is success, anything else (absent included, since a timed-out call may still land; `409 link_in_flight`; no second provider) is `link_unknown`, never "failed" without the API's refusal. No offer under a waiting removal; the window is told when the vault's wait ends; a signing call waiting is checked again before the link | `linkLanded`, `BackupAfterword.run`; `passkey-backup.test.ts` "review fixes" |
| A backup waits the contract's link delay like any link, and the page hears it (`linkChanged`, kind and time only); the window says when it starts working (W18) | `BackupAfterword.run`, `showBackupAdded`; `passkey-backup.test.ts`, `email-backup.test.ts` |
| The offer's record in this browser (`localStorage` `hana.bk`) is `{at, n, never}` only: no key, id or address; a broken record counts as never shown | `backup-offer.ts`; `email-backup.test.ts` |
| After a choice on the offer, nothing added (D1090): "Backup not added." and `hana.bk` put back as it was before this showing only when the wallet may still have no backup (the vault's `done` with `noBackup`, which `isFollowNotice` takes only as `true` with no proofs or banners; no proof for the method chosen; the window's time limit). A wallet that got a backup meanwhile gets a plain `done`: no line, the offer counted as shown. Nothing is sent to the vault but `keep` | `BackupAfterword.run`, `isFollowNotice`, `showBackupNotAdded`; `passkey-backup.test.ts`, `passkey-backup-protocol.test.ts`, `email-backup.test.ts` "a backup chosen, nothing added" |
| The backup at sign-up is offered only where both NEAR providers list the v7 mark (`retire_delay_ms`), read before the window's hello; anything else is no offer. A v7 build without `signup_link` fails the contract's pinning test | `Vault.signupLinkOn`, `PendingLogin.acceptHello`; `passkey-backup.test.ts` "the backup at sign-up"; `signup.rs` `the_v7_mark_the_window_gates_on_comes_with_signup_link` |
| The vault takes a sign-up's backup only where it offered one, only beside a registering answer, only as an email token for this session's and this passkey's `signup_backup` nonce, of an address with no wallet in no account; else `backup_refused` and nothing is sent. It rides as `linkJwt` under the session key's signature, and the API and the contract judge it again | `judgeSignupBackup`, `LoginChain` (`passkeyLink`); `passkey-backup.test.ts`; core `isRelayPayload`; `harness.ts` `signupLink` |

Known limits, open while the switch is off:

- **The backup at sign-up** is email only (D1038, the Tech Lead), so the typed address is what the person sees
  before it is sent (the accepted login-CSRF risk). Its gate is the v7 mark, not a `signup_link` mark of its own; a
  v7 built from a commit before PR 347 is what the pinning test guards.
- **Passport Home's add is not built**: `/v1/link` and the email issuer need an app, and Home has none (D1038).
- A failure the chain can't settle (`link_unknown`) says so ("We couldn't tell if the backup was added.", the Tech
  Lead's line); the page's `linkChanged` and Home show the truth.

### A backup opens the passkey wallet (D1045; `packages/core/src/links.ts` `pathIdentity`, `packages/web/src/vault/login.ts`, `vault.ts`, `auth/export-path.ts`; built, unreachable in every env)

This is how a wallet made with a passkey is recovered: its backup (an active Google or email member) signs in and
gets the wallet. The risks are a sign-in sent to a wallet it isn't in (a lying NEAR provider), a new address, and an
older page holding a passkey wallet's session. The contract decides who is in the account; the vault only reads it
(`architecture.md` "A backup opens the passkey wallet").

| Invariant | Enforced by |
|---|---|
| The path is the passkey's own, `{scope}#passkey#{sub}#{key_index}`, the one the passkey's sign-in derives and the contract gives the session: no new address, and no existing path changes | `pathIdentity` (names the root; only a `sub` of 64 lowercase hex characters); `links.test.ts` "a wallet made with a passkey"; `passkey-backup-signin.test.ts` "the same path, the same addresses" (the passkey's sign-in, then each backup's: equal paths on chain, equal addresses, and the addresses worked out from the test MPC for that path alone); `apps/e2e/tests/passkey-backup-signin.spec.ts` |
| Both NEAR providers must name the same passkey root for the backup (status, root, key, the link's start time) and show that root as an account root; one provider alone, a disagreement or no answer opens nothing and sends nothing | `confirmPath` (D263, unchanged); `passkey-backup-signin.test.ts` "both NEAR providers decide the path" |
| Only where the vault holds passkey wallets at all: the build's switch and an SDK of 0.8.0 or later. Elsewhere refused as before (`root_unsupported`), nothing sent, nothing naming a passkey reaches the page | `passkeyWalletsOpen`; "the gate" tests; the e2e spec's SDK 0.7.0 test |
| The member's notice comes before anything is sent, and names a passkey; with no channel to show it on, the sign-in is refused. That refusal is kept unreachable: a manifest with a `passkey` block must have `emailIssuer` (D1062), since a Google sign-in's channel is the email issuer; the vault's refusal stays as the backstop | `memberNotice`; "the member's notice comes first"; `packages/env` `passkeyEmailIssuerProblem`, `passkey.test.ts` "needs emailIssuer" |
| A waiting backup opens nothing; a removed backup opens only its own wallet, and only once both providers say it is on its own; a removal of the passkey, waiting or in force, leaves the backup opening the same path while the passkey opens nothing | the contract (`sessions.rs`, `retire.rs`); "the removal rules" |
| No automatic link into a passkey wallet (D1061): an email backup's address signing in with Google (A′), or a Google backup's address signing in by email (B′), never joins the other sign-in to the wallet, so two backups never pair while the passkey proves nothing. Three layers: the email issuer mints nothing for such a join (the only one a direct contract call meets: the contract still takes such a token); `/v1/login` refuses a `linkJwt` whose target root is a passkey (`409 link_refused`, `passkey_root`, after the contract's own refusals, nothing relayed); the vault's `judgeLink` refuses one (`root_unsupported`). The person signs in the way that already opens the wallet (A′: `use_email`, then the member's notice; B′: "Continue with Google" only). Any deploy order opens nothing new (each layer only refuses); against a direct contract call only the deployed issuer stands | `decide.ts`; `link-precheck.ts` `precheckAutoLink`; `judgeLink`; `apps/email-issuer/test/passkey-root.test.ts`, `apps/api/test/email-login.test.ts` "D1061", `passkey-backup-signin.test.ts` "D1061", `apps/e2e/tests/passkey-no-auto-link.spec.ts` (both shapes end in the passkey's wallet, no new member on chain) |
| A session a backup opened is never sent to the passkey step: the vault gives the export window no `passkeySub` for it (the person may have lost the passkey; a session the passkey opened gets the passkey step, D1041). The export window gives the key only to a fresh sign-in that both providers name a member of that passkey root, in a build with the switch; the address and pairing checks hold as for any wallet | `Vault.startExport` (`viaMember`), `backupExports`, `exportPath` (`passkeyRoot`); "key export from a wallet made with a passkey" ("each kind of session gets its own step"); `export-path.test.ts`; `export-page.test.ts` "a wallet made with a passkey" |
| The record's `viaMember` mark is outside its authenticated data and grants nothing: it only chooses which fresh proof the export window asks for (the passkey's, or a member's sign-in confirmed on both providers), and the window checks the path, the address and the pairing itself either way | `record.ts` `parseRecord` (anything but `true` is dropped); "a mark that is not exactly `true`" |

Known limits, open while the switch is off (D1045's open points):

- A hostile or broken email issuer could still mint an `auto_link` token into a passkey wallet, and the contract
  would take it (it is a trust root for every email wallet already, D200); the API and the vault still refuse such
  a login, but a direct caller pays its own gas. Closed only by the optional contract rule (design section 7 of the
  passkey-linking design, D1061), for the next governed upgrade made for another reason.
- An automatic link into a passkey wallet at sign-in stays refused (never, D1059; D1061 refuses it at the issuer,
  the API and the vault, above); a waiting Google backup of a passkey wallet has no "Cancel this link" of its own (a
  separate decision, D1059 answer 11, as for every wallet kind). Built: the owner's Cancel and Remove from the
  passkey's sign-in (D1059 piece 1, below) and a waiting email backup's own Cancel (D864's, D1063, below).
- Passport Home's export refuses a passkey wallet's backup.
- **The wallet directory ties the backup to the passkey wallet (accepted, D1047).** A backup's sign-in writes the
  wallet's user, the backup's row and the passkey as the root row (its `sub` in clear), and its answer carries the
  wallet's Support ID. Staff, and a leaked database, can tie that email or Google account to the passkey wallet. A
  passkey's own `/v1/login` writes no row and has no Support ID.
- **A passkey-only wallet has directory rows too (accepted, D1047).** The vault's `POST /v1/wallets/record` writes the
  user, the wallets and the passkey as the root row after the passkey's own sign-in. The row holds no email and no
  name; the `sub` (the hash of the public key) and the addresses are public on chain. A leaked database shows which
  addresses belong to one passkey wallet, which the chain's path already shows.
- **Passport Home** finds a backup as a member of the passkey root and, once the chain confirms it (`confirmMember`),
  shows and stops that wallet's devices, as for any linked sign-in (`home-devices.test.ts` "a backup of a passkey's
  wallet…"); a stale row reaches nothing. Home reads no row for a passkey itself.

### Passport Home with a passkey (passkey-spec.md piece 6, PR 6-6, D1039; `packages/web/src/auth/home-passkey.ts`, `home-passkey-keep.ts`, `home-page.ts`, `home-export.ts`, `export-path.ts`; built, unreachable in every env)

The page's part of Home with a passkey (`architecture.md` "Passport Home with a passkey"). The API's gate and the
contract are the checks that count (D1032); the page's job is to ask the device only for challenges it built, to
check its own sign-in before trusting it, and never to show a wallet one RPC provider alone vouches for.

| Invariant | Enforced by |
|---|---|
| Three locks: the button shows only when `GET /v1/home/config` says exactly `passkeySignIn: true` (the API sends the field only with `PASSKEYS=on`, `true` only while `("passkey", "hana-home")` is in force), the build has a passkey domain and that domain is the auth origin's host. With `PASSKEYS` off the config answer is byte for byte as before | `homePasskeyOffered`, `apps/api/src/home/config.ts`; `home-passkey.test.ts`, `home-page-passkey.test.ts` "the button", `apps/api/test/home-identity.test.ts` "passkeySignIn" |
| The device signs only challenges the page built: Home's sign-in from `hana-home`, the Home key's nonce and the Home sign-in's end; the derive's from `hana-home` and the session nonce of the key it then signs with; Keep from `passkey:<scope>` and the `cancel-retire-root` nonce (root = actor = the passkey, the epoch read, a fresh 32-byte salt). WebAuthn is called in the click, before any wait on the network | `homePasskeyProof`, `homeSignInClaims`, `home-export.ts` `passkeyBegin`, `home-passkey-keep.ts`; `home-passkey.test.ts` (each challenge, each proof verified by core's verifier), `home-page-passkey.test.ts` (the derive's nonce and the CKD payload's signature), `apps/e2e/tests/passkey-home.spec.ts` |
| Home checks its sign-in before using it, as the vault checks the window's answer: the record and the passkey domains read on both NEAR providers, which must agree; the env's domain; the auth origin as the browser-signed address; the signature under the recorded key. A doubt is a refusal (W22), never a sign-in. After it, every prompt offers only that passkey (`allowCredentials`) and an answer from another is refused | `checkPasskeyProof`, `readPasskeyOrigins` (`vault/passkey.ts`); `home-passkey.test.ts` "every doubt is unchecked", "after the sign-in" |
| A wallet is shown as the passkey's only when both providers agree its identity is the passkey's own and opened; a difference, or one provider, fails the list ("Your wallets didn't load"), never "no wallets" and never one provider's answer. A failed read on "Show more" or a search shows the same words with "Try again", and every later read also reads every listed scope still unread, so none stays under "Other apps" for the sign-in. Every sign-in, the same passkey's renewal included, reads the wallets again. A wallet whose removal is in force can't be opened here | `readPasskeyWallets`, `home-page.ts` `passkeyMark`, `readPasskeyScopes`, `rereadPasskeyScopes`; `home-passkey.test.ts`, `home-page-passkey.test.ts` "providers that disagree", "reading the wallets again" |
| The passkey as the viewer is told to sign in to the app to remove or cancel a sign-in only because the sign-in window offers it after a passkey sign-in (D1059 piece 1, "A passkey wallet's owner cancels or removes a sign-in from the banner"); Home itself sends nothing | `pointerFor`; `home-sign-ins.test.ts` "D1059: the passkey as the viewer is sent to the sign-in window" |
| Opening or moving a wallet uses only the passkey's own path, `{scope}#passkey#{sub}#n` (the vault's; no derivation change), only where its identity is own, opened and not removed; through the exit route only | `export-path.ts` (passkey branch), `homeExportRoute`; `home-passkey.test.ts` "exportPath for a passkey", `home-page-passkey.test.ts` "opening the passkey's wallet" |
| Keep never shows a result on the API's word alone (security review of PR 359, as 6-5's Keep in the vault): after every answer the passkey's identity is read again on both providers. "Removal stopped" (E) and "Nothing to stop" (J) only when no removal is there; "Too late" (L) only when it is in force, with the chain's date; a refusal (M, N, H) only while the row's own removal (same `requested_at_ms`) still waits; another removal, a disagreement or a failed read is "We couldn't check the removal" (O). The proof and the salt are zeroed after the request | `keepOutcome`, `keepChecked`; `home-passkey.test.ts` "Keep this passkey" (every API answer against every chain state) |
| No name is asked or shown for a passkey: the name row and "What this app gets" are hidden, no name route is called (D1032 point 6) | `home-page.ts`; `home-page-passkey.test.ts` "a passkey has no name on Home" |
| Nothing of an answer, a proof or a key is logged; device errors show only as a support code | `home-passkey.ts`; `home-passkey.test.ts` "logs nothing" |

Known limits, all open while the switch is off:

- **The partner `hana_export` window's passkey step is its own** ("Key export of a passkey's wallet" below, D1041).
- **Strings can't be zeroed**: the proof's base64 text in the `x-hana-home` header and the request bodies.

### Removing a passkey in the sign-in window (passkey-spec.md 6.5, PR 6-5, D1037; `vault/login.ts`, `vault/passkey.ts`, `auth/passkey-page.ts`; built, unreachable in every env)

The passkey holder's Keep this passkey and Remove that sign-in (`architecture.md` "Removing a passkey in the sign-in
window"). The contract's checks (`cancel_retire_root`, `unlink_identity` with the epoch and salt) are the ones that
count; the web's job is that one click moves exactly one named change, under this sign-in's passkey only.

| Invariant | Enforced by |
|---|---|
| The device signs a change's challenge only after a click on that change's button, and the challenge names that action: the window recomputes the `link_change` nonce (`cancel-retire-root` or `unlink`) from the vault's offer; nothing of the offer is signed as given | `passkey-device.ts` `removalChallenge`; `passkey-page.test.ts` "piece 6-5" (the challenge per action), e2e `passkey-window.spec.ts` (the other action's nonce fails the vault's check) |
| The vault takes no claim from the relay: it rebuilds the nonce for the named action from its own offer (identity keys, epoch, salt it chose), builds the proof from its own claims, and verifies it under the record this sign-in was checked under only (same credential id hash, same key id = sub); an answer over another action, or from another passkey, is refused and nothing is sent | `checkRemovalAnswer`, `removalNonce`, `passkeyRemoval`; `passkey-signin.test.ts` "another action’s nonce, or another passkey’s" |
| An offer is made only when both providers agree on the account, its root is this passkey, and the removal and epoch are the ones the identity read showed; "Remove that sign-in" only for an active Google or email member that asked (never the root, never a passkey). No sub, credential id or key in the notice | `removalOffer`; `passkey-signin.test.ts` (offer contents, the providers disagreeing, `self`) |
| The salt is fresh per offer and zeroed when the sign-in moves on; each change is sent at most once; its outcome is read from the chain on both providers after every answer: "Removal stopped" or "Sign-in removed." only once both show it (the API's 200 alone, or providers that disagree, give O), a lost answer is never reported as refused, and another removal than the offered one is "can't tell" | `passkeyLogin` `dropOffer`, `relayRemoval`; `passkey-signin.test.ts` ("a success the chain doesn’t show", "the two providers disagree", lost answer landed, `link_in_flight`, someone else stopped it, "another removal than the one offered") |
| Removing a sign-in asks first (D881's confirm screen, "Remove it" / "Go back"); the device is asked only from "Remove it". The window shows only the outcome of the action it sent: another action's ends the sign-in | `passkey-page.ts` `confirmRemove`, `readNotice`; `passkey-page.test.ts` "asks first", "another action than the one sent" |
| A removal that took force first opens nothing: `late` ends the sign-in (`login_cancelled`), and a removal due within the margin after a failed change opens nothing either | `passkeyRemoval`; `passkey-signin.test.ts` "too late", "Close near the removal’s time" |
| The follow-up channel keeps its room: an offer only while `passkey_removal` and `leave` fit (at most one notice more than the checks) | `passkeyLogin`; `passkey-signin.test.ts` "the third notice" |

| A cut-off session is said as one (D1044): only the contract's own refusal (`409 session_cut_off`) draws the card "A sign-in was removed." / **Sign in again**; `404 unknown_session` with `sessionKeyInUse` (also a revoked session's answer) doesn't. The error keeps its code and gains `data.reason: 'session_cut_off'`; the cut-off session key is never sent again (the tap starts a new sign-in with a new key). The card says nothing about money (P, "Nothing was moved.", was dropped by the Tech Lead on 2026-12-11: the vault can't know whether another sign-in moved any). The card reads the reason only under `api_unavailable` or `derive_failed`. **It rests on the API's unverified word:** the vault doesn't read the cut-off from the chain, so a lying or taken-over API can show the card for a sign-in that wasn't cut off; all it gains is a card that offers a fresh sign-in, which passes every usual check. A partner page can't draw it (the reason is set inside the vault, never taken from a message), nor can a network attacker (the answer comes over TLS from the API origin the build names). The cut-off itself follows a passkey's removal taking force and any unlink (`links.rs` `unlink_identity`), so from contract v7 a Google or email sign-in can meet the card with passkeys off | `login.ts` `cutOffError`, `signin-card.ts`; `window-leaves.test.ts` and `login.test.ts` "piece 6-5b", `signin-card.test.ts` "a session cut off by a removal", "only that reason draws it", "nothing of an address can reach the frame"; `apps/e2e/tests/quiet-signin-card.spec.ts` "a session cut off by a removal" |

**A backup's Keep this passkey (piece 6-5b part 1, D1048; `vault/login.ts` `backupRemoval`, `backupKeep`,
`stopOutcome`; `vault/passkey.ts` `backupRemovalOffer`; `auth/email-page.ts`).** A Google or email backup of a
passkey wallet is told of the passkey's waiting removal before the wallet opens, and may stop it. The risks: a stop
the person didn't ask for, a stop by someone who may not make it, and a window that says "stopped" when it didn't.

| Invariant | Enforced by |
|---|---|
| Who may stop is the contract's rule (`cancel_retire_root`: the root or an active member). The vault only offers: when the account read now on both providers agrees and matches the view the path came from (the same passkey root, this sign-in an active member, the same removal, the same epoch). The API and the contract check the proof again | `backupRemovalOffer`, `readBackupAccount`; `passkey-backup-keep.test.ts` "when no stop can be offered"; the fake contract's own checks (`harness.ts` `backupStop`); e2e `passkey-backup-keep.spec.ts` |
| A stop needs a fresh sign-in made for it: a new token of the same method whose nonce is the `link_change` nonce of `cancel-retire-root` for this root, this member, the account's epoch and a 32-byte salt the vault makes per notice. The sign-in's own token can't be used (its nonce is the session's). The vault checks the token before sending anything: the same provider and `sub`, exactly that nonce, not expired | `backupKeep` (`TokenCheck`); "a proof of another account, over another nonce, expired, or of the other method is refused by the vault"; "two notices carry two different salts" |
| Whether a removal waits is never one NEAR provider's word: the view the path came from is set against the member's account read on both providers. The same on both decides. Otherwise a waiting removal either shows is said (the earlier date, Continue only), and when none shows one, or only one view calls it in force, the window says "We couldn't check the removal" (`removal_unchecked`, Continue only): a lying or lagging provider can take Keep away, never the notice. The device's clock gates only Keep | `backupRemoval` (`sameRemoval`); `passkey-backup-keep.test.ts` "whether a removal waits is never one NEAR provider’s word"; `email-follow.test.ts` "`removal_unchecked`"; the e2e spec's "couldn’t check" |
| A code shown on a result is code-shaped: an API error's code that isn't `[a-z0-9_]{1,64}` is replaced, never drawn | `email-page.ts` `answer`; `email-follow.test.ts` "the proof couldn’t be handed to the vault" |
| One click, one request: nothing is sent for Continue, for a check that didn't finish, for an answer that is not a proof, or for a proof where no stop was offered; a stop is sent at most once | `backupRemoval`; "Continue signs in and sends nothing", "a check that didn’t finish", "an answer that is neither", "a proof sent anyway ends the sign-in" |
| The result is the chain's, read on both providers after every answer: "Removal stopped" only when the API said so and both show no removal; the API's 200 with a provider still showing it, or unreadable, is "can't tell"; "too late" and "nothing to stop" only when the chain shows it; an unknown code is "can't tell" | `stopOutcome`; "fail closed" tests; `email-follow.test.ts` "every result says what became of the stop"; the e2e spec's disagreeing providers and lying API |
| The window shows a result only for a stop it started, and only `action: 'keep'`; if the vault's word never comes, can't be read, or is the sign-in's stop, it says "We couldn't check the removal" and Close only closes | `showRemovalResult`, `drawRemovalResult`, `readNotice`, `showStop`; "a result for a stop this window never started", "the vault’s word never comes" |
| The notice carries dates and whether this sign-in asked; no credential id, address, or anyone else's `sub`. A Google proof names this sign-in's own Google `sub` as `loginHint` (to this sign-in's own window only, which passes it to Google); an email proof carries the identity keys of the commitment the issuer needs. What the window keeps for the round trip (`removalKeep`) is a slot, a method and the removal's date | core `isFollowNotice` (`removal_waiting`), `isRemovalKeep`; `passkey-relay.test.ts`, `window-title.test.ts` |
| Nothing changes where passkey wallets aren't held: a build without the switch, or an SDK before 0.8.0, refuses the backup as before; no notice, nothing sent | `passkeyWalletsOpen`; "a build without passkeys, or a page on an older SDK" |

**The member's notice once the passkey is removed (D1048).** With the removal in force the notice says "A passkey was
removed", "On <date>. Whoever had it may still be able to use this wallet's money." instead of saying the passkey
opens the wallet (`memberNotice`: `rootRemoved`, a passkey root only; core `isFollowNotice`; `email-page.ts`
`showMemberLink`; tests: `linking-protocol.test.ts`, `passkey-backup-keep.test.ts` "a removal in force",
`email-follow.test.ts` "D1048", the e2e spec). The notice is not dropped: that would let whoever made the link wait it
out (D961), and whoever held the removed passkey may still hold the wallet's key. It is said only when the view the path
came from and the member's account on both providers show the same removal in force; one provider's word alone, a
disagreement or an unread account keeps the older line.

Known limits: the removal's notice is not shown when the follow-up channel has no room left for it and what must
follow; the next sign-in shows it. An email backup's code mail for a stop keeps the `link_change` wording (no first
line was chosen for it, `apps/email-issuer/src/mail.ts`). A backup's own request is Home's "Remove this passkey"
(D1042, D1046). A signed-in browser is not signed out when its contract session is cut off: the vault uses no
contract session after the sign-in, so the card appears only for a sign-in that is refused as cut off.

**A stolen backup can Keep again and again (accepted, D1062).** Any active sign-in of the wallet can stop a removal,
as often as it is asked (`cancel_retire_root`). A Keep only keeps things as they are, and whoever holds an active
backup already opens the wallet and has its key. Limiting Keep would need a contract rule and would turn the same
power the other way (a thief asking for removals the owner may not stop). No contract change.

| The owner holds | A thief holds | Outcome |
|---|---|---|
| the passkey | one backup, which keeps stopping the owner's removal | The owner removes that backup at once with the passkey (the root's power), from the banner (the next section, D1059 piece 1), then asks again |
| one backup, the passkey lost | the other backup | **No remedy inside this wallet.** A backup can't remove a backup, and the owner's backup becomes the acting root only once the removal is in force, which the thief keeps stopping. The owner still opens the wallet: **move the money** to a new wallet (playbook `passkey-removal-disputed`) |
| one backup | the passkey | The thief stops every removal. Move the money (the standing answer, "Removing a passkey in the contract") |

### A passkey wallet's owner cancels or removes a sign-in from the banner (D1059 piece 1; `vault/login.ts` `Afterword`, `accountBanners`; `auth/email-page.ts` `promptPasskeyChange`; built, unreachable in every env)

The remedy for an unwanted or stolen backup: the passkey cancels a waiting member or removes an active one from the
banner after its own sign-in. The risks are a change the owner didn't press, a proof made for one change used for
another, and a result shown that the chain doesn't hold. The contract decides (`cancel_link`, `unlink_identity`, with
the epoch and salt); the API checks the proof first (P5-b); the vault checks it before anything is sent
(`architecture.md` the section of the same name).

| Invariant | Enforced by |
|---|---|
| Offered only after a sign-in with this wallet's passkey whose answer was ordinary and checked with its record (never a sign-up's run, never a backup's sign-in), while the account's root is that passkey and its removal not in force, and with room for both notices | `Afterword.banners`, `accountBanners` (passkey argument); `passkey-banner-change.test.ts` "the offer" (in force, sign-up, the channel's room) |
| The offer is built from the account both NEAR providers agree on (`readPasskeyAccount`), never the vault's one RPC: one lying provider can't hide an attacker's backup or relabel or redate the owner's real one so the owner removes it. One provider, a failed read or a disagreement: no action (security review of PR 389) | `accountBanners`; `passkey-banner-change.test.ts` "one provider lying", "a provider down" |
| Inert while the switch is off: with no `passkey` block the vault takes no passkey sign-in (so offers nothing), and the window asks the device nothing for a passkey action | `passkeyOffered`; `passkey-banner-change.test.ts` and `email-banner-passkey.test.ts` "inert where the build has no passkey" |
| The device signs only a challenge the window built itself from this build's signer, the login's scope and the `link_change` nonce of the action its button names, for that credential only (`allowCredentials`), from a click; one press per screen | `promptPasskeyChange`, `linkChangeChallenge`; `email-banner-passkey.test.ts` "Cancel", "Remove" |
| An answer acts only on the one change it was made for: the vault recomputes each offered action's nonce and accepts the answer under `checkRemovalAnswer` (same credential and `sub` as the sign-in, the env's passkey domain read on both providers, the auth origin, the end time); another action, member, epoch, salt, end time, signer or passkey sends nothing | `Afterword.passkeyChange`; `passkey-banner-change.test.ts` "every doubt sends nothing"; the e2e spec's cross-use test |
| The API and the contract judge the proof again: `/v1/link/cancel` and `/unlink` take the passkey's ordinary proof for `passkey:<scope>` (P5-b), the contract's `link_change` nonce binds signer, scope, action, root, member, epoch and salt, and every change bumps the epoch | `apps/api/src/links.ts`, `apps/api/test/passkey-links.test.ts`; `links.rs` |
| A result is shown only where both NEAR providers agree: "done" when the member is gone on both, read up to `LINK_LANDED_READS` times unless the API refused (a provider a block behind is read again); the API's word alone, a disagreement, a provider down, or a lost answer that did not land is "We couldn't check …", never "done" and never "failed" | `passkeyChange`, `memberGone`; `passkey-banner-change.test.ts` "unchecked", "the providers disagree", "a provider a block behind" |
| The removal routes don't depend on the app still listing passkey: an app that dropped it leaves the owner able to cancel and remove (a new add is refused) | `apps/api/test/passkey-links.test.ts` "D1059 piece 1: an app that listed passkey and no longer does" |
| No new words: the three passkey lines are chosen ones, reused: "Confirm with your passkey first." (D1039), "Use your passkey." (W2), "Wrong passkey." (D1041) | `change-text.ts`; `email-banner-passkey.test.ts` "every passkey line is a chosen one" |
| A closed sheet or a device fault sends nothing; the vault is told not to wait | `passkeyChangeStopped`; `email-banner-passkey.test.ts` "a passkey that can't be asked here" |
| No proof, answer or key is logged or stored; the window's stored change record names only the kind, provider, method and slot | `email-storage.ts` `isBannerAction`; the existing no-log tests |

Known limits, open while the switch is off:

- An unlink signs out every session on the wallet's path, this one too (the contract's rule; the result screen says
  so). A thief holding the unlocked passkey can remove the owner's backup as the owner can: the passkey is the
  wallet's root (the spec's model).
- Only the passkey's own sign-in offers it; a backup's sign-in keeps D875's banners for its own changes.

### `hana.linkAccount()` on a passkey wallet (D1059 piece 4, D1065; `vault/login.ts` `PendingLink`, `passkeyLinkStep`; `auth/login-page.ts`, `auth/email-page.ts`; `apps/api/src/links.ts`; built, unreachable in every env)

A partner's button adds a Google or email backup to a wallet made with a passkey. The risks are an add the owner
didn't approve (a hostile page, a stolen backup, a passkey being removed), a proof made for one add used for another,
and a result the chain doesn't hold. The contract decides (`link_identity`, pending for `change_delay_ms`, with the
epoch and salt); the API checks the proof and its own rules first; the vault checks everything before the window is
asked anything (`architecture.md` "Linking" step 9).

| Invariant | Enforced by |
|---|---|
| Only the wallet's passkey proves an add: an ordinary answer, its `sub` the account's root, read on both NEAR providers, under the 32 bytes of the `link_account` nonce over this root, the new identity, the epoch and the salt; another passkey ("Wrong passkey."), another nonce, signer or identity, a registering answer or a token sends nothing | `passkeyLinkStep` (`checkPasskeyAnswer`); `passkey-link-account.test.ts` "the passkey's proof" |
| A backup never adds another (D1059 answer 4): the vault asks only the passkey, and the API refuses a backup's token as the account's side (`422 passkey_required`), whatever the removal | `PendingLink.runLink`; `apps/api/src/links.ts` `precheckLink`; `passkey-links.test.ts` "a backup never adds another" |
| No add while the passkey's removal waits or is in force (D1059 answer 5): refused before the window is asked anything, again at the passkey's answer (a removal asked meanwhile), and by the API (`409 removal_waiting`, nothing relayed; the contract alone would take it) | `PendingLink.runLink`, `passkeyLinkStep` (`removalWaiting: 'refuse'`); `apps/api/src/links.ts`; `passkey-link-account.test.ts` "the passkey's removal waiting, or in force", "a removal asked while the window was open"; `passkey-links.test.ts` "no add while the passkey's removal waits" |
| Every precondition before any prompt, from reads both NEAR providers agree on (`readPasskeyAccount`): the build's switch, SDK 0.8.0 or later, the app listing `passkey`, room, the kind free, no signing call waiting; one provider, a failed read or a disagreement refuses (`identity_unchecked`) | `PendingLink.runLink`; `passkey-link-account.test.ts` "every precondition is refused before the window is given anything" |
| A hostile page can start it only from a click, and can't pick the account: the window says "Add a backup?" first, Google's chooser (`prompt=select_account`) or the typed address shows the account, and the passkey's own prompt confirms; the link then waits 24 h with its banner | `login-page.ts` (task `backup`); `login-follow.test.ts` "a passkey wallet's link task"; the e2e spec |
| A signing call waiting sends nothing, checked again just before `/v1/link` | `passkeyLinkStep`; `passkey-link-account.test.ts` "a signing call that began to wait meanwhile" |
| A result only from the API's answer or both providers: a lost answer is success only where both show the waiting member (`linkLanded`), else `link_unknown` ("We couldn't tell if the backup was added."), never "failed" | `passkeyLinkStep`; `passkey-link-account.test.ts` "a lost one judged from the chain both ways" |
| The proof is the shared step 6-4's offer uses (one function), so both flows hold the same checks; 6-4's behaviour is unchanged | `passkeyLinkStep`; `passkey-backup.test.ts` (unchanged) |
| No new words: the screens are 6-4's (W12, W13, W35, W11, W18, W19, D881's lines) and D1041's "Wrong passkey." | `backup-text.ts`, `change-text.ts`; `email-backup.test.ts` "hana.linkAccount()'s backup: the same screens" |
| The credential id the vault names in `prove` is kept only in memory with the session it opened (never stored); without it the sheet lists the site's passkeys and the check decides | `vault.ts` `Session.passkeyCredentialId`; `passkey-link-account.test.ts` "a session the vault doesn't know the passkey of" |

Known limits, open while the switch is off:

- The contract itself still takes an add by a backup, and while the passkey's removal waits, from a direct call
  (D1059 answer 10: the optional contract rules wait for the next upgrade made for another reason). Journear's
  relay refuses both.
- After a refusal the window showed, the page is answered once the window has gone (at most `AFTERWORD_MS`; at once
  on a sign-out or a replacing sign-in), so the person reads why first; a window Google's page cut off from the vault
  counts as gone at once. The wait holds nothing: the call no longer counts as running (no `busy` for the next).
- An abort while `/v1/link` runs (a sign-out, the time limit) answers with the link when it landed (the API's answer
  or both providers), never `login_cancelled` for a link that exists (`passkey-link-account.test.ts` "a sign-out
  while POST /v1/link runs").

### Key export of a passkey's wallet (passkey-spec.md piece 6 "Key export", D1041; `packages/web/src/auth/export-page.ts`, `vault.ts` `exportPasskeySub`; built, unreachable in every env)

The export window's fresh sign-in for a wallet a passkey opened (`architecture.md` "Key export"). To the contract and
the API an export is a sign-in (passkey-spec.md "Key export is a sign-in"), so nothing on chain tells them apart; what
this adds is on the page: the key is shown only after a new user-verified passkey prompt, for this very wallet's
passkey, made for this export's own session.

| Property | Where it is enforced, and its test |
|---|---|
| Only where a passkey session can be live: a build with a passkey domain, an SDK of 0.8.0 or later, a session whose path is a passkey's own. Every other wallet's `hana:export-context` is the message it was (no `passkeySub`), and an older SDK's page or a build with the switch off has no such session (`4100`, no window) | `vault.ts` `exportPasskeySub`, `startExport`; `passkey-signin.test.ts` "a Google wallet's context in the same build…", "an older SDK's page, or a build with the switch off…" |
| The vault hands over public values only: the passkey identity's `sub` (a hash of its public key, on chain), to the auth origin only. No key, proof or credential id; the partner's page hears nothing of it | `passkey-signin.test.ts` "opens the export window with the passkey identity's `sub`…"; `protocol.test.ts` "export-context takes an optional passkeySub…" (exactly 64 lowercase hex; no other key) |
| The prompt is fresh and the window's own: asked in the click, in the export window (top-level, on the passkey domain; `/export`'s `Permissions-Policy`), `userVerification: "required"`, this env's `rpId`, no credential named, no passkey ever made here, no Signal API | `export-page.ts` `promptPasskey`; `export-page-passkey.test.ts` "the click opens the device's sheet at once…", "pins the prompt…", "needs the click…", the source check |
| The proof is bound to this export: its challenge is the hash of the window's own one-use session's commitment (session key, end, salt, `max_uses` 1) for `passkey:<scope>`, with its own end. Nothing in it comes from a message, a URL, the partner's page, the vault or a server; a proof for any other session fails the nonce check, here and in the contract | `passkey-device.ts` `signInChallenge`; "exports the key after one prompt…" (the challenge recomputed from the login body), "a closed sheet … a new session with a new challenge"; e2e: the login body verified with `verifyPasskeyProofFor` over its own session nonce |
| Checked before anything is sent, on both providers, as a sign-in is: the settings, the record, the identity; this env's domain and the auth origin's address; UP and UV. Any failure or difference refuses (W22), a missing record is W20; with one provider nothing is exported | `vault/passkey.ts` `checkPasskeyAnswer` (the vault's code, unchanged); "any doubt about the chain is a refusal…", "an answer the contract would refuse is refused here first…", "a passkey with no record on the chain…" |
| Only the wallet's own passkey: a checked proof whose `sub` isn't the vault's `passkeySub` sends nothing, even a recorded passkey with a wallet of its own | `usePasskey`; "a proof of another passkey than the wallet's is never sent…"; e2e "another passkey than the wallet's" |
| A removal as the sign-in has it: in force (recorded or not) sends nothing; waiting is said before the key is fetched and needs a click; a removal that took force while the notice was read, or is within 60 s of it, stops as removed | `failRemoved`, `showRemovalWaiting`; the four "a removal" tests; e2e "a removal waiting is said first…" |
| A held key never outlives a waiting removal (review L1): the key's deadline is the soonest of 5 minutes, the export session's end and the removal's time; at that time the key is erased, taken off the screen and the export stops as removed | `holdKey(chainKey, removalAtMs)`, `check`; "a held key never outlives the waiting removal…", "the key's own timer is set to the removal's time…", "a removal further off than the key's 5 minutes changes nothing…" |
| A removal screen is shown only for the wallet's own passkey (review L2): another passkey's removal, in force or waiting, reads "Wrong passkey." and sends nothing, so nobody is told to move the money of a wallet whose passkey is fine | the `sub` compare in `promptPasskey` before `failRemoved` and `showRemovalWaiting` (`removed` carries the identity's `sub`, `vault/passkey.ts`; never put in a notice); "another passkey's removal in force is the wrong passkey…", "another passkey's waiting removal is the wrong passkey too…" |
| A Google or email member of a passkey's wallet exports only as D1045 allows ("A backup opens the passkey wallet", above): in a build with the switch, when both providers name it a member of that passkey root; in a build without it the Google and email flow refuses a passkey root before any login (review L3) | `exportPath` (`passkeyRoot`; `PATH_PROVIDERS`, `core/links.ts`); `export-page.test.ts` "in a build without passkeys, a Google or email member of a passkey's wallet exports nothing…", "a wallet made with a passkey, a backup signing in again" |
| The session key signs the passkey CKD payload (the proof's exact text with the app key), counter 1; the path is the passkey's own; the answer is decrypted under the pairing check for that path and shown only if it is the vault session's address | `usePasskey`, `chainKeyFrom`; "exports the key after one prompt…", "shows nothing when the key isn't the vault session's address, or the answer is for another path" |
| The key is handled as for Google and email, by the same code: PRK zeroed at once, the chain key zeroed on every refusal and at the erase (5 minutes, the session's end, the vault gone, the window closing), shown or copied only behind the typed word and the guard, in no message | `chainKeyFrom`, `holdKey`, `wipe`; `export-page.test.ts` (unchanged, all passing); "the vault session ending while the sheet is up…" |
| Nothing of the passkey is logged, stored or shown: the answer and the proof live in memory until sent; the salt is zeroed; a refusal shows a code only. The page has no storage, no `console`, no network call of its own | `export-page.test.ts` "stores nothing, logs nothing…" (the same source); "exports the key after one prompt…" (no console call; the proof and the `sub` on no screen) |

Known limits, all open while the switch is off:

- **The export's freshness is the page's word**, as for Google and email: the contract and the API see a sign-in.
  Code on the auth origin that can obtain a sign-in proof can obtain the key; the API's export limit (3 an hour per
  path per app) and the `key_exported` row are the same as for the other sign-ins.
- **Any passkey on the device may answer the sheet** (the vault keeps no credential id to name); a wrong one is
  refused after the device answered, with "Wrong passkey." (the Tech Lead's line, 2026-12-11).
- **The device's sheet can't be closed by the page** when the vault session ends while it is up: the export ends at
  once and the late answer is dropped unsent.
- **A backup's export of a passkey wallet** is the backup's own sign-in, never the passkey step (D1045, above).
- **The proof's text is a string and can't be zeroed**; the body's copy is blanked after the login and dropped.
- **The whole stack isn't in the e2e** (the vault's page with a passkey session needs SDK 0.8.0, piece 6-3): the spec
  plays the vault's context, the API and the chain.

### Hana Home's devices and stops (H9, D606–D615; `GET /v1/home/devices`, `POST /v1/home/*/revoke`; live on sandbox-dev since 2026-11-10)

Cross-user revoke is the risk: a Home identity must reach only its own account's shares, consents and email consents.

| Invariant | Enforced by |
|---|---|
| Every row is read and written by the path hash or User ID of the account root that `root.ts` resolves from the verified `(provider, sub)`: the directory's `active` row's account, else the identity's own path. Nothing in a request names a user | `apps/api/src/home/root.ts`; `home-devices.test.ts` "another user's devices never show" |
| A member's account (a root that isn't the identity) is confirmed on chain (`get_identity`) before any stop and before its shared addresses are read; a contradiction falls back to the identity's own rows, no answer refuses the stop (503, nothing written) and lists the devices with no stop and no addresses (D661). A relayed unlink or cancel marks its member out even when the account can't be re-read | `confirmedRoot`, `checkRoots`, `markHintedMember`; `home-devices.test.ts` "a stale directory row", `wallet-directory.test.ts` "marks that member out" |
| A signed-out device's open tab ends at its next share check (`'revoked'`): about once a minute in every app while a session with a share is live in a shown, active tab (the light `POST /v1/vault/share-status`, or a policy app's own `GET /v1/app`, never both), every 5 minutes in an idle one, and at once when a hidden tab is shown again (D662, D680, D681, D684, D690). The check only ends a session, never slides or extends one: no idle-limit activity, no touch (D55, D539); a failure, a 429 or a 5xx is no answer, ends nothing and backs off to 8 minutes (D683) | `shareStatus`, `vault/share-status.ts`, the vault's `armStatusRead`, `statusRead`, `checkShare`; `share-check.test.ts`, `home-devices.test.ts`, `consents.test.ts`, `apps/e2e/tests/home-devices.spec.ts` (three browsers, with and without a policy) |
| An approval-popup signature, and a cached identity token, are given only with a `'live'` answer for the share younger than 60 s (checked first, waited 8 s at most; each read given up at 15 s, so a stalled fetch can't stop later checks; a no-answer reused for 5 s), or, when no answer can be had, one younger than 3 minutes, aged on both the corrected and a monotonic clock; past that they are refused (`share_unconfirmed`) before any popup (D682, D691, D692) | `confirmHolder`, `sign()`, `checkedCachedIdentity`; `share-check.test.ts` "before an approval-popup signature", "a cached identity token" |
| `POST /v1/vault/share-status` answers one bit about a share the caller names by its 128-bit id: the id is the secret (no session proof); the `Origin: VAULT_ORIGIN` check binds only browsers, not a script that sets its own headers. The answer depends only on the share's own recorded origin (`revoked` once the app no longer allows it), never on the caller's parent header. Its own windows a minute: 600 per IP across apps (before any D1 read), then 30 per share; no chain call, one D1 statement, nothing written (D690) | `vault/share-status.ts`; `home-devices.test.ts` "share-status" |
| A stop acts only when the row's path hash (or User ID) is the caller's root's, in its `WHERE` too; another user's id and an unknown id give the same 404 and change nothing | `home/revoke.ts`; `home-devices.test.ts` "another user's … id is 404" (consent, share, email) |
| A member reaches its root's rows; a pending or unlinked member doesn't | the member tests |
| Narrow-only: a stop can end auto-signing or a share, never start one; the vault still needs its sealed consent (D45) | `revokeConsentRow`, `revokeShareRow` |
| A stop reaches an open tab within about 10 s: the vault auto-signs only with an `'active'` status read younger than 10 s, and a stopped consent or a revoked share reads `'revoked'` | `consentActive` shared with `consentStatus`; `home-devices.test.ts` "the vault's next status read says revoked"; `apps/e2e/tests/home-devices.spec.ts` (three browsers) |
| "Active" is never `revoked_at` alone: a 'session'-mode logout leaves it NULL and must read as not active (D534) | `shareLive`, `consentActive`; the D534 test |
| No chain read and a bounded D1 cost: one read for the roots, one batch of four statements a scope, 10 scopes a page, 25 rows a kind a scope (D417) | `home/devices.ts` |
| Partner strings (app names, origins, the policy's label) are data in the API and text only on the page, never a heading; a label that fails the display-safety rule or is over 80 characters isn't shown | `home-devices.ts`, `home-api.ts` `homePolicyLabel`; `home-devices.test.ts` "text only" |
| Nothing logs a `sub`, an id, a path hash, a label, an app id or an address | `home-devices.test.ts` "no sub, id…" |

Residual: a stale `active` directory row (an unlink whose sync failed and whose relayed hint couldn't be written either) still
lets the former member see the account's device list (origins, labels, times), as it sees the app list's addresses, but no
shared address and no stop: those need the chain's confirmation (D661). A found-but-not-yours id costs one D1 read more than
an unknown one (128-bit ids: not usable to find one). A signed-out device keeps its key in memory in a tab already open there:
whoever has the device can still approve and sign there for up to about a minute after the API last said the share was
live (D680, D682), or up to 3 minutes while that device can't reach Hana's API, which someone holding the device could
arrange by blocking it (D682's grace); the confirmation says both. The security review's correction: before this check, a
blocked API meant signing there without limit (a touch's and the policy read's failures were ignored), so the grace is a
strict improvement. A hidden or idle tab keeps the key and reports `logged_in` until it is shown or used (it then checks at
once), its idle limit or a reload, and can complete no signature and hand out no cached identity token meanwhile (D681,
D692); a token already handed out stays valid until it expires. None of this stops a technical holder: the key is in that
tab's memory, and someone with the unlocked device and the browser's developer tools can read it from the vault frame and
sign anywhere; "Sign out this device" closes the ordinary paths, it doesn't revoke the key (moving the funds does). The check
costs one request a minute per active shown tab (12 an hour once idle): 50 active tabs around the clock are 72% of the free
plan's 100 000 Worker requests a day, 500 are 7.2 times it; a light read is 1 D1 statement and 2 rows, no Durable Object
(D684). Shares at a key index other than 0 are invisible to Home (none exist today, D665). Signatures already made stay valid. The consent id now also reaches the Home page's
memory, for the stop; the status read still accepts it only from the vault's origin. The device label is unsigned (D512): the
holder of the session key could name its device anything of the allowed shape.

### Passport Home's ways to sign in (D874; `home-sign-ins.ts`; live on sandbox-dev since 2026-12-01)

Who can open a wallet is what this list shows, and changing it is what it must never make easier. Its only change is
D902's cancel of a waiting link (next section), which needs the same fresh proof the sign-in window's Cancel needs.

| Invariant | Enforced by |
|---|---|
| No way to remove a sign-in, and no cancel without a fresh `link_change` proof of the acting sign-in (a new code, or a new Google sign-in): the sign-in window's banners, D864, D865, and D902's cancel (below), whose one request carries such a proof. A stolen Home session (its key and token) can read this list, which is public chain data, and cancel nothing | `home-sign-ins.ts`, `home-link-cancel.ts`; `home-sign-ins.test.ts` "nothing to press but Show again", `home-link-cancel.test.ts`, `home-sign-ins.spec.ts` (three browsers) |
| A line points to a change only where the contract would allow that viewer (links.rs `cancel_link`, `unlink_identity`): cancel by the waiting sign-in itself or an active one; remove by the wallet's own sign-in or the member itself; never the wallet's own sign-in, so the last way in can't be pointed at. From contract layout v7 (D1013; no change against a v5 or v6 contract, which never sends `retirement` and has no passkey wallet with a second sign-in): in a wallet whose passkey was removed (`retirement.in_force`) the passkey has no row, the root's power is the oldest added sign-in's (retire.rs `acting_root`), the only sign-in left gets no line saying it can be removed (the contract refuses: "A wallet must keep one sign-in"), and no sentence names "the sign-in this wallet was made with"; a removal in force of a sign-in that isn't a passkey, or with nothing left that opens the wallet, or a malformed `retirement`, is a failed read; a provider that hides a removal is a disputed read. A waiting Google account in a wallet made with a passkey keeps the warning "If you didn't set this up, don't add money to that wallet." in the amber box (the sentence that names an email the wallet wasn't made with is not said); D1017's "Only the passkey this wallet was made with can cancel this." comes before it only where `cancel_link` makes it true: no active added sign-in (which may cancel too) and the passkey's removal not in force (`assert_not_removed`), else the warning alone (`cancel_own_warn`; D1023, a test checks every case against the contract's rules); no other dropped line was a warning (a test compares). Branch `feat/passkey-removal-pages` (D1023, not merged): a waiting removal shows its date in the passkey's row, a removal in force (recorded or not) one line with its date and the "move your money" warning, dates in UTC by the notice mail's own rule. Follow-ups: (1) once the passkey is removed the oldest sign-in can remove another, but no window offers it; (2) done in piece 6-6 (D1039): a removed passkey as the viewer is its own state ("Passkey removed on …" and the money warning, no list), and the API's `409 sign_in_removed` reads "This passkey no longer works here" | `mayCancel`, `mayRemove`, `pointerFor`, `signInModel`; `home-sign-ins.test.ts` "who may cancel or remove whom" (cases from `contracts/hana-signer/src/tests/email.rs`), "the contract's own rules" (verbatim lines of `links.rs` and `retire.rs`: the test fails when one changes) and "a wallet made with a passkey" (every viewer and row against the contract's rules, four deliberate faults caught) |
| No one else's address: the only address shown is the one this Home sign-in typed (memory only, masked once the sign-in ends); others are named by kind. Nothing is looked up: the chain holds hashed keys and pseudonymous `sub`s, and no key or `sub` reaches the page's text | `rowName`; `home-sign-ins.test.ts` "named by its kind only", `home-sign-ins.spec.ts` (no `@` in the section) |
| Read only on a press, for the signed-in identity only: two views on each of the two providers alone (`independent()`, D263), 20 s at most; a list only when both answer and agree, else a failed read (never a partial list, never one provider's word, nothing kept); a confirmed list kept in memory for the sign-in; nothing in storage or the address; nothing read once the sign-in has ended | `startHomeSignIns` (`readViews`); `home-sign-ins.test.ts` "reading" and "both providers", `home-page.test.ts` "Ways to sign in", `home-sign-ins.spec.ts` "a failed read" (one provider down) |
| An answer about another identity, or views that disagree (root, member state, keys), or a date past the year 9999 (which the page couldn't write), is a failed read, never a list; texts are text nodes | `signInModel` (`SIGN_IN_MAX_MS`); `home-sign-ins.test.ts` "an answer about another identity", "a date the page can’t write" and "text only" |

Residual: the two providers must agree, so one lying or stale provider can only make the read fail; two that lie alike
could hide or invent a line, but nothing acts on it. The lines that point to a removal can lead nowhere in cases the
sign-in window doesn't ask (an automatic same-address Google link; "That was me", or before D961 "Don't ask again on this device"; the wallet's own
sign-in after the banner's 7 days in a browser where Done was pressed on its quiet line, D875): the lines say so. D875's
Remove past the 7 days is the same proof as within them (the `link_change` "unlink" nonce, a fresh sign-in of the
root's own method, `POST /v1/link/unlink`, the contract's check); the auth origin's `hana.ol.` keys only decide
whether that line is shown in a browser, never what is removed (Done stores one; Remove stores nothing, so a
failed or abandoned removal shows the line again), and nothing new is sent to a sign-in that isn't the
root. Home's CSP, framing refusal and gesture checks (above) cover the
section.

### Passport Home's cancel of a waiting link (D902, D898 option B; `POST /v1/home/link/cancel`, `home-link-cancel.ts`; live on sandbox-dev since 2026-12-01)

The window's Cancel moved into Home for one case: a waiting email or Google account of a wallet on the shared Google
client, cancelled by a Google sign-in that already opens it. Authority is the window's (a Google sign-in over the
contract's `link_change` "cancel" nonce, which the contract verifies) plus Home's live session and three stricter rules.
Nothing about the delay, what a waiting sign-in can do, paths or keys changes.

**The Google sign-in is asked to be fresh, not proved fresh.** The child asks Google for `max_age=0` and the account
chooser, but Google sends no `auth_time` even with `max_age=0` (as for Home's derive and the export window, above and
D604), the page checks `auth_time` only when it is present, and the API doesn't check it at all (nothing to check). So
what holds is: a stolen Home session alone (its key and token) can't make the proof, because the proof is a new Google ID
token over this change's nonce; but anyone who can drive the victim's browser while it is signed in to Google gets one
with one click in the chooser, exactly as for Home's derive and export. No server-side `auth_time` check is added while
Google doesn't send the claim.

| Invariant | Enforced by |
|---|---|
| Only the wallet's own active sign-in can cancel, and only a link that is still waiting: the proof's `(provider, sub)` must be Home's signed-in identity's; the identity must be in the account and active (never the waiting member itself, never pending); the member must be pending in that same account at the epoch the nonce names. The contract checks the proof, the nonce and its own rules again | `home/link-cancel.ts`, `links.ts` `precheckChange` (`activeActor`), `cancel_link`; `home-link-cancel.test.ts` (API: every refusal), `home-link-cancel.test.ts` (web) |
| A cancel can't be forged from another site or replayed: no cookie; `Origin` must be the auth origin; the Home key (in page memory) signs the exact body with a counter used once; the proof's nonce commits to one root, member, epoch and salt, and the first cancel moves the epoch; one relay per proof across isolates and across this route and `/v1/link/cancel` (`link-tokens` claim) | `homeGate`; `home/link-cancel.ts`; tests "the Home gate", "once only" |
| Only the shared Google client: a scope's own client and the exit client (which can't make link changes, D468) are refused, and the client must be admitted for the scope (shared login on). Email Home sign-ins are refused (B+email isn't built) | `isSharedClient`, `checkClientScope`, `google_only`; tests "only the shared Google client", "an email Home sign-in" |
| The page sends nothing it can't account for: the child recomputes the nonce from the root, member and epoch it was given (the action is fixed to "cancel"); the page takes the root and epoch from a fresh read on both providers (they must agree) and refuses unless the row is still waiting and the viewer active; Google's token is checked against Google's keys for that client, that nonce and Home's own `sub` before the one request; the request is never sent twice | `login-page.ts` `checkHomeCancel`, `home-link-cancel.ts`; `login-page.test.ts`, `home-link-cancel.test.ts` |
| Fail closed and truthful: "Link cancelled" only on the route's `200 {result: null}`; "Nothing changed" only for codes refused before the relay or a contract rule that reverted; everything else (no answer, a timeout, an odd answer) is "It may not have been cancelled" with Show again, and the row stays. "Devices … will be asked to sign in again" only when the route says `sharesRevoked: true` (else "… stay signed in until their sign-in ends") | `cancelOutcome`; `home-link-cancel.test.ts` "the API's answer … picks its screen", "Link cancelled says devices …" |
| A refused proof never ends Home's sign-in: the route answers a proof the API can't verify (an unknown key after Google rotates, a forged signature) with 403 and its code, never 401; the page treats a 401 as "Home's sign-in ended" only for Home's own gate's codes (`HOME_GATE_401_CODES`) | `home/link-cancel.ts`; `cancelOutcome`; API test "a proof that isn't genuine …", web tests "a refused proof (403 invalid_token) …", "a 401 that isn't Home's own gate …" |
| A one-relay-per-proof claim is kept whenever the transaction may have run (`contract_rejected`, a timeout), and released only when it certainly didn't, in both orders across this route and `/v1/link/cancel` | `home/link-cancel.ts`; API tests "one relay per proof, Home first / window first", "keeps the proof claimed", "an outcome nobody knows" |
| Partner statements: the ledger writes a Home cancel for Journear's own org as a `scope` row with no app. A partner's statement refuses any row with no app of a scope where the org has no app (deleted ones included), so a mis-set `HANA_ORG_ID` can't bill a partner for others' cancels | `apps/admin/src/statement.ts` `buildStatement`; `test-ops/statements.test.ts` "D902: a Passport Home link cancel …" |
| No partner billed or named: no app gate, no publishable key; the relay's usage event `home_link_cancel` is Journear's own org's (so the nonce check explains the session key's nonce) | `home/link-cancel.ts`, migrations-usage 0011; API test "one event for Journear's own org" |
| Nothing secret logged or kept: no token, `sub`, identity key or path in a log line, an answer or the usage event; the page keeps the proof in memory until the request is sent, zeroes the relay keys and salt, writes nothing to storage or the address | `home/link-cancel.ts`; test "logs nothing of the user"; `home-link-cancel.test.ts` (storage empty) |

Residual: a stolen Home session plus control of the victim's Google session (one click in the chooser) can cancel a
waiting link, which the same
attacker could already do in the sign-in window (and cancelling is the safe side). Two NEAR providers lying alike could
show a wrong root or epoch; the API and the contract refuse a nonce that doesn't match the chain, so the cost is a
refused attempt. Home cancels share the session pool and the account's link-change windows with the window's route;
they are bounded by the pending links that exist (each needed an add, which has its own ceilings).

### Hana Home's email sign-in (H10, D463, D616–D623; `POST /v1/email/home/start`, `home-email.ts`; live on sandbox-dev since 2026-11-10)

| Property | Where |
|---|---|
| The issuer computes every Home token's nonce from typed inputs (the Home key, its end and salt; or the one-use session); the body has no nonce field and takes no other: a `hana-home` token can never carry a client proof's nonce, so an owner can't register `("email", "hana-home")` on a scope with one (H1's condition; the contract's audience-shape rule refuses it too) | `commitment.ts` `homeCommitmentNonce`; `test/home.test.ts` "the client-proof registration attack fails" |
| A Home identity token can never open a session: its nonce is `homeNonce`, whose domain differs from the session nonce's; `POST /v1/home/login` refuses it as the derive's token (`nonce_mismatch`) | `apps/api/test/home-login.test.ts` |
| Only two audiences can be minted: `email:{scope}` and `hana-home` (`TokenAudience`); never one from a request | `handlers.ts` `mint` |
| The gate is the chain's alone (no app, no `IssuerRpc` read): the email exit in force for the identity; the scope's email client, else the email exit, for a derive. A suspended or purged app's users keep the route (D434, D463). The council's emergency removal (D483) stops both at once (the API's `homeAudienceRoute` too) | `homeAudience`; D494 |
| An exit token opens a session for its own user only: `POST /v1/home/login` requires the same `(provider, sub)` as the Home identity, and a Google id equal to an email id is another account | `home-login.test.ts` "email (H10…)" |
| The mailbox limits apply as at any login (the same mailbox windows, domain cap, IP windows), plus Home's own per-IP (3 per 10 min, 10 a day) and per-prefix (50 a day) windows; Hana Home's mail has its own share of the general pool, split 6% for anyone and 4% for returning mailboxes (a code verified within 30 days), so a flood of fresh addresses can't use up the users' part, and half of either part alerts (D628). Residual: in a flood a first-time user can wait until the UTC day ends. No owner path: Hana Home keeps no device ticket (a new one would push out one of the user's devices'), so in a code drain Home's email sign-in waits like any requester (D619) | `handleHomeStart`, `homeBudget`; D617, D619, D628 |
| A removal code from Home (`kind: 'retire'`, D1046) is mailed only to someone signed in to Home as that address, and only while NEAR (both providers) shows that address an active backup of a wallet made with the named passkey at the named epoch, with no removal waiting or in force, in a scope that lists its email client. Every other state is one answer (`409 retire_refused`, one sentence, nothing mailed), after the identity check, so it tells a caller nothing about anyone else's address. The body carries no action, actor or nonce: the issuer fixes `retire-root` and computes the actor from the address's own `sub`, so the code can't be turned into a link, an unlink, a cancel or another identity's request. Read again at `resend` and at `verify` before the code is compared. The requester's IP windows (Home's own too) count before anything is read; the mailbox, domain and Home budget limits are `derive`'s. The mail is the removal code mail without an app's name, and minting sends the removal notices (D1021). Home's email sign-in must itself be in force (the exit list's `("email", "hana-home")`): the emergency removal (D483) stops the code, its resend, its token and the notices. The address and the body's shape are refused before any chain read. The token is for `email:{scope}`, but the app's routes refuse a Home-marked one (`403 home_proof_only_in_home`): it removes a passkey only through Home's route | `handleHomeStart`, `homeRetireGate`, `homeRetireStands`, `homeRetireVerified`; `apps/email-issuer/test/home-retire.test.ts` |
| Only the Home route mints the `home-retire.` `jti`: every other mint's `jti` is 22 base64url characters with no dot, and the claim is inside the signature. The API reads the mark on the removal routes only (Home's requires it of an email proof, the app's refuse it); the contract ignores `jti` (no contract change) | `mint` callers; `@hana-id/core/home` `isHomeRetireJti`; `apps/api/test/retire.test.ts` "an email proof must be one the issuer’s Home route minted" |
| A per-app ("open a wallet") code is mailed only to someone signed in to Hana Home as that address: the issuer checks its own identity token (signature, issuer, `hana-home`, unexpired, issuance purpose `home`, `sub`) | `homeIdentityHolds`; D629 |
| A Home code's route is read before the code is compared (a chain outage or a removed exit never spends it) and before a resend | `handleVerify`, `handleResend`; D668 |
| The email exit reaches any registered scope, one that never had email included; D544's refusal (an identity that never opened a wallet there) is the stop, and only where links are open | D485's note, D667 |
| A phisher relaying a code: the Home mails name Hana Home and the action ("open a wallet … where its private key can be shown"), and say never to give the code to anyone (D620). The per-app code is a fresh proof of the mailbox, unlike Google's per-app step (D604) | `mail.ts` |
| The address is typed into the `/home` page and sent to the issuer only (D230: never through the API Worker); the page keeps it in memory for that sign-in, writes nothing to storage, and no user-directory row is written for a Home code | `home-email.ts`, `home-page.ts`; e2e "memory only" |
| The page's header shows the signed-in address ("Signed in as …", D678) from that same memory: as text nodes only (a hostile-looking address can't become markup or a link), bidi-isolated, never in storage, the URL or a log; gone on sign-out and replaced on another account. Once the sign-in has ended (the "Sign in again" state) the header shows it masked, the first character, `•••` and the domain ("a•••@example.com", D689), while the page keeps the full address in memory for "Sign in again" (D623); signing in again shows it in full; a reload drops it. While signed in, someone who can see the screen sees the address, as they could see it on the code screen before | `home-page.ts` `whoText`, `dom.ts` `addressText`, `maskedAddress`; `home-export.test.ts` "the header names the address", "once the sign-in ends" |
| The page checks an email token's audience, nonce, issuer, `sub` form and expiry before using it (the API checks the signature against the chain's keys); the sign-in ends with the token's expiry when that comes first (an email token's 10 minutes), so the page never shows a sign-in as live that the API refuses | `emailTokenClaims` callers; `HomeIdentity.endsAtMs`; D627 |

### Hana Home's exit-client sign-in (H10, D490, D491, D618, D624; `/home/callback`; live on sandbox-dev since 2026-11-10)

| Property | Where |
|---|---|
| Google answers the exit client only at `{authOrigin}/home/callback` (its only registered redirect URI, a manual deploy-checklist item no code can see); the sign-in child sends the exit client there and no other request ever names that page | `google.ts` `HOME_CALLBACK_PATH`; `login-page.ts` `exitEntry` |
| `/home/callback` relays only for an entry the child stored for the exit client (`exit`, with the client and the nonce), only an ID token whose unverified `aud` and `nonce` are those (else `invalid_response`), never one with a claim outside the allow-list; it refuses a window opened by another site or another Hana page (a missing opener is taken, Google's pages may cut it); `/login/callback` refuses an exit entry | `home-callback-page.ts`; `test/auth/home-callback-page.test.ts` |
| Hana Home uses the exit client for its own sign-in only when no shared client is in force, and for an app only where the API says the coverage is `exit` and NEAR shows the client in force (D490, D618): the exit counter (D487) stays a signal of real exits | `homeGoogleRoute`, `homeExportRoute`, `checkRoute` |
| The exit token's on-chain limits (D486: 30 minutes, 3 uses, no link) are inside Home's session rule (one use, key index 0, 20 minutes) | `toHomeLogin`; the issuer's `homeCommitmentNonce` |
| D490's "exit only where the normal route is gone" is the page's choice alone: the API admits an exit token wherever the contract does (D525), so someone driving the exit client by hand can open exit sessions the page wouldn't and raise the hourly exit counter (D487); the counter is a signal, not proof | D618's note, D666 |

### Hana Home's derive (H3, D520–D529, D540–D543; `POST /v1/home/login`)

A derive with no app gate. What stands in for the app gate is the user's own proof: a fresh Home identity and a session
token for the same `(provider, sub)`, whose nonce commits to this session in this scope.

| Invariant | Where |
|---|---|
| Only the signing-in user can reach their own key: the session token's identity must equal the Home identity's; a token's scope and session come from its nonce; `aud` admits a client only for its own scope or for shared login, and an exit client only here | `apps/api/src/home/login.ts`; `home-login.test.ts` "every refusal" |
| Partner-issued tokens: a partner-held client's token never becomes a Home identity (`homeAudienceRoute`), and as a session token it opens only its own scope (`scope_mismatch` otherwise). `checkClientScope`, which partner logins use, stays closed to exit clients | `home-login.test.ts`; `checkHomeClientScope` |
| Exit sessions respect D486 before the relay: one use, ≤ 20 minutes (inside the contract's 30/3), `link_jwt` refused; the API keeps these on every Home session, not just exit ones | `toHomeLogin` |
| Every limit is counted before anything is relayed: per IP hour (before parsing), per wallet (`sha256(path)`, a member shares its root's bucket), per user (hashed `provider#sub`, hour and UTC day), per env per day (`home_usage`, atomic). A limiter or D1 failure refuses | `home-login.test.ts` "the limits" |
| A standing the chain didn't confirm fails closed (502), unlike a partner login: the per-wallet limit needs the real path (D522) | `home/login.ts` |
| Limits can't be widened by the request: `key_index` is fixed to 0 (a nonzero index would be another path), one derive and a 20-minute cap (D524), no link fields | `toHomeLogin` |
| A derive alone makes nobody one of a scope's users: without a confirmed link or an `active` directory row it writes no row, so no `mine`, no unlaunched apps and no row in the partner's user list (D462, D527) | `home-login.test.ts` "a stranger who derives" |
| `ckd_failed` gives back only the wallet's hour (D528); parallel requests can't pass the wallet window or the daily ceiling | `home-login.test.ts` "parallel requests" |
| A Home derive marks no app as launched and spends no app's quota | `home-login.test.ts` "leaves apps unlaunched" |
| `homeDerivesPerDay: 0` stops every Home derive without a code change (D529) | `home-login.test.ts` "kill switch" |
| A derive by an identity that never opened a wallet in the scope is refused before anything is counted or relayed, so nobody loses a future link and a stranger can't spend the budget (D544; where links are open) | `home-login.test.ts` "nothing to rescue" |
| Where links aren't open, an identity that isn't otherwise known can use only 20% of the day's ceiling, in the same atomic statement as the total (D540). With links open that share is empty: everyone past D544 is known | `countHomeDerive`; `home-login.test.ts` "unrecorded" |
| 80% of the ceiling writes one `home_budget_high` security event a day, counts only, shown and emailed by the admin (D541); no new cron | `noteBudgetHigh` |
| The Home pool's one method and small allowance bound a leaked key or a flood; `deploy-contract` and the watchdog know the pool | `relayer-config.ts`, `scripts/lib/keys.ts`, `apps/watchdog/src/relayer.ts` |
| Nothing logs a token, `sub`, path or path hash; limiter names are hashes | `home-login.test.ts` "never logs" |

### Hana Home's billing and the Home keys' visibility (H11, D461, D585–D599, D605; confirmed by the user 2026-11-10)

| Invariant | Where |
|---|---|
| A Home derive's usage event holds nothing of the user: no uid, no path, no `sub`, no address; only the scope, the paying org, the outcome and the relay's transaction, key and nonce. The usage code never receives the path | `apps/api/src/home/login.ts` (`beginUsage` without `notePath`); `home-login.test.ts` "one event for the partner's org" |
| Who pays is one table (`HOME_PAYER`), read nowhere else; when the hot DB can't say where a scope stands, Hana pays, so a partner is never billed on a guess | `apps/api/src/home/billing.ts`; `home-login.test.ts` "by the single rule", "Hana pays" |
| Capture never decides or delays a derive: with no `USAGE_DB`, a refusing ledger or one without migration 0008, the answer is the same and nothing is read for billing | `home-login.test.ts` "capture off", "a ledger that refuses" |
| A Home derive is billed only for its own transaction, as any event (D321), and only when a Home pool key signed it; an event of any other endpoint carrying a Home key is refused too (D590). A leaked writer credential can't put a session-pool transaction on a partner's Home line, or the reverse | `apps/admin/src/settlement.ts` `poolMatches`; `test-ops/settlement.test.ts` |
| A Home key spending outside the API is seen while usage capture is on: its public key is in `AdminRpc.relayerKeys`, so the daily nonce check reads it and a nonce with no ledger row is `nonce_unexplained`, emailed to the security alias (readiness 7.4a, D591). With capture off the check measures nothing and says so: baselines only, no alert, "not measured" on System status, and `deploy-check` fails a production env in that state (D596) | `apps/api/src/changes/admin.ts`; `apps/admin/src/nonce-check.ts`; `apps/admin/test-ops/budget.test.ts` "the daily nonce check covers the Home pool's keys", `daily.test.ts` "with usage capture off" |
| One bad pool secret can't blind the others: each pool's keys are read on their own, and a key held by two pools takes both out (no relay, no listing) rather than leave settlement's pool check ambiguous (D598) | `apps/api/src/relayer-config.ts` `poolsSharingAKey`; `apps/api/test/home-login.test.ts` "a malformed pool secret", "one key in two pools" |
| The nonce check can't starve the run: at most three keys a run, the rest in later runs, each once a day (D598) | `apps/admin/src/nonce-check.ts`; `daily.test.ts` "a bounded share of a run" |
| Hana's own org can't silently be a partner's: `deploy-check --d1` requires `hanaOrgId` to be an existing internal org, and a statement refuses a Home line for a scope that isn't its org's unless the org is internal (D597) | `scripts/lib/deploy-check.ts`; `apps/admin/src/statement.ts`; `test-ops/statements.test.ts` "a Home line for a scope that isn't the org's" |
| A settlement refusal is final: the event is never read or billed again. So the API is deployed before the admin Worker, and a key leaves a pool's secret only when nothing it signed is left to settle (D599) | `apps/admin/src/settlement.ts` |
| What Hana hands a partner about Home logins holds no pointer to a person: the report and statement line show a count, gas, cost and failure codes per scope (D587), and the partner's ledger rows carry no transaction hash, no request id and only the day (D595; staff's full rows are a separate function the API's database role can't call). This is not anonymity: see the residual below | `usage.org_report`, `usage.org_ledger`, `usage.org_ledger_full` (Neon 0008); `apps/api/test-usage/reports.test.ts` "a partner's rows never point at a Home derive's transaction" |
| The ledger's own rules hold whoever writes: `app_id` is null exactly for owner actions and Home derives, and only login, session and derive events carry a uid | `0008_home_logins.sql`; `test-usage/ledger.test.ts` |

Residual (H11, D595): a Home derive is a public transaction from the Home relayer key, and its arguments hold the scope id
and the user's ID token, as every login's do. Anyone, a partner included, can list a scope's Home derives from chain and
read who made them, without anything from Hana; a ledger row's exact gas would also match its transaction. Hana's own
outputs no longer make that easier, but "a partner can't tell who left through Home" is not a property of the system.

**Open: a partner's Home line can be run up by strangers (review M1; D605: left uncapped for now by the user, 2026-11-10, to settle before mainnet, readiness 1.20).** While an app is
active its org pays for Home logins in its scope (D461). Anyone can make one ordinary login in the partner's app, which
opens a wallet there, and then derive through Home up to 20 times a day per Google account (3 an hour per wallet), until
the env's daily ceiling (500 by default) is used. Each costs the partner about $0.02, so the bound is about $10 a day,
about $300 a month, for the whole env at the default ceiling, reached with 25 accounts; the same flood also uses up the
day's Home derives for everyone (D545). The partner has no cap, no alert and no way to stop it short of suspending the
app. Options put to the user: Hana pays for every Home login; the partner is billed up to a small daily number per scope
and Hana pays the rest, never refusing a derive (the recommended one, declined for now); or a monthly allowance or cap
per org.

Residual (H11): the payer is fixed when the event is written, so an app suspended after its users' derives were recorded
stays billed for them, and a later change of the suspended rule isn't applied to past events (D586). With capture off
no Home row exists, so the nonce check can't tell the API's own Home relays from a foreign signer's; it then judges
nothing and says so (D596), and only the watchdog's allowance and balance alerts watch the keys. A scope's org that changes (a legacy scope assigned to its partner) is billed from the write that follows.

Residual (H3, not closed): "one use" limits derives only. A used Home session stays live on chain for up to 20 minutes, and
the holder of its key can still call what asks only for a live session of an active app in that scope: `POST /v1/identity/token`,
`/v1/wallets/record`, the email-sharing calls, `/v1/mainnet-demo/events`, 'none'-mode `/v1/vault/consents` and
`POST /v1/vault/shares`, each with the app's publishable key, an allowed parent origin and the session key's signature (not for a
suspended or deleted app). It can't derive again. A used-up session looks exactly like a partner's after its login, so it
can't be told apart without a marker read on every partner call (D524 as corrected); the key lives only in the Home page's
memory, whose holder already has the user's key.

About 25 throwaway accounts that each do one partner login count as known and can use up the day's ceiling: a one-day outage
of Home with the 80% alert, no funds at risk (accepted, D545). Filling the 20% share raises no alert of its own (D541's note).
Where links aren't open, a real owner with no row falls in the 20% share (D540). `uid-erase` can miss a member's Home derive under a
different root in another scope if that scope's directory sync also failed (D543). A linked account is counted per identity for the per-user windows (the per-wallet
window is shared). The API can't verify the Home page's `max_age=0` freshness: as for the export window, it is the page's
rule. Cross-client equality of Google's `sub` (D484) remains a live check before the exit client is used.

### Hana Home's app list (H2, D462, D466, D500–D503; `GET /v1/home/apps`)

| Invariant | Where |
|---|---|
| Per-user values (`mine`, `supportId`, `addresses`) are read only by the `(provider, sub)` of the verified Home identity; nothing in the request names a user, and unknown query parameters are refused | `apps/api/src/home/apps.ts`; `apps/api/test/home-apps.test.ts` "cross-user isolation" |
| An identity sees an account's rows only while the directory records it `active`: a cancelled or unlinked identity, or a link still in its delay, sees none of them, a link past its delay counts once the member's login writes `active`, and a member gets its root's wallet | `readOverlay` (`status = 'active'`, D500); the member, pending and unlinked tests |
| Nothing here derives a key or touches a path: the route reads D1 and cached views only | `apps/api/test/home-apps.test.ts` "nothing is derived or relayed" |
| An app with no recorded login is shown only to its scope's own users: strangers can't reach it by the list, a search, a scope id or an app id (D462) | `listingQuery`, `scopeColumns`; `apps/api/test/home-apps.test.ts` "an unlaunched app" |
| Coverage is display only: it picks a route for the page, and the login route (H3) and the contract decide for themselves | `apps/api/src/home/coverage.ts` |
| A `hana_held_clients` row can only mark a client the chain already lists in that scope as Hana's; it grants nothing and has no effect on chain. The CLI checks the chain before writing | `homeCoverage`; `scripts/lib/admin-home.ts` |
| A partner can't remove or hide its app: `home_quiet` is staff only, and the quieter listing still shows the scope to its own users, a whole-name search and its link | `admin home:listing`; `apps/api/test/home-apps.test.ts` "the quieter listing" |
| Partner-controlled strings are returned as JSON data; `sub`, tokens, Support IDs and addresses reach no log line | `apps/api/test/home-apps.test.ts` "no sub, token" |
| The request's cost is bounded (D417, D500): at most 16 `get_scope` reads, stopped at the first failure, so an authenticated user can't turn the list into a chain-read loop | `readScopes`; the budget tests |
| No app a wallet is used on is left out without a word (D922, after PR 150's review): every answer carries 10 apps a scope, and the full answer (`all=1`, only "Show all apps" asks) up to 100 in its own windows (6/min per Home key, 12/min per IP), so the larger read can't be asked for at the list's rate; every scope carries `appsTotal` by the listing's rule (a stranger's count is of launched apps, closed and paused ones included, as the list already shows them to strangers, so it reveals no unlaunched app) and `appsOpen` (not deleted, not suspended). Home's row says "and N more apps"; the wallet's page says how many more and whether some of them have closed, offers "Show all apps", and past 100 says the rest can't be listed. A scope is counted only when it has more apps than the answer carries (one statement for those, a row per app); the rows read are pinned | `scopeColumns`, `countApps`; `apps/api/test/home-apps.test.ts` "an app or origin cap holds", "stops at 100", "a stranger’s count", "what one-scope answers cost D1", "own windows"; `packages/web/test/auth/home-page.test.ts` "D922"; e2e `home.spec.ts` "more apps than the list carries" |

Residual: anyone signed in to Home can list the names and origins of every non-quiet app with a login (D98's directory, by
design) and find a quiet app by its whole name; a coverage badge can be up to about 70 s stale; a compromised API or D1 can show a wrong
Support ID, but no address: Home shows nothing of an address until the wallet is opened on the page, and then only the
one worked out there from the wallet's own key, never the list's, saying so where they differ and reporting it to staff
(D967, "Hana Home's page"). What remains: a compromised API or D1 can hide a wallet's addresses or block the opening, so the
full address never appears; it cannot show one. A stranger sees only apps with a recorded first login (`apps.first_login_at`, D462), so a partner's unreleased app or staging
origin stays out; its own scope's users still see every app of that scope, launched or not, because the directory is per scope.
A quiet scope isn't found by a `scopeId` (they're sequential): its link is an `appId`, 96 random bits
(D502). An `unlink` whose directory sync fails keeps `mine` for that member until the next sync of the account (D500).

### The exit client (H6, D468, D480–D494; contract v4)

| Invariant | Where |
|---|---|
| An exit client in force (`exit_clients`) opens a session in any existing scope, whatever its `clients` and `allow_shared`: the user's own wallet only (`aud` never enters the path, golden tests). It requires the client in force and the scope to exist; nothing else | `sessions.rs` `exit_scope`, `open_session`; `src/tests/email/exit.rs` |
| Only `open_session` accepts an exit token: `exit_scope` is private to `sessions.rs` and `session_scope`, shared by `link_identity`, `cancel_link`, `unlink_identity`, `auto_link` and the shared-client path, is unchanged, and owner auth checks console audiences only. Each of those refuses an exit token | `sessions.rs`; `links.rs`; `registry.rs` `authenticate`; `src/tests/email/exit.rs` `an_exit_token_is_refused_by_every_link_method_and_by_owner_auth` |
| On-chain limits (D486): an exit session lasts ≤ 30 minutes and ≤ 3 uses and can't carry a `link_jwt`. A pending link's member is refused as at any login | `sessions.rs` `open_session`; `exit.rs` tests |
| Adding an exit client waits `governance_delay_ms` (D482) and is public; a removal is immediate and retires the client forever (D483) | `exit.rs` `set_exit_clients`; `registry.rs` `RETIRED_EXIT` |
| Staff add an exit client with `exit-clients:add`, never by typing the whole list into `owner:call set_exit_clients` (D1069): it sends every exit client on chain, in force and waiting, plus the new one, so none is retired by a typo; refused for a client the manifest's `watchdog.pinnedExitClients` does not pin (an unpinned exit client in force makes the watchdog pause the contract), a passkey client other than `hana-home` or with no passkey address in force, a client the **deployed** watchdog does not pin (its `/status` `exit.pinned`; unreadable refuses), while another `set_exit_clients` proposal is open on the council, and a list that changed between the reading and the send | `scripts/lib/admin-owner.ts` `exitClientsAddCmd`; `scripts/lib/admin-test-page.ts` `watchdogExitPins`; `apps/watchdog/src/status.ts`; `scripts/test/admin-owner.test.ts` "exit-clients:add" |
| A council proposal freezes its `set_exit_clients` list and the contract checks no expected list, so the scripts check it: `owner:vote` refuses to approve one whose list leaves out an exit client on chain at vote time (in force or waiting), and `owner:call set_exit_clients` refuses the same before proposing, unless each client to drop is named with `--retire-exit-client` (the emergency removal); a rejection is never refused (D1069). A vote cast outside the scripts (the DAO's own UI, a raw `act_proposal`) is not checked | `scripts/lib/admin-owner.ts` `assertExitListKeeps`, `ownerVoteCmd`, `ownerCallCmd`; `scripts/test/admin-owner.test.ts` "owner:vote and owner:call on set_exit_clients" |
| Exit clients are disjoint from scope clients, shared clients and console audiences, both ways, including pending and retired entries, at `set_exit_clients`, `set_shared_clients`, `set_console_audiences`, registration, propose and execute | `exit.rs`, `lib.rs`, `registry.rs` `assert_client_available`, `assert_not_quarantined`; unit tests |
| A self-issued provider's client must be exactly `{provider}:{scope_id}`, at registration, propose and execute, by provider name (not the on-chain mark), so `("email", "hana-home")` can't be a scope client even with a valid proof or before the exit list is set | `registry.rs` `assert_client_shape`; `src/tests/email/exit.rs` |
| Pause still stops every exit (`verify_token`); no partner method touches the exit list | `issuers.rs`; `src/tests/email/exit.rs` |
| One `exit_session_opened` event per session, carrying an identity key, never a `sub`; an hourly counter in `get_config` for the watchdog (D487), which never refuses | `sessions.rs`, `exit.rs` `ExitWindow`; `apps/watchdog/src/run.ts` `exitClients` |
| The watchdog pins the exit list (`watchdog.pinnedExitClients`, D493): an unpinned client pending pages critical, in force it pauses; unreadable pins page every in-force client (and keep an open alert open) without pausing. The counter pages at `exitAlertPerHour` in an hour, or at 1.5 times it across the current and previous hours together (a burst split across the boundary) | `apps/watchdog/src/run.ts`, `pins.ts`; `apps/watchdog/test/exit-clients.test.ts` |
| An emergency removal (D483) stops Google's exit client and the email Home audience alike: the API's email route also needs `("email", "hana-home")` in force (D494) | `apps/api/src/home/identity.ts` `homeAudienceRoute`; `apps/api/test/home-identity.test.ts` |

Residual: an exit client is cross-scope by design, so a compromised Home page can reach every user who signs in there (the
spec treats the auth origin as the trust root; D484's client adds no boundary). A stolen email signing key already forges
logins, and the exit extends that to scopes that dropped their email client (D485): custody and a second signer are the
defence. The counter and event detect a mass burst; they don't stop one, and the alarm doesn't catch a slow harvest paced
under it (D493: 14 sessions an hour reach neither 20 in an hour nor 30 across two, over 300 a day with no page; the events are
the record for anything slower). Anyone with a Google account can move the counter by opening sessions on their own identity,
paging every hour or masking a real burst, so it is a signal to investigate, never proof: the playbook says to read the events,
and the level (20, provisional) needs raising once real traffic is known. A retired exit client stays accepted for up to 60 s
on an isolate. Exit never reaches scopes that don't exist, and a partner can't remove or exclude it (tell Enterprise partners
plainly, readiness 9.12).

### Wallet fingerprints on chain (D982 piece 2; layout v5; on sandbox-dev's contract since 2026-12-09)

`contracts/hana-signer/src/fingerprints.rs`; unit tests `src/tests/email/fingerprints.rs`, sandbox tests
`contracts/integration-tests/tests/fingerprints.rs`. Nothing calls it yet; it needs a governed upgrade.

| Invariant | Where |
|---|---|
| **Not an address input.** The contract never sees an address or a salt and never reads an entry back into a path, an account, `opened`, a session's use count or an MPC request; no path, key or address changes | `fingerprints.rs`; tests `a_write_changes_nothing_about_the_next_derive_its_request_or_the_session`, `after_the_v4_to_v5_migration_sessions_derive_the_same_paths_revoke_and_write` |
| **Written once.** Under (identity key, `key_index`, generation, derivation version) each chain has at most one entry, never changed or deleted; a write with other bytes changes nothing and emits `wallet_fingerprint_refused` (the alarm a later piece wires up) | `record_wallet_fingerprints`; tests `a_used_live_session_records_each_chain_once…`, sandbox `a_sign_in_then_the_write…` |
| **Only a session on the path writes it**: live (not revoked, not before `sessions_valid_from_ms`), unexpired, used at least once, and its key's Ed25519 signature over session_message(0, payload); the payload carries this contract's account, the session's stored path and the contract's own generation, all supplied by the contract, so a signature can't be moved to another wallet or deployment | `record_wallet_fingerprints`; tests `a_signature_for_another_deployment_or_path_is_refused`, `the_session_checks_in_order…`, `a_session_on_another_key_index…` |
| **Domain separation.** The payload's prefix `hana-id-wallet-fp-v1:` differs from every other payload a session key signs; counter 0 is never accepted by `derive_key` or `revoke_session`, so a write signature can't spend or revoke a session, and no other signature can be a write | test `signatures_made_for_other_purposes_…`; piece 1's prefix-free scan |
| Fixed lists: generation is the contract's constant (1), derivation versions [1] (never 0), chains `stellar`, `evm`, `near`, 1 to 3 entries in that order; changed only by an upgrade (no owner method) | `assert_entries`, `assert_derivation_version`; tests `every_in_order_subset_is_accepted…`, `entry_counts_names_and_repeats_are_refused` |
| Pause refuses the write; the views always answer | `assert_not_paused` |
| A small-order or non-canonical Ed25519 key is never a session key (refused where a session is opened and at every session-key signature check) or an updater key (D987), since NEAR's `env::ed25519_verify` alone accepts the identity point with a trivial signature | `sessions.rs` `ed25519_key_is_weak`, `governance.rs` `install_updater_key`; tests `src/tests/weak_keys.rs`, sandbox `small_order_and_non_canonical_session_keys_are_refused_and_were_accepted_by_v4` |
| A sponsor's write costs it no storage (the contract pays 211 bytes per wallet path, once); any other caller pays what it adds | `charge_storage`; test `a_direct_caller_pays_exactly_the_bytes_added_and_a_sponsor_nothing` |
| Events carry the identity key in hex, never a `sub`, a path or an entry, and are logged only after the storage charge (the call's last check), so no `wallet_fingerprint_recorded` / `_refused` names a write that failed (NEAR keeps a failed receipt's logs; consumers still read successful receipts only) | `fingerprints.rs`; tests `no_event_is_logged_for_a_write_the_storage_charge_refuses`, sandbox `a_sign_in_then_the_write…` |
| An all-zero entry is refused, so an unset buffer can't take a chain's only slot | `assert_entries`; test `entry_counts_names_and_repeats_are_refused` |

Residual, by design (spec "Threat model additions for B"): the first accepted write wins. A session whose MPC call
failed (used = 1, no key delivered) can still write (pinned by a test), and so can a linked member's session for the
account root's path and an exit session. Whoever holds a live, used session key for a wallet, which today means the
user's own vault or code running in it, can write that wallet's entries before the real vault does: what is written
is then wrong for good under generation 1, and the defence is the later pieces' mismatch handling and the generation
raise by upgrade. Entries are never deleted, so a dropped B leaves them (32-byte hashes that say nothing without their
salts) locked in the signer account until an upgrade removes them. See also the known open issue "NEAR's Ed25519
check accepts small-order keys" (D987, fixed in this build).

### Auto-approve consents on the server (H4, H5, D45, D98, D465, D510–D513, D530–D535; live on sandbox-dev)

The server's record of a consent, so another device can see and stop it. **Narrow-only:** a row can stop auto-signing, never
start it: the vault still needs the sealed consent the user's guarded Allow created.

The vault's side (H5, `packages/web/src/vault/vault.ts`, `auto-approve.ts`, tests `packages/web/test/vault/consents.test.ts`,
`legacy-consent.test.ts`):

| Invariant | Where |
|---|---|
| Register before use, fail closed (D98 item 13, D530): on Allow the vault makes a random 128-bit `consentId`, records the consent on the API, and only then seals it into the record. Any refusal or network failure stores nothing and grants nothing: `hana_requestAutoApprove` answers `api_unavailable` with `data: {granted: false, reason: 'consent_not_recorded'}`; a covered request goes on to the approval popup. D1064: the vault waits at most 15 s for a register call (`CONSENT_REGISTER_TIMEOUT_MS`; the call is left to finish, so a late success is seen) and its outcome then counts as unknown: nothing stored, the same refusal, and the consent revoked at once, again after 30 s, 60 s and 120 s while a revoke fails or finds nothing to stop, and again if the call still succeeds. Each revoke holds the per-app lock for at most 6 s; four tries at most; at the session's end the timers are cleared and each consent not yet stopped gets one last revoke (outside the lock, not waited for); a failed revoke is logged and changes nothing. The consent window says "Allowed" only after the register and the store succeeded, "Not allowed" otherwise | `registerConsent`, `registerWithin`, `revokeUnconfirmedConsent`, `revokeUntilStopped`, `lastConsentRevoke`, `askConsent`, `errors.ts` `consentNotRecorded` |
| A stale counter is retried once with the API's `expected`; a repeated id (`409 consent_exists`) is not, and is told apart by its code (never retried with a new counter). `503 session_not_visible` retries three times, honouring `Retry-After` (bounded 1–5 s), then fails closed; `429 too_many_consents` and everything else fail closed at once, with no retry | `serverConsentCall`, `registerConsent` |
| The consent's end is bounded by the share's absolute end the API last said (create or unlock), so the Allow's end matches the API's `bad_expiry` rule (D513); the Allow's digest covers that end. If the app lowered its session TTL while the tab was open, `bad_expiry` carries `maxExpiresAtMs`: that Allow fails closed, never silently shortened, and the next one asks for the capped end (D535) | `askConsent` |
| A `410` on register ends the session as a touch's does (D537), except for a session with no share answered `reason: 'unknown_share'` (its share was never made, or the app switched to `'session'` while the tab was open), which fails closed and keeps the session. `hana_requestAutoApprove` doesn't answer `granted: true` for a consent it can't confirm (D538); a dormant session still answers from its last known consent, since it must not wake to answer | `askConsent`, `requestAutoApprove` |
| Under the lock, right before signing: the policy must still be the one in force and confirmed within 10 s, and the consent's status too. The status is aged by the larger of the corrected clock and a monotonic timer, so a device clock going back or a device sleeping can't stretch the 10 s, and the policy's own check is aged the same way (D532). Raw signing's and the mainnet demo's 10 s checks still age on the corrected clock only; both kinds of request always go to the approval popup, never auto-signed | `tryAutoSign`, `consentConfirmed`, `policyFresh` |
| An auto-signature doesn't refresh the share's server idle timer or its last-use times; only a signature a person approved in a popup does (D55, D539). A session that only auto-signs reaches `idle_until`, its consent reads `revoked`, auto-signing stops and the session ends, so a page can't keep a share alive with no one present. On the default limits (D967) `idle_until` is the share's absolute end from the start, so the person check has its own stored time (D971): a consent reads `idle` once nobody has pressed anything for that sign-in for 2 hours (or the app's idle limit, if shorter); nothing is auto-signed under it then, and each request is asked in the approval window until a person approves one (the Tech Lead's decision of 2026-12-07: the session no longer ends). A sign-in that isn't saved (`'none'`) gets the same rule from its tab's own memory of the last press. A quiet tab's wake, a page load and a covered request move none of these: "How long a browser stays unlocked", "Auto-approve needs a person every 2 hours" | `tryAutoSign` (no `maybeTouch`), `consentStatus`, `personRecent`, `confirmConsent`, `personHere` |
| Daily limits bind under parallel requests: with no record to lock (`'none'` mode), consent work runs one at a time per session (D536). A session that ended while waiting is never read as tampering, and nothing is sealed under its zeroed PRK | `withConsent` |
| A consent id never leaves the vault for the partner page: port results and events carry no id; it travels only to the API (signed body, or `x-hana-consent` from the vault's origin) and, sealed, in the record | `vault.ts`; `consents.test.ts` "never sees a consent id" |
| Auto-signing needs the sealed consent and an `'active'` answer for that very consent asked within 10 s, checked under the per-app lock, on the consent read there (D465, D532). The register's 201 counts as that answer. No new polling: the existing `GET /v1/app` read carries `x-hana-consent` | `confirmConsent`, `tryAutoSign` `consentConfirmed`, `applyServedConsent` |
| `'revoked'` and `'unknown'` clear the local consent and send that request to the popup (no consent screen); an open tab stops auto-signing a revoked share within about 10 s, and the 60 s background read clears it with no request. A failed read, or a read with no `consent`, or a value of another shape, is no answer: no auto-sign, the consent stays, the request goes to the popup and auto-signing resumes once a read answers `'active'` (D532) | `confirmConsent`, `dropEndedConsent` |
| A read can't clear a newer consent: every answer is applied only to the consent it named (a read sent before a newer grant is ignored for it, compare by id); a read in flight for another consent is let finish and a fresh read made. A read can't race the register: the id exists only after the 201 | `applyServedConsent`, `confirmConsent` |
| A consent stored before H5 (no id: never on the API, so it can't be stopped from another device) is never honoured: it is dropped from the record at its first read and the user is asked again (D531) | `withConsent`, `consentActive` |
| Revoke paths: `hana_revokeAutoApprove` and "Stop auto-approving" clear locally first, then send a best-effort revoke, only for a consent this tab holds (no local consent, no server call, whatever the page asks); a dormant session's sealed consent is deleted without unlocking; a `'none'`-mode logout or new login sends the revoke; a `'session'`-mode logout or new login relies on the share's revoke, which ends the consent server-side (D534) | `revokeAutoApprove`, `revokeDormantConsent`, `logout` |
| The partner-set policy label is rendered as text only: every string goes through `textContent` (the consent and approval screens, the launcher flash), never markup | `packages/web/src/auth/dom.ts`, `render-consent.ts`, `launcher.ts`; `dom.test.ts` |

A vault build from before H5 still open in a tab keeps its old behaviour until reload (D531): it can auto-sign under a legacy
consent or write one unregistered. Such a consent is dropped the first time a current vault reads the record.

The API's side:

| Invariant | Where |
|---|---|
| Registering or revoking needs an Ed25519 signature by the session key over the vault message (`hana-id-vault-v1:`, this signer, this app, the share id, the counter, the payload), and the session key is held only by the vault: a partner page can't produce one | `apps/api/src/vault/consents.ts`, `vault/message.ts`, tests `apps/api/test/vault-consents.test.ts` |
| Single use and fresh. `'session'` mode: counter = stored + 1 on a live share, moved in the same D1 batch as the write (a replay changes nothing). `'none'` mode, with no counter in its message: the `consent_id` primary key, the row kept until the consent expires, and `expiresAtMs` must be in the future (D510). Revokes are idempotent | `consent-store.ts` `registerConsent`, `revokeConsent`, `pruneConsents` |
| A consent is bound to its session and account: `path_hash` comes from the share or `get_session`, never the caller; `partner_origin` is the gate's parent; `label` is the policy's, from the server | `consents.ts` `registerRequest` |
| Reuses the identity token's checks: `checkShare` (share of this app and parent, live, the app keeping logins; a share in another app of the scope refuses, D178) and `checkChainSession` | `identity/token.ts` |
| `policyId` must be the app's policy in force; `expiresAtMs` is after now and at most the share's capped end, or the chain session's expiry in `'none'` mode | `registerRequest` |
| Another user's or another app's consent is unknown: every read and write is scoped by `app_id`, and a revoke needs that row's own session key and share (the same `404 unknown_consent` either way) | `consent-store.ts`, `consents.ts` `revokeRequest` |
| At most one active consent per session key, in the same transaction, and enforced by a partial unique index | `registerConsent`, migration 0017 |
| Only a signed request spends a consent's 10/min window (the signature comes first, the per-IP limit before it caps signature checks), so nobody can burn a user's window with unsigned requests (D510) | `consents.ts`; `vault-consents.test.ts` "a bad signature does not spend the window" |
| A `'none'`-mode register costs at most one `get_session` read (a throwaway key can't drive a retry loop) and an invisible session answers a retryable `503 session_not_visible`; at most 20 rows per session key (D1 write cost, D513) | `consents.ts`, `checkChainSession`'s `singleRead`, `consentRowsForKey`; `vault-consents.test.ts` |
| The status read (`GET /v1/app`'s `consent`) only for `Origin: VAULT_ORIGIN`; keyed by a 128-bit id only the vault and the API know; one D1 statement, uncached; a dead share reads `revoked`, a D1 failure leaves the field out, never `unknown` (D511) | `handlers.ts`, `consent-store.ts` `consentStatus` |
| The device label is not signed: at most a cosmetic line shown back as text, shape-checked, dropped when odd, deleted with the share (D512) | `vault/endpoints.ts` |
| Nothing logs a consent id, a session key, a path hash or a body (`x-hana-consent` and `consentId` are redacted field names too) | `log.ts`, `consents.ts` |
| Pruned hourly under `isHourlyRun`, no new cron (D417); shares keep their tombstones (D178; 7 days since D1008, 24 h before) | `vault/cron.ts`, `pruneConsents` |

A compromised API or D1 can hide consents, report `active` for a revoked one (as it can serve a removed policy, D62) or
`revoked` (denial of service), or lift a revoked consent's row; it can't create a consent the vault would honour or sign.

### Instant sign-in: the API (D982 piece 3; `apps/api/src/fingerprints/`; migration 0040; live on sandbox-dev since 2026-12-09, behind its switch)

docs/instant-signin-spec.md has the design and its threat model; docs/api.md "Instant sign-in" the routes. What the API
holds to:

- **Who sees early addresses (D988 point 1).** With the env's switch on, Journear's own sign-in window checks and shows
  early addresses for every app (GET /v1/app `instantSignin`); a partner's page gets them only from an app that opted
  in (`earlyAddresses`). A discard report from an app that hasn't opted in is impossible and is refused quietly; a
  withdrawal claiming `sentToPage` from such an app is still applied (a real wrong address is never dropped), with
  `sentToPage` read as false and the claim logged.
- **Off by default, in three layers.** The env's switch (`env_settings.instant_signin`, absent = off, failing closed
  to off; read fresh by the lookup, confirm and discard routes and GET /v1/app, and at most once per 10 s per API
  instance by the wallet record, so an off switch costs the record no extra statement), each
  app's `early_addresses` (0 for every app), and the contract: on a signer
  before v5 the API writes no row, confirms nothing and sends no transaction for instant sign-in. Only staff turn the
  switch on (`instant-signin:on`, an audit line each, refused while a row is `disputed` or the contract lacks the
  views; the check is part of the write, so a record disputed in between leaves nothing written); the API only ever
  turns it off. With it off, the wallet record, GET /v1/app and every existing route answer exactly as before (tests in
  `apps/api/test/instant-signin.test.ts` "switch off"). GET /v1/app also loads on a D1 without migration 0040 (not
  applied yet, or restored to before it), with early addresses off; any other read failure still refuses.
- **Known and accepted: the lookup tells anyone whether the env's switch is on.** With it off the lookup answers
  `{known: false}` before checking the token, so a stranger can tell "off" from "on" by the answer's timing and shape.
  That reveals one bit per environment, no user's data, and spares the token check while off.
- **Nothing the API stores decides a key or an address.** A record is a display aid: the vault shows it only after
  checking it against the entry on NEAR, and the key it derives at every sign-in decides. A partner page gets a chain
  early only when its record is `confirmed`: a later, different full sign-in (not the writer's session, opened after
  the record reached the chain, having looked the record up itself within the last 10 minutes, so an old session's
  unlock can't confirm) derived the same address. "Opened after the record reached the chain" compares two chain times
  (the block time of the session's opening, and of the final block whose view showed the entry), so no server clock is
  involved; rows made before this was built carry the API's own clock, within about a second, inside the rule's 5 s
  margin. Every rule is checked
  against the chain or the API's own records, never a path, user or address taken from a body.
- **Signatures before cost.** Every vault route verifies the session key's signature over its own domain-separated
  message (core `messages.ts`, tested prefix-free against every other `hana-id…` text and every contract message)
  before any chain read, budget or D1 write; the lookup also checks the token and that its nonce is this session's.
- **A passkey proof in the lookup (D1088).** Taken only with passkeys on in the env and the app signing in by passkey.
  Its form, this app's passkey audience, its expiry and its nonce (this session's) are checked with no chain read;
  then the session key's signature over the lookup; only then the proof is verified as `/v1/login` verifies it (the
  passkey settings, an ordinary proof's record on both RPC providers agreeing). A copied proof (public in its sign-in
  transaction) is worth nothing without the session key its nonce names, and costs no chain read. A passkey whose
  removal is in force or due in the scope (read on two providers, agreeing; unread counts as removed) gets `{known:
  false}`. `/v1/login`'s per-app passkey stop (it exists for a verifier that accepts what the contract would refuse,
  and the lookup has no contract behind it) and the address's block after a verifier mismatch apply too, before any
  chain read; each, and a read of either that fails, is `{known: false}` (no "paused" or "rate limited": it tells a
  caller no more than a wallet with no record). A registering proof (a sign-up: no record, no wallet) is `{known:
  false}` right after the session signature, before any chain read or budget, since a fresh key is a free identity
  and the lookup has none of `/v1/login`'s first-time caps. The budgets, the path from the chain and the rows rules
  are the token's, unchanged. Tests: `apps/api/test/passkey-lookup.test.ts`.
  The one exception is the write, whose signed message names the session's path, which only the chain has: it reads the
  session first, once, with no retry (an unknown key costs one read), then checks the signature.
  None spends the app's vault quota (anyone could spend it before proving anything); each has its own per-session-key
  limit counted after the signature, and the routes have their own per-IP bucket, apart from the vault's, so a real
  sign-in behind a shared IP is never slowed by them.
- **The write spends Journear's gas only on entries Journear worked out itself** (`POST /v1/wallets/fingerprints`,
  `apps/api/src/fingerprints/write.ts`). The API relays `record_wallet_fingerprints` only after recomputing every
  entry from its own row (the row's address and salt, the session's path from the chain), so the relayer's gas and the
  contract's storage can't be spent on junk through the API (a direct caller of the contract pays its own); one wrong
  entry refuses the whole request, since the signature covers all of them. It reads the view first (an entry already
  there costs no transaction), relays nothing while the contract is paused, relays at most 3 times per session key,
  ever, and sets a row's writer once. **Rows follow the final chain only:** the view is read at final finality, and the
  relay's own answer (at optimistic finality) marks nothing: the rows are marked from the final view read again
  afterwards, so a block that is reverted never leaves a row `on_chain` with nothing on chain. A `pending` record
  reported wrong is remembered with its address, so a write already in flight for that address can't bring it back;
  the API's own later relay for the chain clears it first, so a re-record proven by a later sign-in is never withdrawn. Every shape
  the contract refuses is refused before sending. **No transaction that the keys can't make:** before each relay it
  checks that every session-pool key may call the method (`view_access_key_list`); until a person has re-added the
  keys with it (`deploy-contract <env> --yes`), it sends nothing, so no request is lost to a key's refusal and no nonce
  is spent. Entries already on chain with other bytes mark the row `refused` with one `fingerprint_conflict` alert per
  wallet and chain (at most 10 per scope and hour, then one summary); the chain's first entry is never changed (the contract's rule), so a poisoned entry costs that
  wallet its early display for that chain at this generation, nothing more.
- **The lookup reveals nothing to a stranger.** Every "no" after the signature is the same `{known: false}`. Its
  budgets (per identity, per app, per session key) answer "no" rather than 429. The identity budget counts by the
  wallet's path, so a member wallet's lookups count against its root (one person can't multiply it with members). The
  app's budget alerts once per app and hour, the identity budget once per env and hour (with no app, since one person
  may sign in through several), the session-key budget never (a log line). **A token for another client costs the
  person it names nothing.** Google's `sub` is the same across OAuth clients, so anyone running a "Sign in with Google"
  site holds validly signed tokens of its users, with its own `aud` and any nonce; such a request passes the
  signature and is refused by the audience check, before any budget, as it always was: it never touches the
  identity's limiter object (no count, not even for a moment, and nothing in its answer's timing depends on that
  object). Since 2026-12-09 (D982's dated line, after PR 272's security review) the identity budget is asked beside the
  audience and chain-gate reads only when the audience is already known good without a chain read: the token is a
  Google token for the app's own web client, or this Worker instance holds an unexpired `scope_for_client` answer
  naming the app's scope for it. Such a token is the signer-in's own (only that client's own sign-in can mint one
  with a chosen nonce: only the origins and redirect URIs registered on that Google client receive it, the partner's
  pages and Hana's auth pages, where the token stays in the vault; its owner, the partner, could do so only for its own
  users in its own scope, whose lookups it can already make), so the chain gate's refusals that can still follow (paused, a key not yet on chain, a failed
  read, an app row whose client the chain no longer lists) are nobody else's to cause; the refusal is answered at once
  and the count, if it was taken, is given back in the background (`waitUntil`, registered before the first wait, so
  a dropped connection can't skip it; only when it counted, only in its own window; a failed give-back leaves it:
  stricter, never looser). The app's budget is asked beside the session-key count (a D1 read that counts nothing),
  only after the audience, the chain gate and the identity budget passed, so an account past its budget still can't
  use up the app's. The path's `get_identity` read still comes after 5b and step 6's three budgets (identity, app, session key). **The rows beside the path
  (2026-12-09).** The D1 read of the wallet's rows starts beside that `get_identity`, at the same point (after 5b and
  step 6's three budgets: identity, app, session key), for the wallet the token's own identity roots: its user id is
  worked out from the verified token with the directory's key, never taken from a directory row. A request one of
  those three refuses reaches neither read. The fourth budget, a member's root's in step 7 (`pathBudget`), needs the
  path, so it is judged after the rows read has started: a member whose root's budget is used up costs one D1 read,
  behind the token identity's own 30 an hour, the app's budget and the session-key count (accepted by the Tech Lead
  on 2026-12-09: "just accept the one small lookup case"; D982's dated line). The rows
  are answered only when the chain's path gives that same user id (an identity on its own path) and the read started
  no more than 1 s (`EARLY_ROWS_MAX_AGE_MS`) before the chain answered; a member's rows are its root's, read after the
  chain as before, and its own wallet's rows are dropped without being looked at. So the path and the wallet answered
  are the chain's, as before. Two things differ, both small: an answer's rows can be up to 1 s older than before (a
  record withdrawn in that second can still be answered once; the vault's own comparison at the end of the sign-in
  still discards it), and a request refused after the budgets (an unread path, a pending member, a member whose root's
  budget is used up) has made one D1 read it did not make before. **The warm reads (D979's rule, as
  `/v1/login`).** `get_config` and `get_issuer("google")` take nothing from the request, so they start before the
  token check, never earlier than `/v1/login` starts them: only past the vault gate (the app's key, the app active,
  the vault's origin, an allowed parent page), the per-IP limit and the body's shape (as `/v1/login`), and also only
  with `issuedAtMs` fresh and the env's switch on, for a token that looks like a JWT naming a key (`get_issuer` only
  when its unverified `iss` is Google's). Each starts only when the instance holds no unexpired answer (60 s) and none
  is in flight, so requests that then fail the token or the signature cost at most one read of each view per instance
  a minute (more only while the node fails, a failed read caching nothing, as for `/v1/login`). Reads that take
  request input (`scope_for_client` with the token's `aud`, `get_identity` with its `sub`) still wait for the
  signature, and `get_identity` for every budget. The answer
  (addresses and salts) goes only to the vault's origin and is never logged.
- **Withdrawals can't be turned into a weapon at scale (decision 19 as decided in D986).** One report costs one
  wallet its early display for one chain (anyone with a live session on the wallet can send one: the design's accepted
  cost). A `pending` row (nothing of it on chain) is simply deleted and made again by the wallet's next proven record.
  Only established records (`on_chain`, `confirmed`) count, each wallet once, per scope and hour, and every measure
  counts distinct wallets, never requests; "looked up" counts only wallets whose lookup returned an established
  record (a lookup that found nothing needs only a fresh token, so it counts for nothing):
  - **Held reports, per scope.** Past max(5, 1% of the wallets looked up in the scope) reporting wallets, each later
    report there turns only **its own record** `disputed` (recoverable by staff) and staff get one alert. Lookups and
    confirms go on for everyone else, so an abuser can only take away their own early display.
  - **Every scope's reports are held** (no switch-off) once reports are held in 2 scopes within an hour: each later
    report anywhere disputes only its own record; lookups and confirms go on; one alert. Before any hold starts, up to
    max(5, 1%) reports per scope are final (the residual).
  - **The env switches itself off** only when 3 scopes in the same hour each have at least 50 wallets looked up
    (with an established record), at least 2 reporting, and reporting at least 10% of those looked up. For this rule
    only, a report counts only when the reported record had been on chain for at least 24 hours (decided 2026-12-09,
    D986; `fingerprint_withdrawals.spike_counted`, set when the report is logged): the holds above count every
    established record's report, whatever its age. Staff can always switch it off by hand.
  - **What an attacker needs now:** extra lookups, and lookups that found nothing, change nothing. In quiet scopes
    about 50 wallets of their own with established records (each a full sign-in and a relayed write) in each of 3
    scopes, all looking up within an hour, 5 of each 50 reporting. In scopes with real traffic, real lookups fill the
    floor, so they need only 10% of a scope's established-wallet lookups as reporters (5 accounts in a scope with 45
    real ones), in each of 3 such scopes: the same signal a faulty release gives. One account in many scopes, a handful
    of accounts in three quiet scopes, or 45 throwaway accounts' empty lookups can't trip it (tests in
    `instant-signin.test.ts` "held reports").
  - **A one-time day of preparation, not a slower repeat (D986, decided 2026-12-09; corrected after review the same
    day):** the 24-hour rule removes the cheapest attack (reporting wallets only minutes old) and forces a day of
    preparation, once. It does not slow repeats: an attacker who ages a pool of wallets in advance can switch the env
    off again each time staff switch it back on. Each round uses up about 15 day-old reporting wallets for good (5 per
    scope × 3 scopes; as few as 5 identities, since one identity has a separate wallet in each scope; their records
    end `withdrawn` or `disputed`). The ~45 quiet wallets per scope (~135 in all) are reused every round: a wallet
    counts as looked up once its record is on chain and it makes a lookup, which needs only a fresh login token and a
    session key it makes itself (no session on chain). With email sign-in and a catch-all domain new identities cost
    close to nothing, so the bound on repeats is how fast the attacker makes identities, a day ahead. A round with
    younger records only raises holds and alerts, as before.
  - **Accepted blind spot (D986, 2026-12-09):** in the first day after an env's first records, no report counts towards
    the switch-off: a faulty release then is held and alerted, not switched off, until staff act. Later, a faulty
    release reports returning people's records, which are older than a day, so it still trips the rule.
  - **Accepted cost (D986):** in a quiet environment a faulty vault or Home release is held and alerted, not switched
    off automatically, until staff act; records already `confirmed` keep being shown until then. Held records are
    recoverable (`instant-signin:resolve-disputed`; restoring never puts a record straight back to `confirmed`: it
    returns to `on_chain`, and a later sign-in must confirm it again). Restoring is only for a rolled-back faulty
    release: reports made on purpose are resolved as `withdrawn`, so the same wallets can't hold the scopes again.
  - **Count and decide are one step** (one D1 transaction), so a burst of reports at once can't slip past the
    threshold; a report that loses a race with a confirm is read again and applied (3 attempts in all; a report lost
    after that is logged at error level). A staff release is remembered, and the rule counts only reports made after
    it, so switching on again within the hour isn't undone by the hour's earlier reports.
  - **Alerts are capped:** per-wallet mismatch alerts stop at 10 per scope and hour, then one summary; pending-row
    reports alert once per scope and hour past 20.
  - `withdrawn` has no way back but a new generation (decision 3: no staff restore of a withdrawn row); `disputed` rows
    go back to their prior state or on to `withdrawn` only by a staff command with an audit line.
- **Salts (decisions 5 and 6).** Worked out from one secret, so a lost row is rebuilt and a restore loses no salt; the
  price is that the secret is as sensitive as the directory (the compromise table above). Each row keeps its own salt,
  so a new key is used only for rows made afterwards: after a leak it is replaced at once (`env-secrets … --yes
  --replace-salt-key`; refused without the flag), which protects every later record; what is already on chain stays
  testable with the old key for good, and a row rebuilt after a D1 loss gets a new salt and ends `refused` (only a new
  generation gives every wallet a fresh record). Salts reach only the vault. A partner with its own Google client can get its users' salts, which is
  less than the keys it can already derive.
- **The table guards itself (migration 0040's triggers):** a row that ever left `pending` can't be deleted (nor
  wiped by `INSERT OR REPLACE`), and `on_chain_at`, the writer and the confirmer are fixed once set, so a stray
  statement can't rewrite a record's history.
- **Discard reports** count only chains the lookup answered `confirmed` (the only ones ever sent to a page), so a
  lookup that found nothing backs none; the reason is one of a closed list; the alert budget is per app, so one app's
  reports can't bury another's.
- **Alerts and logs.** Five new `security_events` kinds (`fingerprint_mismatch`, `fingerprint_conflict`,
  `fingerprint_withdrawals_held`, `lookup_budget_exhausted`, `early_addresses_discarded`), each with a playbook, each
  deduplicated by a fixed id and never carrying an address, a salt, a token or a `sub` (the mismatch alert carries the
  wallet's Support ID, as Home's mismatch alert does). Request logs carry the app, the outcome and a code only.
- **Retention.** `wallet_lookups` and `fingerprint_withdrawals` are deleted after two days (the hourly cron);
  `wallet_fingerprints` rows stay as long as the wallet (addresses the directory already holds, plus a salt).
- **A trail outside the database:** every withdrawal or dispute logs one `fingerprint_withdrawal_trail` line (scope,
  Support ID, chain, outcome; never an address or `sub`), at most 200 per scope and hour. **After a database restore**,
  staff stop sending first (`instant-signin:stop-sending`: confirmed back to on_chain), then replay the trail's
  withdrawals made since the restore point (`instant-signin:replay`), before turning it on again (playbook
  `instant-signin-after-restore`).


### Instant sign-in: the vault's record write (D982 piece 4c; `packages/web/src/vault/early-write.ts`; live on sandbox-dev since 2026-12-09, behind its switch)

What the vault holds to when it writes a wallet's fingerprint records (`architecture.md` "Instant sign-in: the vault's
early check", "The record write"; tests in `packages/web/test/vault/early-write.test.ts`, `early-signin.test.ts` and
`early-login.test.ts`, end to end in `apps/e2e/tests/instant-signin.spec.ts`):

- **Only the key's own addresses.** An entry is computed only for a `pending` row whose address equals, exactly and
  in canonical form, the address this sign-in's key derived. The row's address is never used in its place; a record
  answer's address is never trusted on its own.
- **Only a full sign-in, only its own path, only with the one rule.** Never an unlock, an env without its second NEAR
  provider (a record nobody can check early is never written), a link attached at `chain`, a sign-in whose identity
  changed, a moved path, a mismatch, or a sign-in that failed after the key. The path signed is
  the session's own (the contract and the API build the payload from the chain's stored path; a member's sign-in
  writes the wallet's root path, the one its session is on).
- **The contract's exact write.** Fixed chain order, 1 to 3 entries, never all zeros (core's builder refuses them, as
  the contract and the API do), signed by the session key over the contract's message at counter 0.
- **No session use.** Counter 0 is never a `derive_key` or `revoke_session` counter and `used` doesn't move, so a
  write can't starve the sign-in's own derive or a later unlock.
- **At most one attempt per sign-in**, after the sign-in is done, in the background, never retried (the API allows
  three relays per session key and six requests a day); every failure is dropped; the sign-in never waits for it.
- **Nothing when any switch is off.** The vault's switch (GET /v1/app's `instantSignin` for this sign-in) and the
  API's (the record answer's `fingerprints`: absent with its switch off, another key index, no salt key or a v4
  contract). The vault never probes the contract.
- **Never a confirm from the writer.** The writing sign-in's confirm names only records its lookup found `on_chain`,
  which another session wrote; since step 0 (D982, 2026-12-09) the writer also tells its sign-in's early part the
  chains it writes before it sends them, so even a lookup that answers after the write landed never makes the writer
  confirm its own records (`early-write.ts` `writing`, `early-signin.ts` `writingChains`; test in
  `early-login.test.ts` "never confirmed by the writer"). The API refuses the writer's session in any case (rule 2).
- **Nothing logged.** No salt, entry, address or path is logged; salts are zeroed once used.
- **A hostile record answer can't put a wrong address on chain.** A `pending` row's address that differs from the
  key's even only in letter case is not written; each entry uses its own row's salt (the API recomputes it from its
  own row before relaying); one malformed salt anywhere refuses the whole answer.

**Known residual: an entry written with a salt the API later doesn't serve.** Each slot (wallet path, chain) is
written once per generation. If an entry goes on chain with a salt the API's row doesn't hold (only a compromised API,
or someone holding a live, used session on that path, could cause it), the record answers with the wrong salt or none,
the early check finds no chain that recomputes (it ends `no_chain_passed`), and that wallet and chain get no early
display until a generation raise. Nothing wrong is ever shown or confirmed: the sign-in itself is unchanged and the
addresses still come from the key. *(2026-12-09, the alerts piece, `feat/instant-signin-alerts`, after PR 254's
review:)* which alert catches which form. **The usual form** (someone with a live, used session writes the entry
straight to the contract before the honest write): the API's relay then gets `different` (or sees other bytes on
chain first), the row becomes `refused` and is never served; the existing `fingerprint_conflict` alert catches it.
**A served row that no longer matches the chain** (the API's copy changed after the honest write: a release that
computes entries or canonical addresses differently, a restore from another environment or a wrong backup, a hand
edit past the triggers): the vault's "unverified record" report catches it (`fingerprint_record_unverified`; see
"Instant sign-in: alerts" below). Neither form is silent now.

### Instant sign-in: alerts (D982, the alerts piece; `apps/api/src/fingerprints/unverified.ts` and `volume.ts`; live on sandbox-dev since 2026-12-09, behind its switch)

- **The "unverified record" report.** In the early check, when both NEAR providers agree on a slot's entry and the
  record the lookup served (address and salt) doesn't recompute to it (or can't be recomputed), the vault sends
  `{sessionPublicKey, issuedAtMs, chains, signature}`: never an address, a salt, a path or a token. At most once per
  sign-in, in the background (keepalive); never when the providers disagree or one has no entry, or when the lookup
  names another path or generation (not the API's copy at fault),
  never once the check has stopped (its salts are zeroed then, so a late recompute would be wrong). The API takes it
  only from the vault's gate, signed by the session key (core `walletUnverifiedMessage`, its own domain), within
  5 minutes, at most 2 a day per session key, and only for chains a lookup by that session key, for that app, in the
  last 10 minutes (one lookup covering every reported chain; it names the wallet) actually served; otherwise it drops
  it quietly with the same answer. It changes no record: a vault's word never moves a record's state. A false report
  can only raise an alert about the reporter's own wallet or, for a linked member (whose lookup serves the account
  root's wallet), about the root's wallet; never change either. So staff check one row before acting, and switch the
  environment off only on a real difference (playbook `fingerprint-record-unverified`). One alert per wallet, chain
  and served record (the generation and a short hash of the row: a changed record alerts again, so an early false
  report can't silence a later real one), with the wallet's Support ID; only a report with a new alert counts toward
  20 an hour for one app, past which one `burst` alert for the app and hour is written and each folded report leaves
  a `fingerprint_unverified_trail` log line (Support ID, chain), so a broken release or a bad restore can't email
  staff once per user and nothing is lost. Fully inert while the environment's switch is off: after the signature it
  reads the switch and stops, before any limiter or table.
- **The hourly count of records written.** The API's hourly run counts records that went on chain in the last full
  clock hour and alerts once for that hour (`fingerprint_write_volume`, counts only) past max(200, 5 × the hourly
  average of the 24 hours before). Inert while the switch is off (it reads nothing but the switch). **What it doesn't
  see:** a record written straight to the contract by someone holding a live, used session on the path (not through
  the API's relay). Counting those needs a counter view on the contract, a later choice (the contract stays v5 as
  reviewed).
- **No watchdog change.** The watchdog makes view calls only and can't read the environment's switch; both checks run
  in the API and reach staff through the admin's security feed. No alert channel was added or changed.

### Instant sign-in: the vault's early check (D982 piece 4a; `packages/web/src/vault/early-*.ts`; live on sandbox-dev since 2026-12-09, behind its switch)

What the vault holds to (`architecture.md` "Instant sign-in: the vault's early check"; tests in
`packages/web/test/vault/early-*.test.ts`):

- **Off means off.** Without the env's switch on in this sign-in's GET /v1/app answer (`instantSignin: true`; any
  other value, `earlyAddresses: true` alone, absent, or no second provider), not one extra request is made and the
  sign-in's requests are the same as before. An unlock never makes one.
- **A passkey sign-in (D1088) gets the same part, under every rule here**, started only after the passkey's answer
  passed the vault's check and every notice it led to was answered: nothing early while a removal of the passkey
  waits, even after `keep` (then no early part and no record write; the Tech Lead, 2026-12-16), nothing at all for a
  removed passkey or a refused proof. A sign-up carrying its backup counts as a link
  (nothing early, no write). Tests: `packages/web/test/vault/early-passkey.test.ts`.
- **The page only with the app's setting.** With the env's switch alone the result is for the sign-in window's lines:
  nothing is sendable, a caller's "sent to page" is ignored, and a mismatch never refuses or reports a discard.
- **Never one provider alone.** The identity, a member's root and every fingerprint entry are read on each provider
  separately (never through the primary-with-fallback read); a provider that fails, hangs, answers malformed or
  differs means no result. Since step 0 a read that fails (a network error, an error answer, the RPC's own time
  limit) is made once more on the same provider, never on the other in its place (`early-check.ts` `retryOnce`, over
  `sharedViews`, which now forgets a settled failure); a malformed answer or a disagreement is not retried. The
  lookup's path is compared with the chain's, never used in its place.
- **Recomputed, then compared in constant time.** Each chain's entry is rebuilt with core's builder (salt, signer,
  path, generation, derivation version 1, chain, address in canonical form) and compared with `bytesEqual` against both
  providers' entries; a chain that fails is left out. Salts are zeroed once the check is over, used or not, including
  a lookup answer that arrives late.
- **An early address is never the wallet's address.** Results are frozen `EarlyAddress` objects marked
  `verifiedByKey: false`, whose string and JSON forms carry no address; nothing in the vault signs from, deposits to
  or records them. Only `confirmed` (decision 11, D988 call 3) and displayable chains count as sendable; a chain the
  caller says it sent that isn't sendable is ignored.
- **The one rule.** Let through only at the sign-in's `chain` step, with no link attached, the identity unchanged
  (a google-match that changed it drops the result), and the same path; nothing after the key arrived.
- **After the key.** The comparison runs only on the path that was let through, chain by chain; a derived address
  not in its canonical form counts as different for its chain (never confirmed) but is never withdrawn (a vault bug
  can't withdraw a true record), and doesn't hide a real difference on another chain. A check that ends only after
  the key (step 0: there is no display deadline) is compared then, the same way, as "nothing sent" (nothing of it was
  shown): withdrawn, the page stopped, the browser's mark; never after the sign-in failed or its path moved. A
  withdrawal names the key's own address (never the record's), only for a chain that differed and passed the check.
- **The confirm (since step 0, D982 2026-12-09: decoupled from the display).** Sent by a full sign-in only (an unlock
  has no early part), once the key has arrived and the lookup has answered, in either order, naming only the key's
  own addresses, and only for the lookup's `on_chain` records equal to them, when all of these hold: the one rule held
  at `chain` (no link attached, the token's own identity), the key's path is that path (no move), the lookup named
  that path, **every** record it served (`on_chain` or `confirmed`) equals the key's address in canonical form, this
  page has not stopped after a mismatch, the sign-in has not failed **yet**, and this sign-in's own write doesn't cover
  the chain. At most once per sign-in, up to 3 tries 2 s apart on a network failure, a time-out (15 s) or a 5xx; a 4xx
  or any 200 answer is final. **"Not failed" is checked when the key arrives, not at the end:** the first try goes as
  soon as the key and the lookup's answer are both in, before the sign-in is done, so a sign-in that fails at a later
  step (the user declines the email-sharing step, a later request fails) may already have sent it; only tries 2 and 3
  are dropped after a failure. That is still true to what a confirm claims: this key did derive those addresses for
  that path, after the one rule held, whatever the sign-in's later steps do; and the confirm opens no session and
  shows nothing. The code before step 0 had the same timing (its confirm went from the key's comparison, also before
  `done`). Tests in `early-signin.test.ts` "step 0" (each case where it must not be sent) and
  `early-login.test.ts` "step 0".
- **What a confirm means now, and why that adds no trust in the database.** Before step 0 a confirm meant "a later
  sign-in's key agreed with the row, **and** that vault had just seen both providers hold the entry the row
  recomputes to". Now it means only "a later, different sign-in's key agreed with the row". The second half added
  nothing a display depends on: (1) the API moves a row to `on_chain` only from its own view of the chain at final
  finality, after recomputing the entry from its own row (`write.ts`), and to `confirmed` only from `on_chain`, for a
  live, used session on that wallet's path from the chain, not the row's writer, opened after the row reached the
  chain, that looked this row up within 10 minutes, with each address equal to the row's (`confirm.ts` rules 1 to 6,
  unchanged); (2) `confirmed` only narrows what may be shown: every display, in the window or on a page, still
  recomputes the record against both providers itself before anything is let through, so a `confirmed` row the chain
  contradicts is never shown (it ends `no_chain_passed` and the unverified report); (3) the vault's word was never
  trusted for the state: a vault that lied could already confirm anything its session could, and the body names only
  the key's own addresses, which the API compares with its row. The only new reachable state is a row `confirmed`
  while the chain's entry no longer matches it (an API copy changed after the write, the "unverified record" case),
  which no display can pass and staff are alerted to. Nothing that decides an address, a key or a signature reads
  the state. Address impact: none. After a mismatch the page runs no early check again and this
  browser marks the wallet, records generation and chain (a hash of the path, never the path; a mark that can't be
  read in 1 s counts as set; a raised generation, new records after a withdrawal, is not marked).
- **A wrong address the page was sent ends the sign-in** (decision 15). A mismatch on a chain that was sent to the
  page: the outcome is told at once (the page discards), the key is zeroed before any wait, the vault waits for the
  withdrawal and the discard report (at most 3 s), tries to revoke the session and fails the sign-in with
  `wallet_check_failed`, a cancel during the wait included; nothing is persisted or answered. The revocation try is
  awaited for at most 6 s (`EARLY_REVOKE_WAIT_MS`; its request is then aborted), so the failure and the window's
  `stop` come within about 9 s of the key whatever the network does. A try that failed or ran out of time is made
  once more in the background 2 s later, with the same 6 s limit; if that fails too, the session is left to expire
  on its own (at most its normal lifetime), never derived on again: the wallet key was zeroed before any wait. The
  background try holds only the session's public key, its signing key (a CryptoKey that can't be exported), the NEAR
  view and the API client: never the wallet key, the Google token, the salt or the login's body. A mismatch only on chains the page was never sent ("nothing sent")
  finishes the sign-in with the key's addresses; the reports go in the background.
- **`confirmed` only when the sign-in is done.** The page is told its addresses are confirmed just before
  `loginProgress: done`, never at the comparison, since the vault's last steps can still fail; a failure there gives
  `void` (the page discards) and its discard report. Anything the page must discard is told at once, never held
  behind a step that waits on the user (the email-sharing step).
- **Every exit settles once.** After addresses reached the page, any end other than the key's (an error, a cancel, a
  newer sign-in, a logout, the time limit, the vault's page going away) gives the caller one `void` outcome (the page
  discards), even when `/v1/login` is still outstanding and the sign-in's own catch never runs (the abort hook). The
  API gets one discard report for each of those except the user's own action (a cancel, the window closed, a newer
  sign-in, a logout), which the spec exempts from staff alerts; the page really going away is reported
  (`page_closed`, which the API counts but never alerts on alone), since the vault can't tell who caused it; a `pagehide` into the back/forward cache (`persisted`)
  ends nothing, since the page may come back. On a real `pagehide` the report starts at once with keepalive; it is
  still best effort, since the session key signs it first.
- **Never slows or fails a sign-in, except by the rule above.** Every early failure, and every hook that throws (a
  performance mark, piece 4b's hooks), is swallowed; nothing in the sign-in waits for the check or the lookup. Since
  step 0 neither has a display deadline: the lookup runs until it answers, the sign-in ends (fails, is cancelled, the
  page goes) or 15 s, and is never retried; the check's outer bound is 15 s; both in real time (they were 1 s and
  2.5 s). Requests after the key run in the background (15 s limit each), except the reports of a refusing mismatch,
  which the sign-in awaits for at most 3 s.
- **Nothing logged.** No token, salt, key, path or address is logged or put in a performance mark.
- **The display (piece 4b) is driven by it** (the next section's invariants). The partner client must not import
  `vault/early-*.ts` (it pulls a subpath core leaves out of its published build; a core test checks who imports it).
### Vault page (`apps/api/src/vault/page.ts`)

- Rendered from D1 only (no chain RPC). 403 for an unknown, suspended or conflicting app or more than 20 served
  origins; 503 if D1 fails; no config script on either, so the vault does nothing.
- Its reads (2026-12-09, D78's dated line): the app's row by its key, alone and uncached on every load; then, only
  for an app that isn't suspended, its origins and its settings side by side (before: one after another). An unknown
  key reads one row and a suspended app its row and origins, as before, so a refused page load reads no more than it
  did. Any read failing is the 503 (`test/vault-page.test.ts` "the vault page reads the app's origins and settings
  side by side…").
- CSP: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri
  'none'; form-action 'none'`, plus `frame-ancestors <app origins>` and `connect-src {apiUrl} {rpc} [{rpcFallback}]
  https://www.googleapis.com` (then the email issuer, the sponsored chains' providers and, with the `solana` switch,
  the Solana devnet providers from `SOLANA_RPC_ORIGINS`, and with the `sui` switch the Sui testnet GraphQL providers
  from `SUI_GRAPHQL_ORIGINS`: bare http(s) origins only, at most 4 each, a malformed var adding none); `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `nosniff`,
  `Cross-Origin-Resource-Policy: cross-origin`, `Permissions-Policy: publickey-credentials-get=(),
  publickey-credentials-create=()` (passkey piece 6-1: the frame can never ask for a passkey). Error pages send
  `frame-ancestors 'none'`.
- Config escaping: `<script type="application/json">` with `<`, `>`, `&`, U+2028, U+2029 escaped (`jsonForHtml`,
  `page.ts:42`); origins that aren't a bare lowercase origin are dropped before they reach the header or the config
  (`apps/api/src/vault/origins.ts:11`). `signer` is not in the config (the bundle's constant is used).
- Auth pages: `frame-ancestors 'none'`, page-specific `connect-src` (none at all for `/login`, which fetches nothing:
  D77), `Permissions-Policy` allowing WebAuthn `get` and `create` for the page's own origin on `/login`, `/home` and
  `/export` only (`()` on every other page), no COOP header (`apps/api/src/pages/host.ts`
  sets the headers; the build adds a `<meta>` CSP). `/approve`'s `connect-src` is the mainnet demo's two balance
  origins in a dev testnet env (D429), plus, only in an env whose manifest has `evm.preview` (none today, D976 phase
  2), exactly the preview providers' origins, in both policies (the header from `EVM_PREVIEW_ORIGINS`, refused whole
  unless it is a sorted, unique list of https origins); otherwise none. Batch C11 (D306): on the pages that show the app's name (`/login`,
  `/login/email`, `/approve`, `/export`) `img-src` also names the files origin, in place and in both policies (a test
  holds the header and the meta policy to the same directives); the page shows a logo only from that origin, with
  `alt=""` and `no-referrer`, and drops any other value (D305). No partner-hosted image ever (D74). Since D974's
  second pass (2026-12-08) a request window shows it inside a fixed 40 px tile in the app's own header box: the files
  origin's 256 x 256 PNG at 32 px, `object-fit: contain`, the tile's border and background the page's own (`style-src
  'self'`: nothing the partner sends styles it), the name's first letter under it, removed on error. Its size, shape
  and place are fixed, never in the warning area or Journear's own header, so a logo can't pass for Journear's marks
  or a warning (`approve-page.test.ts`, `approval-glance.spec.ts`).
- Auth pages' brand (D426 as amended by D765 and D789): every page loads the Journear Passport design system's fonts
  (`packages/brand`, SIL OFL 1.1, Fontsource 5.3.0's Latin subset) from its own origin only: IBM Plex Sans 400/500/600
  and IBM Plex Mono 400/500 (no Archivo since D789: Passport Home's lockup is outlined paths, no live text). The build
  writes those faces into `/assets/files/` with their two licences (`OFL-IBMPlexSans.txt`, `OFL-IBMPlexMono.txt`) beside
  them; the auth Worker serves them as any static asset (the binding's `font/woff2`, same-origin CORP, `nosniff`, the
  asset policy), and the pages load them under the unchanged `font-src 'self'` (no font CDN, no `data:` font).
  `font-display: optional`: a face that isn't there at first paint is skipped for that view, so no text re-flows under
  the user in the approval and consent popups. The bundled stylesheet carries exactly one `data:` URI, the brand's
  select chevron (an SVG image, within the existing `img-src 'self' data:`); the CSPs are unchanged. Every popup has the
  same static footer badge outside `#app` (`footer.passport-badge`: the Journear mark (D789: two filled paths) as
  inline SVG and "Secured by Journear Passport"; no URL, nothing that runs; a build test), which replaces D426's Hana bar; Passport Home has a
  static inline lockup header, to which the page adds (outside `#app`, D888) who is signed in, Sign out and the
  sign-in's notice as a row of the bar that covers nothing: Journear's own words only, the email address as text,
  nothing a partner supplies; it never covers the page (on a desktop the page moves down out from under it). Sign out
  there is named "Sign out of Passport Home" (its accessible name and tooltip, D893), apart from "Sign out this device".
  On a phone, the "Sign in again" chip (D895, Journear's words only) shows while the notice is out of view, never on
  a wallet's "Move wallet" tab (so never near a guarded button, by construction), with room at the page's foot so it
  covers no last control; when it shows or goes the guard starts over. Any change of layout around Passport Home's move flow (D893: every element before it in the page is watched, not a
  list of selectors), and any input after one of its guarded buttons moved in the page, starts its guard over (a fresh wait and arming gesture before Continue, Show key or Copy key act; `approve-guard.ts`
  unchanged). The app's logo, name and origin stay inside the page in a neutral box of their own, so
  Journear's chrome never names the app and the app can't take its place (an app name can't contain "Journear" either:
  the app-name guard). The popups follow the device's light or dark setting. The vault loads no font: its launcher is

  static inline lockup header. The app's logo, name and origin stay inside the page in a neutral box of their own, so
  Journear's chrome never names the app and the app can't take its place (an app name can't contain "Journear", or be
  "Passport" alone, a wallet-like "Passport" name or an edition or version of it such as "Passport Pro", "Passport
  Elite" or "Passport 2.0" (D891, D903), either: the app-name guard, applied when an app is named or
  renamed; stored names aren't rewritten). The popups follow the device's light or dark setting. The vault loads no font: its launcher is
  Journear's ink surface (#0b1f1e, a #223634 inset border, #fcfdfd text) on the system font (a build test keeps
  `vault.js` free of fonts).

### Files Worker (logos; `apps/files`, batch C11; tests `apps/files/test`, `apps/files/scripts/test`)

- Serves only `GET`/`HEAD /logos/<app id>/<64 hex>.png` on `files.origin`: any other host or path is 404 without a
  bucket read, any other method 405.
- Re-checks every object (D304): `contentType: image/png`, the PNG signature, ≤ 128 KiB and the sha256 its key names;
  anything else is 404, logged by code only. A direct bucket write or a compromised console gets no document onto a
  Hana origin: the answer is `image/png` with `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`,
  `Content-Disposition: inline`, no cookie.
- Read only by code: `LOGOS.get` is the source's only bucket call (a source test); no secret, D1, Hyperdrive or
  service binding (config snapshot).
- Static assets on both Hana origins (`host.ts`, `staticAsset`): never HTML, and every one carries `default-src
  'none'; frame-ancestors 'none'; sandbox`, `nosniff`, `no-referrer` and a same-origin CORP, so an SVG or XML file in
  the build opened directly or framed runs and frames nothing.

### How long a browser stays unlocked (D967, D971; `@hana-id/console-core` `DEFAULT_SESSION_TTL_MS`, `DEFAULT_IDLE_TTL_MS`, migrations 0036 and 0038, the vault's `MEMORY_IDLE_MAX_MS`, `@hana-id/core/home` `AUTO_APPROVE_PERSON_MS`; on sandbox-dev since 2026-12-08)

Three limits, two of them the app's, one the vault's own, and a fourth for auto-approve alone ("Auto-approve needs a
person every 2 hours", below):

| Limit | Default since D967 | Before | Where it is held |
|---|---|---|---|
| Session length (`session_ttl_ms`): the end, counted from the sign-in | 23 h 50 min | 12 h | The on-chain session, the server share (`abs_expires_at`), the record on the device |
| Idle limit (`idle_ttl_ms`): how long the **server share** lives with nobody opening the app (a page load's unlock) and no approved signature. A quiet tab's wake doesn't count (D971) | 23 h 50 min (the session's length: it never ends a share early) | 2 h | The server share (`idle_until`) |
| In-memory limit: how long the key (PRK) stays in an **open tab's memory** with no request that uses it | 2 h, or the app's idle limit if that is shorter (`MEMORY_IDLE_MAX_MS`, a constant of the vault, not a setting) | the app's idle limit (so 2 h) | The vault frame |

Migration 0036 gives the first two to every existing app. What an owner or staff may choose is unchanged (1 h to
23 h 50 min; idle 15 min up to the session length), and so is the contract. The vault asks for an on-chain session
that ends at the sign-in + `min(session_ttl_ms, 23 h 50 min)` (`packages/web/src/vault/login.ts`), and the share ends
at `min(that session's expiry, now + session_ttl_ms)`: **the share, the record and the on-chain session end at the
same moment**. The 10 minutes are headroom under the contract's 24 h cap (`MAX_SESSION_MS`), so a sign-in that takes a
while to reach the chain still fits; nothing is alive after the share. Everything that needs a live on-chain session
(identity tokens, email sharing, a sponsored EVM transaction, a `'none'`-mode consent) therefore works for as long as
the browser is unlocked. A longer limit would need a contract change or a share that outlives its session, and was
turned down.

**Since D1008 (2026-12-10; on in sandbox-dev since D1074, 2026-12-15, from its next deploy; no app raised yet)** the contract change exists (layout v6, 7 days), and an env whose manifest
has `longSessions.enabled` lets an app choose up to **7 days less 10 minutes** (604,200,000 ms; the same 10 minutes
of headroom, now under the contract's 7-day cap). Everything in the paragraph above holds with that figure in place
of 23 h 50 min: the vault asks for a session that ends at the sign-in + `min(session_ttl_ms, the cap)`, where the
`session_ttl_ms` it is served is already held to the env's limit by the API (`effectiveSettings`), and the share,
the record and the on-chain session still end at the same moment. The defaults in the table did not move, and no
app's stored length was changed. The in-memory limit stays 2 hours.

**The trade-off, plainly.** A person who gets hold of a user's unlocked browser profile (sits down at a computer the
user left signed in, or copies the profile's stored data and can reach Journear's API) can use the wallet in that app
**for up to about a day after the user's last sign-in. Before, they had 2 hours after the user last opened the app
there or approved something there** (an unlock on a page load and an approved signature both restart the idle limit),
and never more than 12 hours after the sign-in. A shared or public computer a user forgets to sign out of is the
common case. Such a person can open the app, see the addresses and approve signatures themselves: Journear's Approve
window stops a partner's page or a script, not someone at the keyboard.

**What the 2 h in-memory limit does.** A tab left open and unused for 2 hours no longer holds the key: PRK is
overwritten with zeroes and the session goes dormant. So something that can read the vault frame's memory later (a
browser bug in another tab or frame, a memory dump, a crash report) finds no key in a tab nobody has used for 2 hours.
`'none'` mode has nothing stored to come back from, so there the session ends after 2 hours unused, as before D967.
A dormant tab also asks the API nothing (no `share-status` read), so an unused tab costs nothing for the rest of the
day.

**What it does not do.** It is no barrier to anyone who can use the browser: the next request that uses the key
makes one quiet unlock from the server share (one signed API call with the record's own session key; no sign-in, no
Google, nothing shown) and the key is back. That is the same thing a page reload does. So for a stolen, shared or
copied unlocked profile the window is the server share's: about a day. The partner's page can wake it too, by asking
for a signature (the Approve window still decides whether anything is signed), and a page that keeps asking keeps the
key in memory, as before. What a page can't do by waking a tab is keep the share itself alive, or get anything signed
with nobody there: a wake counts as nobody's use (below).

What still limits a person at an unlocked browser:

- **The end is fixed at the sign-in**: 23 h 50 min later the server refuses the unlock (`410 share_expired`), the
  vault deletes its record, and the on-chain session expires at that same moment. No use, by anyone, moves that end.
- **Signing out** in any tab of the app deletes the record and revokes the share at once.
- **"Sign out this device" in Passport Home**, from any other device, revokes the share: the next unlock is refused at
  once. A tab that holds the key ends within about a minute (a few minutes in a tab nobody is using; `share-status`,
  D690); a dormant tab doesn't ask, and ends at its next request that uses the key or its next identity token.
- **The owner's "end every session"** (`set_sessions_valid_from_ms`, the council; D1077, migration 0050). Before
  D1077 it ended every session on chain but not an unlock: a still-unlocked browser kept opening the wallet from its
  saved sign-in until the share's own end. Now the unlock (page load and wake) and the touch refuse a share whose
  session was opened before that time (`410 share_revoked`, the usual "signed out"; the record is deleted), and the
  API revokes those shares and blanks their wrapped keys. How it holds:
  - The API keeps the chain's value in one D1 row (`sessions_floor`), read by its cron **every minute** from every
    RPC provider on its own; the highest good read wins, so one lagging provider can't hide a raise. A good read has
    the right shape, comes from a block under 60 s old, and is no more than now + 2 minutes; the row is never
    lowered. Staff's `admin <env> floor:refresh` reads it at once (it carries no value: nobody can set or lower the
    row through the API). `apps/api/src/vault/floor.ts`.
  - The providers are `rpc` and every `apiRpcFallbacks` URL (sandbox-dev since D1082: FastNear, dRPC, ZAN, Intear,
    four companies; one good read is enough). The other side of "the highest wins": **any one listed provider can,
    by lying, raise the row** (to at most now + 2 minutes, never lower it), which ends every share made before that
    time (everyone signed out, nothing exposed: a denial of service, as a lying provider already can by refusing
    derives). So list only providers trusted like `rpc`; each one added is one more party able to do that. A
    provider's 429 is retried up to twice within its own time bound (the cron's read only, at most 2 a run) and never
    counts against another provider (each read has its own health record). A request's own read (past 15 minutes, or
    the background refresh of a stale row) waits for every provider but one (both, with two), two of them with good
    reads (a failure never counts toward it), before giving the last 250 ms, so no single provider decides while
    others may still answer; a raise only the slowest provider has seen can be missed by that read, and the next
    read picks it up: a read with one good read, or that stopped waiting for a provider, keeps the row fresh 30 s,
    not 3 minutes. A request's result is
    reused by the isolate's requests for 2 s (a finished result, never another request's promise).
  - Each share records its session's **open time on the chain's clock** (`session_opened_at`, from the contract's
    `get_session_opened` when the share is made), compared with the floor as the contract compares it (equality is
    live). A share with no open time (made before migration 0050, or the read failed) is judged by the safe rule:
    cut off while it was made before the floor + 7 days + 2 minutes. That rule can only end more shares, never fewer.
  - The condition is in the statement that moves the share (`advanceShare`'s slide and wake), and in the share row's
    read, which carries the stored floor in the same statement: a raise that lands between the read and the counter
    move still refuses, and the normal unlock makes no extra D1 statement and no chain call. `share-status`,
    Passport Home and the auto-approve consent's status read the same condition, so a cut-off share and its consent
    read `revoked` before the sweep reaches it, and a new consent (Allow) under a cut-off share is refused in its own
    statements (`410 share_revoked`; PR 422's review).
  - The open time comes from one provider when the share is made: a value past the API's now + 2 minutes is not
    taken (NULL: the safe rule), and one within that skew is held to now (`trustedOpenedAt`), so no answer from the
    future puts a share past every floor.
  - **When the chain can't be read**: under 3 minutes since the last good read the row decides; from 3 to 15 minutes
    the row still decides at once and a refresh starts behind the answer (one at a time per isolate), so no unlock
    waits for the chain; past 15 minutes (or with no row) the request reads the chain itself (1.5 s in all) and with
    no good read unlock, wake and touch answer `503 sessions_floor_unavailable` ("try again"): nothing is revoked,
    nobody is signed out, and the vault keeps the session for the next try.
    Sign-outs never wait for the row or the chain. Logs: `sessions_floor_provider_failed` (each failed provider: its
    host and reason, D1082), `sessions_floor_read_failed`, `sessions_floor_stale` (at 3 and 15 minutes),
    `sessions_floor_unavailable`; none names an RPC URL (a host only: a path or query can carry an API key).
  - **How soon** after the owner's call executes a stolen profile's unlock is refused: about a minute (up to about
    75 s); a few seconds after `floor:refresh`; 3 minutes if the cron stopped; 15 minutes if every provider is down
    (then no unlock until a read works). A tab with the key already in memory ends at its next API contact
    (`share-status` about a minute while shown; at the latest the 2-hour in-memory limit).
  - **Not covered:** an API rolled back below D1077 reopens the gap (`operations.md`). While the safe rule applies (7
    days after a raise), a new share whose open time can't be read is refused (`404 unknown_session`) and that
    sign-in stays in its tab only. Tests: `apps/api/test/sessions-floor.test.ts`, `migration-0050.test.ts`,
    `apps/api/scripts/test/floor-sources.test.ts`.
- **Taking the private key out** needs a new sign-in of its own (Google asked again, or a new email code) in the
  export window; an unlocked browser alone can't export.
- **The app's owner can choose shorter limits** on **Login & sessions** (down to 15 minutes without use and 1 hour
  after the sign-in), or `'none'` (nothing kept across reloads). An app that handles real funds should choose, not
  inherit, its limits (`mainnet-readiness.md` row 1.24).
- Test apps refuse mainnets (D39), so on testnet today nothing of value is at stake.

What does not change: **neither half alone opens a wallet.** The record on the device is encrypted under `K_s`, which
only the API holds; the API hands `K_s` only to a caller that signs with the record's non-extractable session key.
The device's storage alone (no access to Journear's API as that browser) opens nothing; the server alone (D1 and
`VAULT_KEK`) holds no record. What grows is the time in which the two can be put together without the user: a copy
of the profile is useful for a day, not two hours.

**The wake** (`vault.ts` `wake`, `unlock`). Before D967 a dormant tab's unlock almost never succeeded: the server
share's idle limit had passed with the key's. Now it is how every tab left alone for 2 hours comes back, so:

- It is one `POST /v1/vault/unlock` for the same share only, under the per-app lock, with the counter read from the
  record and written back before the lock is released, as on a reload. Two tabs waking at once take turns; each tab
  wakes by its own unlock (the API's per-share limit is 10 a minute; a tab makes at most one per 2 hours of idleness,
  and each counts as an unlock in the app's usage).
- **A wake is nobody's use (D971).** Any request from the partner's page wakes a quiet tab, so a wake proves no
  person. The vault says so: the unlock carries `wake: true` and is signed by the session key under its own action
  name (`wake`, not `unlock`), so the flag can't be added to or taken off a signed request. The API then checks and
  answers as for any unlock but **slides no idle limit and writes no last-use time** (`advanceShare`, `kind: 'wake'`).
  So the app's idle limit goes on counting from the last time the app was opened or an approval pressed, and a page
  that wakes a tab every two hours keeps nothing alive: once `idle_until` has passed the wake is refused
  (`410 share_expired`) and the session ends with a new sign-in. With the default limits `idle_until` is the share's
  end anyway; the rule matters for an app whose idle limit is between 2 hours and its session's length. The flag is
  the vault's word: a page can still cause a **page load** by itself (a reload, or the vault's frame put on the page
  again), and that still counts as opening the app for the idle limit, as it always has (D55). That is why nothing
  about a person is decided from an opening.
- Nothing tells the partner's page that a tab went dormant or woke: status, addresses, `expiresAtMs` and
  auto-approve status answer the same throughout, and no event fires.
- **An unlock call the API doesn't answer never signs the user out** (new with D967): a network failure, no
  response within 15 s (`UNLOCK_TIMEOUT_MS`: the call is aborted, so a stalled connection can't hold the per-app
  lock), a 5xx, a 429, or a response that isn't the API's JSON whatever its status (a captive portal's, a proxy's or
  a challenge page's) leaves the session dormant with its record. The request that needed the key, and any that
  joined the same wake, are refused (`api_unavailable`, `data.reason: 'share_unconfirmed'`, as a share check without
  an answer); the next request tries again, at most one attempt per 5 s (`SHARE_NO_ANSWER_REUSE_MS`). Only the call's own failure counts. Everything else ends the session as before
  (`sessionExpired`): an answer that the share is gone (`410 share_expired` or `share_revoked`, `404`, `401`, a
  counter the API refuses twice) or any other refusal; a record that is gone, expired or another session's; a record
  the key doesn't open; and **a counter that can't be written after the API answered** (storage: the vault marks
  storage broken, adopts nothing and calls nothing again; the record stays one counter behind, which the next page
  load's one retry puts right). `K_s` is zeroed on every one of these paths, and an answer that arrives after the
  15 s is zeroed unread. During an outage that lasts past the session's end, the session ends at `expiresAtMs` by
  the device's clock.
- **A page load's unlock** gets the same 15 s limit (new: before, a stalled connection held the lock and the page's
  start for as long as the browser let it); with no answer the tab starts logged out and the record stays for the
  next load, as before, and an answer that arrives after the 15 s is zeroed unread and never adopted. A response
  that isn't the API's JSON deletes no record here either, whatever its status (new: before, a captive portal's or a
  proxy's `401`, `404` or `410` page deleted the record and the user had to sign in again); the API's own JSON
  `401`, `404`, `410` or refused counter still deletes it. A counter that can't be written after the API answered
  starts the tab logged out with `warning: 'storage_unavailable'`, and a sign-in in that tab is then kept in that
  tab only (`'none'`).
- **Auto-approve.** A request that falls under the user's consent wakes a dormant session like any other request
  that uses the key. Whether it is then signed with nobody asked depends on the person check, next.

**Auto-approve needs a person every 2 hours (D539, D967, D971).** This holds for every sign-in. Where the sign-in
is saved (`'session'` persistence, the default) the API's stored time decides; where it isn't (`'none'`) the tab's
own memory of the last press does ("A sign-in that isn't saved", below). Before D967 a session that only
auto-approved ended
at the share's idle limit, 2 hours after the app was last opened or an approval pressed, because an auto-signature
never slides that limit (D539). With an idle limit as long as the session that rule ends nothing, so the check now
has its own stored time:

- **What is stored.** Two times on the share's row (migration 0038), each the API's clock, each written only inside
  the statement a signed vault call already runs. `last_opened_at`: the sign-in, then each page load's unlock.
  `last_approved_at`: the sign-in, an approval a person pressed in Journear's window (the touch after it, at most one
  per 10 minutes and tab), and an Allow of auto-approve (the consent's register). Nothing else writes either: not a
  wake, an auto-signature, a status or share-status read, an identity token, a consent's stop, a sign-out.
- **The check.** A consent kept with a saved sign-in reads `'active'` on the vault's status read only while
  `now < last_approved_at + min(the app's idle limit, 2 h)` (`consentStatus`, `personRecent`,
  `AUTO_APPROVE_PERSON_MS`); after that it reads `'idle'`. The vault auto-signs only on an `'active'` answer at most
  10 seconds old (`POLICY_FRESH_MS`), so the API's clock and the API's row decide, and the read itself writes
  nothing. **Only `last_approved_at` is read: nothing a page can do by itself moves it.** Reloading, adding frames,
  waking a tab, polling the status and sending covered requests all leave it where it was.
- **What happens when it has run out: the person is asked, once** (the Tech Lead's decision of 2026-12-07, the
  milder of the two options D971 put to them; it replaces D539's "the session ends" for this case). Nothing is
  auto-signed while the answer is `'idle'`. A request the consent would have signed with nobody asked goes to the
  normal approval window instead, like a request the consent doesn't cover: no consent screen, and one line that
  says why it is asked (next bullet). **Nothing
  ends**: no sign-out, the key, the record, the share and the consent all stay, and the page is told nothing but that
  request's result. When a person presses Approve there, that request is signed, the press is told to the API at
  once (the touch, below), and auto-approve works again under the same consent with no new Allow. A Decline, or a
  window nobody answers, is no press: the next covered request is asked again. Covered requests that arrive together
  while nobody is recent are each asked, one after the other (the ones already waiting when the first is approved
  are not auto-signed behind it). The consent is never cleared by `'idle'`; Passport Home still lists it and can stop
  it, and `hana_autoApproveStatus` and `hana_requestAutoApprove` still say it is granted, which now means "will ask
  once". Fail-closed as before: an answer the vault can't get, or one older than 10 seconds that it can't renew,
  auto-signs nothing either, and that request goes to the approval window too.
- **The window says so, in one line: "Auto-approve is paused. Approving this turns it back on."** (the Tech Lead's
  wording, 2026-12-07.) It shows only when it is true: the request is one the user's live consent covers (the app's
  rules and today's limits included) and the pause is the only reason it is asked. It does not show for a request
  the consent doesn't cover, one past a limit, a consent that was stopped or has run out, an app the user never
  allowed, or when the vault has no answer from the API to go by. **The vault decides and the window never infers
  it**: the vault sends `autoApprovePaused: true` in the approval request, and the window refuses a message where
  that flag has any other value or comes beside an auto-approve note (`packages/core/src/protocol.ts`;
  `packages/web/src/vault/vault.ts` `coveredWhileIdle`, `pausedLine`, `tryAutoSign`'s `'paused'`). The vault's
  answer is asked again when the request is put on screen, so a request that waited says what is true then: of
  several covered requests waiting together, each window shows the line until an Approve has been reported (the
  window put on screen at the moment of that Approve still shows it); the ones still waiting after that are asked
  without it. **It is display only.** The bytes signed, the approval's digest (the flag is no part of its input) and
  the Approve guard are the same with it or without it, and a Decline changes nothing. It sits among the window's
  own notes, below every red and amber warning and above "More details" (D974; it was "Show details"), never folded, so it pushes no warning down
  (D809); it is not shown on the screen for a request the window can't read. A partner's page can't make it appear
  or hide it: the flag comes from the vault's own state and the API's answer, in a message between Journear's two
  pages. The paused window has no "Stop auto-approving" button (as before): a user who doesn't want auto-approve
  back declines, or stops it in Passport Home.
- **A page load is not a person here** (the build's choice, D971; before D967 it did count, through the unlock's
  slide). A user who comes back to an app with auto-approve on, more than 2 hours after they last pressed anything,
  sees the approval window for their first covered request, approves it, and auto-approve goes on. Counting a page
  load would let any script on the partner's page keep auto-approve going all day with one hidden frame.
- **How the API hears of a press: the touch** (`maybeTouch`, `sendTouch`). A tab sends at most one touch per
  10 minutes. A press inside that window is not dropped: one delayed touch at the window's end reports it, so
  another tab, which reads the API's time and not this tab's memory, is not cut short by a press the API never
  heard of. A touch is given up after 15 seconds. One the API gave no answer to (the network, that time limit, a 5xx,
  a 429, a page that isn't the API's JSON) is sent once more 30 seconds later; a refusal the API did answer with
  (a 400, 401 or 403) is not retried; after either, the next press sends its touch at once. While the API's last word
  on the consent is `idle`, a press is reported at once, whatever the window. **A touch is only ever sent for a
  press**: the delayed touch is armed by the press itself (or by that press's own unanswered touch, once), never
  re-arms itself, and reports nothing once the press is more than 10 minutes old. That age is checked twice: when
  the touch is started (a timer that fires late, after the device slept, is dropped), and again under the app's
  lock just before each attempt is signed (a touch that waited behind another tab's slow call is dropped too, and
  nothing is sent). **The hard bound**: the API's time is never later than a real press plus 10 minutes (the age at
  signing) plus 15 seconds (the call's limit), plus whatever the network does to a request already sent; and a page
  with nobody there causes no touch. The 2 hours are therefore "2 hours, give or take 10 minutes": up to 10 minutes long when a delayed touch reports
  a press, up to 10 minutes short when the tab is closed, or its touches fail, before a press inside the window is
  reported.
- **Where the sign-in is saved, nothing the tab remembers lets a request be auto-signed**: only the API's `active`
  does. The request right after an approval waits for the touch on its way (at most its 15 seconds) and asks the API
  again, so it is auto-signed without a second window; if that touch was lost, the API still says `idle` and the
  request is asked in the approval window, whose Approve reports itself in turn. A tab that saw no press itself (a
  page load, a wake) is in the same position as one that did.
- **A sign-in that isn't saved (`'none'` mode): the same rule, from the tab's own memory** (the Tech Lead's decision
  of 2026-12-07; before it this mode had no person check at all, and a page that kept sending covered requests was
  auto-signed with nobody there until the session's end, 23 h 50 min since migration 0036). There is no share here,
  so no stored time and nothing to ask the API (it answers `active` for such a consent). The vault keeps, in the
  session's memory, when a person last pressed something in Journear's own window in that tab (`personSeen`): the
  sign-in, an approval that was pressed, an Allow of auto-approve. **The exact bound**: an auto-signature is made
  only while `max(wall-clock time since that press, monotonic time since that press) < min(the app's idle limit,
  2 h)`, read in the same synchronous step as the signature (`tryAutoSign`, `personHere`), so no wait before it can
  stretch it. There is no 10-minute slack here (no touch, no second tab: the session lives in one tab and ends with
  it), and the 10 seconds an API answer stays good for add nothing to it. At the limit and past it, a covered request goes to the approval
  window exactly as above, and an Approve there is the new press. **Nothing a page can do by itself moves that
  time**: it is written at those three presses and nowhere else. A covered request restarts only the in-memory idle
  limit (`lastActivityAt`, how long the key stays in memory), which is another field; status reads,
  `hana_requestAutoApprove` on a consent in force, a declined or unanswered window and the passing of time write
  nothing, and no timer is armed for it (it is a comparison made when a request arrives). The clocks are the vault
  frame's own: its wall clock (the device's, corrected by the API's time; it counts the time a device sleeps) and
  `performance.now()` (which a device clock set back doesn't move). The partner's page can read or set neither. A
  person with the device could hold both back only by controlling the device's clock while it sleeps, and such a
  person can press Approve anyway. The same rule covers a sign-in the browser couldn't save (storage refused): it is
  kept in that tab only, with no share.
- **What is not covered.** The approval window that appears after 2 hours says that auto-approve is paused and that
  approving turns it back on (above); it doesn't say for how long (2 hours), and there is no way to approve that one
  request and leave auto-approve paused. A request the consent doesn't cover that is approved while paused turns
  auto-approve back on too, and its window has no such line (the line is only for requests auto-approve would have
  signed). One Approve of any request in Journear's window
  counts as the person for everything the consent covers, as it did before. A user who steps away keeps their
  consent and their session: what stops is signing with nobody asked, not the sign-in (before 2026-12-07's decision
  this build ended the session; D539 before D967 ended it at the idle limit). A partner's page can make the approval
  window appear by sending a covered request once the check has run out; it can no longer end the user's session
  that way.
- **What the times reveal.** When a browser last opened an app and when its user last pressed an approval there, to
  the millisecond: to Journear's staff with database access (who could already read the sign-in time and, before
  D967, work out the last use from the idle limit), and the later of the two to the account's owner in Passport
  Home. No partner endpoint returns either. They are deleted with the share's row.

Other effects of an idle limit as long as the session, each accepted with the default:

- **A lost revoke** (a sign-out whose revoke never reached the API): the share stays live until its end, up to
  23 h 50 min after the sign-in, not 2 hours after its last use. It still opens nothing without the deleted record
  ("Logout is local first" under "Browser" below, residuals (ii) to (iv)).
- **Identity tokens** are minted for as long as the share is live (a dormant session mints without the key), so a
  partner's backend session built on them now lasts the day without the user doing anything; `sid` and the 1 h token
  life are unchanged.
- **Share revocation after a link change** and anything else described as "until the share's absolute limit" is now
  up to 23 h 50 min by default, not 12 h. The owner's session floor no longer is (D1077: the unlock checks it,
  "The owner's end every session" above).
- **Passport Home's "Last opened or approved here"** no longer comes from the idle limit's slide
  (`idle_until − idle_ttl_ms`, D610), which says nothing once the slide is at the share's end. It is the later of the
  share's two stored times (D971): the last page load or sign-in, or the last approval or Allow. A page can make it
  look recent by reloading itself; it can't make it look older, and nothing is decided from it. A share from before
  migration 0038 shows the old estimate, or no line, until its next use.
- **The server's load**: Passport Home lists more devices as signed in. `vault_shares` doesn't grow: a dead share was
  already kept for 24 h as the identity token's tombstone (D178; 7 days since D1008, so the table holds about a week of ended sign-ins). The `share-status` reads don't grow either (a tab
  stops asking once dormant, 2 hours after its last use, as before); unlocks grow by one per wake.

**At the deploy** (sandbox-dev: 2026-12-08; 0036 overwrote no limit an owner had chosen, and no share existed yet to
carry over): a browser already signed in keeps the end it had (at most 12 h after its sign-in; unlock and touch
never raise a share's stored end), and its idle limit slides by the new value from its next page load or approved
signature. Nobody is signed out by the migrations, and nobody's session grows past 12 h until they sign in again. A
share made before migration 0038 holds no last-use time, so the person check counts from its sign-in until its next
approval: a user with auto-approve on who signed in more than 2 hours before the deploy sees the approval window
once at their next covered request, approves, and auto-approve goes on. **Nobody is signed out at the deploy**, by
the migrations or by the person check. A vault page of this build against an API from before it (a rollback of the API alone) has its
wakes refused (`400`, the unknown `wake` field): that tab's session ends, the record stays, and a reload signs in
again with a plain unlock.

Tests: `packages/web/test/vault/persistence.test.ts` ("D967": the key zeroed at 2 h and the page told nothing, the
quiet wake at 3 h and at 23 h, the end at 23 h 50 min, a wake without an answer (offline, 5xx, 429, a non-JSON
page), several requests on one such wake, the 15 s limit on a wake and on a page load, each with a late answer
zeroed and not adopted, a non-JSON answer on a page load deleting nothing, a counter that can't be written on a wake
and on a page load, an outage past the end, two tabs, sign-out, an app's own idle limit under and over
2 h, `'none'` mode; "D971": the wake's flag, what a wake, a page load and a touch write, a page that keeps waking
keeps nothing alive, an API from before the flag), `share-check.test.ts` (no read while dormant),
`auto-approve.test.ts` ("D971": a session that only auto-approves is asked at 2 h with no sign-out and no new Allow,
a Decline is no press, one Approve reported at once and auto-approve back, requests that arrive together each asked,
a quiet tab's covered request wakes it and is asked, an uncovered request brings auto-approve back with one press, a
touch on its way or lost, a reload is not a person and ends neither tab, an app's shorter idle limit, two tabs each
way, an idle consent stays granted; a sign-in that isn't saved: asked at exactly 2 h after the last press, nothing a
page does moves that time and no timer is armed, an uncovered approval is a press, the shorter idle limit, each of
the two clocks alone, a sign-in the browser couldn't save; the touch: a press
inside the window reported at its end, only a press causes one, a late timer and an ended session send none, a touch that
waited for the lock past 10 minutes dropped unsigned, a 400, 401 or 403 not retried, the one
retry, the 15 s limit, a press reported at once while the API says `idle`; an `idle` answer followed by a silent
API), `evm-sponsor.test.ts` (an approved sponsored action's touch), against a fake API that
judges a share's idle limit, end and last-use times as the real one does (`harness.ts`);
`apps/api/test/vault.test.ts` ("D967": still unlocked after 23 h unused, over at 23 h 50 min, the exact boundaries,
revoke at once; "D971": what each call writes, the wake's signature and its refusals),
`apps/api/test/vault-consents.test.ts` ("D971": `idle` at the exact boundary, the app's shorter limit, the Allow,
what never moves the time), `apps/api/test/migration-0036.test.ts`, `migration-0038.test.ts` (a populated table),
`apps/api/test/home-devices.test.ts` ("D967", "D971"), `apps/e2e/tests/home-devices.spec.ts` (real stack: the line
in Passport Home on the default limits; the person check with the stored time moved back 2 h 1 min by a test-only
control: a covered request asked, auto-approve back after Approve with no sign-out and no new Allow, the same after
a reload, the share never revoked and no disconnect told to the page; a sign-in that isn't saved has no real-stack
test, since its time lives in the tab's memory and can't be moved from outside), `apps/e2e/test/stack.test.ts` (the wake against the
stack's API), `apps/api/scripts/test/hot-db-reads.test.ts` (every insert of an app names
both limits).

### Browser (`packages/web`)

- The support pages (D866; `{authOrigin}/email/unlock`, `/email/confirm`, `auth/support-page.ts`): the token is read from
  the fragment only (never sent to a server by the browser) and checked against its form before anything is shown;
  nothing from the URL reaches the page, and the one address shown is the issuer's answer, as a text node. One button,
  one POST per press (disabled while it runs), nothing on load. CSP `connect-src` is the issuer's origin only, no
  image from elsewhere, `Referrer-Policy: no-referrer` (and `referrerPolicy: 'no-referrer'` on the POST), framed
  nowhere. The token leaves the address bar as soon as it is read (`history.replaceState`). A pressed unlock is kept in
  `localStorage` (`hana.ug`: the token, a sha256 of the address, its end; never the address) for `/login/email`,
  which sends it with `start` while it lasts and drops it after a sign-in with that address; it can sign nobody in.
  Residual: anyone who can read that browser's storage within the 24 h (the same as the mailbox's holder's device)
  can use the one start; the code still goes to the mailbox.
- The vault, login and export pages use only the pinned `SIGNER`, `RELAYER` and CKD key; any differing value stops
  the flow (`config_mismatch`).
- The vault computes the path from its own verified token and never uses a path, session or counter from the API; it
  re-syncs from NEAR RPC (the manifest `rpc`, or `rpcFallback` only when `rpc` fails; each read answered by one
  endpoint, `packages/web/src/near-call.ts`).
- Before relaying a login the vault checks its inlined `scopeId` against the registry with one view (D56,
  `packages/web/src/vault/login.ts` `checkScope`): own client `scope_for_client('google', aud) == scopeId`, shared
  client `get_scope(scopeId)` with `allow_shared` and the client one of `get_config().shared_clients` in force (the
  two views in parallel; D117, sweep VAUL-4). A mismatch or no answer refuses the login. Limit: the app→scope
  binding itself lives only in D1, so an API that substitutes another scope **and** that scope's own client passes
  the check (it then gets that scope's key for the user, still only in the user's own vault).
- Test apps (`pk_test_`) never sign for a mainnet (D39, `packages/core/src/networks.ts`): the Stellar public network,
  EVM chains outside the testnet allowlist (`TEST_EVM_CHAINS`), typed data whose domain names such a chain; refused
  before any popup or policy (4100 `mainnet_not_allowed`). Messages and chainless typed data name no network and
  pass. Raw requests are refused for test apps whatever `raw_sign` says (4100 `raw_not_allowed_for_test_apps`): a
  raw digest could be a mainnet transaction's hash. The partner client refuses switching to or sending on such a chain
  too (not a security boundary).
- PRK leaves memory after the in-memory idle limit (the app's idle limit, at most 2 h) without a request that uses the key (signing, export,
  revoke-other-devices, an auto-approve consent request; D55, `goIdle`). Status, address and auto-approve-status reads
  don't count and don't unlock a dormant session, so a page polling them can't keep the key in memory. Neither do key
  requests refused by a check that needs no key (another address, a malformed request, a mainnet for a test app, a
  second export, revoke-other-devices on a share that isn't fresh), nor an auto-approve consent request answered from
  a consent already in force (D112, sweep VAUL-1; `vault.ts` `refuseEarly`). A `'session'` record is unlocked again
  before the next request that uses the key, only for the same share. Residual: a hostile partner page can still
  keep PRK in memory with requests it can get signed (an accepted policy) or by reloading the vault frame, which
  unlocks a `'session'` record like any reload; the absolute expiry always holds. Since D967 the limit here is
  min(the app's idle limit, 2 h), while the server share keeps the app's idle limit (by default the session's
  length), so a dormant tab can be unlocked all day; such a wake counts as nobody's use on the API, and auto-approve
  has its own 2-hour person check that no request or reload moves (D971): "How long a browser stays unlocked".
- The vault refuses to run top-level, accepts one hello, pins the parent origin (checked against the inlined origins
  and `ancestorOrigins[0]`; every other `ancestorOrigins` entry must be an allowed origin too, sweep VAUL-6) and serves
  only that port. Where the browser has no `ancestorOrigins` (older Firefox releases; current ones have it, D940), nested framing is refused by the CSP
  `frame-ancestors` alone, which every current browser enforces for every ancestor.
- **Frame-only web addresses** (D934, piece P12; `packages/web/src/vault/frame.ts`, migration 0035): a web address an
  app marked frame-only (a network's widget) is taken as the vault's parent only inside another of the app's web
  addresses. At the hello the vault reads `window.parent === window.top` (readable across origins in every browser; a
  throw reads as top-level) and `location.ancestorOrigins`: it refuses a frame-only parent that is the top-level page
  (in every browser: the widget opened on its own, in a window of its own, after a link), and any frame whose top-level
  page (the last ancestor) is frame-only. The refusal is the same silence as every other one (no `connected`, the SDK's
  `vault_unavailable` / `no_answer`), so it says nothing about which rule refused or which addresses the app has (the
  vault page's `frame-ancestors` and inlined config list them anyway, to anyone with the publishable key). Every
  ancestor must still be one of the app's web addresses (`frame-ancestors`, and `ancestorOrigins` where the browser has
  it); a sandboxed frame without its own origin, and a `data:` frame, have an opaque origin and are refused as before;
  an `about:blank`/`srcdoc` frame is its creator's origin. The API can't tell a framed page from one opened on its own,
  so a frame-only origin never calls the dev-env session endpoints itself (`origin_not_allowed`), and Passport Home
  never lists or opens one. A tightening, a proposal of only frame-only adds or a create of only frame-only addresses
  that would leave the app no web address in force that isn't frame-only is refused; removals and cancellations never
  are (kill switches), and can leave none. **Residual (proved by review):** in a browser without `ancestorOrigins` (older Firefox releases: the suite's
  Nightly has it and the e2e turns it off; current release Firefox has it, Firefox 161.0 confirmed on 2026-12-01, D940;
  Firefox ESR not checked), **any script on the widget's own origin defeats frame-only with one
  inner frame** (a plain frame or an `about:srcdoc`/`about:blank` one, which has its creator's origin): the vault then
  sees a framed parent, and the browser says only that every page above is one of the app's web addresses, not which.
  It is not a question of how the widget's site is designed. Nothing else the vault can read tells the cases apart:
  `window.top === window.parent.parent` gives only the depth, `document.referrer` is the parent's (and can be
  suppressed), and the top-level page's origin is unreadable across origins. A sound check would need the top-level
  page to prove itself: a message from `window.top` (checked by `event.source === window.top`), whose `event.origin`
  the browser sets, answered only by our code on that page (the SDK or a small helper) on a registered web address
  that isn't frame-only; a protocol change, listed as a possible follow-up in D934, not built. **Residual:** a tightening reaches a vault at
  its next page load; a vault already open on a page that used the address on its own keeps working until it reloads
  (a removal stops its sessions at once).
- **Where the page asking sits** (D934, piece P11, after PR 162's review): the vault, never a page or the SDK, says
  where its parent is, from the same two reads: the top-level page's address where `ancestorOrigins` names it (each
  entry checked as one of the app's), else only that the browser didn't say. The windows keep the page asking (the
  parent) as their subject, exactly as before: "Signing in to {App} at {parent}", "From {App}" and its address, the
  consent sentence. They add one neutral, muted line under it: "Shown inside a page at {top}." or "Shown inside
  another page. Check your browser's address bar shows a site you trust." Never "You're on {top}" and never {top} in
  the "at" slot: nobody checks that an app's web addresses belong to whoever runs the app, so an app listing a popular
  site that frames its content (an embed, an ad slot) must not get that site's name as its headline. Display only:
  every signed digest, share, record and token still binds the parent origin, unchanged.
  Popups and the vault authenticate each other by `event.origin` and
  `event.source`. The vault's first message, `connected` (no data), goes only on the port of the hello it took, after
  every one of those checks; a hello it refuses, and its 403/503 page (framed nowhere, no script), get no answer at
  all, so a page that frames it learns nothing from the handshake (D262). The SDK's `no_answer` names only the page's
  own `location.origin` (`data.origin`, D427), which the page already knows: the vault still says nothing. The SDK's one retry inserts the same frame
  (same name and `src`) after removing the first, closes the first's port and ignores its late events; a failed
handshake removes the frame and closes its port, as `destroy()` does.
- No message in any direction carries key bytes, S, PRK, a CKD response, a token or a session secret, except
  `relayKey` from the vault to its authenticated login popup (schemas: `packages/core/src/protocol.ts`).
- **The export window's key on screen and in the clipboard** (D268, `packages/web/src/auth/export-page.ts`
  `showReveal`, `clearClipboard`; the shared reveal `key-reveal.ts`): the window walks three steps (Verify, Understand,
  Export; `EXPORT_STEPS`, D765); after the typed `EXPORT`, and once the user has ticked the `.jp-check` box with
  their own click (a script's change unticks it; unticking hides a shown key; the erase disables it), "Show key" /
  "Hide key" toggles the key on screen
  (selectable only while shown; hidden again on window blur, a hidden tab and pagehide; taken off for good at the
  erase, D111), and "Copy key" writes it with `navigator.clipboard.writeText` inside the click, shown or not (a hidden
  key never enters the page). Both act only on trusted events (`isGesture`). No `execCommand('copy')` fallback: it
  would need the key in a hidden selected text field; without the Clipboard API the page says to copy by hand.
  **Accepted risk:** a copied key leaves Hana's control: clipboard history, synced clipboards, other apps and
  extensions can read it, until the user copies something else. The page tells the user so and tries to blank it
  (an empty `writeText`, never a read, so no permission prompt) 60 s after the last copy, at the erase and at pagehide,
  only while it has focus and only if it hasn't blanked it since. That works on Chromium; Firefox and Safari want a
  user gesture for each write and likely refuse it, and a closing page may not finish it anywhere.
- One display-safety rule (`packages/core/src/display-safe.ts`, also served as `@hana-id/core/display-safe`; D118,
  sweep AUTH-5/CORE-4 and AUTH-2; the workspace's one module for it since D904, which moved the app-name rule's, the
  email issuer's and the manifest operator names' copies onto it with no change in what they accept): text with a
  control (other than tab and newlines in messages), format, bidi, private-use, separator or other default-ignorable
  code point (variation selectors and tag characters included), or a lone surrogate (half of a UTF-16 pair, which a
  JSON `\ud800` escape can carry in; since PR 160's review, D932), is shown as hex (messages, decoded strings) or
  refused (policy labels and names, app names wherever an app is named, in the vault config, `GET /v1/app` and every
  popup message). App
  names, origins and decoded values are also bidi-isolated in the popups' CSS. Check-mark look-alikes are stripped
  from partner contract names.
- Solana, phase 1 (D1095, D1098, D1099; built, switched off in every env): only with the manifest's `solana` block, which only
  a testnet `local*`/`sandbox*` env may have (schema, `gen-envs`, `gen-wrangler`; no checked-in manifest has it).
  The Solana key is its own HKDF output (`("solana", "ed25519")`, account 0), never the Stellar or NEAR key, so a
  signature one chain asks for can't be valid on another (Stellar raw signing can't make a Solana transaction
  signature). The vault signs exactly one shape, checked by the same function (`solanaPlainTransfer`) in the vault
  before any popup, in the window on its own decode, and in the signer on the bytes it signs: one System Program
  `Transfer` of more than 0 lamports from the user's address, which is the fee payer and the only signer, to another
  account, legacy or v0 without lookup tables. Every other program, a second instruction (so a durable nonce's
  AdvanceNonceAccount), lookup tables (the window could not see their accounts), another fee payer or signer, a send
  to oneself and anything that doesn't decode strictly (`solana/codec.ts`: minimal lengths, no trailing bytes, no
  duplicate keys, only legacy and v0) are refused before any popup. A Solana message names no cluster, so a mainnet
  message would get a mainnet-valid signature: before any popup every provider in the block must answer devnet's
  genesis hash (pinned in core) and call the recent blockhash valid, for every app; a failure, a wrong cluster or one
  provider that doesn't vouch refuses (fail closed). **Accepted for testnet only, never for mainnet (the Tech Lead,
  D1099 point 3; mainnet-readiness row 7.21): the block may name one provider, and then that provider alone vouches
  for the cluster.** A provider lying about both the genesis hash and a mainnet blockhash, with a partner page asking
  for a mainnet send, gets the user a mainnet signature of a send they saw and approved in the window (the window shows
  "Solana (test network)"). **Before any mainnet Solana this must change: two providers from different companies,
  both required to agree on the genesis hash and on the blockhash** (the schema requiring `rpcFallback`, the vault
  requiring both). The address reaches only an SDK of
  0.9.0 or later, and only such an SDK can sign for or export it; the approval window refuses a Solana request in a
  build without the switch (its own check); a provider's answer is read up to 16 KiB; no Solana kind is auto-approved;
  an export's `key_exported` row names `solana` (to an API that lists it in `walletChains`; migration 0052); the export shows base58(seed ‖ public key) only in a build with the
  switch (the window refuses a Solana context otherwise, `config_mismatch`).
- Sui, phase 1 (D1095, D1103; built, switched off in every env): only with the manifest's `sui` block, which only a
  testnet `local*`/`sandbox*` env may have (schema, `gen-envs`, `gen-wrangler`; no checked-in manifest has it). The
  Sui key is its own HKDF output (`("sui", "ed25519")`, account 0), never another chain's key; its address is
  BLAKE2b-256 of `0x00 ‖ public key`, so the derivation adds a tuple and moves no existing address (the vectors are
  pinned and reproduced by `@mysten/sui`, a devDependency only: the vault has no Sui SDK, only our own BCS reader on
  `@noble`/`@scure`, checked byte for byte against it). The vault signs exactly one shape, checked by the same function
  (`suiPlainSend`) in the vault before any popup, in the window on its own decode, and in the signer on the bytes it
  signs: a programmable transaction of exactly `SplitCoins(GasCoin, [amount])` then `TransferObjects([that coin],
  recipient)` with exactly two pure inputs, more than 0 MIST, from the user's address, which is the gas owner and so
  the only signer, paying from 1 to 32 of its own coins, to another address. A Move call, any other command or input
  (an object, so a token or NFT), a sponsor, another sender, a fee from the address balance (a coin reservation, which
  the window couldn't check), a send to oneself, an expiration naming another chain, and anything that doesn't decode
  strictly (`sui/codec.ts`: minimal ULEB128, no trailing bytes, only V1 programmable transactions, an unknown variant
  refused, never skipped) are refused before any popup. The window shows the amount, the recipient and the gas budget
  as the most the fee can be. Most Sui transactions name no network, so before any popup every provider in the block
  must answer testnet's chain identifier (the genesis checkpoint's digest, pinned in core) and hold every gas coin at
  exactly its version and digest, owned by the sender (a mainnet coin's object id, version and digest don't exist on
  testnet; the check is by version, so it proves the coins exist on testnet, not that they are unspent), for every app; a failure, a wrong network or one provider that doesn't vouch refuses (fail closed).
  **Accepted for testnet only, never for mainnet (mainnet-readiness row 7.22): the block may name one provider
  (Mysten's GraphQL, the only public one a browser can call today), and then that provider alone vouches.** A provider
  lying about both, with a partner page asking for a mainnet send, gets the user a mainnet signature of a send they saw
  and approved in the window (which shows "Sui (test network)"). **Before any mainnet Sui: two providers from
  different companies, both required to agree.** The fee shown is the gas budget, a true upper bound, with no cap or
  warning and no gas price shown: accepted for testnet, a cap or a warning before mainnet (mainnet-readiness 7.23). The address reaches only an SDK of 0.9.0 or later, and only such an
  SDK can sign for or export it; the approval window refuses a Sui request in a build without the switch; a
  provider's answer is read up to 16 KiB with an 8 s limit, no credentials, no referrer and no redirects; no Sui kind is
  auto-approved; an export's `key_exported` row names `sui` (migration 0053); the export shows `suiprivkey1…` only in a
  build with the switch (`config_mismatch` otherwise).
- The approval popup decodes every Stellar operation field by field (`packages/core/src/decode/stellar.ts`; no
  operation is shown as raw XDR only). Account-control operations (a `setOptions` signer, threshold or master-weight
  change, `accountMerge`) get a red banner at the top of the transaction and a warning per operation naming the new
  signer and weight, the thresholds, the master weight or the merge destination, in a style stronger than the
  routine `danger` notice (`render-approval.ts` `ACCOUNT_CONTROL_BANNER`, `accountControlWarnings`; D110, sweep
  finding CORE-1).
- NEAR (D722, D723, D726): `near_tx`, `near_delegate` and `near_message` are decoded by the popup from their borsh
  bytes only (`packages/core/src/near/codec.ts`, strict; `decode/near.ts`; `render-approval.ts`): network, sender,
  receiver, every action (a call's method, deposit, gas and its arguments as escaped JSON or hex, always in full in a
  scrolling box flagged when it holds more than it shows; in the details since D808, folded at first, with a red
  risk line when the arguments aren't JSON), the NEAR leaving the account (a global contract's burn,
  0.0001 NEAR per byte, included). The popup and the vault refuse a transaction or delegate action whose signer or key
  isn't the user's, and a transaction that relays a delegate action (`near_relayed_delegate`: its signer prepays every
  deposit inside it, nearcore's `total_deposit`). In a relayed delegate action the relayer prepays deposits and
  transfers (refunded to the user's account if an action fails), and the popup says so (D858 as amended by D884: the
  fee row, only in the folded details, "Free. Sponsored by {App}." speaks about the fee only and names the app as an
  attribution, not a fact the popup checked (it can't see who relays; it can guarantee only that the user's account
  pays no fee); NEAR the action attaches or sends is in view as "NEAR it sends, not from your account"; the window never says
  a relayed request costs nothing;
  the "NEAR leaving your account" row reads "None of your NEAR." when no NEAR or token of the user's that Journear can
  see leaves, and "None of your NEAR. It can move tokens you hold." for any other action with a contract call (D884's
  review: with the fee row in the details, the main view still says what every free action costs, tested); every relayed call to another account carries the amber "This acts as you: {contract} can
  use anything you keep with it." except Journear's reviewed calls (D885, below: no amber line and no "NEAR leaving
  your account" row, their own line saying no money or tokens move); only a live app's says, in amber, that the approval names no network). AddKey (any), DeleteKey, DeleteAccount, DeployContract and
  UseGlobalContract are shown under `NEAR_ACCOUNT_CONTROL_BANNER` with a warning each, mirroring D110 (shown, not
  refused); a call to a contract on the user's own account and a DeployGlobalContract (its burn) get a red warning
  too; no NEAR kind is ever auto-approved (`NEVER_AUTO_APPROVED_KINDS`). NEAR bytes name no network, so the vault
  checks the claim on its env's RPC before any popup: a `testnet` transaction's block hash must be a testnet block
  (fail closed), a `mainnet` one's must not; a test app's `mainnet` request is refused; a test app's delegate action
  must have the user's key on testnet, a nonce above it, above (height − 10,000) × 10^6 and below height × 10^6, and an
  expiry within 10,000 blocks (fail closed), and only FunctionCall and Transfer actions to a `*.testnet` receiver
  other than the user's own (`near_delegate_test_app_action`, `near_delegate_test_app_receiver`); for a test app both
  of the env's providers are asked and every answer must pass (one lying RPC can't vouch for a block, a key or a
  height), and an env with one provider fails closed outside local* envs (`near_rpc_single_provider`). The popup labels a network it didn't see checked as the app's claim. NEP-413 messages name no network
  and are not refused for test apps, like SEP-53 and EIP-191 (D35); the popup flags a recipient that isn't the page's
  host and writes out non-ASCII recipients.
- **The plain summary and the fold (D808–D813).** The popup leads with `summarizeApproval`
  (`packages/core/src/decode/summary.ts`), built only from its own decode and the vault-pinned address and origin: the
  app's name is a placeholder the page fills with the vault's name as a text node; partner-chosen values (addresses,
  account ids, method names, token ids, a sign-in domain) are text in mono; no decoded string (a typed-data type or
  domain name, a message) is put in a summary, and a value that isn't display-safe is left out. Every warning and danger
  line is outside the fold and can't be hidden: account control (D110, D723), own-contract calls, global-contract burns,
  raw signing, the spend warnings (ERC-20 `approve`/`increaseAllowance`, `setApprovalForAll(true)`, EIP-2612, DAI and
  Permit2 typed data recognised only by their exact shapes and Permit2's canonical contract, a Soroban SEP-41
  `approve` anywhere in an authorization tree, NEP-178 `nft_approve`; red at 2^96 or the type's max), "can't explain",
  NEP-413's recipient lines, the network lines (D35, D726), the test-app note and the mainnet demo block, the
  out-of-policy reason, a Stellar memo; the red banners and lines come right under the headline, before anything a
  partner sizes. The rule: when the summary can't carry every term that decides what the user gives up, the request
  isn't explainable. So a Soroban call or authorization entry is explained only when its authorizations hold exactly
  that token call and nothing under it (every other authorized call is listed in a line of its own); Stellar offers
  show the least returned or most paid at their price, claimable balances their claimants (any condition: not
  explained), pool deposits and withdrawals aren't explained (the request names no assets), an offer with a malformed
  price isn't explained (never divided by). Steps are grouped in at most four lines (D814): never two recipients,
  assets, contracts or methods in one group, each with its count and exact or bounded total, value to others before
  the user's own account, the largest amount to others never left out (a control change or grant never gives way while another line can; when one
  must, it is named in its own red bullet, as every left-out control change, grant and value to someone else is); any left-out group gets a bullet in the red
  box (when it moves or grants value or changes control) or the amber one, and the request isn't explained. Every red
  item is in one red box: the most serious in full, every other as a bullet, none dropped, except a control bullet whose
  step's own line (or single-step headline) is in view and names the same key, signer or address in full: matched on the
  step, never on text, so every control change is still named in full at least once above the fold. A control change's key, signer or address is always shown whole (a cut key could be ground to resemble a
  key the user expects), and a spender is shown whole, marked "(not checked by Journear)" unless Journear checked it:
  since D859 in its own labelled row ("Key", "Who gets the permission", "To", …) right under the sentence that names it
  by a short form (the headline's after the red box), in one piece (D876: no groups; a value wider than its box wraps
  at the edge), never folded or cut; two values in one request
  that share a short form, or one sharing the user's own address's, are numbered ("account 1") instead of shown by it;
  short forms are hidden from screen readers, which read the row (`IdBook`, `idProblems` checks every rendered window
  in the web tests). **The "at a glance" layout (D974, 2026-12-07)** keeps every item above in view, in this order:
  the title (the headline without "{App} wants to", every value kept), the red box, the amber box, the "What changes"
  card (rows read only from the signed bytes, `summary.movements`: never an estimate, never a symbol a token gives
  itself, each counterparty whole once in its row), the title's id rows, the lines, the account, network and fee rows,
  the notes, the partner's box, then the fold ("More details"). The card appears only if its rows are the complete set
  of what the request moves or allows, or it says "and maybe more" under the line saying Journear can't check the call;
  a call Journear reads that moves something the card doesn't model gets no card, never a row of only its dust coin
  (PR 224's review, M1). Since D974's second pass (2026-12-08) the card also models, each only when complete: a listed
  token's `transferFrom` from the user, `increaseAllowance`, `setApprovalForAll(true)`, ERC-721/1155 transfers from
  the user, EIP-2612/DAI/Permit2 signatures (listed tokens, owner the user, a named network, no witness), sponsored
  batches of modelled calls without the setup, NEAR `ft_transfer_call`, `nft_transfer`, `nft_approve` and multi-action
  requests, Stellar account creation, path payments to others ("They get", at least), Soroban `transfer`/`approve`
  whose authorization is exactly that call, and multi-operation requests. Still no card: offers, relayed NEAR,
  unlisted-token permissions and `transferFrom`, Permit2 witness forms, typed data without a network, batches with
  the setup or sending coin, an expired Permit2 signature or allowance. **Since D978 (2026-12-08)** a function Journear
  recognises is read as a claim unless the contract is known: on Journear's reviewed list for that exact network
  (D860) or verified by Journear (trust in the contract and its operator, some of whom can upgrade it, not a proof of
  its code). A recognised selector proves nothing about what a contract does, and the call runs as the user, so it
  can use any permission the user gave that contract. On any other contract an EVM call (sponsored or not), an
  EIP-2612 or DAI permit for it, and a Soroban token call or authorization keep their sentence but get the red
  "Journear can't check what this does" line of a call Journear can't read, with "The title is only what the program
  says it does." in it, and no card rows (coin sent with the call stays "and maybe more"). The line leads the red box
  unless the call makes a red grant ("No limit. … now or later."), which then leads in full with the line as its
  bullet (review of PR 234). The bullet is in full and names the program ("Journear doesn't know the program
  {0x1111…1111}. It could take your money or tokens.": the re-review of PR 234, the Tech Lead's wording 2026-12-08),
  because the grant line is the unknown program's to choose: it can name a verified spender ("… (checked by
  Journear)") or the zero address and read as reassurance. In a sponsored batch, or among NEAR
  actions, such a call takes an unknown call's place and always counts as moving value, so it is never hidden ahead
  of one and never turns the left-out line amber. A NEAR standard method (`ft_transfer`, `ft_transfer_call`, `nft_transfer`, `nft_approve`, …) on a contract
  not on the list gets D810's amber "may move tokens" line and no card. So a recognised function on an unknown
  contract never reads safer than an unknown function on it (a property test, `approval-unknown-contract.test.ts`).
  **D1011 (2026-12-10; live on sandbox-dev since that day's second deploy):** a function's or a NEAR method's name is the program author's own word
  (a harmful method can be named `claim_free_reward`), so it is in no title and no line: a lone EVM call that
  Journear can only call "use the program", on a program it doesn't know, is titled "Use an unknown program", with
  the program whole in its "Program" row and the plain red line; a NEAR call is "Use stamps.testnet", and its amber
  "may move tokens" line doesn't repeat the method. The names stay in the folded details. No risk level changed.
  One effect on what is shown: plain NEAR calls to one program are one line with their count whatever their
  methods, so several different plain methods no longer overflow the four lines; the red "steps not listed" box
  that overflow brought is gone for them, and a relayed request of only such calls drops the repeated "None of
  your NEAR" row as one such call does. A value-like name still brings the amber line, and a call Journear can't
  read still has its own line and the red box. Stellar program calls follow the same rule (the follow-up of
  2026-12-10): no function name in a title or line for a program Journear doesn't know, the program whole in its
  row, the red line unchanged, and no steps merged (so nothing is weaker there).
  Not changed: listed tokens, verified contracts, Permit2 (its canonical contract), what the vault checks and signs,
  and auto-approve (it matches the policy's exact contracts and selectors, never the summary). Every card group names its own counterparties
  ("To", "Who can spend it", "Program"), also an address an earlier group named (by its short form, "(written out
  above)", the whole value once: D859). After PR 225's review (M1), amounts are paired with recipients: inside a
  group, each counterparty's rows come in the order of the bytes, followed right away by its own labelled row, and
  each row's accessible name ends with that counterparty ("You send 1,000 USDC, to GCI2FC…UNWJ"); a "They get" row
  is unlabelled only when there is exactly one "You send" and one "They get" recipient, the same; coin attached to a
  call and `ft_transfer_call`/`nft_transfer_call` receivers are "Program". A property over every fixture checks each
  row against the who-row rendered with it (`approval-glance.test.ts`). Two
  facts moved into the fold: a "can't check" line's bracketed reason (D810: the visible line still states the risk in
  its colour; the reason is Journear's own wording, not a fact of the request; every `cannotTell` line, the amber
  `contract_creation` one included; a bullet keeps its bracket), and, only when the card names a listed token, that token's contract and its "This is the
  real {symbol} token" sentence (D859 amended: the token was matched on Journear's reviewed list by exactly that
  contract on exactly that network, D860, and the card says "Real {symbol}, checked by Journear"; an unlisted or
  look-alike token keeps its contract and warning in view). A test over every window fixture holds it: every
  `summary.warnings` item outside the fold, the red box right after the title, every movement a named group outside
  the fold (`approval-glance.test.ts`, `approval-glance.spec.ts`). Amounts are shown with at
  most six decimals, rounded against the user (up when leaving, down when received), never as 0; a Stellar
  transaction says the XLM that can leave the account; the user's account in muxed form (M…) counts as the user's in
  every comparison (the vault signs a muxed-source transaction once approved; the matcher never auto-approves one).
  Every NEAR function call and every Stellar step that moves, grants or claims value is always listed. `summarizeApproval`
  is total: a failure while building it gives the unexplained summary with a red "Reject it unless you are certain",
  and the tests check no valid request ever gets it. The page builds each screen before switching to it: a failure shows the refusal with no
  Approve, never the previous screen, and Reject and Approve answer only the request they were drawn for. The technical details are a native `<details>`, always folded at first,
  for every request, raw signing included, and the user can always open them; nothing a partner controls changes that.
  Trade-off, the Tech Lead's decision (D810, 2026-11-17): for exactly the requests Journear can't explain, the technical
  facts are one tap away rather than on screen, and the risk is stated in plain words above them instead ("Journear
  can’t check what this does (reason). It could take your money or tokens. If you’re not sure, reject it.", amber
  ones ending "Approve only if you expected this from {App}."; raw signing: "Signing this could hand over your whole
  account and everything in it. Reject it unless you know exactly why you’re signing."), red where what can't be read could move value or control with no
  visible bound, amber otherwise. A user who approves without opening them relies on that line alone. A Soroban contract creation lists every call its authorizations hold and is red when it has any or runs a constructor; a NEAR function-call key states its fee allowance. A token gets a symbol and decimals only from Journear's reviewed list
  (`known-tokens.ts`, D860: issuer-published ids only, each with its source and date; the mainnet demo's tokens on it,
  tested), matched exactly per network (EVM addresses in any letter case), never from a contract's own claim; a
  collectible on the list never gives an amount a symbol; the line beside a listed token, "This is the real USDC token
  (…).", speaks about the token only, never the request; a Stellar asset whose code is a listed symbol, or has its
  shape (case, trailing digits, 0/O-style characters), but whose issuer isn't the listed one gets an amber "This is
  not the USDC Journear knows (…). It may be a copy." (EVM and NEAR tokens carry no trusted name, so no such line
  there). The test-app note claims only "Test app: test money only. Don’t keep real money in this account." (D974; it was "…
  works only with test money. …"): a test
  app's relayed NEAR approval stays the accepted residual of D729 (Known open issues), which that advice covers, and
  the window keeps the note in view on it (below).
  **The test-app badge** (2026-12-08; the word "Sandbox", its place and the build the Tech Lead's choices that day;
  amended after the security review of PR 232; `approve-page.ts` `testAppMarks`, `testAppRequestKind`): on a request
  window a test app is marked by a "Sandbox" badge at the header's right edge, in Journear's own column apart from the
  partner's name ("2 of 3" under it), its own element after the name's paragraph in the page's order; screen
  readers hear the name, then "Sandbox, marked by Journear Passport: test app, …" with what it means for the request
  ("test money only" only on a request limited to test money, the demo off; "don’t keep real money in this account"
  otherwise, and on a request the window can't read or the screen for one it couldn't show; the demo's words with the
  demo on). The two notes about the app (that note, and the real-money demo's paragraph, D573) leave the view only
  where nothing about the request rests on them: the first to the fold word for word, on a request limited to test
  money (an EVM transaction, a sponsored action or typed data naming its chain, a Stellar transaction or authorization
  entry, all bound to their network by what is signed; a NEAR transaction, bound by its block hash, which the vault
  found on the test network) and on one the window can't read (no Approve); the second shortened to
  `TEST_APP_DEMO_DETAILS` with the same facts. Every line about the request itself stays in view, word for word: the
  red and amber boxes; the real-money demo's red banner and its why line on a request for Base or Stellar's public
  network; on a relayed NEAR call, the note itself, or with the demo on the demo's paragraph (the renderer leaves out a
  live app's "could also be used on the real NEAR network" line for a test app, D726, D729, so the note is that
  call's caution); typed data's "not limited to test money" note (with the demo on, where before the badge only the
  demo's paragraph was in view, its demo-on form "Test app, but this signature isn’t limited to test money. Keep only
  small amounts in this account.", the Tech Lead's ok); and a message's or raw signing's "counts on every network" note. A unit
  property test renders one request of each kind for a test app (a send, an unlimited permission, an unknown call, a
  Stellar payment and authorization entry, a NEAR transaction and relayed call, typed data with a network, without
  one, and a token permission without one, messages, an unreadable message, a NEAR message, raw signing, a request
  the window can't read), the demo on and off, against the window before the badge, frozen in the test (origin/next @
  `56e9aed2`'s rule and notes, word for word): every box and note that was in view still is, except the moves named
  above, each checked to land on its fold line; the banner is checked on both demo networks with the flag on and off.
  What leaves the view: on a request limited to test money, the advice "Don’t keep real money in this account" (in
  the fold; the badge's name for screen readers says "test money only"); with the demo on, that real-money requests
  on Base and Stellar are possible here, capped and always asked (in the fold; each such request has the red banner,
  its limit and the balance warning in view). The reviewer's observation, kept as the Tech Lead chose the word: on a
  plain test-app request the only mark in view, "Sandbox", says neither "test" nor "money"; the badge's name for
  screen readers and the fold's line say both. **The badge's words in app names** (after the same review, the Tech
  Lead's yes of 2026-12-08; console-core `test-app-words.ts`; tightened after the re-review, N1): a name may not hold
  "Sandbox", "testnet", "test app" or "test money" (so "test network" too) anywhere in a word ("Sandbox™", which NFKC
  writes "SandboxTM", "Sandbox2.0", "Sandboxs", "MySandbox", "Contestapp", a CamelCase part), nor "Sand Box", "Test App",
  "Test Net", "Test Money" as two words whose first is exactly "Sand" or "Test" (with a mark or a number glued on),
  compared after the look-alike fold (NFKC, accents dropped, look-alike letters and digits mapped, lower case, letters
  split by spaces joined) and, in this check only, with negative circled, negative squared and regional-indicator
  letters read as the letters they show (🅢, 🆂, 🇸: NFKC has no form for them; the shared fold, and so the look-alike
  and brand checks, are unchanged). The API, the console, the platform API and the operator CLI refuse it at save time
  (`appNameProblem`), and a stored one reads "Unnamed app" in Journear's windows and Passport Home (`shownAppName`) and
  "an app" in mails. Allowed: "Sandboxed", "Sandboxing" and "Sandboxer" (ordinary words, the only exception, and only
  in plain ASCII letters followed by a letter or the word's end: what only folds to them, "Sandboxᵉᵈ", "Sandbox3d",
  "Sandbox€r", or has a mark after, "Sandboxed™", is refused), "Test" or
  "Testing" alone, and words ending in "test" written apart ("Contest App", "Latest App"); docs/integration.md "App
  names" lists both sides, checked by a unit test. Since the final review (F1, F2): a name may hold no blank but the ordinary space (every
  other space separator, the blank Braille cell and the Hangul fillers are refused at save time, `normaliseAppName` and
  `appNameProblem`, and a stored one reads "Unnamed app", `shownAppName`; this check also drops them before reading the
  words, so "Sandb ox" with a hair space is found), and in this check only "×", "✕", "✖", "⨯", "╳" read as "x" and "†"
  as "t". What holds: the listed words and their look-alikes can't appear in a
  live app's name, and a live app can't name Journear (the brand rule). What doesn't (the re-review's N3, the
  residual the Tech Lead decides on): other words that say "test" still pass ("Test", "Demo", "Beta", "Devnet",
  "Sepolia", "Staging", and the same words in other languages, "Prueba", "Teste"), as do symbols the fold doesn't read
  as letters ("Sandb○x"), so a live app's name can still suggest testing beside the badge's place; the badge is
  Journear's own element, outside the name's text, and a live app's network row names the real network.
  The consent window keeps both notes in view, with piece 5's switch on too (D1058: its header and notes are unchanged, only the body below them is). Opening or closing the details (the request windows', and with that switch on the consent window's) is ordinary content: the Approve guard is neither
  armed nor reset by it (a unit test and an e2e test check), and a box inside closed details is measured again on
  toggle (`watchOverflowing`). A Stellar passphrase that isn't display-safe is shown as hex. Residual: a spend shape the summary doesn't recognise (a router call, Permit2's witness
  variants, Permit2's `approve` transaction) gets no spend warning; an EVM call it does name (`deposit`, `withdraw`) or a
  NEAR call with JSON arguments folds its arguments, which can move tokens the summary doesn't describe (a name with
  `transfer`, `withdraw`, `approve`, `send`, `swap`, `execute`, `burn`, `remove_liquidity`, `unwrap`, `claim`, `redeem`,
  `stake` or an `mt_` prefix, not a `get_`/`view_`/`is_`/`has_` read, gets an amber "may move tokens you hold" line; a standard
  `ft_*`/`nft_*` method whose arguments aren't exactly the standard's is red and not explained, D810 amended). A control
  bullet whose step's line is in view is dropped, except where it says more than the line: NEAR's removal of the user's
  own key, a Stellar `setOptions` that sets the account's own key to weight 0 ("you lose control") and any Stellar
  threshold change ("wrong values can lock you out"; the request doesn't carry the account's weights), D814 amended.
- **The delegate's typed-data domain on the generic path (D833, enforced).** `eth_signTypedData_v4` in a pinned
  delegate's EIP-712 domain (an `Execute` that would run calls as a delegated account, naming any relayer and value) is
  refused by the vault before any popup or policy (4100 `sponsor_domain_reserved`, `vault/signing.ts`), on the
  normalized object and again on the object it hashes; the popup's decoder refuses it too, so no policy can match it.
  The name must match exactly: a padded or look-alike name is another domain, whose digest the delegate never accepts.
  Type-4 transactions and `authorizationList` stay refused on `eth_signTransaction`/`eth_sendTransaction` (the port's
  `parseEvmTxRequest` and the SDK's `normalizeTxInput`).
- **Sponsored EVM actions in the window (D831, D839, D850).** The page chooses the calls,
  the vault the rest of the subject; the popup trusts neither. It decodes the subject bytes itself
  (`decode/evm-sponsored.ts`) against its own build's `evmSponsor` and offers no Approve unless the subject decodes
  strictly (value 0 on every call, no call to the zero address, the account or the delegate, 1 to 8 calls), names the
  context's chain, the build sponsors that chain, the delegate is the pinned, non-placeholder `SPONSOR_DELEGATES` entry
  and the build's, the relayer is the build's, the account is the request's, and every call names a function. Each call
  is summarised by the same code as an ordinary transaction's call, so a sponsored `approve(spender, unlimited)` gets the
  same red line (tested for every known signature); the fee, free because the relayer must be the build's own, is only
  in the folded details as "Free. Sponsored by {App}." (D884: a fee row in the main view means the user pays it; a
  sponsorship the popup can't verify is refused, never shown as free); the amber one-time setup note
  appears exactly when the subject carries an authorization nonce, and the digest binds it. Never auto-approved
  (D839). The deadline must be at most 2 hours ahead of the popup's clock and at most 5 minutes past it (drift
  tolerant; the vault, the API and the contract check the exact window). Not checked by the popup: `minGas`, the app's
  allowlist (the vault and the API do). Free sends remove the fee as a brake (an account without ETH can now run a call): the
  allowlist (D835) and the limits (D836) bound what a page can get sponsored, and no extra line was added (D850).
- **Sponsored EVM actions in the vault (D855, D856; built, not live).** Thinking as a malicious partner page and as a
  lying API (`vault/evm-sponsor.ts`; tests `packages/web/test/vault/evm-sponsor.test.ts`):
  - What the page chooses: the calls (each shown in the window and decoded by the popup itself; value 0, a function,
    never the account, the delegate or the relayer, checked before anything) and the chain, only among the build's
    (`sponsorChains`: test networks, a pinned non-placeholder delegate, a local chain only in a local build; a test
    app's mainnet is `mainnet_not_allowed` first). It never chooses the account (the session's), the delegate (the
    pinned one, which the signers enforce again), the relayer (the build's) or any number the user signs.
  - What the API's prepare answer chooses: nothing it isn't checked for. Its relayer and implementation must be the
    build's (the subject names the build's, never the answer's); whether the account is set up, and at which nonce an
    authorization is signed, come from the vault's own read of the chain through the build's endpoints (`readAccount`,
    `setupNonce`; after the review of PR 76): an authorization only for an account with no code, when the build's two
    endpoints (`rpc` and `rpcFallback`, of two providers, required outside `local*` envs) both answered and agree, at a
    nonce both report as latest and pending and the API named too, so neither a lying API nor one lying provider (nor
    the two together) can get one signed for an account another wallet set up (it would replace that setup) or for a
    future nonce (it would stay usable); one endpoint down refuses the setup, unreadable or disagreeing endpoints refuse
    any action, never falling back to the API (a later action, which signs no authorization, may go ahead on one
    answering endpoint; in a `local*` build with one configured endpoint the setup rests on that one, local only); its execute nonce only decides whether the batch runs (a
    wrong one is a failed or refused send, checked on chain); its `serverNow`
    only detects a wrong clock (the deadline comes from the vault's clock, at most 5 minutes ahead, inside the
    popup's window); its gas window is bounded (`minGasFloor ≤ maxMinGas ≤ 2,000,000`, at least 50,000 per call) and the
    vault signs `maxMinGas`, the highest floor the transaction cap leaves, so a lying low value can't starve a call
    (D855: a higher floor only holds more of the sponsor's budget in reserve, and the relayer pays only gas used);
    `delegation: 'other'` and `allowed: false` are refused before any window.
  - What gets signed: only after one approval, never auto-approved, and only the approved bytes, decoded again and
    compared with the build and the request (`approvedSubject`); one derivation of the EVM key for the authorization
    (only when the approved subject carries its nonce) and the Execute, through core's guarded signers with the
    build's `enabledChains`. A request that runs out of time after the approval (under 45 s left) signs nothing.
  - Where the signatures go: only into the vault's own `POST /v1/evm/sponsor/send` (D832). The page gets
    `{transactionHash, status: 'executed'}` and nothing else; errors carry only exact-shape fields (`status`, `reason`,
    `retryAfterS`, `transactionHash`, `callIndex`, `retryable`) and fixed plain sentences (tested: no signature or
    authorization in any port message).
  - One action per account and chain at a time, across the vault origin's tabs (`busy`, a shared Web Lock taken with
    `ifAvailable`): a page can't stack approvals on one batch nonce.
  - A failed batch that carried the one-time setup is never reported as "nothing changed": the authorization stays
    applied even when the batch reverts (`failedAfterSetup`).
  - Session binding (D856): both calls prove the user's session (the session key's signature over the route, the
    partner origin, the app, the body's hash and the session's EVM wallet proof), so the publishable key alone no longer
    reaches prepare's chain reads or tells whether an address is a user, once the API checks it (its package).
  - Left to the API and the relayer (D847, D851): the allowlist, the budgets, the simulation, the code check, the gas
    limit. A vault without the Web Locks API (old browsers) holds the slot per frame only; the API's nonce checks then
    refuse a racing second tab (`nonce_stale`, "Your account changed…").
- **Journear's demo check-in reads plainly (D854).** `checkIn()` on the pinned `CheckIn` contract (`demo-check-in.ts`,
  on the verified list as "Journear demo check-in" for each pinned chain, tied to the checked-in artifact by a test)
  reads "{App} wants to check you in", with "This is Journear’s demo check-in. It doesn’t move any money or tokens."
  and the contract's name and whole address, and no red box, sponsored or not. Only for exactly that address on that
  chain, exactly `0x183ff085` and value 0: the same selector on another contract or a look-alike address, extra
  calldata or any value keeps the red "can't tell" line and gets no name.
- **Journear's reviewed NEAR calls read plainly (D885).** The stamps contract's `collect` and the demo guestbook's
  `add_message` (`packages/core/src/reviewed-near-calls.ts`), on the accounts the env's manifest names
  (`near.demoStamps`, `near.demoGuestbook`), reach the popup only through the build (`HanaEnv.nearReviewed`), and only
  for an env core records as deployed from the reviewed files and **locked** (no access key: the code can never
  change; neither contract has an upgrade method; sandbox-dev's, 2026-11-12 and 2026-11-13). The build refuses a
  manifest account whose sha256 isn't the record's, or an env off testnet (`gen-envs`). A test pins the sha256 of each
  contract's four build files (`src/lib.rs`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`); `verify --full`
  rebuilds them with the deploy tool's command and compares with the recorded code hashes (observed to match on two
  machines with Rust 1.85.1 and cargo-near 0.22.0, 2026-11-19; other hosts unverified); `check-reviewed-near <env>`
  reads both NEAR endpoints (no key, the recorded code hash, no global contract, both agreeing), a go-live gate before
  each pages deploy (not yet run). A request that is exactly a reviewed call (testnet, that account, one function call
  of that method, no deposit, at most 30 Tgas, strict JSON arguments of exactly the reviewed shape, the Signature
  proof's signature verified by the sender's own key, relayed or direct as the site sends it) reads "{App} wants to
  collect the Arrival stamp for you", "It uses **Journear demo stamps** (…, checked by Journear).". A note or message
  is shown only when it is exactly what the contract stores, one display-safe line with no run of more than two
  combining marks and no quotation mark, and then in a box of its own under "The note" / "The message" (D886's label style) (clipped,
  never inside one of Journear's sentences): the app chooses those words, so they are never called "yours". Their
  amber "This acts as you" line (since D1007 piece 1 "This is done in your name.") goes (and D884's "None of your NEAR." row: their own line answers cost), and for the
  Signature stamp's exact NEP-413 message the "proves to" and recipient lines, its "counts on every network" note
  replaced by what the signature is bound to (your account and the stamps program, which accepts it only from your
  account, for this one stamp; a test app's adds "don't keep real money in this account"): the reviewed code takes no deposit, makes no call and can only add the caller's own stamp or
  message. Anything else, a look-alike account, an extra argument or action, a deposit, reads exactly as before. Per
  contract, not per app: the reading is the code's, whoever asks. No network read was added to the approval path: an
  approval-time code-hash read was rejected (it buys nothing for a locked account). Residual: which commit each deploy
  built wasn't recorded (the files are unchanged since and rebuild to the recorded hashes), and the on-chain facts
  rest on the last `check-reviewed-near` run.
- **Partner labels: the core (D892).** `packages/core/src/partner-labels/` holds the rules partner-written text and
  partner-declared calls are held to (used by the API, the vault and, since D896, the approval window). What it
  guarantees: partner text is one short line of Latin letters,
  digits and five punctuation marks (no other script, look-alike, combining mark, bidi or invisible character, emoji,
  check mark, quotation mark, markup, `@`, `.` or `:`), refusing the listed claim words (checked, verified, official, safe, secure,
  guaranteed, risk, free, fee, refund, insured, approved, recommended, trusted, … with inflections, digits for letters
  and split letters, and common Spanish, French, German, Portuguese, Italian and Malay forms), no Journear, Passport
  or Hana, no name on Journear's reviewed lists (protocols, contracts, tokens, network coins), no "you"/"your", nothing
  that looks like an address or an amount, and no plain-words jargon (`partnerTextProblem`, one function for every
  place). The sentence is built by the window from a fixed verb list, joining words, the checked object phrase and
  the request's true values, returned as structured parts so partner words are set apart from Journear's.
  `matchLabel` matches only exactly the declared call: the document's network, account or contract, and code or Wasm
  hash (an input; missing or different is no match), one action with nothing nested, every constraint met, no
  undeclared argument, strict JSON for NEAR (D885's parser), every value showable; token symbols and decimals only from
  Journear's known-token list (an unlisted token is raw units with its id), "your account" only for the user, an
  address book name only for an exact entry. It never removes or lowers a warning: it decides nothing about trust or
  colours. After PR 114's review it also refuses contexts and standard methods Journear reads itself (a partner label
  never replaces Journear's reading), requires every account, amount or token argument and a non-zero deposit to be a
  shown field, returns every true value (`values`), marks token amounts as the partner's description, allows one
  short partner phrase per sentence, and adds deny-lists for negations, the window's own words, amounts in words,
  money, phishing, ownership and other currency, wallet and bank names; it requires the vault to have checked the
  NEAR network and validates the code hash it is given. A word filter is a first filter, not a guarantee; the Tech Lead
  chose a staff veto over required review (D894, below). Who ties a label to code: D900, below.
- **Partner labels: storage, the guarded change, the staff veto (D894).** Invariants, all enforced in the API:
  (1) only an on-chain `Owner::Oidc` of the scope proposes or removes, with a step-up the API verifies itself, bound by
  its nonce to the scope, the entry, the document's sha256, the attached apps and the scope's `labels_version`; staff
  have no way to propose, edit or expedite a document; (2) a version reaches users only after the admin Worker's notice
  to the org's security contacts was accepted (with a cancel link) and `appChangeDelayMs` later (24 h in production),
  never a waiver, and only while no staff block, review hold or switch keeps it off; (3) an entry is the org's, in one
  scope, attached only to live apps of that scope and org, and `GET /v1/app` serves it only to such an app whose org
  and scope are the entry's at the time of the read; (4) the server stores the text exactly as proposed (immutable by
  trigger) and its sha256, and every reader re-parses: the API at the proposal, the staff feed and the notice for their
  preview, the vault's `verifyDeliveredLabels` (its own hash and parser, the env's network; anything else is dropped)
  before the window may show anything; (5) labels travel only on the vault's own `GET /v1/app` read, from D1 on every
  request (no cache), `no-store`, and only with `PARTNER_LABELS = "on"` (off in every deployed env); a staff switch
  or block is in the next read, and piece 3 must hold labels to a fresh read as policies are (`POLICY_FRESH_MS`, D62);
  (6) staff switches only turn labels off; turning back on re-serves only versions that passed the guarded path, Allow
  only lifts a review hold, never a version's time, and review turned on holds only versions due after it (so no press
  depends on the hourly job's timing); staff never cancel a label change (they Block, with a note), and no proposal is
  taken while an org's or everyone's labels are switched off; every staff act is in the staff audit log first and in
  the API's ledger.
  Accepted (the Tech Lead, option 1): a mildly misleading phrase that passes the text rules can go live if nobody looks during
  the wait; it is always the partner's attributed words beside the request's true values and every warning. Residual,
  as for origins and policies: a D1 write can skip all of it; drift (`labels/drift.ts`) reports it within the hour
  unless the ledger and the switch log are forged too (the vault's own parser and text rules, not its re-hash, bound
  what such a write could ever show). The four attackers' table is in D894.
- **The shared-wallet line (D912, as amended after PR 141's review).** When the app's scope has other apps (one scope
  is one wallet), the sign-in window and the approval window say "This wallet is also used on N other apps." under who
  is asking, with the names behind "See which": on a shared wallet one dishonest or hacked site can ask the user to
  approve moving money from the wallet they use everywhere, and the user's guard is to know that and check who is
  asking. Invariants: (1) the facts are Journear's: `GET /v1/app`'s `otherApps`, from D1, served only to the vault's
  origin, never from the partner page; (2) the partner page never learns them: not on its own `GET /v1/app` (nor the
  export window's), and the vault puts them only in messages to the auth origin (`hana:auth-params`,
  `hana:approve-request`, `hana:consent-request`), never on its port or in anything else it sends the partner
  (`packages/web/test/vault/other-apps.test.ts`; `apps/e2e/tests/shared-wallet.spec.ts`, which records every message the
  partner page receives through a sign-in, a rejected request's error and a declined consent); (3) only apps that have
  had a sign-in are counted or named (`first_login_at`, D462), so an unreleased app's name isn't shown to whoever opens a
  window; (4) names are partner text: cut by Passport Home's rule (`auth/app-name.ts`; one with a control, bidi or
  invisible character, or shaped like a wallet address (D967), becomes "Unnamed app"), checked again by the windows' validator (`isOtherApps`: display-safe, at
  most 128 units, exactly min(count, 5) of them), shown only as text nodes, each quoted in the partner-words box so a
  name can't pass for Journear's words ("and 40 more apps" as a name is shown quoted and boxed; the marks are in the
  box's one text node with the name, still text only); (5) a partner page
  can't make the line disappear: the vault's `GET /v1/app` counts in a per-IP window of its own
  (`<appId>:config:hana:minute`, apart from the partner page's), the vault keeps its last answer naming other apps in
  its own origin's storage (24 hours; a count of 0 is never kept, so a kept answer never proves "alone"), and with no
  fresh read and nothing kept the windows say "This wallet may also be used on other apps." rather than nothing; only a
  fresh read of 0 shows nothing; (6) the line never weakens a warning:
  muted text outside the app's box, before every alert, which keeps its order and colours
  (`packages/web/test/auth/shared-wallet.test.ts`); (7) it never costs a request: a request waits at most 3 s once for
  a read, and a message the window would refuse goes without the line. Residual: `Origin` is a browser's guarantee, so
  a client outside a browser that forges the vault's origin with an app's publishable key (public) can read the count
  and names of the apps on that scope that have had a sign-in; a partner page can still load many vault frames to use
  up the vault's own window from one IP, which the kept answer and the "may" line cover; a kept answer can be up to 24
  hours old while reads are refused, and an open tab keeps what it last read.
- **Partner labels in the approval window (D896, as amended after PR 123's review).** Invariants: (1) a label is
  shown only from the vault's own `GET /v1/app` read younger than 10 s (`PARTNER_LABELS_FRESH_MS`) when the window gets
  the request; older, one fresh read (at most 3 s), else none; a failed, late or empty read is the plain window, never an
  error or a blocked request; after a staff Block or switch-off a NEW window shows the label for at most 10 s, and a
  window ALREADY showing it keeps it until the user decides or the request's 5 min (`APPROVAL_TTL_MS`) run out, about
  5 min 10 s at worst; (2) the window parses every document again with its own parser and text rules, the build's
  network only, and drops two documents for one contract (the vault does too); it trusts the vault's frame for
  freshness exactly as for the app's name; anything thrown while reading labels is no label; (3) partner words appear
  only for a request that is exactly a described call, as the window itself decoded it, always in a plain box (a named
  group) headed "{App} says:" with "These are {App}’s words, not Journear’s." (D903), placed after everything
  Journear says (its headline, facts, memo, every warning box and every page note of any source) with only the folded
  details below; it holds at most 3 rows, repeats no value the sentence shows and has no row for the destination (a
  matching classic payment's sentence ends with Journear's joining word and the address book's name of its
  destination, set apart as every partner value, only for an exact entry of the destination's base account, D907; the
  name counts in the sentence's 40 partner characters and never replaces the address, which is Journear's own To row;
  after PR 135's review a payment's verb must say the user sends money, no address book may list an account whose
  secret key is public (each one-byte seed's and the all-zero key, `public-accounts.ts`), and every preview and diff
  lists every account with its name and full address);
  Journear's own elements are unchanged in text, order and style (tested as "the window without the box is the window
  without labels"); (4) for an app with a classic payment document, five classic operation types that move the user's
  value (from the user's account, G… or its M… form) to an account outside its address book get a red line: a payment,
  either path payment, an account creation, an account merge, a claimable balance claimant, alone or anywhere in a
  transaction; NOT covered: a Soroban token transfer, value through an offer, a liquidity pool deposit, a setOptions
  signer or weight change (an account takeover, not a value move), another account's operation, a fee bump (not
  described yet), NEAR; and a listed account that others share (an exchange's or anchor's deposit address, where the
  memo or muxed id picks who is credited) gets the app's box on a payment that credits someone else (Journear's own Memo
  and To rows show the values; piece 4's console must say "List only accounts that only you control, never a shared
  deposit address."); any other described request that doesn't match gets one amber line in
  Journear's voice; neither carries partner words, and each is appended last to its box (never taking a lead); (5) a
  request a document doesn't speak about, and anything Journear couldn't check (a NEAR or Soroban document whose code
  wasn't tied, D900 below; a NEAR network the vault didn't check), is the plain window byte for byte; (6) the approval
  digest is unchanged: labels are never signed or bound. What a hostile partner or a compromised API or D1 can make the
  window say is bounded by the parser and the text rules in the vault and the window, not by the re-hash: row labels
  refuse Journear's row names and amount, account, fee and network words, and a request id that reads as an amount, a
  token, a claim or Journear's words is not shown (amber) (D896's security argument; the phishing texts tested are
  listed there). Residual: an order number or item id is the request's own short ASCII text, shown in mono inside the
  box; a word filter is a first filter; an app's name can change at once (D896 recommends a staff-feed flag, not
  built); a compromised API can make the red line appear on a legitimate payment (a denial in Journear's voice); the
  routes around the red line listed in (4).
- **Partner labels for NEAR programs and Soroban contracts: the code they are tied to (D900).** No new trust: no API
  change, no new provider, no simulation. Invariants: (1) a NEAR document matches only with the code hash the vault
  read for that exact account from **each** of the env's two NEAR endpoints (`rpc`, `rpcFallback`, the pair a test
  app's delegate check already requires to agree) at **final** finality, both answering the same canonical hash and
  neither naming a global contract (`agreedCodeHash`); one endpoint outside `local*` envs, one down, late (3 s),
  in disagreement, an unknown account, an account with no code of its own (all 1s) or a malformed answer is no code
  hash, the plain window, silently. **This protects against one bad provider only when the two endpoints are
  independently operated; sandbox-dev's were not** (`rpc` test.rpc.fastnear.com and `rpcFallback`
  rpc.testnet.near.org are both run by FastNear; `independentEndpoints` compares URLs only), which weakens D263's and
  D729's two-provider checks the same way. Since D977 (2026-12-08, live the same day) sandbox-dev's `rpcFallback` is
  dRPC's near-testnet.drpc.org: assumed independent of FastNear, **not verified** (dRPC routes each request to one of
  several node providers, which could include FastNear's), and the manifest names no operator. Also since D977: the
  old second provider took 3.2 to 3.7 s a read, longer than this read's 3 s limit, so on sandbox-dev a NEAR label's
  code hash was never read in time (inferred). Settled by the Tech Lead 2026-11-24 (D903): accepted on testnet, so on a
  testnet env these checks (and a NEAR label's code hash) rest on one operator, and this is no longer a blocker for
  switching labels on there; on a production network the manifest must name who runs each endpoint (`rpcOperator`,
  `rpcFallbackOperator`, compared ignoring case, spaces and punctuation) and the two must differ, or the schema and
  `deploy-check` refuse it (a different domain is no proof: near.org's endpoint is FastNear's). Two limits: the rule
  is not in force until the schema admits another network than testnet (it admits only testnet today, so it runs only
  in tests on hand-built production manifests); and the names are a declaration checked in review, not proof
  ("FastNear" and "FastNear Inc", "fastnear.com" or a look-alike letter compare as different operators). The read is made only for a request whose receiver a fresh label document
  names and whose network the vault checks itself (never for a live app's delegate action), inside the labels' one wait (at most
  `PARTNER_LABELS_WAIT_MS` = 3 s, once per request), and its outcome (a failure too) is kept `NEAR_CODE_FRESH_MS` = 10 s,
  so after an upgrade a NEW window can show the old label for at most about 10 s plus the final block's lag, an open one
  until its request ends (5 min), as after a staff switch-off; the vault sends the hash beside the texts
  (`partnerLabelFacts`, validated by the window's message parser) and the window uses it only for a NEAR request to
  that account; (2) a Soroban document matches only a transaction whose footprint declares exactly one `ContractCode`
  entry, the document's Wasm hash (`sorobanFootprintCode`): the network runs a transaction only within its footprint
  and loads a Wasm contract's code through it, so the transaction can't run other code; no outside fact is ever used
  for a Soroban transaction, and an authorization entry (no footprint) never matches; whether the document speaks about
  the request (the contract, the user's own source, a described function or method) is decided before the code, so a
  request it doesn't describe is plain whatever its code; (3) a different code hash is a described mismatch, the amber
  line, never the partner's words; the parser refuses the no-code hashes (NEAR all 1s, Wasm all zeros); (4) a soft verb (one that says no value moves)
  matches only a request that moves none Journear can see, checked on the request itself: NEAR, an attached deposit of
  0; Soroban, a footprint that writes nothing but the labelled contract's own data, and every authorization entry
  exactly the call with nothing under it (already required); otherwise `value_may_move`, the amber line; (5) Journear's
  reviewed NEAR contracts (D885) are never described by a partner (the parser and the matcher refuse them) and their
  code is never read for a label. Residual: NEAR TOCTOU, the user's signature authorises the call to whatever code runs
  when it executes, as without labels (Soroban's footprint makes such a transaction fail); both NEAR providers
  colluding could make the box show over other code (Journear's own lines and warnings, and the amber "acts as you"
  line, stay); a partner's soft verb over a call that moves nothing Journear can see while its own code uses what the
  user keeps with that contract (the amber or red line stays). **Stellar asset contracts:** the footprint binding is
  empty for one (it runs built-in code with no `ContractCode`, so any declared hash passes), and it can't be told apart
  from the request; instead EVERY function of it that changes anything is reserved (`SAC_STATE_CHANGING`, checked
  against soroban-env-host at protocol 26: init_asset, approve, transfer, transfer_from, burn, burn_from, clawback,
  set_authorized, mint, set_admin and `trust`, CAP-73, which needs the address's authorization and creates a trust
  line); what remains are its read-only functions (allowance, balance, authorized, admin, decimals, name, symbol).
  **Soroban allowances:** under a value verb, the labelled contract can spend a SEP-41 allowance the user granted it
  earlier (`transfer_from` needs only the spender's authorization, and the contract calling the token is authorized
  implicitly), the footprint declaring the user's balance read-write; soft verbs are protected. The user then sees
  Journear's red box for the unknown contract call above the partner's box, and the balance only in the folded
  details' "Ledger entries it may change" ("account G…", a trust line as raw XDR, or another contract's "contract
  data"); no main-view line names it. Soroban authorization entries and calls into a second Wasm contract never show
  labels. The six threats' table is in D900.
  The console's "Read it from the network" (`GET /api/orgs/:org/near-code/:account`, the console Worker's own
  `NEAR_RPC`, final finality, any member) only shows the partner a value to confirm: nothing trusts it.
- **Partner labels in the partner console (D899).** No new authority: proposing, removing and cancelling are D894's
  ConsoleRpc paths unchanged (an on-chain owner's fresh Google step-up bound to exactly the document's sha256, the apps
  and the scope's labels version; the notice, the wait and the staff veto; an owner's immediate cancel of a waiting
  `lc_` change). What changed is read-only: `listLabels` also answers a version's document text (the org's own words,
  to its members), the versions that ended in the last 14 days with Journear's note on a blocked one (the note the
  blocked mail already sends the org's security contacts; now also visible to the org's viewers), removed entries,
  whether labels are on here, Journear's switch and review; `previewLabels` answers the diff and whether Journear
  reviews. The console's editor and preview run core's own parser and text rules and the approval window's own
  `renderApproval` in the browser (never a copy; core's test lists the importers), so what the partner previews is what
  the window shows; the server checks everything again. Partner text is rendered as text everywhere in the console
  (React text nodes; the window's DOM helpers use text nodes only), the diff and the API's messages included (tested
  with markup in a note, a diff line and a refusal). The partner is told, where it applies: "List only accounts that
  only you control, never a shared deposit address." (D896's shared-address residual), that a payment description turns
  every value-moving classic operation to an unlisted account red in users' windows, that a muxed (M…) form of a listed
  account counts as that account, and to set a highest fee (a matching payment with a far higher fee still gets the box
  without one). The previews are drawn inside a shadow root with the popup's stylesheets attached there only, and each
  frame starts with "Example: not a real request" (console-built, never partner text), so a screenshot of a preview
  can't pass for a real request. Staff's Block note label says everyone in the partner's organisation can read it.
  Residual: the console can't stop a partner who ignores those notes; D896's residuals stand. The
  local e2e stack's console lanes stand in for Google and for TLS at their edge (lane-console.ts): never on a deployed
  env.
- **Wording (D853, standing rule).** Every user-visible text is in plain, everyday words for people who don't know
  Web3: what happens to their money, tokens or account first; chain jargon only in the folded details; never a wording
  that makes a risk sound smaller. Outside the approval window too (D861): the SDK's errors carry `userMessage`, a
  plain sentence the partner shows, worked out in the SDK from `code` and `data.reason` alone (never from `message` or
  any text the vault, the API or the network sent, so nothing a page receives can put words in front of the user);
  Passport Home and the sign-in pages pick their sentences by code the same way, and the API's own text is never
  shown. `@hana-id/brand/plain-words` lists the banned words; the sign-in pages', Passport Home's, the stamps site's
  and the user mails' tests scan their strings for them. The approval window applies it (branch `feat/plain-approval-wording`): one shape and
  ending for every "Journear can’t check" line (red "If you’re not sure, reject it.", amber "Approve only if you
  expected this from {App}."), never "Technical details are below" as advice; networks by plain name with "(test
  network)" or "(real money)", the chain number only in the details; NEAR's network "(checked by Journear)" or "Only
  the app says so; Journear couldn’t check." (D726's distinction kept, the check's facts in the details); spend
  warnings "take" with "(checked by Journear)" / "(not checked by Journear)" and "until they’ve used it all or you
  cancel it elsewhere" (Journear has no cancel screen; since D974's second pass in one sentence, "{spender} can take
  up to {amount}, until …", and at no limit "No limit. {spender} could take all …, now or later. Approve only if you
  trust them completely."); an unlisted token "N units of an unlisted
  token" with what to do; a request the window can't read keeps its plain refusal, says to close the window and try
  again in the app, and folds the developer's reason. Every summary the unit tests build and every rendered window's
  words above the fold are checked for the same banned words (`@hana-id/brand/plain-words`, through
  `packages/core/test/plain-words.ts` and `packages/web/test/auth/plain-words.ts`). Error codes, reason codes and machine-read strings are unchanged.
- Approval binds the whole request through `approvalDigest` (`packages/core/src/approval.ts:215`). Its network
  context is the passphrase or chain ID for transactions and auth entries, and empty for messages, typed data and raw
  requests (D35); the popup says those signatures count on every network, real-money ones included, after the
  message and, for a test app, in the same box as its advice not to keep real money there (D886; typed data with no
  network: an amber line, and a test app's note says the signature isn't limited to test money). The launcher only opens the popup. A
  signing call from a click opens the popup from the partner page instead (D99); see "Approval popup opened by the
  partner page" below.
- The Approve guard (`packages/web/src/auth/approve-guard.ts`, D36): disabled until 1 s after render and 1 s after
  the window last gained focus or became visible, then an arming gesture: a mouse `pointermove` that moved (non-zero
  `movementX`/`Y`; or, as WebKit always reports 0, a client position other than that of the last pointer event in the
  same request and focus period, so a layout change or scroll under a still cursor never arms), a touch or
  pen `pointerdown`, or Tab/Shift+Tab/an arrow key (never Enter, Space or a repeated key). Approve acts only on a click
  whose own pointerdown or keydown came after the arming gesture, and the page never focuses it; a keyboard click
  also needs Approve to have held focus for 500 ms before its keydown (`KEYBOARD_DWELL_MS`, D113, sweep AUTH-3). So a
  double-click across the opening, clicking in place, a held Enter, "Tab, Tab, Enter" typed in one go and a request
  slipped in at a click never approve. Residual risk (accepted): tap-spam on a phone for more than 1 s after the popup
  tab opens can approve in two taps; a desktop user coached to Tab to Approve, pause and press Enter approves, as one
  coached to click Approve does. While the guard holds a button, a line under it says why it is off and what turns it
  on, describing the button and never telling the user to go on (`guard-hint.ts`, D878: "One moment…", then "Approve
  turns on when you move your mouse." / "Approve turns on after one tap on the screen." / "Approve turns on when you
  press Tab. Wait a moment on it before pressing Enter."; "Enter works on Approve after a moment." for an Enter the
  dwell refuses): display only. The page calls the guard first and the hint after it inside a try/catch, so a fault
  in the hint can't skip or undo a guard call (tested with a hint that throws); the guard file is pinned by a test;
  not focusable, no live region, its space always that of its longest sentence so no button moves. It tells a
  coaching page nothing the public code doesn't. The details' "Your account" row has Copy (D876): it writes
  only the public account, answers nothing, and is ordinary content for the guard (a press of it arms exactly as a
  press of the text beside it would).
- "Reject" first on red windows (simpler approvals piece 3, D1049; built, switched off in every env by the manifest's
  `approvalWindow.rejectMainOnRed`, off until piece 6; D1070 kept it off on sandbox-dev). Switched on, a window with a red line (the approval window's
  red box, a red preview line, or the automatic-approvals window's red line) shows "Reject" (or "Don’t allow") as the
  filled button and the approving one outlined, reading "Approve anyway" (or "Allow anyway"). It changes only the
  looks and that one word: the buttons keep their places (Reject first, as on every window, so a hand that has learnt
  the spot never lands on a different button), and the Approve guard, its hint, the digest, the answers and the
  partner's 4001 on Reject are those of every window (the hint names the button by its words: "Approve anyway turns
  on when you move your mouse."). Fail closed: a window shows the plain form only when its view says in so many
  words that it has no red line (`data-red="false"`); a missing or unreadable mark, a view that failed, a request the
  window can't read and a refusal all get the red form, and a fault while turning the row shows the refusal (never a
  blank window). One way: a red line that a test run adds later turns the
  buttons where they are and never turns them back. The page never focuses either button, and Enter and Escape never
  approve (Enter acts only on a focused button, as before). The approving button's description names the red box's
  bold first sentence, then the hint (`aria-describedby="red-reason guard-hint"`). What it doesn't fix: a user who
  wants to approve still can, with the same one click; it changes which button looks like the way on, not what
  either does (`packages/web/src/auth/approve-page.ts` `buttons`, `decideForm`; tests
  `packages/web/test/auth/reject-first.test.ts`, `apps/e2e/tests/approvals-reject-first.spec.ts`).
- The line for queued requests (simpler approvals piece 7, D1056; built; the manifest's
  `approvalWindow.queueLine`, on for sandbox-dev since D1070, off in every other env). Switched on, a request window with more waiting says "{n} more after this." as the
  last row of the "who is asking" box, and every request after the first in the window starts with "New request."
  (its job: a person who thinks a tap didn't work can't take the next request for the same one). It is built with
  the window from the two numbers the request already carries and never changes after the first frame (no live count,
  no vault message), so nothing moves before or after the guard lets go; it is outside the request's view (the view's
  HTML, its red mark and the buttons are the same with it on or off, tested for every kind), in neutral colour, far
  from the warnings and the buttons, with no control in it. It adds no button, key or shortcut, no "approve all" and
  no progress, and leaves the guard, its hint, the digest and the answers as they are. The screen between two
  requests says "Loading the request…" in place of "Go back to {App}." (untrue while another request is about to
  appear). What it can't say: what an app will ask later (the vault knows only what is already waiting); a flooding
  app is shown ("99 more after this.") but not stopped: the way out is still closing the window or signing out
  (`approve-page.ts` `requestHeader`, `queueLineParts`; tests `packages/web/test/auth/queue-line.test.ts`,
  `apps/e2e/tests/approvals-queue-line.spec.ts`).
- The vault's approval queue holds at most 100 requests (`4100 too_many_pending`), and refuses at once
  (`4100 invalid_request`) a request whose popup message the popup's own validator would drop, so nothing waits out
  the 5 min timeout unseen (`packages/web/src/vault/approvals.ts`). A popup that gets a new request while one is
  unanswered rejects the old one first. Each request's "2 of 3" (`position`, `queued`) is fixed when the vault sends
  it; with the queue-line switch on the window also says how many were waiting then (above).
- Session end: every use (sign, before and after approval and inside the auto-sign lock, status, accounts, export
  start and the export window's hello, share actions, revoke-all) checks `expiresAtMs` against the server-corrected
  clock and ends the session there, so a timer delayed by a throttled tab or a sleeping device never keeps PRK
  signing (`live()`, `packages/web/src/vault/vault.ts`).
- One session per app per device. A login revokes this tab's previous share and the share of the record it
  overwrites, and broadcasts `revoked {shareId}` for each; only tabs holding that share end.
- The share and record are made after the login reply (D79, `packages/web/src/vault/vault.ts` `persistLogin`), and
  can never outlive the session they are for: a session that ends first (logout, a newer login, expiry, idle, a
  revocation) marks the job cancelled in the same turn that zeroes PRK; the job then writes no record (checked before
  sealing, under the per-app lock before the write, and again after it, taking the record back), and revokes a share
  made for it. Logout doesn't wait; it revokes the record's share if the job won the lock first. Share- and
  record-bound steps (revoke-other-devices, touch, consent reads and writes) wait for the job, so a consent is never
  written to a memory copy the new record then drops. If the job gives up (share creation tried twice, or IndexedDB),
  the session stays in memory with `persistence: 'none'` (event `persistenceChanged`), and the older session's record it replaced is deleted and
  its share revoked, so a reload never unlocks a session older than the newest login. Logged: a reason code only. A stale tab's 410 ends only that tab.
- Logout is local first (D949, `logout` in `packages/web/src/vault/vault.ts`): the device is signed out before the
  reply, and the API is told after it, without waiting for its answer. In order:
  0. A mark is set in the vault origin's localStorage (D1019: `hana.signed-out.<record key>`, value `1`, nothing
     else), synchronously, in the task the logout arrives in. The delete in step 3 is asynchronous: a page that goes
     away while it waits on the browser's storage (wagmi's disconnect waits 100 ms, then a page may reload; the
     browser drops the queued delete with the page) leaves the mark. A vault that starts and finds it runs this
     logout again before it unlocks anything (record deleted, share revoked, other tabs told), and unlocks nothing
     while the mark stands. The mark goes when the record is gone (step 3) and when a newer sign-in's record is
     written. A `hana_logout` that arrives while the vault is still starting (its start-up unlock may wait on the API
     for up to 15 s) is marked in the task it arrives in, before the wait for the start (`onPortMessage`); if the
     page stays, the logout runs after the start and ends the session the unlock brought back.
     `'session'` mode with a working store only; a browser that refuses localStorage signs out as before.
  1. The logout epoch moves on, a pending sign-in or link in the tab is aborted (`login_cancelled`; its token, if the
     window still sends one, is never read) and a share still being made is cancelled.
  2. The tab's session (or dormant session) ends at once: PRK zeroed, approval windows and an export ended, before
     any await.
  3. The record is read and deleted in one IndexedDB transaction (`RecordStore.take`), **without** the per-app lock,
     so a holder waiting on the network (another tab's unlock on load, a touch, a dormant wake, revoke-other-devices)
     can't delay it. Every write over an existing record (`RecordStore.update`: the unlock's and a touch's counter,
     the consent, the identity proofs, the sealed address) checks in its own transaction that the record is still
     the same session's, so nothing brings it back; a login's new record is written under the lock after its job's
     cancelled check, and taken back if its session ended. Then `logout` is broadcast.
  4. The server revokes (this tab's share, and the taken record's if it is another session's) are signed and sent
     with `keepalive` before the reply is queued, not awaited: a page that goes away right after the reply has
     already sent them (a sent request finished after a reload in Chromium and Firefox; WebKit dropped it in the e2e
     test). Each ends at 15 s (`LOGOUT_REVOKE_TIMEOUT_MS`, both attempts); the session key is held only by the call,
     never stored again; a failure is not logged.
     If the one-step read-and-delete fails, the record is read, then deleted, as two plain steps, so another
     session's record is still revoked (a record written between the two is deleted unread: it opens nothing here, and
     its share stays live only until its idle limit).
  5. The reply. Only if the browser refused the delete does the reply wait for the revokes (at most 15 s): a revoked
     share makes the record useless (its next unlock gets 410 and deletes it). If they fail too, the logout fails with
     `storage_unavailable` (`data.reason: 'logout_incomplete'`), never a clean success with the record intact. A
     Web Locks failure doesn't matter: nothing before the reply needs the lock.
  6. After the reply, under the lock, the record is taken once more (one a sign-in in another tab wrote meanwhile,
     for a tab that missed the broadcast), and its share revoked the same way.

  An unlock (reload, dormant wake) that a logout overtakes is never adopted: it notes the epoch when it starts, and
  this tab's `logout()` and a `logout` broadcast both move it on; if it moved, or its counter write found the record
  gone, `K_s` and PRK are zeroed, the session is not adopted, the request that woke it ends 4900, and the share it
  unlocked is revoked as above (`unlock`, `discardUnlock`). Login completion checks the aborted sign-in (step 1; a
  broadcast aborts a sign-in or link pending in another tab too). A tab that missed the broadcast (frozen, in the
  back/forward cache) re-reads the record when it is shown or restored, before each request that uses the key and
  before an identity token, and ends (4900, no window; a token request answers logged out) if the record is gone, or
  is now another session's (a logout and a sign-in after it, both missed: `signed_out`, as for a newer sign-in); a
  dormant session ends the same way before its wake. Its own share (never the record's) is then revoked, detached,
  in case the other tab's revoke was lost (`checkRecordKept`). It never fires during this tab's own sign-in: a
  session whose share and record are still being made is skipped, and its share is set only once its record is
  written. The unlock's own deletes (an unreadable or unusable record, a key or approval that fails to open) check in
  the delete's transaction that the record is still the one it read (`RecordStore.deleteIf`), so a sign-in written
  meanwhile in another tab is kept. Touches follow approved signatures only, so such a tab can't slide the share's idle time. Two logouts at once each end their own tab;
  the second takes nothing. A share whose revoke failed or never ran stays live only until its idle limit
  (`advanceShare` needs `now < idle_until`, `apps/api/src/vault/shares.ts`), and opens nothing: an unlock needs a
  signature by the record's session key (`callShare`) and `K_s` decrypts only the record's `ct`
  (`packages/web/src/vault/record.ts`), and the record is gone.

  **Residuals, accepted:** (i) a tab that missed the broadcast and is never shown or used again keeps PRK in its
  memory until its in-memory idle limit (then it goes dormant); it signs nothing and mints nothing first, since the
  record check runs before each, and ends it whether the record is gone or another session's; (ii) a deleted
  record may stay on disk until the browser compacts its storage, so with the revoke lost, someone who later reads
  the profile's disk inside the idle window (by default the share's whole life since D967, up to 23 h 50 min after the
  sign-in; 2 h before) could still use it; (iii) Passport Home lists the session
  as active until the idle limit when the revoke is lost; (iv) the 15 s limit is soft in a hidden tab (timers are
  throttled), and an API slower than 15 s leaves the share live until its idle limit; (v) a logout that hangs makes
  account requests wait up to 5 s (`SIGN_OUT_WAIT_MS`); (vi) D1019's mark covers a sign-out the vault began. Two cases
  never reach the vault in time: a page that reloads before the vault frame ran the logout at all (the frame starved
  for wagmi's whole 100 ms), and a sign-out asked for while the vault is starting, which SDKs before 0.7.0 hold on
  the page until `ready`. **SDK 0.7.0 closes both (D1020):** `hana.logout()` first writes a mark in the page's own
  localStorage (`hana.signed-out.<vault origin>|<publishable key>`, a random token, no user data;
  `packages/web/src/client/sign-out-mark.ts`), the next client that finds it sends `hana_logout` before anything else
  and shows nothing the vault restores meanwhile, and `hana_logout` is posted at `connected`, not after `ready`. The
  mark goes when the vault answers without an error (only that sign-out's own token), when a sign-in finishes, or
  when the vault reports one whose addresses are new to the client; a stale mark never ends a sign-in made after it,
  except across origins of one site (the mark is per origin, the vault's storage per site: a mark left on one origin
  signs out, at the next visit there, a session made on another; it only signs out). Only the page's own origin can write
  it, and a script there that plants one only signs the user out (it can call `hana.logout()` anyway); its value is
  sent nowhere. **Left:** a page on an SDK before 0.7.0 keeps both cases (when such a page reloads, the browser ends
  the starting vault's unlock request and the held sign-out may still get through in the page's last moments: a
  race); a browser that refuses the page localStorage has no mark; a mark whose page went away before a sign-in's
  answer reached it would sign that sign-in out at the next load (the sign-in must finish in a client that never
  hears of it: not seen); until the next load finishes an unfinished sign-out, the app's
  other open tabs are not told (the broadcast follows the delete) and end as in (i); where the browser does not keep a
  framed origin's localStorage as long as its IndexedDB, a mark can be lost before the next load (Safari may drop a
  framed origin's partitioned localStorage at browser quit while IndexedDB stays: from memory, not checked). Tests: `packages/web/test/vault/persistence.test.ts` ("logout
  is local first", "logout overtakes unlocks", "the record store", "an unlock's deletes", "a sign-out the page did not
  live to finish"), `packages/web/test/client/sign-out-mark.test.ts`, `apps/e2e/tests/evm-disconnect-reload.spec.ts`
  (three browsers).
- The partner client broadcasts an approved `eth_sendTransaction` on the chain it was filled and signed for, one at
  a time per chain, with a filled nonce never below one past its last broadcast.
- The partner client's `wallet_revokePermissions` for `eth_accounts` (wagmi's disconnect, D949) runs the client's
  own `hana.logout()` and nothing more: none of its params reach the vault (`hana_logout` takes none), so it can end
  only this app's session on this device (every tab of the app, as logout does). Any script on the partner page can
  send it, without holding the client (the EIP-6963 entry answers `eip6963:requestProvider` for anyone on the page),
  just as such a script can already remove the vault frame. The effect is a nuisance only: the user is signed out of
  that app on that device, and a sign-in pending in that tab is cancelled; nothing is disclosed and nothing is
  signed. It stays inside the "Partner page (incl. XSS, malicious dependency)" row above. Malformed params are -32602
  and sign nothing out; other permission names change nothing; a destroyed client or a turned-off EIP-6963 entry
  answers 4900 and signs nothing out. No window opens. Tests: `packages/web/test/client/ethereum.test.ts`
  ("wallet_revokePermissions").
- The IndexedDB record is AES-GCM with an AAD over signer, app, path, session key, derivation version, CKD key hash,
  parent origin and expiry (`recordAad`, `packages/core/src/layouts.ts:143`); records, Web Lock and BroadcastChannel
  are per app.
- Another tab's message is never trusted as data. Each is parsed with exact keys (`parseVaultBroadcast`). `links` (a
  tab relayed a link change: a Cancel, a Remove, D864's cancel or D865's removal after "Remove this link") carries
  nothing and only drops the cached list of the wallet's sign-in methods and the read in flight
  (`dropAccountCache`): no list, session end, event or chain read comes from it. The worst forged ones do, sent over
  and over, is defeat the 5 s cache: one `get_account` read per `hana.account()` call, nothing more. Tests `packages/web/test/vault/linking.test.ts`
  ("another tab's link change"), `packages/core/test/protocol.test.ts`.
- Time checks use a server-corrected clock (`serverTimeMs`) that never goes back (`packages/web/src/vault/runtime.ts`
  `Clock`, sweep VAUL-2): a device clock set back, or an older server time, holds it until real time catches up, so
  idle limits, expiries, consents and the policy re-read can't be stretched; and the daily auto-approve counters keep
  a later day's usage when the clock says an earlier day (`usageToday`), so a backwards step never resets the caps.
  Not done: a cap on how far one server answer may move the clock forward (an API that lies is already a total
  compromise; a forward step only ends things early).

### Email login in the popup and the vault (build plan batches 8a and 8b)

- **The vault checks the email token itself, against the chain** (`packages/core/src/email-token.ts`, called from
  `vault/login.ts`): the issuer's exact JWS JSON form (no whitespace, unknown or duplicate member, no unprotected
  header, ≤ 7168 bytes, 1–3 signatures with distinct kids, each header exactly `{alg: RS256, kid}`), RS256 with an
  active key from `get_issuer_keys("email")`, each kid under a signer of `get_self_issued("email")` with at least
  `required` signers, `iss` equal to the bundle's pinned `emailIss` (manifest `emailIssuer.iss`), `aud` exactly
  `email:<scopeId>`, the pending login's nonce, `exp`/`iat` within 60 s skew, exactly the issuer's claims (no
  address), `sub` 1–255 bytes without `#`. Its keys come from its own RPC, never the API or the issuer's JWKS; a kid
  the chain doesn't list refuses the login ("try again later"). It also requires `scope_for_client("email",
  "email:<scopeId>")` to be its scope (the email side of D56). The path then comes from `get_identity` (below); the
  pairing check against the pinned CKD key still guards the result.
- **Email is accepted only where it was offered**: a JWS JSON token in a login whose auth-params didn't offer email
  (a Google-only app, an env without `emailIssuer`) is `token_invalid`; the `email_*` relay errors (D245) count only
  in such a login, and are Google's answer otherwise. So are the follow-up fields of the relay payload
  (`accessToken`, `access`, `caseB`, `as`): refused in a login that didn't offer email.
- **The path is the contract's, read on the vault's own RPC** (batch 7, D249 superseded): `get_identity` of the
  signed-in identity, its `key` checked against the identity key the vault computes (`packages/core/src/links.ts`
  `pathIdentity`); own → its own path, active member → its account root's, pending → refused (`link_pending`), a
  root of a provider without a path here → refused (`root_unsupported`). A passkey root has a path only where the
  vault holds passkey wallets at all (the build's switch and an SDK of 0.8.0 or later, D1045, below); elsewhere it
  is refused as before. The pairing check proves only that a CKD
  answer is the key of the path the vault asked about: a lying RPC that named another identity's path (a forged
  member view) and knew that path's secret could forge an answer that passes it. So any path that isn't the signed-in
  identity's own is confirmed first on `rpc` and `rpcFallback`, each read alone: both must agree on the view's status,
  root and key (and for a member view its `effective_at_ms`, the link's start time the member's notice shows and its
  link id hashes, D962), and show the root as an account root (`own`, its computed key); a provider down or missing refuses
  (`path_unconfirmed`), a disagreement too (`path_disputed`), never a fallback to the own path (D263,
  `packages/web/src/path-check.ts`). The export window resolves its path the same way (its CSP must list both
providers; a linked member's export on both is e2e-tested, `apps/e2e/tests/linking.spec.ts`). A pairing failure re-reads the
  session and the identity once, and decrypts only for the path both name when it is the identity's own (a link
  removed between the read and the transaction). A path that moved to another identity's wallet (a link that took
  effect meanwhile, or a primary RPC that answered "own" at first) is refused, `api_unavailable`
  (`identity_unchecked`, D962), before the key is read, even when both providers confirm it: opening it would skip the
  member's notice. A user whose link really took effect at that moment sees one "try again"; the next sign-in reads
  the member view and asks. **Root pins**: the vault remembers, per
  identity and app on this device (memory, and IndexedDB beside the record when the app keeps the wallet; identity
  keys only, no `sub`; it outlives logouts), the root it last derived; a root that changed other than by a link
  activating (own → member) is confirmed on both providers again, or refused. A pin read that fails or doesn't answer
  within 1 s (`PIN_READ_TIMEOUT_MS`, a stuck IndexedDB) fails closed: a path that isn't the identity's own is
  confirmed on both providers again, as on a pin mismatch, or refused; the own path goes on (the pairing check covers
  it). **Clearing** (D982): a removal started from the vault's own notice (`MemberRemove`: "Remove this link", or
  "Remove this email" after a cancel) deletes that identity's pin first (memory synchronously, then the store, not
  waited for: a store that fails or never answers never stops the removal), whatever decision 16's switch says; another app's pin has another key and
  is neither read nor deleted; a removal made in Home or from the other sign-in method can't reach this site's
  storage, so that pin stays until the next sign-in here rewrites it (`packages/web/test/vault/linking.test.ts`
  "Clearing a pin"). **Privacy**: on a shared device the pins (an identity-key hash per scope, the root it opened)
  outlive logout, so the next user of that browser profile can tell which identity keys signed in to that app there,
  and whether they are linked; they hold no `sub`, address or key.
- **Email logins of real scopes (D248 lifted for scopes whose Google logins write hints).** Every Google login of an
  app with email goes to google-match first, which writes the `email_hints` row for its Google-verified address; so an
  email login of an address with a Google wallet reaches case B (no token, "Link and continue" or "Sign in with
  Google") instead of a second wallet. Residual: a Google wallet opened *before* its app turned email on has no hint
  until its owner's next Google login there; until then an email login of that address opens its own wallet. So turn
  email on for a scope with existing Google users only after its users' Google logins have run google-match, or accept
  that window (`docs/operations.md` "Turning linking on (batch 8b)", `docs/mainnet-readiness.md` row 7.1g).

### Automatic linking in the vault and the popup (build plan batch 8b)

- **D133, before the linked CKD payload is signed** (`vault/login.ts` `judgeLink`): fresh reads of
  `get_config().unrecorded_wallets` (links only when exactly `false`), and `get_identity` / `get_account` of both
  identities on the vault's own RPC; `judgeAutoLink` (the contract's `auto_link` order) gives the join, the target
  root and epoch; the join must be the case's (1 for A, 2 for B); the link token must verify against the chain's email
  keys and signer policy with exactly the `auto_link` nonce for that join, this session's nonce preimage, and the mode
  the issuer said. Any mismatch refuses before anything is relayed. Only then does the session key sign
  `"hana-id-ckd-link-v1:" ‖ sha256(link_jwt) ‖ mode ‖ pk1 ‖ ":" ‖ pk2`. The API re-checks (D232); the contract decides.
- **D139, case B only after this popup's own email step**: the vault signs `join = 2` only when the first relay slot
  carries `caseB {linkTicket, emailSub}`, which only `/login/email` writes, after `verify` answered a ticket and the
  address's `sub` (the user typed that address's code in this popup), and the link token's `sub` is that `emailSub`. A
  case-B token at a plain Google login (no `caseB`), or for another `sub`, is `token_invalid`. **Case A** is signed
  only when google-match minted it for a Google-hosted address (`googleHosted`, immediate), or when it is the answer to
  this popup's `link_code` screen (the code step's own `auto_link` token): a case-A token google-match answers for an
  address Google doesn't host is refused as the issuer's error. Both "Google-hosted" and which email identity matched
  are the issuer's word: a compromised issuer can join a new Google user to an email wallet it controls (D266, the
  "Email issuer" row of "Parties").
- **D137, a linked session never derives plainly**: a linked login resends only "not executed" answers and takes a
  known transaction's key; everything else after a possible publish revokes the session (`revoke_session` at
  `used + 1`) and ends the login (`derive_failed`, `link_restart`): the next login has a fresh session key, Google
  token and link token (D257). A resynced own-path session whose identity joined an account meanwhile is refused by
  the contract (D136) and ends `session_consumed` (sign in again).
- **No second wallet when google-match can't answer** (D255): a Google identity with no wallet and no account
  (`get_identity`: own, not opened, its key checked; `get_account`: no members) is refused (`email_match_unavailable`),
  since it might be case A; an identity that has a wallet or an account logs in as before. A `429` or `503` is
  retried within the login first (D265). Declined consent or another Google account picked on Google's screen gets
  the popup's consent screen instead ("Sign in with email instead", "Try Google again"), then `login_cancelled`
  with `email_consent_declined` / `google_account_mismatch` (D264). A popup that can't store its next leg writes
  `storage_unavailable` to the slot the vault waits on, so the vault stops at once.
- **Google's verified email stays off chain and off the partner page** (D25, D254, D270): the ID token that goes on
  chain is always from an openid-only request; the access token for the `email` scope rides in an encrypted
  follow-up slot to the vault, and goes only to the issuer's google-match (CORS `vaultOrigin`) or google-record,
  which never log or revoke it (D265; it expires within the hour). The vault never sees the address; it relays only
  case A's masked hint (`a…@domain`) to the popup. The vault page's CSP adds only the issuer's origin. Under the
  fallback `'second_request'` the access token comes from a second request after the openid login, and before
  Google's interactive email prompt the popup says what it is for (D264).
- **Under `'token_first'`** (D270, in force since the spike passed on 2026-11-04; `packages/web/src/auth/google.ts`;
  every leg on real Google for a Gmail, a Workspace and an outside-address account: the ID tokens carried exactly the
  openid claim set, Workspace's `hd` only in userinfo, `docs/context.md`): the email is asked on
  Google's first screen with `response_type=token` only, so no ID token of that request exists to relay; the ID token
  that goes on chain comes from a second, `scope=openid` request (`googleAuthUrl` builds no other ID token request,
  tested for every flow). The callback reads the access token's `sub` from Google's tokeninfo (a POST body; its CSP
  lists `oauth2.googleapis.com` for the callback page only, in an env with an email issuer, in both the header and
  the `<meta>` policy). tokeninfo's answer includes the address: the popup, on Hana's auth origin, parses it in
  memory and keeps only `sub` (and checks `aud`, `azp`, `expires_in`); nothing of it is relayed, stored or logged
  (D269, accepted). In an app with email login the callback ends the login on another client's token, no answer or
  another account's ID token, never asking without the hint (D255). Every ID token the callback relays is checked
  against the claim allow-list first: one with `email`, `hd` or any other claim is never relayed (`token_has_pii`),
  and the vault and the API refuse it too, so a Google change locks logins out, never leaks the address on chain. An
  app without email login sends the access token only to google-record (the directory, D269), in the background and
  only after `/v1/login` has succeeded, so a refused or cancelled login is never recorded; a failure never touches the
  login. There tokeninfo is not needed: when it can't answer or refuses the token, the popup drops the access token
  (nothing in slot 1) and makes batch B's openid request with the account chooser and the login's nonce, and the
  login goes on with nothing recorded; another client's token still ends it.
- **The email scope: two orders (sign-in first on a returning browser, D1057; built, switched off:
  `SIGNIN_FIRST_FOR_RETURNING = false`, `packages/web/src/auth/signin-first.ts`).** With the switch on, a browser
  marked as having signed in here before (one `localStorage` entry on the auth origin per Google client: a version
  and a time, never a `sub`, an address, a token or a hash of either) asks in second_request's order: the openid ID
  token with the chooser first (the same `googleAuthUrl`, the same nonce, the claim allow-list before relaying), then
  the email permission silently for that ID token's `sub`. What stays true: the on-chain token is openid only (no
  request ever sets `include_granted_scopes`, which could put granted claims in it); a Google identity with no wallet
  cannot open one without the email check (the vault's D255 rule, unchanged); the email check runs whenever Google
  gives the token. What to review:
  - **The binding flips direction, same strength.** token_first binds the ID token to the access token's account
    (tokeninfo's `sub` as `login_hint`, then `google_account_mismatch`); this order binds the access token to the ID
    token's account (`login_hint`, and the issuer's own `google_account_mismatch` check of client and `sub`). The
    wallet opened is the account picked on Google's chooser either way. The callback no longer calls tokeninfo on
    these sign-ins, so it never parses an answer holding the address (a small gain over D269's accepted point).
  - **"Not given" reuses `access_denied`.** When Google needs the user for the silent request, the window shows
    nothing and writes `{error: 'access_denied'}` to slot 1: a Google session quirk and a real refusal look the
    same to the vault. Only wording and a reason code depend on it (D264's screen and `email_consent_declined` for an
    identity with no wallet; a known user signs in with no directory refresh, and D1043's remembered word is not
    re-confirmed, so that member's next sign-in waits for the check).
  - **A wider D995 standing window.** The grace (`STANDING_GRACE_MS`, 300 ms) counts from slot 1's read, which comes
    about 0.7 to 1 s later in this order, so a few more sign-ins with a slow provider go ahead. The grace is a
    latency bound, not a security one (D995), but it is a reviewed rule.
  - **`token_has_pii` lockout.** If Google ever put `email` in an openid-only ID token of an account that granted
    it, these sign-ins would stop (never leak): the same exposure as token_first's silent ID request, which the
    spike's leg C covers. Re-run legs B, C and D before switching on (`operations.md` "Sign-in first, email
    permission second").
  - **The marker cannot widen anything.** It only picks the order; a forged or stale one costs at most the silent
    request failing once (Google needing the user turns it into a 30-day "not before" and the browser is back on
    token_first; a transient error leaves it, so the next sign-in tries this order again).
  - **A closed window doesn't hold the sign-in.** The vault's read of slot 1 (written by the window after the token in
    this order and in second_request's) is a popup wait (D347): a window closed before writing it ends a sign-in that
    awaits the email check with `login_cancelled` instead of holding it to `LOGIN_PENDING_MS` (security review of PR
    387, low).
- **A cancel on Google's screen goes back, it doesn't end the login** (D341): token_first's `access_denied` (its
  first request, or D273's interactive retry) is not relayed; the vault keeps waiting under its own 5-minute limit.
  The callback parks `relayKey` and `followKey` in the popup's `sessionStorage` entry under the login's slot, marked
  so that no Google answer may use it (refused as an expired sign-in), and `/login/email` takes it at once into
  memory for the chooser. Each later Google attempt has a fresh random OAuth `state` whose entry names the slot, so
  the cancelled attempt's `state` never finds an entry again; the nonce, the relay slot (still unwritten, single
  use) and every check after it are the login's own. After a cancelled retry, Google again is that retry for the
  same account (`login_hint`): slot 1 already holds that account's access token and can't be written twice, and an
  ID token of another account still ends the login (`google_account_mismatch`). Closing the popup there sends only
  `{error: 'google_cancelled'}`, encrypted under `relayKey` while the screen showed, to the login's slot; the keys
  are zeroed and the context dropped, so a reload finds nothing.
- **The close watch's signals carry nothing** (D347): `hana:auth-progress` `google`, `back` and `relayed` are taken
  only from the popup window the vault answered, on `authOrigin`. The worst a forged or lost signal does is change
  when a closed popup is noticed (a `relayed` makes the vault ignore the close, a `google` opens the 8 s COOP window,
  after which a close is noticed only at D398's 90 s deadline unless the popup answers first);
  it can't end a login that the user didn't, read a slot, or carry data. A close ends the login through the same abort
  as a timeout: the relay reads stop and later slot writes are never read. A signal with a null `event.source`
  (Chromium's, for a message posted in the task that starts a navigation) is never taken: it can't be authenticated.
  The vault's ack (`hana:auth-progress-ack`, D400) carries only the stage and goes only to the popup it answered, on
  `authOrigin`; the page counts it only from `vaultOrigin` and from a window it signalled. A forged or missing ack
  only moves the page's navigation or close earlier or up to 150 ms later.
  *(D990, live on sandbox-dev since 2026-12-10.)* A fourth stage, `left`, is taken from the same window under the same rules and acted on only
  after the vault itself wrote the `leave` notice (the popup's release); before that it is ignored. A forged or early
  `left` therefore does nothing; after the release, a close is never a cancel whatever the signals say.
- **The follow-up channel** (D256): the popup and the vault talk after Google's answer through relay slots derived
  from `followKey` (32 random bytes, in auth-params only for an app with email, stored in the popup's
  `sessionStorage` entry beside `relayKey` and zeroed after use), every value AES-GCM under `relayKey` with its slot's
  AAD. The API accepts the vault's relay writes; a writer without `relayKey` can only fill a slot with garbage (refused,
  `token_invalid`) or block it, never forge a notice or an answer. A notice the popup shows is display-only text built
  with `textContent`; a banner's action is a proof the vault checks itself (the `link_change` nonce it computed, the
  signed-in identity's `sub`).
- **Banners' Cancel and Remove** (D259): a fresh sign-in of this login's own method over a `link_change` nonce with a
  fresh salt and the account's current epoch, relayed by the API's `/v1/link/cancel` / `/unlink` (which revoke the
  account's shares, D233). Cancel is offered to any active identity of the account, Remove only to its root.
- **The email that waits to join cancels it itself** (D864): only after an email sign-in the vault verified (a code
  to the address) was refused `link_pending` for that very identity. The offer is computed for that member only
  (`memberIk` the signed-in identity's own key; root and epoch from a fresh `get_identity`; fresh salt); the proof is a
  second code to the address over that `link_change` nonce (the sign-in's own token can't serve: its nonce is the
  session's, which `cancel_link` refuses); the vault takes it only if it verifies against the chain's email keys with
  that nonce and the same `sub`, and relays only while the link is still pending at the same root and epoch; the
  API's precheck and `cancel_link` (`j == member`) check all of it again. The popup names the other sign-in by its
  kind only and shows no address or `sub`. What it adds: whoever can read the mailbox (now, twice) can cancel a link
  the mailbox's owner made with their own Google account: a denial of service the owner undoes by linking again,
  and no worse than that reader signing in with the email once the link is active. Not built: removal by the email
  after the waiting period (the contract allows `unlink_identity` by the member itself): built by D865, below.
  The root may be a passkey (D1063, passkey linking piece 2; unreachable in every env): offered only where
  `passkeyWalletsOpen` holds (the build's passkey switch and SDK 0.8.0 or later), so no page that can't hold a
  passkey wallet's session is offered a change to one, and elsewhere the popup gets the plain `link_pending` stop,
  byte for byte; every check above is the same (the commitment's root is the passkey's identity key; the issuer takes
  that commitment as any other and never reads the root's kind for a cancel), and so is what it adds: a mailbox
  reader can cancel the owner's waiting backup, which only removes a way in that doesn't work yet; the owner sees it
  gone and can add it again. Not gated on the app listing `passkey` (D1031). What the holder is told comes from
  both NEAR providers (security review of PR 394): "Link cancelled" and "already cancelled" only once both show the
  email gone from the passkey's account (`memberGone`, read again while it may have landed); the API's 200 alone, one
  provider's "own", a disagreement or a provider down is "We couldn't check the link" (`unchecked`), so a lying
  provider or API can't tell the holder a link is gone while it still waits. A Google or email root keeps D864's
  reads unchanged. Tests:
  `packages/web/test/vault/passkey-link-waiting.test.ts` (the gate, every wrong proof, a link that moved on, D865
  after `now_active`), `apps/email-issuer/test/passkey-link-cancel.test.ts`,
  `apps/e2e/tests/passkey-link-waiting.spec.ts`.
- **An active member removes itself** (D865): asked only after a sign-in the vault verified opens another identity's
  wallet as a member, and before anything opens it. The unlink is computed for that member only (fresh
  `get_identity`, fresh salt, the account's epoch, action "unlink"); the proof is a fresh sign-in of that same method
  over that nonce (an email code, or Google with `login_hint`); the vault checks it as for a cancel and relays only
  while it is still that member at that epoch; the API's precheck and `unlink_identity` (`j == member`) check it again.
  No time window: the contract sets none for a member's own removal, nor for the root's (D875: the sign-in window
  offers the root Remove at any age; past 7 days as a quiet line, until Done is pressed on it in that browser).
  What it adds: whoever can sign in with that method (read the mailbox, or hold the Google account) can cut it out of
  the shared wallet. They gain nothing: they lose the wallet's access through that method, the wallet and its
  contents stay with the root, and the pair can't be re-linked automatically (`unlinked`). The cost falls on a
  legitimate member who removes by mistake (undone only by an explicit link, and only before that method opens a wallet
  of its own); the confirmation step says what removing costs first. The root's Remove asks first too (D881: "Remove
  the … from this wallet?", Remove it / Go back) and ends on what became of it; removing ends that sign-in's access from
  now on only, so its result tells a user who didn't add it to move the money to a wallet only they can open.
  "That was me" (D961; D865's "Don't ask again on this device", which it replaces, stored the same) is remembered per
  browser in `localStorage` on `authOrigin` (`hana.ml.<linkId>`, an opaque hash; "Remove this link" then "Sign in to
  move money out" stores nothing): anyone with script there could set or clear it, which only hides or shows the
  question. The partner's page can't (another origin), and neither can whoever made the link from their own device;
  but on a browser they share with the member (a family computer, an unlocked laptop) they can press "That was me"
  themselves, or set the key, and the member isn't asked there again about that link (another browser, a private
  window, or a new link still asks). The notice says the other sign-in "may not be yours" and sends anyone unsure to
  "Remove this link" (D1071; before it, "I didn't do this"), which removes nothing until confirmed. The same button serves
  someone who made the link and now wants it gone, and the removal is the same either way: the answer never said who
  made the link, and nothing (no event, alert or mail) ever depended on it. It is kept per link: `linkId` hashes both identity keys and the
  link's on-chain start time (`effective_at_ms`), never the browser's clock, so a later link of the same pair, or a
  link into another wallet, asks again in that browser. No time limit on the notice: an end after N days would let
  whoever made a link wait it out until the member's first sign-in, and would leave a member past it no way to remove
  itself (Passport Home can't remove; the wallet's own sign-in can, but here that is whoever made the link). No notice for case A's silent link of the same person's Google-hosted address, judged only from the
  contract's `Member.auto` (`get_account` on the vault's RPC) and google-match's `decision: 'linked'` and
  `googleHosted` for this very login (the issuer, from Google's userinfo with this login's access token): never from the
  partner. A lying primary RPC could claim `auto`, but google-match must also say this Google account's own hosted
  address is in the account; when either can't be had the notice is shown (with words that don't push removal). It
  inherits D158's residual: a Workspace or Cloud Identity domain whose mail isn't on Google still reports `hd` equal
  to its domain, so its admin-made accounts count as Google-hosted (the domain's admin controls that mailbox anyway).
  An active member's sign-in never opens the shared wallet without the notice, with two exceptions: a login without
  the follow-up channel (every login with the follow-up key has it, a record-only app too, so every interactive
  sign-in does), and case A's silent link above (`how: 'silent'`). A login that just made its own link isn't a member's
  later sign-in: its banner names the link. An env without an email issuer has no email identities and so no links.
  No read can skip the notice (D962): it uses the `get_identity` view the sign-in's path came from, confirmed on both
  RPC providers (D263: key, status, root and `effective_at_ms`), with no second read; a view that doesn't say "active
  member of this wallet's first sign-in, since a known time" refuses the sign-in (`api_unavailable`,
  `identity_unchecked`) before the wallet opens; and a path that moved to the shared wallet after that read (the
  pairing re-read above) is refused, never opened without the notice. A lying primary can't forge the date the notice
  shows or the link id: the second provider must give the same `effective_at_ms`.
- **`hana.linkAccount`**: two fresh sign-ins (the new method over `link_new`, the account root over `link_account`,
  one salt and the epoch the vault read), the new identity checked to have no wallet and no account before the second;
  pending for `change_delay_ms` on chain.
- **`/login/email` reaches only the issuer and the API** (CSP `connect-src {issuer origin} {api}`; the auth Worker's
  `EMAIL_ISSUER_URL`, `packages/web/src/auth/pages.ts`); `/login` stays fetch-free (D77). The address goes only to
  the issuer's `start`, the code only to `verify`; neither is stored or logged. The token is held only until
  encrypted under `relayKey`, which is taken (single use) at that moment. The email context in `sessionStorage`
  (`hana.email.<relayId>`, 10 min) holds public facts and the `challengeId` (spec: kept in the popup), and the
  partner's `emailHint` only until `/login/email` loads (then in memory only), and, after a banner's Remove or Cancel
  (D881), which change it was (`unlink` or `cancel`, the kind of sign-in it changes, the proof's method, the slot of
  its outcome and whether the sign-in finished), so the outcome still shows after the Google proof's round trip;
  never the relay key, a typed address, a code or a token. Anyone with script on `authOrigin` could edit that marker,
  which only changes which words the window shows for the vault's next notice (the vault and the contract decide what
  is changed). A step that can't go on tells the vault at once (`email_unavailable`), and the page stops at the
  vault's deadline, so no relay key outlives the login.
- **Device tickets on `authOrigin`**: `localStorage` `hana.dt.<b64url(sha256(trimmed lowercased address))>`, at
  most 5, 30 days. A ticket only lets its owner's code mail past the shared limits (D198); it can't sign anyone in.
  Residual: anyone with script on `authOrigin` (or the device) can read them, and the hash of a guessable address can
  be confirmed by guessing.
- **The progress message** (`hana:auth-progress`, `email_code`) carries nothing; the vault takes it only from the
  window whose hello it answered, on `authOrigin`, in a login that offered email.
- **Key export of an email wallet** (D246 lifted by batch 8b, D258): the export window re-authenticates with
  Google or with a new email code over its own session (purpose `session`, `max_uses = 1`), checks an email token
  against the chain exactly as the vault does, and resolves the path through `get_identity`; a pending identity
  exports nothing (`link_pending`), and the key is shown only if it is the vault session's address.
- **Enumeration**: the popup shows one generic "Too many attempts. Try again later." for every limit and says
  nothing about whether an address has a wallet; case B's screen appears only after the user proved the address with
  its code.

### The approval window trusts the vault for the user's own addresses (Sodax rows piece B; built, read by piece C's reviewed calls)

The vault sends `ownAddresses: { evm, stellar }` on `hana:approve-request` beside a request its own reading takes as a
Sodax swap or bridge to the user's own wallets (`docs/architecture.md` "The user's own addresses for the Sodax
rows"). The reviewed program calls (piece C, below) use them to prove, from the window's own decoding, that a swap
pays the user; only with their switch on and an entry signed does anything on screen read them.

- **What the window newly trusts**: that these two addresses are the user's. It already trusts the vault for
  `address` (the "Your account" row of every window), over the same authenticated channel (`event.origin ===
  vaultOrigin` and the exact vault window, "The popup accepts nothing from the partner page" above), so this is the
  same kind of fact from the same source. It takes no statement about the request itself: no "the receiver is fine"
  flag. A compromised vault origin is out of scope as before (it holds every key already).
- **Only the vault can set them** (SR R10, T15): the window takes requests only from the authenticated vault, so a
  message the partner page posts with addresses of its choosing is neither shown nor answered; the partner's port
  takes exact keys, so a sign request carrying an `ownAddresses` in its params or beside them is dropped before any
  window; and the vault fills the field from its session (`s.addresses`), never from the request. A page that builds
  a swap paying an account of its choosing gets no field at all (the vault's reading with the session's addresses
  calls it someone else's).
- **The vault and the window can't disagree on the account** (T14): the validator refuses the whole message unless
  the signing chain's address in the pair is exactly the request's `address`, which the approval digest binds; the
  vault checks the same before sending. The other chain's address is not in the digest: it only ever decides what the
  window shows, never what is signed, and putting it in the digest would change the digest of every Sodax request
  and break approvals between older and newer bundles. Decided not to (D1079, decided while building, to confirm with the
  Tech Lead; the plan's R10 question).
- **Strict validator**: exactly `evm` and `stellar`; the EVM address only in its EIP-55 form (no lowercase or
  uppercase spelling, no bad checksum); a G… account only (no contract, muxed account or seed); only on an `evm_tx`
  or `stellar_tx` request; never on the consent screen. Anything else refuses the whole message.
- **When it is sent**: only for a request the shared reader's full checks (`readSodaxDeposit` with the session's own
  addresses as receivers, never the window's display-only mode or a per-chain helper) read as a swap or the bridge,
  for every app. Every other request is the older message byte for byte. The decision never refuses or throws, so
  signing is unchanged for every app (R11). The hub-call reading behind it is internal now (`hubCalls`): the exported
  `readSodaxHubCalls` and the demo's `checkSodaxHubCalls`, which read hub calls with no contract or network check,
  were removed (a low from piece A's review).
- **Older and newer bundles** (fail closed): a new window with an older vault gets no field and shows the request as
  today. An older window with a new vault refuses the message (its exact keys) and shows nothing, so nothing is
  approved from it; the request ends when the user closes the window (4001) or at 5 min. Only a window loaded from
  the older bundle while the vault is newer can hit this, during a deploy. No SDK version gate is needed (D393's is
  for the partner's port; this message never reaches the partner's SDK).
- **Not covered yet** (piece C's to settle): a swap paying someone else carries no field, so the window can't say
  whose account it is (it reads as today: red, "Journear can't check what this does"; kept so, D1081); the reading
  uses the mainnet demo's reviewed Sodax assets (Base and Stellar; ETH, USDC, EURC and XLM) until piece C's reviewed
  calls and hub-asset table; a swap's deadline is checked on the vault's clock, and the window will check on its own.

Tests: `packages/core/test/sodax-own-addresses.test.ts` (when it is sent, every shape the validator refuses, an older
window's exact keys frozen, not in the digest), `packages/web/test/vault/sodax-own-addresses.test.ts` (a demo and a
live app, the bridge, no field elsewhere, the partner's port can't add it), `packages/web/test/auth/approve-page.test.ts`
(no visible change, a mismatched pair, the partner page, an older vault), `apps/e2e/tests/approval-own-addresses.spec.ts`
(the real pages, both bundle mixes).

### Reviewed program calls: what a card claims and what keeps it honest (piece C, D1078; built, off in every env, every entry unsigned)

A card (`docs/architecture.md` "Reviewed program calls") says, without the red "can't check" box, what a Sodax swap or
bridge takes and where its payout lands. That is a stronger statement than any other window makes about a program
call, so it rests on gates that all fail closed:

- **Two people, not code, put an entry live**: an entry counts only with a review naming both reviewers (different
  people), the entry's own id, program and upgrade-watch records, a date, a decision, and its note at
  `docs/program-reviews/<partner>/<date>-<entry>.md` with a non-zero sha-256 that the build's checked-in notes table
  (`PROGRAM_REVIEW_NOTES`) holds for that path; the gate checks all of it at run time (`isSignedReview`). The core
  tests read the real files: the table is exactly the notes on disk, and each signed record's note, decision and
  reviewers (`docs/program-review.md`) are there. Every entry is unsigned and the table is empty today; the swaps also
  wait on Sodax's S1. With anything missing the window is today's, byte for byte (tests).
- **The window's own reading only**: the card comes from the window's decoding of the bytes it signs (the shared
  reader, piece A), checked against the pinned table and the entry's program and chain; nothing from the partner page
  is read. The user's own addresses come from the vault (above, piece B); without them there's no card.
- **Exact or not at all**: a swap's deposit, approved amount and intent input must be equal, the payout on the entry's
  chain to the user's own account, no partner fee, no extra native value, one operation (no fee-bump). The same bytes
  on any other network (Base Sepolia, OP, BNB, Polygon, Arbitrum, Ethereum, an unknown chain, Stellar's testnet) match
  no entry (P6's test). A one-byte change to the calldata or the hub data never gives a card that says something else.
- **Money that leaves the user is never shown as theirs** (the plan's decision 1: red, no card): a deposit into a hub
  wallet that isn't the signer's own, or an intent whose creator or source isn't, is red with W8 ("This pays someone
  else, not you."), decided from the bytes alone; a payout to a chain Journear can't read is red with W7. A payout to
  another account on Base or Stellar shows today's red ("Journear can't check what this does"), not W8: the vault
  sends `ownAddresses` only when the receiver is the user's own (`sodax-own-addresses.ts`), and the window can't
  tell another account from the user's without them. W8 there would need the vault to send a "someone else's
  receiver" fact it computed itself; the Tech Lead chose to keep today's red there (D1080, D1081). With piece 3 on,
  W7, W8 and today's red all make "Reject" the main button.
- **The deadline hour that counts is the vault's**: the window reads with the device's clock, but the vault checks a
  swap's deadline (at most an hour away) on its server-corrected clock before it sends `ownAddresses`, and without
  them there is no card. A wrong device clock can only take a card away (test).
- **What isn't claimed**: that Sodax's solver fills the intent, the refund path (S1), or any fee beyond the partner fee
  being zero (S2). The digest is unchanged: the card decides what is shown, never what is signed.
- **The e2e suite's test-signed list** lives in `apps/e2e/src/reviewed-calls-fixture.ts` (its records name notes that
  don't exist, with a fixed test hash its own notes table holds). Only a copy of the web package built for one e2e env
  re-exports it (`apps/e2e/src/stack.ts` `withSignedReviewedCalls`); no deployed build is made from it. Tests check
  that the shipped `reviewed-list.ts` is exactly core's list and notes and that no package source imports the e2e
  suite.

### The login popup trusts the vault's app facts

`/login` (D77) gets the app's name, parent origin, scope and Google client from `hana:auth-params` and makes no API
call. What its own `GET /v1/app` used to give, and why that is not needed:

- **Against a forged message**: nothing. The popup accepts `auth-params` only from `vaultOrigin` (or `/export` on its
  own origin) and only from the exact window of its opener mode (`opener.frames[v]` whose parent is the opener, or the
  opener itself); `vaultOrigin` serves only Hana's vault bundle (D66). These checks are unchanged.
- **Against a compromised vault origin or API**: nothing. Code on `vaultOrigin` already holds every key of every user
  who loads it, and the popup's read went to the same API Worker that renders the vault page and answers the vault's
  own `GET /v1/app` (the spec said so: "not a defence against a compromised Worker").
- **Against a stale vault config** (an app suspended, an origin removed, a Google client changed since the vault
  page loaded): an earlier error, before Google instead of after. `POST /v1/login` still refuses every such case
  before relaying anything: the app gate reads the current D1 row (status, key, `x-hana-parent-origin`), the API
  checks the token's client against the app's scope (`checkClientScope`), the contract checks the scope again, and
  the vault checks its scope against the registry (D56). The token Google issued in between is openid-only, bound by
  its nonce to a session key that never reached the chain, and relayed end to end encrypted to the user's own vault.
- **The name shown**: the vault's inlined config (read from D1 on the vault page's load) instead of the API's
  current one; a rename shows after the partner page reloads.

What the popup still checks on its own: the pinned `SIGNER`, the nonce recomputed over the message's session
(signer, scope, session key, expiry, key index, max uses, salt), the message schema, and that it is not framed. With
no API call its CSP has no `connect-src` at all.

### Instant sign-in: early addresses in the window and on the page (D982 piece 4b; live on sandbox-dev since 2026-12-09, behind its switch)

What the vault shows of a wallet before its key arrives (`packages/web/src/vault/early-addresses.ts`), driven by the
early check that decides what is true (piece 4a, `early-signin.ts`, through its observer: the display shows only
what it is handed). Invariants and where they are enforced:

- **The display fails closed on what it is handed.** It maps each `unverifiedAddress` itself (canonical, a known
  chain, each chain once, the page's list a subset of the window's, the attempt 32 hex); one that fails makes the whole
  result nothing. The window's lines are only `windowAddresses`, the page's only `sendableAddresses`
  (`packages/web/test/vault/early-display-unit.test.ts`).
- **An unreported send is impossible.** A page send calls `control.sentToPage(chains)` and then `page.send` in one
  synchronous block; a report that throws sends nothing. The display stops sending when the key arrives
  (`keyArrived`), which `login.ts` calls before the early part's `settle` in the same synchronous block, and the early
  part ignores a report after `settle`: so every address that reached a page was reported before the comparison, and a
  mismatch on it refuses the sign-in (piece 4a). Tests: the unit tests "the report before the send", "nothing is sent
  once the key or the outcome is in", and `early-display.test.ts` "records of another wallet the page was sent".

- **The sign-in window never receives a whole address.** Its four notices carry only shortened forms: core
  `isFollowNotice` refuses an `early_*` notice whose lines aren't each a chain's shortened form
  (`isShortAddress`: `0x` and 4 hex, `…`, 4 hex for EVM; `G` and 4, `…`, 4 for Stellar; 4, `…`, 4 for NEAR), so a
  notice with a whole address is unreadable and the window shows its plain "couldn't be read" stop. The window shows
  no copy control, refuses copy, cut, the context menu, selecting and dragging on the lines (`user-select: none`,
  `-webkit-touch-callout: none`, handlers that cancel), and each line's spoken name gives the chain and the two ends
  only (`earlyLineSpoken`). Tests: `packages/web/test/auth/email-follow.test.ts` (no whole address in the document,
  its attributes or its title, in any state), `packages/core/test/early-addresses.test.ts`.
- **The page receives whole addresses only with all three layers on**: the sign-in's own `GET /v1/app` had both the
  env's switch and the app's setting (the result's `page`, so `sendableAddresses` is not empty), and at the moment of
  sending: the env's `instantSignin: true` and the app's `earlyAddresses: true` together (`earlySwitches(app).page`)
  from a `GET /v1/app` at most 10 s old on the larger of two clocks, answers applied in the order their reads were sent
  (re-read when older, at most once per 2 s; a failed read is off; only `true` counts), and the page's own request on
  this port from an SDK of 0.6.0 or later (an older SDK is answered no and nothing is read). The opt-in's `{enabled}`
  is the same env-and-app answer. With any one off, no port message before `loginProgress: done` contains an
  address or its short form (`packages/web/test/vault/early-display.test.ts`). The port's events are not quite the
  same as without instant sign-in: see the next point.
- **Accepted: an SDK 0.6.0 page learns early whether the account already has a wallet.** Whenever the env's switch
  is on, any page on SDK 0.6.0 or later gets `loginProgress: wallet_found` or `wallet_new` once the sign-in reaches
  its chain step, whatever the app's setting and whether or not the page opted in (`vault.ts` `newPending`; core
  `LOGIN_STAGES`). So before the sign-in completes, and even if it is then cancelled, the page learns whether the
  chosen account already has a wallet in this scope. No address goes with it. This is intended: the spec's decision
  13 ("Two wait messages for every partner on the new SDK", answered "as recommended"), so every partner can show the
  right wait. The Tech Lead confirmed keeping it on 2026-12-09 ("keep the stages as they are"; D982).
- **`confirmed` is the display's own check too, not the early part's word alone.** The display holds the key's own
  addresses (`keyArrived`, the vault's derivation) and sends `confirmed` only when the early part's outcome has page
  end `confirmed` AND every address the page was sent equals the key's for its chain, and again at the end against the
  session's addresses (`close('success', addresses)`); anything else is `discard`. The SDK checks once more
  before it emits a held `confirmed` (`packages/web/test/vault/early-display-unit.test.ts`).
- **Nothing is sent late.** Once the key has arrived, the outcome has come or the sign-in has ended, the display
  sends nothing new to the page or the window; the read of the app's setting races those and loses, and a result that
  comes after the key is dropped. A link attached at the chain step closes the display.
- **Exactly one end per send**: `confirmed` only at the sign-in's success, just before `done`; `discard` at once on a
  refusing mismatch or a `void`, and on every other exit (a failure, a cancel, a newer sign-in, a logout, the time
  limit, the vault's page going away; `early-display.test.ts` "exits"). A refusal's `discard` comes before
  `login()`'s `wallet_check_failed`. The SDK adds its own
  `discard` whenever the sign-in ends without one (`login()` settling, a new `login()`, `destroy()`, a lost vault
  connection), so a page never keeps them past the sign-in (`packages/web/test/client/unconfirmed.test.ts`). A held
  `confirmed` is settled at every `accountsChanged`, also one that changes nothing (a sign-in back into the same
  wallet, with no `login()` answer), and at the latest 2 s after `loginProgress: done`.
- **Never through an existing surface**: the vault sends them only in `unconfirmedAddresses`; the SDK keeps them out
  of `login()`, `accountsChanged`, `hana.addresses`, `eth_accounts`, the adapters and its address state. Each is a
  frozen object whose text forms (`String`, templates, `toJSON`, spreading, `structuredClone`) give only the shortened
  form; the whole address is the getter `readOnlyAddress`.

**Not a security boundary against the partner's own page**: it gets the same addresses at the end of the sign-in. The
layers make sure only a partner that accepted the rules ("not a deposit address, nothing to copy, read-only until
confirmed"), and code written for "not yet confirmed", receives them; what the page does with them is the partner's
terms, not something Journear can enforce (spec B6).

**Residual risks and limits.**

- A notice an older sign-in window doesn't know reads as "couldn't be read". The window's page is served by the same
  deployment as the vault and loads after it, so it is never older in practice; a cached old window during a deploy
  would show that stop and the user signs in again.
- The 2 s wait for the verdict before the vault's last word (`EARLY_VERDICT_WAIT_MS`) only bounds the window's
  display: a late verdict still ends the page's addresses (once), and the window falls back to the plain wait.
- The display decides `confirmed` itself but takes `discard` from the early part; whether a mismatch stops the
  sign-in (`wallet_check_failed`) and what the staff alert says is the early check's side (piece 4a).
- "Requests before the key is ready are held" (the spec) is not built: left out of the join on purpose; nothing
  about requests during the wait changed.
- An early notice the relay never takes (all 3 tries failed) leaves an empty slot: the window passes it only in its
  early wait and only to the last word (the lost one was the early wait's end). A lost `early_found` or `early_new`
  isn't passed (the window reads ahead only in its early wait, so with instant sign-in off it makes exactly the reads
  it made before), and the window waits for its limit as it does for any lost notice.

### The sign-in window leaves at the chain step; Journear's card (D990, live on sandbox-dev since 2026-12-10; the quiet card, D1009 piece 3, since that day's second deploy)

The window may close before the wallet is ready (the Tech Lead's call, 2026-12-09), and the vault frame's button,
Journear's card, carries the sign-in to its end (`architecture.md` "Instant sign-in step 1"). Invariants and where
they are enforced:

- **Nothing new is trusted or shown.** The window leaves only at the sign-in's chain step, with no link attached and
  the own path read, and only on the vault's own `leave` notice in the encrypted follow-up channel
  (`PendingLogin.leaveAtChain`). The stages are unchanged (they still come only from the early check). The card
  shows fixed words only (below). Tests: `packages/web/test/vault/window-leaves.test.ts`, `signin-card.test.ts`.
- **The window stays whenever it has something to ask or show**: every screen before the chain step (email
  matches, consent, case A/B, the member's notice), a link attached at the chain step (no `leave`), an `at_login`
  email-sharing app (no `leave`), and any banner worth showing (the window's own filter: it stays and the last word
  comes as before). `leave` carries banners with no action (core `isFollowNotice` refuses one with an action); the
  actions come only with the last word. Tests: `email-follow.test.ts` "D990", `window-leaves.test.ts`,
  `linking.test.ts`, core `linking-protocol.test.ts`.
- **A close is never a cancel once the vault lets the window go.** The slot is reserved at the chain step, but the
  window is let go (`PopupTask.released`, `releasePopup`) only when the `leave` notice itself is written. From then
  on a closed window is "gone": the card shows the loading wallet and the sign-in carries on. Before that, the D347
  watch behaves as it always did: a close cancels only while the sign-in waits for the window's answer (the first
  slot, a screen's answer: `armClose` needs `popupWaits > 0`). A close after the token outside such a wait already
  didn't cancel before D990; it is remembered, and if the vault then lets the window go, the window has left at that
  moment (the card shows); so it has if the banners read then fails or is too slow (no `leave` is written, the window
  is already gone). A handle that read closed just after the trip to Google (a possible COOP switch, D398) is
  taken as gone when its deadline passes, if the window was let go by then. Tests: `window-leaves.test.ts` "closing the
  window", "the order forced without holding /v1/login" (the window closed between the token and the chain step, the
  COOP deadline after the release).
- **The `leave` notice is written only while the sign-in is going, and only with an answered banners read.** Its slot
  is settled exactly once (`PendingLogin.settleLeave`): with `leave` when the wallet's banners read answered (none, or
  some) within 1.5 s (`LEAVE_BANNERS_WAIT_MS`) and the sign-in hasn't failed, been cancelled or replaced, or got its
  key; otherwise with `early_discard`, and the window stays, as before D990, reading on to the vault's next notice. A
  failure fills the slot before its `stop` is written (`withStop` → `beforeStop`), so the window reads the stop at once
  (no 6 s hole wait). A failed read never lets the window go (it is made once more first, inside the same 1.5 s,
  D995 item 17): the link banners are a security notice, and they come
  with the last word. Tests: `window-leaves.test.ts` "the order forced without holding /v1/login" (a fast `/v1/login`
  failure, `cancelLogin()`, a newer sign-in, a failed read, a slow read, each before the banners answer).
- **A failure after the window was let go shows in the card.** From the moment `leave` is written the card shows a
  failure (`SigninCard.released`), even before the window's `left` arrives (a failure in between would otherwise show
  "Almost done" in a window that is closing, and nothing in the page). Tests: `window-leaves.test.ts` "a failure after
  `leave` was written but before the window said it left", `signin-card.test.ts`.
- **No window opens without a click.** The card's "Try again" and "Sign in again"
  open a fresh sign-in window only in the frame's own trusted click (`isTrusted`); nothing is opened on a timer or a
  failure. Tests: `window-leaves.test.ts` (no window after the failure, one after the click), `signin-card.test.ts`,
  e2e `instant-signin-window-leaves.spec.ts`.
- **The card shows fixed words and nothing else (D1009).** A card is a heading and at most one button
  (`LauncherCard {state, heading, button?}`): "Loading your wallet…" (only for an SDK older than 0.7.0), "Almost
  ready…", "Taking a bit longer…", "Sign-in didn’t finish." with "Try again", "Sign-in stopped." with "Sign in again",
  and for one release the owed notice "If you copied an address just now, don’t use it." There is no type, no drawing
  code and no data path for an address line, a chain name or a copy control: the early display has no port to the
  card. The `ui` event's label and `launcherKind` carry the same fixed words (the failure card is told as "Try
  signing in again", the stop as "Sign-in stopped"). The frame's button still has `user-select: none` and cancels
  copy, cut, the context menu, selecting and dragging. Tests: `signin-card.test.ts` (every state for both SDK paths,
  and "no line type can come back", which fails if the card's or the launcher's source grows a line again),
  `dom.test.ts` "D1009" (a smuggled `lines` field is never drawn; each card fits 72 px), `early-display.test.ts`
  "D1009 piece 3" (every card, `ui` event and port message for each address in every form), e2e
  `quiet-signin-card.spec.ts` and `instant-signin-sweep.spec.ts` (no form of an address in the vault frame's markup,
  with no allowance).
- **Quiet for an SDK that joins and waits; one line for any other.** The vault reads the page's SDK version from its
  hello (`sdkAtLeast(hello.sdk, QUIET_SIGNIN_SDK_MIN)`, `'0.7.0'`; a pre-release, no version and anything that is not a
  version count as old). **The version is the page's own claim and decides nothing but the card:** one field
  (`sdkQuietSignin`) with one reader (the card's `quiet`). A page that lies gets a quiet card, or the one line, on
  its own site and nothing else: the same sign-in, session, addresses, events and limits. Tests:
  `window-leaves.test.ts` "a page that lies about its version changes only its own card" and "the vault reads the
  version for the card and nothing else" (a source check: three uses), the version table there and in core
  `early-addresses.test.ts`.
- **Only a page that was sent an address is stopped on a mismatch.** A key that differs from an early address
  refuses the sign-in (`wallet_check_failed`) only when that chain's address was sent to the page (an opted-in app,
  D982). A difference on a chain no page was sent finishes the sign-in with the key's own addresses: nothing wrong
  was shown outside the sign-in window, and the key's addresses are the true ones. **Staff are told either way**:
  the withdraw report is sent for every differing chain and the record is withdrawn. `shownInWindow` in that report
  means the sign-in window's notice landed; the card never counts. Tests: `early-signin.test.ts` "D1009",
  `early-display.test.ts` "D1009 piece 3", e2e `quiet-signin-card.spec.ts` (both cases with a planted record),
  `instant-signin-wrong-record.spec.ts`.

**Residual risks, in plain words.**

- **A partner's page can cover the card.** The frame sits in the partner's page, which can draw over it or hide it,
  so a hostile page can hide "Sign-in stopped." or the loading words. It gains nothing from it: no session exists after
  a stop, the card holds no address, the page gets no address it wouldn't get anyway, and staff are alerted
  either way. The window could not be covered; this is a real, small step down. Partner docs ask not to cover it.
- **Leaving the page in the loading seconds loses the sign-in.** The key is made in the vault frame of that page;
  a navigation or a closed tab between the window's close and `login()` resolving ends the sign-in (no money is
  involved; the user signs in again). Partner docs say not to load a new page until `login()` resolves.
- **Closing the window after the notice no longer cancels.** A user who closes the window once the vault let it go
  doesn't stop the sign-in; it finishes and the page is signed in. The app's own Cancel (`cancelLogin()`) still stops
  it. Before the notice, a close cancels exactly where it did before (while the sign-in waits for the window's answer).
- **One bit about the window reaches the page before the sign-in completes, for an SDK older than 0.7.0.** The card's
  first `ui` show right after the `chain` stage (or its absence) tells the page whether the window was let go or
  stayed. For SDK 0.7.0 and later the card shows nothing in a normal sign-in, so this goes away there (D1009); a
  page can still claim an old version to see it. The window stays when
  this browser has something to show: a pending or recent link of the wallet, an older member not yet dismissed here,
  an `at_login` sheet, a link made by this sign-in. So a page can tell, before `login()` resolves, that the wallet
  has such a link (it learns the same later from `linkChanged` and the methods list once signed in, but not earlier).
  Accepted: one bit, about the user's own wallet, to the page the user is signing in to.
- **The off switch is staff's, per env, on by default** (the Tech Lead's option A, migration 0043). Off
  (`early-close:off`, a required reason and an audit line), GET /v1/app tells the vault `earlyClose: false` and the
  window stays to the last word, as before D990; only an exact `false` turns it off (`earlyCloseOn`), so a missing
  field (an older API, the switch never set) keeps the default. It reaches pages already open: each sign-in whose vault's answer
  is 10 s old or more re-reads GET /v1/app at its start (not awaited: no added wait; at most one request per
  sign-in and, as it needs a 10 s old answer, at most 6 a minute per page against the plan's per-IP limit for
  Journear's own reads, 20 a minute on the free plan; the re-read is a read of its own: the page's saved answer stays in
  place while it runs, so a sign-in started meanwhile runs at once on it, and only a re-read that succeeds, with
  nothing newer begun or settled, replaces it; a refused, failed or timed-out one changes nothing), and `leaveAtChain` uses the newest answer
  the vault has at the chain step (the earlier one if the re-read failed or is late). Everything else the sign-in
  reads stays on its step-2 answer; the re-read updates the vault's own state as its background reads do. A sign-in
  past its chain step is unaffected. It is not the instant sign-in switch: either can be off without the other. Tests:
  `window-leaves.test.ts` "the early-close switch", API `instant-signin.test.ts` (`earlyClose`), migration 0043's
  test, `admin-instant-signin.test.ts` "early-close:on|off".
- **A lost `leave` write keeps the window**, which then waits for the vault's last word as before: never a failed
  sign-in. The vault has let the window go by then (it lets go when it writes, not when the write lands), so a close
  of that window shows the card, and a failure shows in both the window and the card.
- **A COOP-severed window can't say it left.** When the handle was severed before the token (D398: the window's
  answer cleared the deadline), the vault can neither read `closed` nor receive `left`: no card shows, and the
  sign-in finishes as before (`login()` resolves). Nothing is wrong, only no card.
- **A sign-in that finishes before the window says it left** draws no card (a later `left` is ignored); the window may
  still show "Almost done" for a moment before it closes. Nothing is wrong, only late words.
- **Released SDKs before `launcherKind` (0.2.x, 0.3.x)** don't know a launcher can be unclickable: they show the frame
  and tell the page `launcher {visible, label}` as for any launcher. A click on the loading card lands on the
  vault's disabled button and does nothing; a page that mirrors the label may say "Click “Loading your wallet…”".
  Harmless: no window, no request, no state change.

### This browser's saved copy: removed (D992; removed by quiet sign-in piece 3, D1009 decision 3)

From 2026-12-09 a vault kept, per identity, the wallet's **shortened** addresses and salted hashes in its own
storage (`own|…`, sealed, up to 90 days) and showed them in the card and the sign-in window at the next sign-in,
marked "Still loading". Quiet sign-in removed the card's lines, which left the copy without a purpose:

- the code is deleted (`saved-lines.ts`, the early part's read and cross-check, the write after `done`);
- nothing writes an entry;
- every `own|…` entry a browser still holds is deleted when a vault opens its record store, whichever app wrote it
  (`dropRemovedEntries`: in the background, each delete tried twice, a failure left for the next start, never a
  failed or slower sign-in). An app that keeps nothing on the device opens no store, so entries of other apps on
  that site wait for a start of an app that does.

What this takes away: a shortened address, a path-bound hash and an identity-bound seal at rest in the browser for
up to 90 days, and D992's planted-entry case. What it changes for the user: the sign-in window, while it stays,
shows address lines only from the on-chain check (as before D992). Until the deploy that carries this, and in a tab
opened before it, the old vault still runs. Tests: `quiet-removed.test.ts` (entries of any app deleted at a start;
a whole sign-in, a reload, a session that runs out and a sign-out write none), e2e `quiet-signin-card.spec.ts`.

#### The record of revoked shares (D996, migration 0044): retired, its rows deleted (D1014); the ask-again entry, removed (D1009)

**On the API: `revoked_shares`, emptied and no longer written.** From D996 to D1014 each explicitly revoked share left a record that
outlived its row for 91 days: a keyed hash of the share id, the app, the share's session public key under a mask, and
the time. Its one purpose was to keep telling a browser that came back after the row was pruned "signed out"
(`410 share_revoked`), so that it would forget its saved copy of addresses (D992). Quiet sign-in removed the saved
copy and the question (D1009), so nothing read the record. It was personal data (a session public key links to a
person: the contract call that opened the session is a public, permanent transaction carrying the key next to the
sign-in token), and a user's erasure request did not reach it. So on 2026-12-10 the Tech Lead retired it (D1014):

| Question | Answer |
|---|---|
| What was deleted | Migration 0047 drops the trigger on `vault_shares` that wrote the record and empties the table. **Every record in it is deleted for good**, nothing is copied first; on sandbox-dev the restore point taken before migrations are applied covers it (D1's Time Travel, `operations.md`). |
| What is still written | Nothing of it. The API no longer works out the two values a share's row carried for its record (`vault_shares.revoked_key`, `revoked_pk`): both are NULL for every share it makes. The values of older shares (a keyed hash and the masked key, never the key in the clear; the same row holds the session key in the clear anyway, as `vault_shares` always has) go when the cron prunes their rows, at most 7 days after the share was made. The two columns and the empty table (with its two indexes) stay, unread, so an API from before D1014 still runs (next rows); dropping them is a later migration, once no rollback below this build is expected. |
| What a pruned share is told now | `404 unknown_share`, for every share action and every caller, the share's own key included: the same words as for an id never issued, as before D996. While the row is kept (7 days from the share's creation, at least as long as the longest session the API accepts) it answers by its own state, as always. A running session never meets a pruned row: the vault stops using a session at its end, on a clock set from the server's time. |
| What no longer exists | The `goneShare` path (two HMACs and one signature check against the record's masked key), the key nobody can sign under that it checked against when there was no record, the cron's 91-day delete, the log events `revoked_record_unavailable` and `revoked_shares_prune_failed`, and `FINGERPRINT_SALT_KEY`'s second use: the secret keys the instant sign-in salts only again, and replacing it no longer affects anything here. |
| Between the migration and the deploy, or after a rollback | The API from before D1014 runs as this one does: its lookup of a share with no row finds the table empty and answers `404 unknown_share`, its hourly cron's delete succeeds and deletes nothing, and its revokes write no record (the trigger is gone). Its new shares still carry the two column values, which nothing copies or reads. |
| `mainnet-readiness.md` 7.18 | Closed: there are no rows for an erasure request to reach, and none is written. |

**In the browser: the ask-again entry, removed.** D996 kept the ended session's key pair, the share id and the
partner page under `ask|<record key>` so the signed question could be put again later. The vault no longer writes
one, asks nothing when a session runs out, and deletes every `ask|…` entry at a vault start (with the `own|…`
entries), so an ended session's key no longer stays in the browser for up to 90 days. Tests: `quiet-removed.test.ts`
("the API is never asked whether the device was signed out"); the API's answers: `apps/api/test/vault.test.ts`.

#### The card's copy: removed; an owed warning is still shown for one release (D997; D1009 decision 4)

From 2026-12-10 the card could offer a wallet's whole address for copying before the key, where the saved copy and
the on-chain check agreed (D997). Quiet sign-in removed it with the card's lines: there is no copy control, no
`EARLY_COPY_WHEN_AGREE`, no `copy_` report from a current vault, and no stop on a moved path (it existed only for an
offered copy). `mainnet-readiness.md` 7.19 ("decide the card's copy again before mainnet") no longer applies.

One part is kept for one release, because a warning that was promised is still owed:

| | |
|---|---|
| What an older vault may have left | `{ v, t: 'copy-warning', sinceMs }` under `copy|<signer>|<appId>|<scopeId>|<random id>`: a time. No address, whole or short, no chain, no path, no identity, no session, no page |
| Written | never, by this vault. Only a vault from before this release wrote one, when its card drew a copy control |
| Shown | at a vault start in this browser for the same app, after `ready`: "If you copied an address just now, don’t use it." (`COPY_WARNING_NOTICE`), until tapped; no clock takes it away, and a sign-in or sign-out leaves it |
| Deleted | when the user taps the notice; or by its age |
| Age limit | 24 h (`COPY_WARNING_MAX_AGE_MS`). Older, or dated more than 10 min ahead of the vault's clock: deleted unseen at the next vault start |
| Another app | never sees it: a vault lists only its own signer, app and scope |
| A second tab | waits (a Web Lock named after the entry) while an old vault's sign-in that wrote it still runs in a live tab; shows the notice when that tab goes away. Without Web Locks: shown at once |
| Storage missing or failing | nothing shown, nothing thrown. A delete that fails leaves the entry: one warning too many, never one too few |

It can reach only someone whose card offered a copy in the 24 hours before the deploy. The partner's page can
neither read nor write the entry (the vault origin's IndexedDB, partitioned by the top-level site); it learns only
the notice's fixed sentence (the launcher's label). Someone with the browser profile can plant an entry (one notice,
once) or delete one; nothing is decided by it. **The release after this one removes the reader** (`copy-warning.ts`,
`showOwedCopyWarnings`) and deletes any `copy|…` entry left (the note is in the file's header and in D1009).

The API still accepts `early_addresses_discarded` reports with `copy_` reasons (`offeredForCopy`), so a tab opened
before the deploy can still file one (playbook `early-addresses-discarded`).

A failure card keeps its 30 s (`CARD_FAILED_MS`), counted only while the document is on show: in 1 s steps, a step
counting only if the document was on show (`document.visibilityState`) at its start and at its end, and never more
than one step per timer, so a hidden tab's slowed timers and a frozen page's late ones cannot use the time up unseen.

Tests: `copy-warning.test.ts` (the reader: age, another app, the lock, storage failing), `quiet-removed.test.ts`
(shown after `ready` until tapped for both SDK paths, the tap deletes, nothing written by a sign-in), e2e
`quiet-signin-card.spec.ts`. All never retried.

### Sign-in speed in the browser (D994; live on sandbox-dev since 2026-12-10)

What a reviewer checks first, each with its tests:

- **A slot-1 write that is never read (cut 10).** The callback page now writes the Google access token to follow-up
  slot 1 beside tokeninfo, so for a token tokeninfo refuses (`tokeninfo_invalid`, `tokeninfo_client_mismatch`) or
  can't check (`tokeninfo_unavailable`) the relay holds one value more than before. It is AES-GCM under the login's
  relay key (bound to the slot id), the slot is write-once, and its only reader is the vault, which asks the relay for
  slot 1 only after a payload under the login's relay key carried an ID token with `access: 'follow'`: the read is
  started beside that token's check (`earlyAccessRead`, D979) and its value is used only after the check passed
  (`matchGoogle`, `recordGoogle`); a failed check ends the read. A stop relays `{error}` (no token, no `access`), so
  no read starts, and zeroes the window's keys; the record-only fallback relays without `access`. Nothing else
  holds the read key. The slot expires in 120 s (`RELAY_TTL_MS`). The issuer still checks the access token's client
  itself on every google-match and google-record, as before. The access token is still never kept in the window
  across Google's next page, and the keys are zeroed only after both calls settled. Tests:
  `callback-side-by-side.test.ts` (never retried), `vault/slot1-never-read.test.ts`, e2e
  `callback-side-by-side.spec.ts` (no retries: no page ever asks the relay for that slot, nothing reaches the issuer).
- **The reason a sign-in waited is a mark, and only a mark (D1010).** A Google sign-in that waits for google-match
  sets one `hana-match:why-*` User Timing mark in the vault frame, naming which of D995's rules stopped it. The
  names are fixed; no identity, key, address or provider address is in them, nothing is logged or sent, and no code
  reads a mark back. The decision is taken before the mark and is unchanged: every reason is the wait D995 had.
  What a script in the vault frame (there is none but the vault's) or a person at the browser's tools can learn is
  the rule's name, for example that this browser's pin names another wallet. A sign-in cancelled during
  that wait ends right after it, before google-match: it no longer reaches the request with an aborted signal and
  relies on `fetch` to send nothing.
- **The two server-side warm-ups of `/v1/login` decide nothing and leave nothing (D1006).** (1) *Google's keys
  beside the gate.* A request whose `x-hana-key` is shaped like a publishable key starts the fetch of Google's
  published keys before the gate has answered, when the isolate holds none that are fresh. It takes no input from
  the request. What an outsider can drive is what they could already drive by sending a JWT-shaped token to a known
  app: at most one fetch per cache lifetime (5 min to 6 h) per isolate, and after a failed one none for 10 s
  (`JwksCache`). The fetch's promise belongs to the request that began it: it is handed to that request's own token
  check and kept nowhere in the isolate, so no request ever waits on another's fetch. (PR 298's review: a promise
  kept for other requests would never settle if the runtime cancelled its request mid-fetch, and once the keys
  expired every Google sign-in on that isolate would wait on it. Not built that way.) Other requests fetch for
  themselves, as before; the request's own check is bounded by the fetch's 8 s timeout. A warm-up starts no fetch
  within 8 s of the last one a warm-up started (a time kept, not a promise), so requests that never pass the gate
  cannot start more than one fetch per 8 s even while Google answers slowly. Its one write is the key-set observation every fetch
  made (`issuer_key_observations`, an upsert of Google's public key ids). No limit is counted for it, and the gate
  refuses exactly what it refused. The token is checked against the same keys by the same code. (2) *The relayer
  key object beside the chain reads.* Only after the token's signature, claims and nonce passed for this very
  session key, so behind the gate's per-IP limit and never for a forged token; never for a passkey proof. The call
  loads the pool's key in the object (as any relay does), takes the nonce where a cold start takes it and reads a
  final block when the kept one is missing or over 60 min old. It signs nothing, sends nothing, uses no nonce,
  takes no relay slot and writes nothing to storage, so a sign-in refused or abandoned after it (a session key in
  use, a paused contract, the app's quota) leaves the object as an eviction and restart would; it runs inside the
  object's critical section, so a relay never races it for the nonce. The app's quota is still counted last (D100).
  No token, key or request field goes to the object: the pool's name and the key's index, which the relay sends too.
- **google-record's address is readied early; the record is not (D1006).** In an app without email login the
  vault's warm-up sends the issuer one `OPTIONS` to google-record's address while the user is at Google: no body, no
  header, no app key, no token, as cut 9's below. The record itself (the Google access token, the ID token and the
  session commitment) still leaves only after `/v1/login` succeeded, and slot 1 is still not read before that: "a
  refused or cancelled login is never recorded" (D269) holds as written. **Not built, on purpose:** sending the
  record, or reading slot 1, beside `/v1/login`. That would hand the issuer two tokens of sign-ins that are then
  refused, and hold the access token in the frame for them; D1006 records it as a decision for the Tech Lead.
- **The warm-up sends nothing of the user and reads nothing back (cut 9).** One request to the second NEAR provider
  shaped as a `get_config` view (arguments `{}`; `vault/near.ts` `warmSecond`) and one `OPTIONS` to google-match
  (`vault/issuer.ts` `warm`): no body beyond the view's fixed JSON, no credentials, no app key, before any token
  exists. `OPTIONS` is not a method a browser sends across origins unasked, so on a browser that holds no preflight
  answer for google-match the issuer sees two requests (the browser's own preflight, then the vault's); both are
  answered before any handler, with no limit counted. That is deliberate: besides opening the connection it fills
  the browser's preflight cache for google-match, so the real POST is not held up by a preflight. (A plain GET to the
  issuer's health line needs no preflight and would open the connection, but would not do that.) The vault never
  reads, parses, keeps or judges either answer's body: the second provider's answer is not a read, so a provider that
  answers with another config (other shared clients, links open or closed) changes no decision, and one that answers
  slowly or with a huge body gets no parse work out of the vault frame (the browser may buffer what arrives until the
  request ends, after 5 s at the latest, or with the sign-in). What the browser itself keeps is what the warm-up is for: the open connection, and its preflight
  answers for those two addresses. What the two services learn is that a browser at this address started a Google
  sign-in, a moment before the issuer would have heard from it anyway; the second provider now hears it for every
  Google sign-in, where before it was asked only by the sign-ins that read it (instant sign-in's check, a member's
  path, a failed primary). The vault page's CSP is unchanged: both origins were already in `connect-src`. Tests:
  `vault/warm.test.ts` (never retried; the body untouched; a second provider answering with a different config), e2e
  `signin-warm.spec.ts` (the three browsers, the real policy, no violation).
- **Marks and timings carry fixed names only.** `hana-signin:*` names are constants; `performance.mark` gets the name
  and nothing else (tests spy on it). Readable by script on the page that set them: the sign-in window (auth origin)
  and the vault frame, never the partner's page. The follow page's `hana-signin:follow-page` (2026-12-09) is the
  same: one constant, set once per load, and a mark that throws changes nothing (`auth/email-follow.test.ts`). The relayed timings stay inside `RELAY_TIMINGS_MAX_KEYS` (8), pk_test_
  only, numbers only: every place a window builds a relay payload's timings cuts them to fit
  (`auth/login-storage.ts` `fitRelayTimings`: the callback page and the email page), so a measurement is dropped
  before a sign-in would be. PR 278's review found the email page did not: after a Google leg and a Cancel at Google's
  retry, an email sign-in in a pk_test_ app carried nine names, the payload was refused, and the user saw "couldn't be
  reached" with the code spent. Fixed in the same branch before any deploy (tests: `auth/google-cancel.test.ts`, e2e
  `google-cancel.spec.ts`).
- **The pairing check's left-hand side, computed during the NEAR wait (2026-12-09, D994 item 11).** It is the same
  check. Only the left-hand side, e(H(pk ‖ app_id), pk), is computed ahead; it depends on the path's app id and the
  pinned network key, both public: no secret is made or kept any earlier or longer than before. `decryptCkd` takes it
  as an opaque handle that only core's `ckdCheckAhead` can make (the value is kept in the module, keyed by the handle
  object, so a caller cannot hand in a value of its own), and uses it only when the handle was made for exactly the
  app id it is checking (every byte) and the same key text. A handle for another path (an attacker's path, or the
  path before a D962 move), another key, a copied or forged handle (even one carrying another path's true value
  under the victim's app id), or none: the side is computed in place, as before. The key's validation, the answer's
  parsing, the right-hand side and the comparison run the same code either way. Tested in
  `packages/core/test/ckd.test.ts` over the frozen derivation vectors (the same bytes out with and without it, and
  every refusal the same) and in `vault/signin-cuts.test.ts` (an answer for another path is still refused with the
  side made ahead; a moved path recomputes; nothing is computed after a cancel or a failed chain step). **Not
  built:** making the app key `a` at the key step. It was built, reviewed (PR 293) and removed: about 1 ms saved did
  not justify the ephemeral secret living for the user's whole time at Google instead of the chain step's seconds.
  A test keeps it so (no app key is drawn before the token arrives).
- **Files a browser keeps for an hour (cut 8), and what the hour does and does not bound.** Only files named by
  their content's hash, on the auth origin, and the build refuses to write the rules otherwise. A page (`no-store`)
  names only its own build's files, so after a deploy no browser runs a script the deployed page doesn't name. The
  Worker's headers on those files (`ASSET_CSP`, `nosniff`, same-origin CORP) are unchanged. The pages, the pointer at
  `/vault.js` and `_headers` itself are never kept (the vault's own module is, since 2026-12-09: "The vault's script"
  below). The header is `public, max-age=3600, must-revalidate` (`KEPT_CACHE`, from the one
  constant `KEPT_SECONDS`): no `immutable`, no `stale-while-revalidate`, no `stale-if-error`, so nothing is used past
  the hour without asking the origin again, and the first ask after a clean redeploy gets the clean bytes (the ETag
  differs).
  - **What the hour bounds: files served by our own Worker with our own headers.** Before, `max-age=0,
    must-revalidate` made a clean redeploy a full recovery at once. Now a wrong file that went out through our own
    deploy under a hashed name (a `dist` edited by hand after the build, a fault in the build) can stay in a browser
    that loaded it for **up to one hour** after a clean redeploy of the same source (same names). That is the whole
    residual this change adds.
  - **What it does not bound: files served by anyone else on the origin.** In `hana-origin-compromised` (the domain or
    DNS) and `api-or-cloudflare-compromised` (the account, or a deploy token, which also writes `_headers` and the
    Worker), the other party runs the origin and chooses every header: `KEPT_SECONDS` is never applied to what they
    serve. They can serve their own script under the name our source builds to (`/assets/login-<the real name>.js`)
    with `max-age=31536000, immutable`, and a browser that loaded it keeps it for as long as that says, whatever we
    deploy afterwards. **This exposure is older than this change**: the same source built to the same hashed names
    before it, and browsers honoured such a header then too. What this change does to it:
    - *The integrity values improve it.* Before, their kept copy simply ran, in every browser, for their header's
      lifetime. Now the clean page names each file with its checksum, and the browser refuses their copy: for the
      module and the stylesheet in every browser, for a chunk in Chromium. The cost is visible instead of silent: that
      user's sign-in page stays empty (a refused script) or unstyled (a refused stylesheet) for as long as the
      attacker's header says. In Firefox and WebKit a chunk of theirs is not refused and keeps running (below).
    - *The asset epoch ends both.* `ASSET_EPOCH` (`build-auth-pages.ts`) is a number written first in every script and
      stylesheet, so it is part of each one's content, name and integrity value. Raising it by one and redeploying
      gives every script, chunk and stylesheet a new name that no browser holds: the clean pages then ask for files
      nobody has a copy of. Both compromise playbooks raise it after the clean redeploy.
    - *Not bounded by anything here:* a page they served with a long lifetime (a browser shows it again without
      asking us, so it never learns the new names), and a service worker they left on either origin. (Until
      2026-12-09 `vault.js` was a third: one name, no checksum. "The vault's script" below says what replaced it.) For those there is no end time, and the playbooks tell partners
      none. It is part of the page-serving trust root ("Known open issues": "What a party that served a Hana origin
      can leave in browsers").
  - **The Tech Lead's decision.** 2026-12-09, shown a year with mitigations (A), a short time such as an hour (B) and
    dropping the cut (C), with B described as "self-heals within the hour if deploy access is stolen": "go with B".
    That description was wrong for a party that serves its own headers (PR 278's re-check): the hour heals only the
    first case above. Told so the same day, told that the exposure predates this change, and asked "Keep B (one hour)
    with the rename switch added, or change it?", the Tech Lead answered: **"keep B"**. So: one hour, with the asset
    epoch.
- **Integrity values on the pages' tags.** Each page names its stylesheet, its module and the module's chunks with
  `integrity="sha384-…"` of the built file. With the pages `no-store`, a browser that has a wrong copy of a named
  file (kept from another deploy, or changed between the origin and the browser) refuses it once a clean page names
  it: a refused module or chunk leaves the page empty instead of running it, and a refused stylesheet leaves the page
  unstyled with its scripts running. For how long depends on who served the wrong copy (above): at most the hour for
  one served with our headers. It does not help while the page itself is the attacker's (whoever serves the HTML
  writes the values). Coverage, measured per browser (e2e `static-cache.spec.ts` changes one file's bytes for its own
  page): the module and the stylesheet are refused in Chromium, Firefox and WebKit; a chunk is refused in Chromium
  only, because Firefox and WebKit do not apply a `modulepreload` link's value to the module's own import of that
  chunk. So in those two a wrong chunk is bounded by its own lifetime alone (the hour, for one served with our
  headers), until the asset epoch renames it. Not covered in any browser: the fonts the stylesheet names (CSS carries
  no integrity for them; a font is not script; the epoch does not rename them). The vault's script is covered by
  its own tag ("The vault's script" below). A single file per page would cover everything in every
  browser, at the cost of each page downloading the shared code again (19 shared chunks, about 240 kB, today loaded
  once for all pages): not done, since it gives back what the cut saves. The build refuses a bundle that would load
  a script later: an `import('./file')` (esbuild lists it) and an `import(someVariable)`, which esbuild neither lists
  nor warns about, so every emitted script's text is searched for it; and the build stops on any esbuild warning.
  Cost: anything that rewrites a script or stylesheet between the build and the browser now breaks the pages
  (operations.md names the Cloudflare settings that stay off). `deploy-check` now reads every auth page after a
  deploy, fetches each file a page names and compares it with the page's value (`scripts/lib/deploy-check-integrity.ts`),
  so a rewrite in transit fails the deploy's check instead of being found by users.
- **The vault's script (2026-12-09, branch `perf/vault-js-kept`): kept for the hour, named with an integrity value.**
  The vault frame holds the keys, so this is the file where a wrong copy costs most. What changed: the vault page
  named `/vault.js` (one name for every build, no checksum, asked for again on every load); it now names
  `/assets/vault-<hash>.js`, the build's one module, with `integrity="sha384-…"`, and that module may be kept by a
  browser for the same one hour as the auth pages' files (`KEPT_SECONDS`, the one constant; not lengthened). The page
  itself is still `no-store`. architecture.md ("Sign-in speed in the browser") has the mechanics.
  - **No CSP directive changed, on any page.** The module is on the vault origin under the vault page's existing
    `script-src 'self'`. The page's headers are the API Worker's, passed on untouched; its behaviour and the vault's
    code are unchanged; nothing on any screen changed.
  - **Who writes the tag, and from what.** The vault origin's Worker replaces the API's one script tag with the
    module's. It takes the path and the value from the pointer file in its own assets (never from the request, the
    API's answer or anything a caller sends), and only in the builds' exact shapes: a path `/assets/vault-<8
    base32>.js` (same origin, no query, no `..`) and a `sha384-` value of 64 base64 characters, so neither can close
    the attribute or name another origin (`parseVaultPointer`; `pages-host.test.ts` tries both). The Worker and its
    assets deploy as one version, so the page names a file of the build that version holds (the browser's own
    request for that file can still reach the other version while a deploy spreads: "While a vault deploy
    spreads", below). It rewrites only a `200` page that
    holds the API's tag exactly once, and otherwise refuses with a `503` page that has no config and no script: an
    unchecked tag is never served. Partner-controlled strings in the page (the app's name, its origins) cannot forge
    or duplicate the tag: they are inside JSON with `<` and `>` escaped (`vault-page.test.ts`).
  - **The vault is one file, so the value covers all of it in every browser.** No chunks (`splitting: false`; the
    build stops unless there is exactly one output, and on any `import()` left in it). The integrity value is on the
    tag of the entry script itself, which Chromium, Firefox and WebKit all enforce (measured: e2e
    `static-cache.spec.ts` changes the module's bytes for one page in each browser; the vault does not start and the
    partner page gets `vault_unavailable`). The auth pages' gap (a chunk named by a `modulepreload` link is not
    checked in Firefox and WebKit) does not exist here. Keep it one file: a chunk would bring that gap to the page
    that holds keys.
  - **A kept copy that is not this build's is refused, never run.** A clean vault page, which no browser keeps, names
    the module by path and checksum. Whatever a browser holds under that path with other bytes (kept from a deploy
    that should not have gone out, or left by someone else who served the origin with a year-long header) fails the
    check and does not execute. The failure is closed and visible: that browser has no vault (no sign-in, no wallet)
    until the copy expires or the name changes; it never signs or derives with the wrong code under a clean page.
  - **What our own hour now costs the vault.** Before, `/vault.js` was asked for again on every load, so a clean
    redeploy reached every browser at once. Now, after a wrong module went out through our own deploy (a `dist` edited
    by hand, pointer and all): a clean redeploy of **the same commit at the same epoch** builds the same name, and a
    browser that loaded the wrong bytes in the last hour refuses them against the clean page's value, so its vault
    does not start for up to that hour. A clean redeploy from any other commit, or with the epoch raised, has a new
    name and reaches every browser at its next vault load (the build id and the epoch are in the module's bytes).
    That, with the next item, is the whole residual this change adds for the vault: up to an hour without a vault
    in such a browser, in that one case, and never wrong code under a clean page.
  - **While a vault deploy spreads (new with this change; found by PR 283's review).** The page and the module are
    two requests. For the seconds a deploy of the vault Worker takes to reach all of Cloudflare, a browser can get
    the page from one version and ask the other for `/assets/vault-<hash>.js`, which has no file of that name: a
    `404` (`no-store`, so it is not kept). The vault does not start for that one load, the SDK reports
    `vault_unavailable`, and a reload fixes it. Before the change `/vault.js` existed in every version, so this
    could not happen (a browser got one version's whole script or the other's). It fails closed: no script runs,
    nothing is signed or derived. It lasts as long as the deploy spreads, seconds, and happens only when the
    module's name changed between the two versions.
  - **What an attacker-chosen lifetime means here (the two compromise playbooks).** Whoever else serves the vault
    origin chooses every header and can serve their own script under the name our source builds to with
    `max-age=31536000, immutable`; `KEPT_SECONDS` never applies to it. Before this change their copy of `/vault.js`
    ran silently under our clean page, in every browser, for as long as their header said, and nothing we could
    deploy ended it. Now a clean page refuses their copy (all browsers, the whole script), and raising `ASSET_EPOCH`
    renames the module so the clean page asks for a file nobody holds; both playbooks already raise it after the
    clean redeploy. A copy they left at `/vault.js` itself is never loaded by a clean page (the Worker reads the
    pointer from its own assets, not through any cache). **Still not bounded:** a vault *page* of theirs that a
    browser kept (it is shown again without asking us, with whatever script tag they wrote), and a service worker
    they left. Those stay in the open issue.
  - **What can now break the vault that could not before.** Anything between the build and the browser that rewrites
    script bodies (Rocket Loader, a minify setting, a Worker or Snippet in front) makes every browser refuse the
    vault. `deploy-check`'s `vault integrity` row catches it after a deploy (it fetches the module and compares it
    with the pointer's value; with a public test app key in the manifest it also reads a real vault page's tag);
    operations.md names the settings that stay off, now for the vault origin too.
  - **The pointer at `/vault.js`** is comments only and runs nothing if a page did load it (the vault would simply
    not start). It is public and says only the build id, the module's path and its checksum.
  - Tests: `packages/env/src/build-id.test.ts`, `apps/api/scripts/test/build-id.test.ts` (the Worker's reader equals
    the build's writer), `packages/web/test/vault/build.test.ts` (one module, the rule, the epoch and the build id
    rename it), `apps/api/test/pages-host.test.ts` and `vault-page.test.ts`, `scripts/test/deploy-check-integrity.test.ts`,
    e2e `static-cache.spec.ts` (three browsers) and `apps/e2e/test/assets-headers.test.ts`.
- **Preconnect hints.** Only `/login/callback`, only origins of that page's own `connect-src`, `crossorigin` (no
  credentials); a hint opens a connection and sends nothing. No CSP directive changed. Test: e2e
  `static-cache.spec.ts` (no violation in the three browsers), `auth/pages.test.ts`.
- **Storage.** One value changes: in a pk_test_ app, the window's own login entry (`hana.login.<state>`, the auth
  origin's sessionStorage, numbers under fixed names in `t`) also holds `firstLoad` and `firstPrep` from the first
  callback run until the second; an entry parked for the chooser after Cancel at Google drops them. No other storage
  key's content changes.
- **Unchanged:** what a partner's page can read, every screen's words, every policy, address derivation (address
  impact: none).

### Sign-in step 4: the email match is not waited for (D995; live on sandbox-dev since 2026-12-10)

A returning Google user's sign-in, on an app with email login, no longer waits for the email issuer's `google-match`
when both NEAR providers confirm that the Google identity already has its own opened wallet. The match still runs, in
the background, with `link: false` (`architecture.md` "Sign-in step 4"; `packages/web/src/vault/standing.ts`,
`login.ts` `startAhead` / `standingInTime` / `matchLater`; `apps/email-issuer/src/handlers.ts`). What the match
protects is the linking decision: a Google identity with **no** wallet whose verified address has an email wallet
must be joined to it (or offered the choice), never given a second wallet (D122). So the only question that matters
here is who may skip the wait.

**What is unchanged.** Every token, signature and nonce check (the vault still checks the Google token itself before
anything, the issuer still checks both tokens, the contract still checks everything on chain); the two-provider rule
for any path that is not the identity's own (D263) and the pin check; the linking rules (an identity with a wallet
never becomes a joiner; `both_wallets` never links); every limit. No contract change, no SDK change, no new words on
screen. Address impact: none.

**Who goes ahead, and on what evidence** (`judgeStanding`, `isPlainGoogleAnswer`). All of:

1. A plain Google sign-in: a Google ID token the vault checked, no `caseB` proof, no `as`, not an email token. A
   link task or a proof never reaches this code.
2. Both NEAR providers, each asked alone, answered `get_identity`; each answer has the documented shape, is this
   identity's (the key recomputed in the vault), agrees with the other in every field, and says `status: "own"` and
   `opened: true`.
3. The device's pin was read and names no other root. A pin that cannot be read does not qualify.
4. In time: before slot 1's read plus 300 ms.
5. The staff switch is on at the token's arrival and at the decision.

**What is never evidence:** one provider; the vault's own RPC read (it may be either provider); anything saved in the
browser; the wallet lookup's answer from the API's database; the issuer's word. The reads are shared with instant
sign-in's early check when it is on (settled answers, each judged by its own rule), and they are never the path's
evidence: `ownPath`, `confirmed` and `checkPin` run afterwards exactly as before, with their own reads.

**Why two providers.** The harm of a wrong "goes ahead" is specific: a person whose Google identity has no wallet
and whose email wallet exists would be signed in to a new, empty second wallet, and the automatic join would then be
impossible for good (D122). It is not a takeover (nobody else's wallet opens), but it is a broken promise to that
person. One lying or stale provider cannot cause it; both would have to say "own, opened" falsely together, which is
the trust D263 already places in the pair. A lie the other way only makes the sign-in wait as before.

**Threats.**

| # | Case | Before | With step 4 |
|---|---|---|---|
| T1 | An attacker's Google account G has the victim's address; G has no wallet | The match decides: a Google-hosted address joins silently (D119), a non-hosted one needs the code sent to the mailbox | G is not `opened`: it does not go ahead. Exactly the flow before |
| T2 | The attacker first opens G's own wallet in an app of the scope without email login, then signs in here | `both_wallets`: never joined (D122; the contract refuses). G opens G's own wallet | G goes ahead and opens G's own wallet. Same outcome, sooner |
| T3 | The victim has a Google wallet; the attacker controls the same address as an email identity | Case B joins only from the window's own email step, with a ticket and the Google sign-in in the same window (the `caseB` proof, D139) | A `caseB` answer never goes ahead; the background match is `link: false` and sends no ticket |
| T4 | An email identity joined the user's own account since the last sign-in (waiting or active) | The path is the user's own; the banners, read from the chain, tell the user | The same banners read, begun sooner; a banner worth showing still keeps the window (`showLeave`) |
| T5 | A waiting link in which G is the joiner | `get_identity` says `pending`: the waiting-link screens | `pending` is not `own`: it waits |
| T6 | G goes ahead and a link lands before its transaction | Cannot happen: an identity with a wallet never joins an account (the contract, and the vault's own check) | The same |
| T7 | One provider lies "own, opened" | D255's path would believe the vault's one read when the issuer is down | The other provider disagrees: it waits. Stricter than before |
| T8 | Both providers lie "own, opened" for a first-time user who should be joined | (Needed the issuer down as well) | That user gets a new, empty wallet and can no longer be joined automatically. Not a takeover; inside D263's trust in the pair; the issuer's `late_match_disagrees` line is how staff hear of it |
| T9 | The issuer is wrong or hostile | Its `case_a` for a wallet holder failed the sign-in (`token_invalid`) or showed a dead-end code screen | Its answer is ignored for those who go ahead: a token or challenge in it is never read, and with `link: false` it mints and prepares nothing. Its reach over returning users shrinks to the sealed address |
| T10 | `opened` was set seconds ago and the block is later dropped | n/a | Both providers would have to show it, and the sign-in that set it went through the match itself |
| T11 | A hostile partner page or another caller sends google-match `link: false` | n/a (nothing sent it) | It needs a valid Google ID token and access token for the caller's own account, the vault's origin and the app's gate, as before. It gets the decision and the caller's own sealed address: less than `link: true` gives. It can make the issuer write `late_match_disagrees` (below) |

**What the late answer can do: one thing.** Attach the sealed address to the session it was made for
(`attachSealedEmail` checks the session; a later session never gets it). It has no access to the follow-up channel's
writer, so it writes no notice, opens no window and shows no screen; it changes no path; it cannot fail a sign-in
that has its key. The one failure it can cause is the one the awaited match caused: `storage_unavailable` in slot 1
(the window could not keep its next step) ends a sign-in that has no key yet.

**The readers of the sealed address** wait for a match still in flight (`Session.emailArriving`, set only for this
late match, bounded by the match's 30 s, never rejects): the identity token's mint and the on-request sharing sheet;
the `at_login` sheet already waited (`loginEmailShare`). So **in the tab that signed in**, an app never gets an
identity token minted without the session's address merely because it asked early; while its address is on its way that tab
also does not cache a token another tab minted (`adoptBroadcastIdentity`), so its own first token waits and carries
the address. If the match fails, the token is minted without the address, as it was when an awaited match answered
without one. A session that ended before the address came drops it, and so does one that replaced it: the address
goes only to the session it was sealed for, and only into that session's saved record (a sign-out, a sign-in by
another identity, or a saved record that is another session's by then: nothing is attached and nothing written).

**When the session has no sealed address** (PR 279's review and re-check; where the sentence above stops being
true, how often, and what is lost).

*How often.* The background match starts when the token arrives (once the two providers have answered and slot 1's
access token is there) and takes about 2 s; `login()` resolves when the key arrives, about 7 s after the token. So the
match has normally answered several seconds **before** `login()` resolves: its address rides in the sign-in's
result and the saved record is written with it. The address is missing when the sign-in is reported only if the
match outlasts the whole chain step: a 429 or 503 being retried, a slow answer from Google's userinfo, or slot 1
arriving late in the fallback flow (`second_request`).

*The bounded hold* (built at the re-check's recommendation, to close that tail). In an app that asks for the address
on request (`identityEmail: 'on_request'`), a sign-in whose match has still not answered when the wallet is ready
holds its result for it, **2.5 s at most** (`ADDRESS_HOLD_MS`: one more match round trip, enough for the first retry
after a busy answer or a match that started late), then resolves either way. Nothing is held in the usual sign-in;
the tail is still shorter than before step 4, when the whole match came before the chain step. The hold is after the
window's last word and after `leave`, so the window is never kept by it. It ends at once with a cancel, a sign-out, a
newer sign-in or the sign-in's own deadline, exactly as any wait after the key does, and it never stops the match: a
match still running at the bound goes on and its address is attached when it comes (above). Not held: an app whose
setting is off (no reader needs the address; if the setting is turned on later, a session from the tail has none
until its next sign-in) and an `at_login` app (the vault already waits for the address before its sheet, up to the
match's 30 s, before `login()` resolves).

*What is left* is a match that outlasts the chain step and the hold. Then, until the address is attached:

- **In the tab that signed in** the readers wait (above), so nothing is lost if the page stays.
- **A page that reloads or leaves** ends the match with the page. That session has no sealed address until the
  user's next sign-in.
- **Another tab** that takes the session up from the saved record in that time has none either, and nothing tells
  it one is coming; once the record has it, that tab takes it from there before a mint and before the sharing sheet
  (`takeRecordedEmail`: only the record of this very session, only when the session has none; a failed read changes
  nothing), without a reload.

*What a session without a sealed address loses* (`apps/api/src/identity/email.ts` `mintEmail`, D441):

- **Not the email of a user who already shares it.** With no sealed address the API falls back to the account's
  latest shared address for the app (`latestShared`), so the token still carries `email`.
- **`requestEmailSharing()` answers `no_address`** until the next sign-in: a user who was never asked cannot be asked
  from that session, and the sheet's "Stop sharing" cannot be shown (stopping from the approval window's account
  line needs no address and still works).
- **`emailStatus` reads `missing`** where it would have read `not_asked` or `declined`.

Why not a broadcast of the late address to the other tabs (the first review's suggestion): it would add a message to
the vault's cross-tab protocol in `@hana-id/core`, which tabs on an older vault build would have to ignore safely,
and it could not help the reload, whose match is gone with the page. Reading the session's own record does the same
for a second tab without a new message.

**The races** (PR 271's findings R1 to R10 and step 4's own N1 to N6; `match-not-awaited.test.ts`, each with
`{ retry: 0 }`):

- R2: `leave` is written only with an answered banners read. The read now begins when the token arrives; it is used
  only for the very path the sign-in resolved and under 5 s old; a failed early read is read once more at the chain
  step; both failing gives `early_discard` and the window stays. A path that turns out different (the vault's own
  read says member after both providers said own) drops the early banners and asks the member's question as before.
- R4: the background match takes no slot in any outcome (the notices of every test above are exactly the ones a
  sign-in without it writes).
- R5: the background match is not a wait on the window: a window closing while it runs is never a cancel. Under the
  fallback flow (`second_request`), `leave` is written while the window is still at Google; the match starts when
  slot 1 arrives.
- R1, R3, R6, R8, R9, R10: the same code as D990's; step 4 only moves the chain step about 2 s sooner.
- N1: the task reads slot 1 with its own copies of the relay keys, zeroed in its own `finally`, so the channel
  closing (its keys zeroed) does not break it.
- N2: a cancel, a newer sign-in or a failure aborts the task; its answer is dropped and never reaches another
  session.
- N3: a provider answering after the awaited match began changes nothing: a sign-in never switches mid-flight.
- N4: the early check and the standing share settled answers only; an early check that stops takes nothing from the
  sign-in, and with instant sign-in on step 4 sends not one `get_identity` more (nor, since 2026-12-09, a
  `get_account` more for a sign-in that then waits: "Residual risks" below).
- N5: an answer after the sign-in was reported attaches to the session and its saved record. An answer after a
  sign-out, after another identity signed in, or when the saved record is another session's attaches nothing outside
  its own session (three tests, each failing if `attachSealedEmail`'s session check or its record check is removed).
- N6: the task has its own 30 s bound, ends with the sign-in's own deadline and never extends it.
- N7 (the bounded hold): held only when the match is unanswered at the key in an `on_request` app, never otherwise
  (the usual sign-in, the setting off or absent, `at_login`, the staff switch off: each tested); it ends at the
  match's answer, at the bound to the millisecond, or when the match ends on its own; a cancel, a sign-out, a newer
  sign-in and the sign-in's deadline during it end the sign-in as before (`login_cancelled`, `login_timeout`), with
  no session, no record and the match's answer dropped; `leave` and the window's last word are written before it
  begins (the same notices as without a hold).

**A linked member goes ahead too (D1043, decided by the Tech Lead on 2026-12-11; not deployed; a security review
of the built rule and a second person's confirmation are required before merge).** `judgeMember` (`standing.ts`) is
a second way to qualify, for a Google identity that is an active member of another identity's wallet (root `R`).

*What the awaited match did for a member, and what replaces it.* It could attach no link (the issuer gives a member
only `linked`, `pending`, `both_wallets`, `unlinked`, `none` or `case_b`, and `case_b` needs the `caseB` proof that
rule 1 excludes). It was not a gate (D255: a member signs in when the issuer is down). It did not choose the path
(the contract does; the vault confirms the root's path on both providers and the pairing check refuses any other
key). It worded the member's notice, and only for an automatic link: that is the one thing the rule must know
without it.

*The evidence, all required* (the details are in `architecture.md` "A linked member"): a plain Google answer; both
providers, each alone, the same `get_identity` (`member`, root `R`, a known link time not in the future, no
removal); both providers, each alone, `get_account` saying the same (root `R`, the identity once, active, the same
time and epoch, not unlinked, no removal, the same `auto`); the device's pin naming exactly `R`; and a word this
browser remembers for this very link that is the word its notice needs. In time, the staff switch on.

*What is never evidence here either:* one provider; the pin or the remembered word alone (they only decide whether
to ask and whether to wait; nothing is derived from them); the issuer; the API. After going ahead, `ownPath`,
`confirmed` (both providers), `checkPin`, `memberNotice`, the contract and the pairing check run exactly as for a
member that waited.

| # | Case | What happens |
|---|---|---|
| M1 | Unlinked since the pin was written; both providers say `own` | Not a member: it waits (`why-pin-other-root`), and D263 confirms the changed path as before. The pin is rewritten and the word forgotten |
| M2 | Unlinked; one provider still says member | The two differ: it waits |
| M3 | Unlinked; both providers are behind the chain | It goes ahead toward `R`'s path; the contract opens the session on the identity's own path and the pairing check refuses the key for `R`'s. As before D1043: the awaited match never stopped this. No wrong wallet |
| M4 | A link still waiting (`pending`) | Not a member: it waits; the waiting-link screens as before |
| M5 | The member moved to another root | The pin names the old root: it waits; D263 confirms |
| M6 | A new browser, or another browser of the same user | No pin, or no word: it waits and shows the notice. A stale pin or word can only make a browser wait |
| M7 | One provider lies about the member or its account (`auto`, active, the time, `unlinked`, a removal) | The two differ, or one fails the rule: it waits |
| M8 | Both providers say "by choice" for an automatic link | The word must be `chosen` for that very link, and it is written `chosen` only when the vault's own read said `auto: false`. If all agree wrongly, the notice shown is the "by choice" one: a notice is shown. No wallet or address consequence |
| M9 | The root is being removed, or was (contract layout v7 `retirement`) | Any removal shown by either provider, on the identity or the account: it waits. A shape the vault does not know is malformed: it waits |
| M10 | **The Google account's address changed, so the match would no longer say `linked` and hosted** | With `silent` remembered, **one** sign-in shows no member's notice where it would have shown the `automatic` one. The word was forgotten when that sign-in went ahead and its background match does not confirm it (it sets `hana-match:disagreed`); the next sign-in waits and shows the notice. The wallet opened is the same. **Accepted by the Tech Lead (D1043).** If the late answer arrives before the notice is worded, the notice is shown already in that sign-in |
| M11 | The stored word is altered by something running in the vault's origin | It can make a sign-in ask and, for an automatic link whose id it knows, skip the notice once more (M10's outcome). It cannot change the wallet: whoever can write the vault's store can do far worse. For a link made by choice the notice is always shown |
| M12 | The background match never confirms: the issuer down or slow past the bound, the access token another account's, no access token, a cancel, a newer sign-in, the page closed | Nothing changes for that sign-in (as D995). **Confirm or forget:** a remembered `silent` is replaced at the go-ahead, in the page and in the store, by that sign-in's marker, and written back only when that sign-in's own background match answers `linked` and Google-hosted with nothing contradicting. So the notice is skipped for one sign-in at most; the next waits and shows what the match words. (A sign-out does not stop the match, as before D1043: the word stays forgotten until the match answers, and only a confirming answer remembers it.) Found by the security review of PR 364: the first build kept the word when the match never answered |
| M13 | The background match contradicts both providers (`case_a`, or a link token or a code challenge in its answer, even beside `linked` and hosted) | As D995: the token or challenge is never read, `hana-match:disagreed`. And the remembered word, `silent` or `chosen`, is forgotten and not written again by that sign-in's own end: the next sign-in waits (found by the automated check and the security review of PR 364: the first build skipped the forgetting in this case) |
| M14 | Two tabs: one forgot the word, the other still holds a copy in memory | A page trusts its own copy only when it says "forgotten"; a word is always read from the store. Another tab's forgetting counts at once |
| M15 | A confirmation that comes late: since the sign-in went ahead, another sign-in or tab forgot the word, went ahead itself, or remembered a word for a new link | At the go-ahead the word is replaced by that sign-in's own marker (a random value). The confirming answer writes the word back only if that very marker is still there, read and written in one transaction: anything newer stays (re-review of PR 364) |
| M16 | The store can't record that the word was used (blocked or stuck storage), or no longer holds the word the sign-in was judged on (another tab forgot or used it between this tab's read and its write) | The marker replaces the word only if the store still holds that very word, compared and written in one transaction, and the write is waited for (1 s at most) before going ahead; if it fails, or the word is no longer there, the sign-in waits for the match (`why-word-unwritten`). An answer after the 1 s changes nothing for that sign-in. The notice is never skipped on a word that could not be marked used (re-review of PR 364) |

*Stricter than the design on file:* only a browser that remembers a word for the pinned root asks the providers
anything more. Every other sign-in with a pin for another root waits at once, as before, with not one read more
(the design would have made all of them wait for the providers, delaying the email check by up to 300 ms).

*The switch:* staff's `late-match:off` turns this off with the rest of step 4.

**Residual risks, accepted.**

- **What the partner's page can newly infer** (accepted by the Tech Lead with question 1, D995). On an app with
  email login, how soon Journear's card appears (the vault frame's first `ui` show after the `chain` stage) now tells
  the page, a few seconds before `login()` resolves, that this Google account already had its own opened wallet. The
  page learns the same from the address once signed in, and D990 already gave it one bit at that moment (the window
  was let go or stayed). One more bit, about the user's own account, to the page the user is signing in to. **The
  same bit reaches the page more directly, and without the card:** the vault reports `loginProgress` stages to the
  page (`token` when Google's answer arrived, `chain` when the wallet step begins), and the gap between the two is
  now about 0.3 s for a sign-in that went ahead and about 2 s or more for one that waited. That holds with the early
  close off (no card is shown then) and for every released SDK, since the stages are an existing event.
- **Both providers wrong together** (T8): a second, empty wallet for a first-time user who should have been joined.
  The existing trust in the pair; the alert below; the staff switch.
- **`late_match_disagrees` can be made to appear.** Anyone who can call google-match for their own Google account in
  case A (no Google wallet, an email wallet for the same address) can send `link: false` and get the warn line. It
  carries no personal data and each request counts against the per-IP limit, but the line alone proves nothing:
  `operations.md` says how to read it. It gives the caller nothing (no token, no challenge, no mail).
- **A hostile issuer's token is now dropped, not refused.** Before, an issuer answer carrying a link token for a
  wallet holder ended the sign-in with `token_invalid`; a sign-in that went ahead never reads it and finishes on the
  user's own wallet. The outcome is safer for the user; the signal moved to the issuer's own log line, which a
  hostile issuer would not write. An issuer that hostile can do worse elsewhere (it is trusted for first-time users'
  joins, D119).
- **A sign-in that went ahead no longer fails when slot 1 cannot be read** (the relay down for the second slot).
  Before, that was `token_invalid`; now the sign-in finishes and only the directory row, the hint refresh and the
  sealed address wait for the next sign-in.
- **One sign-in without the member's notice after the Google account's address changed** (M10 above; D1043,
  accepted by the Tech Lead on 2026-12-11). Bounded to one sign-in per browser and link, whatever the background
  match then does (it answers otherwise, fails, is refused or never answers: M12, M13); the same wallet opens.
- **A rule with more parts** (D1043). The member rule is pure, judged for each provider alone and then together,
  and tested field by field (`standing.test.ts`, `member-ahead.test.ts`); the path's own checks are untouched.
- **The directory row and the hint can miss a sign-in** when the background match fails, as for a record-only app's
  `google-record`: they are written at the next sign-in. A hint is refreshed by any later match.
- **More view calls per Google sign-in** of an app with email login, to public RPC providers, carrying what the
  vault's own reads already send them (the scope id, the provider, the `sub`; for `get_account`, the wallet's root).
  Counted by test (`match-not-awaited.test.ts` "every read counted"):

  | Per Google sign-in | Instant sign-in off | Instant sign-in on |
  |---|---|---|
  | Went ahead (a returning wallet holder) | 2 `get_identity` (one per provider) | none |
  | Asked the providers, then waited (a first-time user, a member, one provider slow) | 2 `get_identity` | none |
  | Never asked (the switch off, one provider in the env) | none | none |

  Since 2026-12-09 (D995 item 16) the middle row no longer has a `get_account`: the banners read begun when the
  token arrives is kept across an awaited match and used under the same rule as for a sign-in that went ahead (the
  very path and identity, at most 5 s old from its start), so the banners are read once. It is read a second time,
  as before, only when the kept answer is over 5 s old, is for another path, or was not made (the pin named another
  root). It is begun only where the window can be let go early (the early close on, the window's follow-up channel,
  no `at_login` sheet) and never when the device's pin names another root (tested: that sign-in makes the two
  `get_identity` only).
- **A banners read that is sometimes not used (2026-12-09, D995 item 16).** Every sign-in whose window can be let go
  early now begins its banners read (`get_account` on the identity's own root) beside its path read instead of after
  it, under the same conditions as the read begun at the token (the pin names no other root; unreadable is not
  "none"). It carries what the read after the path carried (the scope and the wallet's root), to the same provider,
  a fraction of a second sooner. It is one view call more than before in two cases: the path turns out to be another
  root's (a member on a device with no pin: the answer is for the wrong wallet and is dropped, never shown, and the
  banners are read for the real path), or the sign-in fails at its path read. The answer decides nothing: the path,
  the identity and the pin check are settled by the same reads as before, and the answer is used for `leave` only
  when it is for that very path and identity and at most 5 s old. A banner can therefore be at most as old as D995
  already accepted. The identity is compared as well as the path because the two can differ: a read kept for the
  Google identity, then a sign-in with an email that is an active member of that wallet, is the same path seen by
  another identity, and the root's view of the members (with Remove) is not the member's (tested: that sign-in's
  `leave` carries the member's view).
- **One retry of a failed banners read, for every sign-in (2026-12-09, D995 item 17).** Before, only a sign-in that
  went ahead read once more. One read-only `get_account` more after a failure, for the same path and identity,
  inside the existing 1.5 s wait for `leave`; no third read, and no second one once the sign-in has ended, the
  wallet is ready or that wait is over (a first read that fails late sends nothing more). The rule that matters is unchanged: `leave` is written
  only with an answered read, and two failures (or a slow second read) keep the window, whose banners then come with
  the last word. Tested at each edge in `vault/signin-cuts.test.ts` (5,000 ms used, 5,001 ms read again; another
  root's pin, an unreadable pin, a link, another identity, no follow-up channel, `at_login`, the early close off).
- **A match that outlasts the chain step and the 2.5 s hold, on a page that then reloads or leaves** ("When the
  session has no sealed address" above): that session has no sealed address until the next sign-in, so
  `requestEmailSharing()` answers `no_address` and `emailStatus` reads `missing`; a user who already shares still
  gets `email` in tokens. Rare by construction (the match would have to take longer than the chain step plus 2.5 s).
  **Hard condition:** before any change that resolves `login()` before the key, or cuts the chain step to under
  about 3 s, the hold (or the issuer keeping its answer for the session) is what protects the address, and it must
  be re-examined first: today the chain step's length is what makes the gap rare.
- **An existing open point, wider than step 4 and not changed by it: apps without email login.** There the address
  comes from `google-record` (D269, D438), which starts only after `/v1/login` succeeded and the key passed its
  check, and nothing but the `at_login` sheet waits for it: an identity token or `requestEmailSharing()` asked in
  the roughly 2 s after `login()` resolves finds no sealed address (the token falls back to the latest shared
  address; the sheet answers `no_address`), and a page that reloads or leaves in that time ends the record, leaving
  that session without one until the next sign-in (and without that sign-in's directory row, which the next one
  writes). It has been so since the sealed address was added to google-record (D438, on top of D269's record); not
  recorded as accepted before this note (2026-12-09). Not
  fixed here: the same hold, or the readers' wait step 4 added (`Session.emailArriving`), would close most of it;
  for the Tech Lead to decide.

**The staff switch** is D990's pattern: `late_match`, on by default, staff only, a required reason and an audit
line; the vault reads GET /v1/app's `lateMatch` and takes only an exact `false` as off, so a missing field (an older
API, never set) keeps the default and nothing the partner's page sends can turn it on or off (the field is sent only
on the vault's own read). It is read at the token's arrival and again at the decision, from the newest answer
(`reReadForSignin`: never awaited, never joined), so a change reaches a page already open. Off is exactly the flow
before D995, tested as such (no provider asked, `link: true`, no mark).

**Tests.** `packages/web/test/vault/standing.test.ts` (the rule: every way to wait, one provider never enough, never
throws) and `match-not-awaited.test.ts` (who goes ahead; everyone who waits, case by case; the late answer; the task
ending with the sign-in; the banners read; the fallback flow; `at_login`; the switch; instant sign-in on);
`apps/email-issuer/test/google-match.test.ts` "link: false" (nothing minted, prepared or mailed in any case; the
hint and the directory row written; the warn line with ids only); the API's `instant-signin.test.ts` (`lateMatch`)
and `migration-0045.test.ts`; `scripts/test/admin-instant-signin.test.ts` and `instant-signin-check.test.ts`;
`apps/e2e/tests/signin-no-email-wait.spec.ts`. Mutation checks on the rule and its call sites were run by hand
(D995's record has the count).

### Instant sign-in: what the end-to-end tests prove (D982 piece 7; `apps/e2e/tests/instant-signin-*.spec.ts`)

The two test gaps before instant sign-in is switched on for partners, closed on the local stack (Chromium, never
retried). The wallet's records are always made the product's way first: a first sign-in writes them, a second,
different sign-in confirms them.

**A wrong record stops the sign-in, then a normal one follows** (`instant-signin-wrong-record.spec.ts`). The stack's
test-only control `POST /__e2e/fingerprint-forge` plants another address in the wallet's established EVM record, in
D1 and on the mocked chain alike (so both NEAR providers verify it: the worst case), and in its Stellar record in D1
only. It lifts D1's guard trigger for that one write, as a direct write to D1 isn't held by it. The control is a route
of the Node test stack (`apps/e2e/src/server/api.ts`), not of the Worker (`apps/api` has no `/__e2e` route), so no
deployed environment has it. On a profile that never held the wallet, proven:

- the opted-in page gets the planted EVM address in `unconfirmedAddresses` (since D990 the window has closed itself
  at the chain step; Journear's card shows one line of words and no address, D1009);
- the planted Stellar record is never shown, and staff get `fingerprint_record_unverified` for it;
- once the key derives the real address, the card shows "Sign-in stopped." with "Sign in again", `login()`'s error
  says "Sign-in stopped. We stopped it to keep your wallet safe. No money was moved.", and the page gets
  `unconfirmedAddressesEnd` with `discard` for the same attempt;
- `login()` fails with `wallet_check_failed`;
- no session is left: on the chain, on the page (`logged_out`, no addresses) and after a reload;
- the EVM record is `withdrawn`, and staff get `fingerprint_mismatch` (`sentToPage` and `shownInWindow` true);
- the planted addresses are on no surface but the page's two events (the recorder below);
- the next sign-in shows no line for EVM or Stellar (only NEAR's), gets only NEAR in its event, and signs in with the
  wallet's own addresses; its record write then withdraws the planted Stellar record too.

Passport Home: when a wallet's record and Home's listing both name another address, "Show my addresses" sends one
`POST /v1/home/fingerprint-withdraw` naming the wallet's own address. The record becomes `withdrawn`, and staff get
`fingerprint_mismatch` with `source: 'home'`.

**A real network's order** (`instant-signin-real-network.spec.ts`, step 0, D982 2026-12-09). The specs above held
POST /v1/login until the window had shown what the check found, which forces the one order in which the vault before
step 0 worked (since D990 `instant-signin.spec.ts`, `-timing` and `-wrong-record` delay it by a fixed time instead;
the sweep still holds it, to scan the moment before the key); that hid the defect seen on sandbox-dev (no record ever confirmed). This spec never holds it: (1) the
lookup reaches the API only after the sign-in has answered (and after 1.5 s): the records still reach `confirmed`, by
a session that is not the writer; (2) the second provider's first fingerprint read fails (503): it is made again (at
least two reads; no timing asserted), and the records reach `confirmed`; (3) the lookup answers after 3 s (past the old 2.5 s
limit) with a fixed 9 s derivation: the page's `unconfirmedAddresses` still come, then
`confirmed`. In (2) and (3) /v1/login is delayed by a fixed time, never held on the check. All three fail on the
vault before step 0.

**No ordinary surface** (`instant-signin-sweep.spec.ts`, the spec's "Tests for B"). A sign-in on a profile that never
held the wallet, held before the key, with the early check ended (D990: the window has closed itself) and the opted-in page holding
`unconfirmedAddresses`. An init script in every frame (the page, the vault's frame, the sign-in window;
`apps/e2e/tests/surfaces.ts`) records:

- every MessagePort message received (`onmessage` and `addEventListener`) and posted, every window message, every
  BroadcastChannel message;
- each frame's DOM (the whole markup), title and window name;
- every localStorage and sessionStorage write, and what they hold;
- every IndexedDB write, and every record of every database (the vault's records and its pin store among them);
- every cookie write, and the cookies now;
- every request URL, request body and request's headers (all of them, cookies included; none exempt), every frame
  URL, every history entry, each frame's URL now;
- every console call, in the frame and as Playwright sees it.

The page's reads are recorded too:

- `hana.addresses`, `status`, `supportId`, `persistence`, `lastLogin`, `profile`, `identityToken` and `error`;
- `near.accountId` and `near.publicKey`;
- `eth_accounts` through the real vault;
- wagmi's account;
- every SDK event and every `login()` result.

All of it is scanned for each address in every form:

- in full: a hex address in any letter case, EVM's with or without `0x`;
- its bytes in hex (Stellar's 32-byte key; EVM's and NEAR's bytes are their hex);
- base64 and base64url, of the address's text and of its bytes;
- the shortened form the window shows, in any letter case;
- its first 12 and last 12 characters (after EVM's `0x`), in any case for hex. Twelve is past anything the shortened
  form keeps (6 at most at the head, 4 at the tail), so the shortened form can't trip it, and is 48 bits or more of the
  address, too much to match by chance.

Allowed, and only these two:

- in an `unconfirmedAddresses` event on the opted-in page's port (received by the page, posted by the vault), the
  field `data.addresses`, when it is exactly the wallet's three addresses. That field alone is taken out; the rest of
  the event is scanned. Any other addresses in it, and any address in `unconfirmedAddressesEnd`, is a finding;
- nothing else. Until quiet sign-in piece 3 the shortened form was allowed in the card's own markup; the card shows
  no address now (D1009), so the vault frame's DOM is scanned with no allowance, the shortened form included. A run
  with `HANA_SWEEP_DEBUG=1` shows no hit once the event's field is out.

An app that did not opt in, its page asking anyway, gets no address on any surface and no unconfirmed-address event
on its port (its page is told `enabled: false`); it still gets the `wallet_found` stage (above: accepted, decision
13). The same holds for the opted-in app's page that doesn't ask. And after the user cancels a sign-in whose page had
the addresses (the page's `discard`), the sweep runs twice more (at once, and after the held request is let go):
nothing but the event it already had, no address in its End, no line left in the window. A canary written through each recorded channel, in each frame, proves the recorder
caught every one: the console, both storages, IndexedDB, a BroadcastChannel, a port read with `onmessage` and one read
with `addEventListener` and `start()`, a message the frame posts to its own window, a cookie, the URL (history and URL
now), the DOM, and a request (its URL, its body and a header). Two surfaces have no canary and are only read: the title and the
window name (the vault's frame is found by its name). In the vault's frame the cookie is written but never kept, as
the browser keeps no cookie for a third-party frame; the test checks its jar stays empty.

The wrong-record test scans the same way, with the same forms, at the stop (the card's markup included, with no
allowance) and after the next sign-in. Its allowance is `data.addresses` of the event exactly as
expected: the planted EVM address with NEAR's, then NEAR's alone.

At unit level, where a browser can't watch:

- the React hooks (`useHana`, `useWallet`), every render and the DOM (`packages/react/test/hooks.test.tsx`);
- the Stellar Wallets Kit module's `getAddress()`, the DOM with the launcher, the identity token and the profile
  (`packages/web/test/client/unconfirmed.test.ts`);
- `eth_requestAccounts` and Stellar `getAddress()` (they wait for the sign-in), as that file already proved;
- the `@hana-id/sodax` adapters (`packages/sodax/test`).

**Not covered by these runs:**

- Firefox and WebKit.
- Network response bodies. The vault receives addresses in the lookup's answer by design, and the window's notices
  reach it through the relay over HTTP. Its markup is checked instead.
- Encrypted IndexedDB values and CryptoKey objects, which can't be read.
- Memory, and a page's own copies of what its handler was given.
- Workers (dedicated, shared and service) and Cache Storage: an init script doesn't run in a worker, so nothing in
  one is recorded. The product starts none.
- `navigator.sendBeacon`, `<a ping>` and WebSocket frames: a beacon's URL and body are in the request records only as
  far as Playwright reports it; there is no canary for it. The product sends none.
- SDK version skew end to end (an SDK before 0.6.0 against this vault, a newer SDK against an older vault): unit
  level only (`early-display.test.ts`, the SDK's own tests).
- After a `discard`, in the browser: the window closed, a newer sign-in, a logout, `pagehide` and the back/forward
  cache. Unit level only (`early-display.test.ts` "exits", `early-login.test.ts`).
- The refusal with a revocation that fails or hangs: unit level only (`early-display.test.ts`, D982 piece 8).
- The window's and the card's refusal of copy, selection and drag in a real browser (the card holds only fixed words now): unit level only
  (`email-follow.test.ts`, `dom.test.ts`).
- An address split across fields or cut shorter than 12 characters, other encodings (base32, decimal, a hash of it),
  and base64 inside a larger blob at an offset that isn't a multiple of 3 bytes.
- In the browser, the other exits (a cancel, a timeout, a closed window, a launcher-started sign-in, a second
  `login()`, a page already signed in). Those are unit-level only (`unconfirmed.test.ts`, the vault's `early-*`
  tests).

### Approval popup opened by the partner page

A signing call made in a user's click opens `{authOrigin}/approve?from=partner&v=<vault frame>` from the partner page,
in that click (D99, `packages/web/src/client/approval-window.ts`), as login opens `/login`. The vault's launcher opens
it only as the fallback. So the partner page, and any script on it, holds a WindowProxy to the real approval popup.

- **What users trust is the popup's address bar.** The window is a top-level popup whose address bar shows
  `authOrigin`. That is the only thing that tells a user a window is Hana's; the window's position, size or how it
  opened never did.
- **What the handle allows.** A cross-origin WindowProxy exposes only `location` (set, to navigate), `close()`,
  `focus()`, `blur()`, `closed`, `frames`, `length`, `opener`, `parent`, `top` and `postMessage`. The page can't read
  the popup, move or resize it, or click in it. It can:
  - navigate it to a page of its own that imitates Hana: the address bar then shows the partner's origin, and the
    imitation can't post as `authOrigin`, so the vault never takes an answer from it. A malicious page could already
    open its own fake popup at any time; holding this handle adds nothing to that. The request in the vault waits
    until the window closes or 5 min pass (4001), as when a user walks away;
  - close it: the vault sees the window closed and rejects the request on show (4001), as when the user closes it;
  - focus or blur it: each focus and blur resets the Approve guard (D36), so this can only delay an approval;
  - post messages to it: the popup takes none (below).
- **The popup accepts nothing from the partner page.** It accepts requests, consent screens and `hana:approve-close`
  only from the authenticated vault: `event.origin === vaultOrigin` and `event.source === opener.frames[v]` whose
  parent is the opener, exactly the login popup's partner-mode check; it posts only to that frame, with
  `targetOrigin = vaultOrigin`, never to the partner page. A request the partner page posts is neither shown nor
  answered (`packages/web/test/auth/approve-page.test.ts`, `apps/e2e/tests/approve-in-click.spec.ts`). A page can
  only name a frame it embeds, and a vault frame answers only the origins of its own app (`frame-ancestors`, the
  parent-origin pin), so a page can't steer the popup to another app's vault.
- **The vault accepts only Hana's popup.** It adopts a popup only on a hello from `authOrigin` whose window's opener
  is the vault's parent (the partner page itself), as for a partner-mode login popup, and posts to it with
  `targetOrigin = authOrigin`, so a popup navigated elsewhere receives nothing. Once adopted, results are accepted
  only from that window, with the digest check unchanged.
- **Nothing else changes.** The digest binding, the Approve guard (1 s after render, 1 s after focus, an arming
  gesture that never approves, D36), the queue limit and the 15 s reuse are the same for both kinds of popup. The
  click that opened the popup can't approve in it: the guard needs 1 s and a new gesture inside the window.
- **Auto-approved and refused requests.** The popup opens before the vault has decided, so for a request the vault
  signs under the user's accepted policy, or refuses, it is told to close (`hana:approve-close`); it shows nothing for
  its first 0.6 s and nothing to approve at any time, since only the vault's requests render an Approve button. A
  popup no request reaches closes itself after 8 s.
- **A request that ends while its window shows it (D1053, D1054, D1055).** At 5 min the vault rejects it (4001, a consent
  `{granted: false}`) and, with nothing after it to show, tells the window to close (`hana:approve-close`). The window
  says "Approved" / "Allowed" only on the vault's `hana:approve-answered` `approved` for that id (the vault sends one
  for every result from the popup in use, and `hana:approve-confirms` once per popup so the window knows to wait for
  it); a late answer (the vault's timer late, answered `rejected`) or no vault to take the answer at the press (the
  opener closed, the vault frame gone, the post failing) says "Not approved". A confirming vault that is merely silent (a suspended
  partner tab) is never taken as a no: after 3 s the window says "Still checking. See {App}." with Close now and keeps
  waiting; a vault that goes after the answer was delivered (a once-a-second check) leaves it on "Still checking",
  never "Nothing was sent", since that vault may have signed first, and a late `approved` still counts (D1055), because that vault can still take the queued answer and sign when it wakes; a "Nothing was sent" then
  could make someone pay twice. These messages only choose the window's words: what is signed is
  still decided by the vault alone, on the digest; the partner page can't send them (the window takes them only from
  the authenticated vault, like requests), and the worst a forged or missing one could do is the wrong words, never a
  signature. A window an older vault never told says "Approved" on the press, as before. The digest binding, the
  guard and the result codes are unchanged. D1064: for the consent window the vault's word on an Allow waits until
  the consent is recorded with the API and stored, so "Allowed" means automatic approvals are on; a save that fails
  or times out is answered `not_recorded` ("Not allowed. Automatic approvals weren't turned on."), while the app gets
  `api_unavailable` (`granted: false`) as before. A page that predates it drops `not_recorded` and stays on "Still
  checking", never "Allowed".
- **A window opened while the wallet loads (quiet sign-in piece 2, D1009; live on sandbox-dev since 2026-12-10).** A signing call made
  while a sign-in is loading the wallet opens the same popup in the click. The SDK holds the call: nothing is sent
  to the vault before the sign-in has finished, and a vault without a session still refuses every signing request
  (4100), so nothing can be signed before the key exists. The vault adopts the popup by the same checks and, with
  nothing to show it and its pending sign-in loading, sends `hana:approve-wait` (`loading`, `slow`, `done`): a
  message with a state word and nothing else, no request data. The popup takes it only from the authenticated vault
  (the same check as for a request), only in a partner-opened window, and only before it has drawn any request,
  never over one and never after one. It then shows fixed words ("Almost ready…", "Taking a bit longer…"), no button,
  and holds its 8 s self-close (for 5 min 30 s at most, so a vault that went away leaves no window behind); `done`
  starts the 8 s again. The Approve guard is untouched by the wait: its 1 s counts from the request being drawn, so
  time spent and gestures made on the wait screen never arm it (`approve-page.test.ts`, "the guard's delay starts
  when the request is drawn"). The request, when it comes, is the ordinary one: same message, same digest check,
  same guarded Approve. The popup answers `hana:approve-waiting`; the vault relays it to the SDK
  (`approvalWaiting`) only from the window it told to wait, and the SDK reads that window's closing as the user's
  "no" (4001) only after it. A partner page that forges nothing can at most open a window that says "Almost
  ready…" and close it. A waiting call is bound to the sign-in it began under: a failed, cancelled or replaced
  sign-in rejects it (4100) and closes the window (the vault at the abort itself, the SDK on its side too), and an
  address that is not the finished wallet's is refused as for a signed-in page. What is sent after the wait is
  exactly the request a signed-in call sends (`packages/web/test/client/wallet-wait.test.ts` compares them).
  A window never waits while a session is live: a page that speaks the port itself can start a sign-in over a live
  session, and a window opened then is adopted exactly as before piece 2, so the live session's request is drawn
  with that session's own account and signed only by it (`approval-wait.test.ts`). No request is ever drawn for a
  wallet other than the one that will sign it: the vault builds each request from the session that signs, and a
  session that a newer sign-in replaces ends with every request of its own cancelled (`endSession`).
- **What the SDK tells the page while the wallet loads (quiet sign-in piece 4, D1009; live on sandbox-dev since 2026-12-10).**
  `walletLoading`, `walletReady()` and the screen-reader status are worked out inside the SDK from what the page
  already gets (its own `login()` and the `chain` step): the vault sends nothing new, and no address or account
  detail before the sign-in's own result. The status element in the partner's page holds only three fixed strings,
  set with `textContent` and hidden through the CSSOM (no inline style or markup for a strict CSP to refuse). It is
  in the partner's page, so that page can read or change it, as it can anything it shows itself: nothing is
  trusted from it. `walletReady()` opens no window and starts no sign-in.
- **After an answer.** The screen offers only Close now: it says `hana:approve-bye` and closes, as the 15 s timeout
  does, and can sign nothing. It ignores clicks in its first 1 s, so the rest of a double-click on Approve or Reject
  can't close the window. A follow-up still needs its own guarded Approve (D471).
- **COOP.** Unchanged and the same as for `/login`: the auth pages send no `Cross-Origin-Opener-Policy` header, so
  the popup keeps its opener; the partner page must not use COOP `same-origin` (`same-origin-allow-popups` is fine).
  A severed popup reaches no vault and shows an error; the SDK sees its handle closed and leaves the request to the
  launcher.

## The NEAR meta-transaction relay (D730–D739)

**Billing records** (D863, live on sandbox-dev since 2026-12-01): each NEAR transaction the relay sends for a user leaves a permanent record
(`near_relay_billing`, copied to `usage.near_relayed_txs`) that is never pruned and is kept through a user's erasure. It
is pseudonymous, not anonymous: it holds no name, email, account id or user id (an activation's receiver, the user's
account, is not stored) and no IP; the transaction hash (and the relay key's nonce) is public chain data that can be
traced to an account: on NEAR it names a transaction signed by the relay
account whose receiver (for a delegate) is the user's implicit account, so the hash leads anyone to that public
account on the chain, as an EVM hash does. Journear's own link from the account to a person (the wallet directory) goes
with the user's erasure. The record is written after the relay's answer and its failure never fails a relay (a failed
write is parked in a bounded queue and written by the cron). The cron reads the chain for it through a client of its
own (at most 10 fetches a run, `wait_until: 'NONE'`, its own endpoint health), so it can never slow the live relay or
mark an endpoint down for it; a daily check per relay key that its last transaction on chain has a record makes a
missing record for that one visible (`near_billing_late {unrecordedLast}`); it can't see an unrecorded transaction
followed by a recorded one the same day (an exact count would need a counter in the relay key object, not built so the
live relay is untouched).

`POST /v1/near/activate` and `POST /v1/near/relay` (`apps/api/src/near/`; `docs/api.md` "NEAR relay") let a Hana user's
NEAR implicit account, which holds no NEAR, act through NEP-366 meta transactions paid by Hana's relay account. Testnet
only: the env's `NETWORK`, the request's `network` and the key object each refuse anything else (D733).

**What NEAR makes the relayer pay** (measured on near-sandbox 2.13.4, protocol 86; testnet runs 88, not measured;
`apps/api/test-sandbox/meta-tx.test.ts` pins each one). The relayer pays all the gas, including what the inner calls
attach, and **every deposit the inner actions carry**: a delegated `Transfer` of 1 NEAR from a zero-balance account moved
1 NEAR from the relayer to the receiver, and a FunctionCall's deposit reached the contract from the relayer too
(nearcore's `apply_delegate_action`). So a delegate action can make the relayer transfer its own funds unless the relay
refuses it. A failed delegate still costs the relayer its receipt (≈ 0.00008 NEAR); an activation ≈ 0.0071 NEAR (the
implicit account's creation burns 70 Tgas; the account's 182 bytes are free under NEP-448's zero-balance allowance, so
nobody pays storage); a small relay ≈ 0.0002 NEAR; each relay in flight holds ≈ 10× its prepaid gas until the refund.

**What the relay refuses** (`near/delegate.ts` `policyRefusal`, before any chain read): any inner action but a
`FunctionCall` (`403 action_not_allowed`: `Transfer` even of 0, `Stake`, `AddKey`, `DeleteKey`, `DeleteAccount`,
`DeployContract`, a nested `Delegate`, the global-contract actions, `DeterministicStateInit`, any unknown tag); any
deposit (`403 deposit_not_allowed`, even 1 yocto); a receiver outside `near.relay.receivers` (the manifest forbids the
signer, the relayer and the relay account there); the inner calls' gas together above `near.relay.maxGasTgas` (10 on
sandbox-dev; at most 300); more than 4 actions or 4096 bytes; a sender that isn't the implicit account of the delegate's
own key; a bad delegate signature. The outer transaction carries exactly one action, the decoded bytes, never a
re-encoding.

**Which accounts.** With `requireKnownAccount` (the default, and sandbox-dev) both routes act only for a NEAR account the
wallet directory holds for exactly one user of the app's scope, recorded by the vault at login with a proof signed by
that NEAR key. A directory row proves "the holder of this user's session also holds this key", not "Hana derived this
key", so every spend is also bounded per directory user (2 activations and 200 relays a day). Sybil users (many Google
or email accounts, each with a session) remain possible; the per-app and env budgets bound them: one user can spend at
most 2 × 0.0071 + 200 × 0.0002 ≈ 0.054 NEAR a day, so about 18 sybil users fill an app's 1 NEAR budget and about 92 the
env's 5 NEAR; past that the relay answers `429 app_budget_exhausted` or `503 relay_budget_exhausted` until 00:00 UTC
(a denial of the relay, never of logins). With `requireKnownAccount: false` (testnet only) anyone holding a publishable
key can activate fresh accounts and relay from keys they make up, within the same limits and budgets.

**Counters: where charged, where given back, who can cause it** (the relay's order of checks is `docs/api.md` "Relay
checks, in order"; public inputs: a relayed delegate is on chain for anyone to re-post, an account id is public):

| Counter | Charged | Given back | Who can cause it, at what cost |
|---|---|---|---|
| Per IP, 30 relays / 10 activations a minute, across apps | the app gate, before the body | never | anyone, from their own IPs |
| Sender's nonce floor (not a counter: drops at or below it) | — | — | only grows: by a delegate sent (or that may have been), or a chain answer of a used nonce |
| Sender's minute (10) | after the floor and the in-flight hash check | on a chain answer of a used nonce (the floor rises, so once per stale delegate) | only the key's holder: a fresh signature above the floor; a third party's public delegates are below the floor, or stale on chain once (given back) |
| App's (120) and env's (`relaysPerMinute`) relay minutes | after the sender's minute, before the chain reads | on a chain answer of a used nonce | the holder of any listed account's key (with `requireKnownAccount`, a directory user), each request bounded by its sender's minute and its IP |
| Sender's, user's, app's and env's relay days | after every chain check, right before the budget | when the budget refuses or nothing was sent | only a delegate about to be sent, by its key's holder |
| App's and env's NEAR budgets (1 / 5 NEAR on sandbox-dev) | after the daily windows, at the worst case | the difference to what burnt; all of it when nothing was sent; a spend above the reservation is charged; all in the UTC day of the request's time (D956) | as the daily windows |
| Account's activation minute (5) | first, for every activation request | never | anyone naming the account (its id is public); its owner loses at most a minute's retries, and a request naming it either creates it or answers `created: false` |
| App's (60) and env's (300) activation minutes | after the account's minute, before the chain reads | never | anyone, bounded per account id and per IP: a shared denial for a minute, not aimed at one user |
| User's (2), app's (200) and env's (1000) activation days, and the budgets | only for an account about to be created | when nothing is created | anyone naming a missing listed account: it creates the account for its owner, using only that creation's share of the owner's day |
| In flight per key (`inFlightNear` spread over the keys: 83 per key on sandbox-dev) | in the key object, before signing | when the relay ends | anyone reaching the relay; beyond it `503 relayer_busy`, nothing sent, everything given back |

A floor that can't be written fails closed (`503 rate_limiter_unavailable`, retryable). A relay is in one of three
states: certainly not sent (the key object refused before any broadcast and says so, `notSent`): the floor stays and the
copy mark goes, so the same signed delegate can be sent again; sent, or unknown (anything once the broadcast started,
an RPC error during the send included): treated as sent, the floor rises to its nonce and the mark stays (fail closed:
a wrong guess costs a relay fee, never a second execution, which the chain's nonce prevents).

**In flight and the account's balance.** Each key object takes at most `inFlightNear ÷ (keys × (maxGas + 5 Tgas) × gas
price × 12)` relays in flight (sandbox-dev: 0.018 NEAR a relay, 83 per key, 166 in all, at most 3 NEAR held). A
transaction refused for the account's balance (`NotEnoughBalance`) answers `502 near_rejected` and keeps its reservation,
so a burst that starves the account can't repeat for free. Fund the account with at least `inFlightNear +
lowBalanceNear + dailyBudgetNear` (sandbox-dev 10 NEAR with D793's values after judging, on `next` since D924; 18 while the judging week's values are deployed); past 80% of the day's budget
`near_relay_budget_high`, below `lowBalanceNear` `near_relay_balance_low`.

**Separation.** The relay account and its keys are separate from `relayer` and its pools (whose function-call keys
can't sign a `Delegate`): a relay flood never spends a login's allowance, and a relay key opens nothing in hana-signer.
A relay key is full-access: its account's balance is what a stolen key can take. The key objects reuse the pools' nonce
machinery (`relayer-key.ts`); an object serves one role for its life.

**Logs.** No account id, key, signature or path (the log line has no field for them): the request's code and
transaction hash only.

## The passport stamps demo contract (D794–D797)

`contracts/hana-stamps` (its `README.md` has the rules, errors and numbers) is the Journear Passport hackathon demo: an
account collects six stamps, once each, `arrival` first. Testnet only; no user key, address or fund depends on it.

**What it trusts: nothing but its own checks.** Each rule is checked by the contract from what NEAR itself gives it:
the predecessor (the caller: under a meta transaction the delegate action's sender), the transaction's signer, the
block time, and a signature it verifies itself. It never calls another contract, holds no key, has no owner, admin
method, upgrade path or oracle, and `collect` is not payable (a deposit is refused); NEAR attached to a view called as a
transaction stays in the contract (near-sdk adds no deposit check to a view: it only adds to its balance). Journear's
relay, the API and the site can only decline to send a call; none of them can make a refused stamp pass. `sponsored`
means only "the signer was not the caller" (any NEP-366 relayer, or a contract calling it, qualifies: a calling
contract gets its own passport, the human who signed none, `apps/api/test-sandbox/stamps.test.ts`) and `own_fare`
"the caller signed": demo stamps, not proofs of anything else.

**The signature stamp.** `collect({stamp: "signature", proof})` verifies on chain, with `env::ed25519_verify`, a
NEP-413 signature over `sha256(u32le(2^31 + 413) ‖ borsh({message, nonce, recipient, callback_url: None}))` by the
caller's own key: the key is the caller's implicit account id (64 hex characters), so a named account is refused
(`ERR_NOT_IMPLICIT`) before any proof is read. `recipient` must be the contract's own account and `message` exactly
`"Stamp my passport: <caller>"`, so a proof is bound to one account on one contract: replayed by another account it
names the wrong account and is signed by the wrong key (`ERR_BAD_PROOF`); on another deployment it names the wrong
recipient. The nonce is not tracked (the stamp is once per account, so a replay of one's own proof only meets
`ERR_ALREADY`); the proof is not stored. The nonce and signature must be standard padded base64 of exactly 32 and 64
bytes (checked by length before decoding, so a long string costs nothing). The bytes are exactly what the vault signs
for `hana.near.signMessage` without a `callbackUrl`: `packages/core/test/near-stamps-vector.test.ts` writes and pins
`contracts/hana-stamps/tests/nep413-vector.json` from `@hana-id/core`'s own signer, and the contract's unit tests
accept it and refuse every altered field, another recipient or contract, another account's key, a callback URL, a
named account, wrong lengths and encodings and a replay by another account; `apps/api/test-sandbox/stamps.test.ts`
repeats it on a real node through the relay's own code. A user approving the message in the Journear window signs only
a NEP-413 message (never a transaction), whose recipient is the stamps account.

**Untrusted notes.** A `postcard` note is any UTF-8 of 1 to 140 characters after trimming, stored and shown publicly:
markup, control, invisible and bidirectional characters, look-alike letters. The contract stores it as given; a page
renders it and every account id as text (`textContent`), never as HTML or a link, and neutralises invisible and bidi
characters (D753). A note or proof sent with another stamp is refused, so nothing unchecked is stored.

**Storage.** The contract account pays for the state (the caller is a zero-balance account). Each account can cost it
at most about 740 bytes (six stamps and one note; ≈ 0.0074 NEAR), the recent list is a ring of 100 (≈ 12 KB), but the
number of passports isn't bounded: anyone can create accounts. Through Journear's relay new passports need new
Journear users (`requireKnownAccount`), and sandbox-dev's daily limits cap the growth at about 15 NEAR a day through one
app (`perAppPerDay`) and 74 NEAR across the environment (`relaysPerDay`) in the worst case; directly, an attacker pays
about as much in gas and account creation as the contract stakes. When the balance runs out new stamps fail, nothing
else breaks (the site says the contract is out of storage balance), and a plain transfer tops it up (also after the
lock). Hold about 20 NEAR and watch it during the judging.

**The relay's second receiver.** The stamps account is in `near.relay.receivers` beside the guestbook; the relay's
policy is unchanged (zero-deposit FunctionCalls only, at most 10 Tgas in all on sandbox-dev, the sender's own implicit
account), and a delegate to any other account is still `receiver_not_allowed` (`apps/api/test/near-relay.test.ts`).
The schema keeps the stamps account its own: never the signer, relayer, owner, MPC, a governance account, the guestbook
or the relay account.

**The account's key** (the keys table above): until `deploy-stamps <env> --lock`, whoever holds it can deploy other
code and rewrite every passport.

## The passport stamps site (`apps/stamps`, D798–D802; live on sandbox-dev since 2026-11-13)

A NEAR-only partner page on `@hana-id/web`, testnet `sandbox*`/`local*` envs only. What holds:

- **It holds no key, token or secret.** Keys and the session stay in Journear Passport's vault and windows; the page
  sees the user's NEAR account id and what they approve. Its publishable key is public. Every stamp is a signature the
  user approves in the Journear Passport window (none is auto-approved); a relayed one costs the user nothing, an own
  fare costs the account at most the 10 Tgas it prepays.
- **Chain data is untrusted** (as D753 for the guestbook): `get_passport`, `recent` and `totals` are parsed field by
  field (`src/stamps.ts`: known stamp ids, `isNearAccountId` ids, u64 times, at most 24 passport entries and 100 recent
  ones, a note of at most 560 UTF-16 units, each stamp once); notes reach the page only through `displayText`
  (controls, bidi overrides, zero-width and other format characters become U+FFFD; a note with nothing visible left
  reads "(blank note)") and text nodes; the recent list keeps implicit (64-hex) accounts only, filtered before it is
  cut to 20: anyone can create named accounts and flood the ring with names of their choosing, every Journear user's
  account is implicit, and a `0x…` NEAR account never reads as an EVM address (a named passport is still viewable at
  `/p/<id>`, its name shown as text). The page checks a note as the contract does (Rust's `trim`, Unicode scalar
  values), not with `String.prototype.trim`. From an error's text
  only a known `ERR_*` code is matched and mapped to fixed words; nothing from the chain or the network is shown raw.
- **Routes are validated** before anything reads them (`src/routes.ts`, the Worker and the page share it): a 64-hex
  implicit account or a named `.testnet` account; anything else is a 404.
- **CSP** (`src/csp.ts`, the demo's headers): `script-src 'self'`, `style-src 'self'`, `connect-src` exactly the NEAR
  RPC, its fallback and the API, `frame-src` exactly the vault, `frame-ancestors 'none'`, Trusted Types required, COOP
  `same-origin-allow-popups`; the Worker answers only GET/HEAD on its own origin, drops cookies, and serves nothing
  without its CSP. No EVM RPC and no Stellar setting are configured; the SDK still bundles its EVM and Stellar code, but
  the page never shows either (`test/brand.test.ts`, `test/app.test.ts`, the e2e spec assert it).
- **The contract decides.** The page computes which stamps look open, but the stamps contract enforces every rule
  (arrival first, once each, sponsored vs own fare, the NEP-413 proof verified on chain, the note, the layover); the
  relay pays only for calls to `near.relay.receivers` within its gas cap and budgets (D730–D739).

## The EVM delegate contract (D841, D845; built, not deployed)

`contracts/evm-delegate` (its `README.md` has the interface, the order of checks and the deployment) is
`HanaDelegateExecutor`, the EIP-7702 delegate behind sponsored transactions on Base Sepolia. Once a user's account
delegates to it, **the code holds authority over the whole account**: whatever it accepts runs as the user. Nothing is
deployed yet and no user key, address or fund depends on it.

**What it accepts.** Only a batch signed by the account's own key (a 65-byte low-s ECDSA signature recovering to the
account's address) over an EIP-712 digest that binds the account (`verifyingContract`), the chain, the implementation
(`salt`), the calls, a sequential nonce, a deadline, the one relayer allowed to submit it (`msg.sender`; zero matches
no one) and a gas floor. A signature is therefore good once, on one account, chain and implementation, from one
submitter, before its deadline. No owner, initializer, upgrade path or other storage; the implementation itself never
executes. The account's key keeps full control: its own transactions, `incrementNonce` to void signed batches, and
re-delegating or removing the delegation.

**What it refuses or contains.** Malformed and malleable signatures; a failing call reverts the whole batch, nonce
included, as `CallFailed(index, reason)` (a target cannot pass for the contract's own errors); return data is never
copied on success and at most 1024 bytes on failure (return bombs); a submission with less gas than the signed floor
reverts before any call; reentry into `execute` is blocked by a transient guard. ERC-721 and ERC-1155 receipt and
native transfers work as for an EOA. There is deliberately no fallback: once delegated, ETH sent with calldata and
token callbacks to the account (ERC-1363 `transferAndCall`, ERC-777 hooks, any unknown hook) revert, where a plain EOA
would accept them; a catch-all would make a wrongly encoded call look like a success.

**ERC-1271.** `isValidSignature` is valid exactly when the hash's signature (65 bytes, or 64-byte ERC-2098 compact,
low s in both) recovers to the account, the check a protocol makes with `ecrecover` for a plain EOA (Permit2 takes
both forms, and asks ERC-1271 once the account has code): it grants nothing the key couldn't already do. An `Execute` signature is over this contract's own digest, so it is useless to Permit2 or any
other protocol, and theirs to it (D845). The vault must still never sign the sponsor domain through the generic
typed-data path (D833).

**Duties left to others** (the contract can't check them; the README has them as a checklist): the wallet computes
`minGas` from a simulation (`ceil(L × 1.15) + 5 000 × calls`, refused above the app's cap) and takes the relayer
address only from its pinned build manifest; the relayer checks the account's code is `0xef0100 ‖ implementation`
before sending (a call to an undelegated account succeeds and runs nothing, and a bad EIP-7702 authorization is
skipped, not reverted), sets the gas limit from the measured overhead plus `minGas` (never `eth_estimateGas` alone),
simulates at exactly that limit, requires the `Executed` event with the signed digest, and allowlists exact calldata
for argument-less functions (`checkIn()` is exactly `0x183ff085`).

**Before anything is signed for it** (D850): the approval popup refuses a subject naming any delegate but the pinned
one for its chain, or a relayer other than its build's (see "Browser"), and the one-time setup is said in plain words
whenever an authorization is signed.

## The EVM relayer object (D851; built, not deployed)

`EvmRelayer` (`apps/api/src/evm-relayer.ts`) signs with the relayer EOA's funded key, so what it guarantees is what
stands between a request and the key:
- **Only the user's own batch is sent.** It takes the user's Execute and signature, not calldata: it recomputes the
  digest, refuses unless the signature recovers to the account and the Execute names this chain, the pinned deployed
  (non-placeholder) delegate and this relayer, with 1 to `maxCallsPerBatch` calls of value 0 to anything but the zero
  address, the account, the delegate or the relayer, a gas floor in range, fees within the caps with room for two
  bumps, a reservation covering gas × fee cap, a gas of at least the transaction's intrinsic gas (calldata at
  EIP-7623's floor, 25 000 per authorization) plus `minGas`, and a live deadline; an authorization must be for this
  chain and the pinned delegate and recover to the account. It builds the `execute(...)` calldata itself, sent to the
  account with value 0. Its own signatures are only that, a same-nonce fee bump, a same-nonce 0-value self-transfer
  (the cancel), or a staff filler (a 0-value self-transfer).
- **No user can stall it.** A batch no endpoint ever took, whose nonce the trusted pool doesn't hold on two runs in a
  row while a later record waits behind it, is replaced by its cancel (about 30 s), whatever the pool's refusal text, so one user keeping their own account's
  transactions queued (which makes pools refuse our type-4 with "authority already reserved" or similar) can't hold up
  every later sponsored transaction until the deadline; the alarm never backs off while such a record exists, and
  `deadlineMaxS` is at most 300.
- **No user can stop it.** A batch every endpoint refuses is replaced at once by its cancel (which takes no user
  input) and answered `broadcast: 'rejected'` with the refusal's cause; a batch refused later is cancelled on the next
  run. A refusal the batch's own size or shape explains (`gas_limit`, `oversized`) or its pricing, which the
  handlers set (`underpriced`, `fee_below_base_fee`, and `replacement_underpriced` of the batch's own bump), stops
  there; `replacement_underpriced` on a batch's first version means another sender with our key and halts, but only
  when the trusted endpoint's pending count shows a transaction there; any refusal halts only when the trusted read
  endpoint itself gave it (else it is counted for staff, `unconfirmedRefusal`); every other classified
  refusal is ours (funds, nonce, signing), as is any refusal of our own cancel other than over its price (cancels
  are priced from a fresh base fee and repriced after a price refusal; caps too low for one: `fee_cap_too_low`), and
  also halts it
  (`relayer_cannot_send`), so our faults aren't billed to users or left unnoticed. A send priced below the latest base
  fee × 1.125 is refused (`fees_too_low`) before anything is stored. A halt needs a cause only our side can produce: another sender with the
  relayer key, a refusal of ours, a stuck cancel (fees, funds), a key change or a bug. One unmined batch per account (`relayer_busy:account`); an account's earlier batch is checked on demand at send (receipt of its own version, latest count past its nonce) before a second is refused; the handlers add the
  per-app caps.
- **One transaction per batch, no nonce used twice.** Idempotent by digest, checked first in a critical section that
  runs one operation at a time; each transaction is stored with the next nonce in one transaction and confirmed
  (`storage.sync()`) before it is broadcast; every version of a nonce is kept until a receipt of one of them is at
  confirmed depth and the confirmed count is past the nonce. A nonce is never given up: staff can add a cancel
  (`staffCancel`) or close a record only when the chain shows its nonce consumed by something else, and
  `staffAdoptNonce` only raises the next nonce.
- **Fail-stop.** Its evidence is its own storage, broadcast answers and ONE trusted read endpoint about the relayer's
  own address and its own hashes; nothing in a user's account counts. Anything it can't explain that way halts it:
  new sends are refused, and only a staff tool that re-checks the chain changes a record's fate or the nonce. When it
  is unsure whether money was spent, the reservation stays spent.
- **Code at the relayer's own address is a leaked key (D890 review).** Only its key can put code there (an EIP-7702
  authorization, which raises its count once), and then anyone can move its money with no slot used, which no count
  shows. So the relayer reads its own code every run (one call), at its first send's nonce read (code: nothing stored or
  sent) and in staffAdoptNonce (refused); code is a leak-type halt (`relayer_has_code`) or marks the pause `leakSeen`.
  A failed read makes the run incomplete (no halt, nothing resumes).
- **The one halt that ends by itself (D890): a pause for money after a refill**, off unless the chain's `autoRestart`
  is on (default off; on only after the checks on Base Sepolia, go-live). Only `relayer_cannot_send` with
  `insufficient_funds`, never `leakSeen`, never after another condition was seen during the pause (`otherSeen`), and only
  on an alarm run (nothing a user sends to the API runs it; money sent to the wallet by anyone meets the balance
  condition only, which is money given to Journear). The money is ours to have spent only if nothing else moved it: an
  account's balance falls only by its own transactions (each uses a slot: any not ours shows as a count above its
  records, a slot used elsewhere, a gap or a leak-type refusal; an L1→L2 deposit sent with the same key raises the L2
  count too, per the OP Stack spec, to be tested on Base Sepolia, and never shows in `pending` before it lands), by the
  gas of its own transactions, or by code at its address (above). So it restarts only when the run's own verdict is
  staffResume's; every slot the network counts as used had the relayer's own receipt seen (at some run, not re-read on
  this one); the TRUSTED endpoint itself took (or held) each waiting record on that run; fresh reads keep the counts
  within its records; the balance covers `lowBalanceEth` plus what waits at the gas price limit plus one more action;
  there is no code at its address; and ONE other configured endpoint of another provider agrees on the count, the
  balance and the code. What is enforced about "another provider": outside `local*` envs the Worker skips a second URL
  whose host ends in the same two labels as the read endpoint's (`sponsorProviderOf`; stricter than the manifest's
  registrable-domain rule, which compares `rpcFallback` with `rpc` but not with the keyed secret); two providers
  under unrelated domains that share a backend are not detected. That second answer can only hold the restart back
  (never evidence for a halt or a mark), and staff Resume keeps the one-endpoint rule. Bounded: at most 3 a UTC day,
  never within 30 minutes of the last one, never in a pause's first 60 s. Each is in the relayer's staff log (who
  `relayer (automatic)`, what it saw) and raised as `evm_relay_auto_resumed`; for 10 minutes after one the relayer runs
  every 15–60 s. Residual: the person's second look at the explorer after the refill (before pressing Resume) is gone;
  both endpoints wrong the same way could hide a thief's newest transaction for a moment, which the next runs see and
  halt on within about a minute (users' own money is never at risk: the relayer only pays gas for Executes each user
  signed; what is left in the wallet can be taken by a thief with or without the restart).
- **The key**: a key for another address than `relayerAddress` (or than the records' signer, while records exist)
  signs nothing and halts it; a missing key signs nothing. The key is parsed per section, zeroed after use, never
  stored, logged or returned.
- **What it stores** (Durable Object storage): until a record is final, per nonce the signed raw transactions (public
  once broadcast; a type-4 one carries the user's authorization), their hashes and fees, the batch's account, deadline
  and reservation, the transaction's calldata (the user's signed Execute); for 7 days after, per batch only its
  digest, nonce, state, hashes, mined hash, outcome and cost; the day's backstop; the staff log (the `who` and note
  staff give). No user id, IP, Google data or URL. A per-isolate cache maps sha256 of the key to its address (never
  the key).
- **RPC**: never reads from or sends to an endpoint that answers another chain's ID; at most 45 fetches an
  invocation; bodies capped at 2 MiB; never logs a URL (the keyed URL lives in `EVM_SPONSOR_RPC_<chainId>`).
- **Staff tools by convention**: any holder of the `EVM_RELAYER` binding could call the staff methods, so their guard
  lives in `apps/api/src/evm-relayer-staff.ts`, which a source test keeps out of every other file in `apps/api/src`
  (the sponsorship handlers under `src/evm/` and the routes included) but `rpc/admin.ts`, which may import only the
  three admin-view functions and call them only from `hana`-actor methods; the object's internals are
  JavaScript-private, out of the RPC stub's reach.
- **Who can use the staff tools (D843)**: only a staff member signed in through Cloudflare Access whose email is on the
  env's staff list, through the admin portal's "Gas sponsorship" page (`POST /api/evm-relay/:chain/act`: the Access
  check, then the CSRF rules every admin write has, then `AdminRpc.evmRelayAct`, `hana` actors only; no public route
  reaches it). The input is checked before anything (the tool from a fixed list, a slot as a safe integer, a note of
  10–300 characters on one line with no control or bidirectional characters, stored and shown as text). Each use is
  recorded twice in the admin audit log (`evm_relay.staff_action` before the tool, with who, when, the tool, the chain,
  the slot, the note and any key confirmation: no row, no action; `evm_relay.staff_result` after, with the answer),
  org-less (no partner sees it; the feed mails such rows to the security alias), and once in the relayer's own staff
  log. The audit rows are keyed by a one-time token the page was given, so the same form sent twice is refused the
  second time (`already_applied`); and the relayer itself checks, inside its single-threaded queue, that its halt and
  newest staff action are still those the page showed (`version_conflict` otherwise), so two staffers, a double submit
  or a stale tab never act twice or on a state they didn't see. The console validates the note as plain text too.
  After a halt that means the key may be someone else's (a slot used elsewhere, a gap, foreign transactions, a refusal
  that says another sender holds its numbers), the steps send staff to an engineer and the leaked-key runbook first,
  never to a refill, and Resume needs the staffer's confirmation that an engineer said the key is safe or replaced
  (refused otherwise, recorded when given): the relayer can check the numbers, not whether its key is safe. The same
  holds for any pause during which the relayer saw such a sign or staff changed a slot by hand (its `leakSeen` mark:
  the thief who empties a wallet already paused for money), and the relayer refuses such a Resume on its own
  (`key_confirmation_required`), not only the API. The tick is the acting staff member's own recorded statement (a
  speed bump with an audit trail), not a second person's approval: nothing checks that an engineer said it;
  two-person approval is a possible later step. The page's one-time token protects against a form sent twice, not
  an attacker: the security controls are Access, the CSRF checks, the staff list and the relayer's own checks. Cancel is
  refused before a slot's time limit (outside a `stuck_past_deadline` halt), so a user's action that may still go
  through isn't cancelled. The relayer's own checks come after and are final: a refusal is shown, never retried. The pages show the
  relayer's address, slots, transaction hashes, amounts, app names and the staff log; never a key, a raw transaction,
  calldata, a signature or a user's account.
What it doesn't do: decide whether a batch should be paid for (the allowlist, budgets, the account's code check,
simulation and the `Executed` check are the handlers', D835, D836, D847) or wait for receipts.

## EVM gas sponsorship: the API's checks (D832, D840, D847, D848, D856; built, not live)

`POST /v1/evm/sponsor/prepare`, `POST /v1/evm/sponsor/send` and `GET /v1/evm/sponsor/status` (`apps/api/src/evm/`;
`docs/api.md` "EVM gas sponsorship"). **Not live:** no env has `evm.sponsor` and no Worker the `EVM_RELAYER` binding,
so every deployed env answers `503 sponsorship_unconfigured` before reading anything. What follows holds once both
exist.

**What it spends and who can make it spend.** Each send makes Journear's relayer EOA pay a transaction to the user's
own account that runs the user's signed batch through the pinned delegate. So the relayer pays only for (1) batches
whose every call is on the staff-only allowlist of the calling app (contract, selector, exact calldata where
argument-less, `maxDataBytes`, value 0, never the account, the delegate, the relayer or zero; D835), (2) signed by the
account's own key over the pinned implementation, this relayer and a gas floor within the manifest's window, (3) after
a simulation at exactly the transaction's gas limit succeeded. No path reaches the relayer object without all three and
a worst-case reservation; the routes refuse caller-chosen execution of anything else. The publishable key and the
Origin are public and forgeable by a script, so they gate nothing on their own: both routes need the user's **session
proof** (D856: the session key's signature over the route, the partner origin, the app and this very body, the session's
wallet proof of the account, single use, the session live on chain in the app's scope, and with `requireKnownAccount`
the account's directory user the session's own), checked before any window, replay check, directory read or chain
read. What bounds a spender is then the allowlist, the account's own signature, the per-account, per-user, per-app and
env windows, the 3 failures a user may cause a day, and the two day budgets. Before the chain reads only the account's own minute and the user's day of attempts
(`perUserPerDay × 3`) are counted, so requests refused after the reads cost the shared (app and env) windows nothing
and one user can't make the sponsor read the chain without bound. Prepare and send are the vault's only (D832: the signatures never reach the partner page); a
script forging the vault's Origin still needs the account's key for every send.

**Sybils.** With `requireKnownAccount` (the default) a send needs the account in the wallet directory for exactly one
user of the app's scope (recorded at login with a proof by the account's key; D847 for the rule), and that user must
be the signed-in session's own (`403 account_mismatch` otherwise). Sybil users (many
Google or email accounts) remain possible; each is bounded by `perUserPerDay` (30) sends and 3 failures, and the app's
day budget (`appDailyBudgetEth` 0.01) and the env's (0.02) bound all of them: past them `429 app_budget_exhausted` /
`budget_exhausted` until 00:00 UTC, a denial of the sponsorship, never of signing or logins. The app's budget is below the
env's, so one leaked publishable key can't take every app's day (D836). `requireKnownAccount: false` is accepted only in `local*`
envs (schema and Worker): there the session's wallet proof alone ties the account to a live session.

**Money at risk per transaction** is bounded before sending: `gasLimit × maxFeePerGasGwei` (the cap: the relayer may
replace the transaction up to it; sends start at most at the relayer's `maxStartingFees`) `+ the L1 fee's upper bound
+ the operator fee's` (the OP Stack GasPriceOracle; D836), with `gasLimit ≤ maxGasPerTx`, is reserved atomically from
both day budgets (each `RateLimiter.spend` is one Durable Object call, so concurrent sends never
exceed a budget) and settled from the receipt, both in the UTC day of the request's time (D956: "One monotone clock
per limiter object" above). A base fee above the cap refuses the send (`503 gas_price_too_high`)
rather than raising it. The gas limit is computed (the relayer's own `intrinsicGas`, so the
relayer's check can never refuse what the API reserved for, then the measured pre-loop overhead, `minGas`, the event, ×
1.1), never taken from `eth_estimateGas`, and refused above `maxGasPerTx` before anything is reserved. **The relayer's
own funds** are checked before every send: its balance must be at least `lowBalanceEth` and cover 3 × the worst cases of
every send of the chain already committed plus this one's, checked atomically by the audit row's insert (one D1
statement, so a burst across isolates can't each pass alone), else `503 sponsorship_paused` and
`evm_relay_balance_low`; no user's batch, nor a burst of them, can make the relayer's own broadcast fail for funds (which
halts it for staff for every app). **One app can't fill the relayer:** at most 4 of an app's sends are open per chain at
once (the relayer takes 8 unmined in all), counted from the audit rows in the same statement that writes the row (no
counter that a crash could leak), past that `429 relayer_busy` after the app's own open rows were settled inline. The
whole send runs inside the request's `waitUntil` from before its first count. A row is `lost` only when the relayer
answered and every receipt read succeeded empty; a reorg the relayer's verdict at confirmed depth shows is corrected
with a correction billing record; the user's own answer still comes from the head receipt (D847's residual). Failures cost the sponsor
and are charged: a revert or a transaction that ran nothing is settled from its receipt and counts as one of the user's
3 failures; a simulation revert spends nothing but counts too. A relayer refusal with a code sent nothing and gives
everything back. A batch no node took (`broadcast: rejected`: its nonce went to the relayer's own cancel at once) is
answered at once and costs the cancel's gas, settled later from the relayer's verdict; the user is charged a failure
only when the batch's own size or shape was the cause (`request`), never for `gas_limit` (the gas is the handler's own:
a gas-model fault, answered `relayer_unavailable` in neutral words, `evm_relay_stuck` with `gasModel`, no halt); a cause on our side (`relayer`, and any cause the API
doesn't know) or the network's fees (`pricing`) gives the user's attempts, windows and failure slot back, and `relayer`
raises `evm_relay_stuck`. Unknown outcomes (a relayer that failed without a code, so it may have broadcast; a receipt not seen
within 30 s) keep the whole reservation: the budget errs on the side of spending less. A transaction the relayer
replaced (fee bump, deadline cancel) is settled from the receipt actually mined, its excess charged. A receipt outside
what was reserved (a lying or broken RPC) settles at the reservation and writes `evm_relay_receipt_odd`; a gas price
above the mined version's own max fee (which no EIP-1559 node can charge) is billed at that max fee and counted in the
same event (D868), so a receipt can never make the settlement bill more than could have been paid; the account's
floor rises only on the relayer's verdict at confirmed depth, never from a head read (`nonce_stale` raises nothing: a
reorg could undo it) or an RPC's figure. A relayer replay's row never gets a billing record or correction of its own. Settlement
runs inside the request's `waitUntil` and, failing that, in the cron's reconciler (once per row: the row's status moves
first, conditionally), so a client that goes away, an isolate that dies or a late receipt never leaves a reservation
or a failure slot behind for good. A row settles only from a receipt for one of its own hashes (every hash the relayer
ever reported, persisted on the row) or from the relayer's own verdict (D851: mined at confirmed depth with its cost,
or closed by staff as used elsewhere); the user's 200 comes from the first receipt with the account's `Executed(digest)`
at head, so a reorg before confirmed depth could answer success for a batch that later doesn't run (D847's accepted
risk on testnet; the money then follows the relayer's verdict); nothing in the user's account and nothing inferred from the relayer's silence counts
(the user controls the account). Without either it is `lost` an hour past the deadline, its reservation kept. A
relayer that halts (it stops on anything odd and waits for staff) pauses sponsorship: sends are `503
sponsorship_paused` with everything given back, and the status says `paused`.

**Replays and copies.** A signed batch is public once broadcast. A copy is dropped before any count or chain read: an
`executeNonce` below the account's durable floor (which rises when the relayer's verdict at confirmed depth says a batch executed),
or a digest marked as sent (until its deadline), is answered from the audit row of that digest for that app (the same
200 or 422, or `504` with the hash), never sent again; concurrent copies meet the same atomic mark (`409
in_progress`). The relayer object is idempotent per digest too (it returns the first hash, `replay: true`, and the
handler gives that copy's reservation back). The chain itself runs one batch once (the delegate's nonce).

**Delegation.** The account's code must be nothing (then the request must carry an EIP-7702 authorization for this
chain, never chain 0, to the pinned delegate, signed by the account, its nonce the account's pending count and the
pending count equal to the latest: nothing of the account's own in flight that would use the nonce first) or exactly
`0xef0100 ‖ the pinned delegate` (an attached authorization is then left off). Anything else, another delegate or
contract code, is `409 delegated_elsewhere` (D840): Journear never sends for an account another contract controls.
**Success** is the account's own `Executed(digest)` event in the receipt, not the status alone: a transaction to an
account the network didn't delegate (a stale authorization is skipped, not reverted) succeeds and runs nothing, and is
answered `422 not_executed` and charged.

**What answers and logs reveal.** Answers carry only fixed messages, the request's own fields re-derived by the API and
bounded (`callIndex` only from a well-formed `CallFailed` naming a call of the batch; `revertData` only as well-formed
hex of at most 2 KiB), never an RPC's error text or URL, and never another app's or the env's spend (`status` shows this
app's own remaining budget; the env's only as `budget_exhausted`). Prepare's `account_unrecorded` is answered only to a
live session whose wallet proof is that account (the session proof comes first), so it no longer tells a holder of the
publishable key whether an address is a user; prepare never names a user's failures (`not_available`), and its
per-account window is reached only by the account's own session, so no one can use up a chosen user's prepares.
Logs carry the request line and fixed event names: no address, signature, authorization, digest, key or RPC URL
(`log()` has no field for them; a test asserts it on the captured lines). A keyed RPC URL lives in the secret
`EVM_SPONSOR_RPC_<chainId>`, never in the manifest. The receipt wait holds no lock: the relayer object's critical section
ends at the broadcast, and the handler polls the chain itself.

**The audit trail** (`evm_sponsor_sends`, migration 0022, D848): one row per send that reached the relayer step, written
before the relayer is asked (no row, no send), with the reserved and settled wei and the status. It names the account and
the directory user, so it is personal data: erased with the user (`ON DELETE CASCADE` from `end_users`, and
`uid-erase` by the user's ids and wallet addresses). Security events `evm_relay_budget_high`, `evm_relay_balance_low`
and `evm_relay_stuck` (amounts, chain ids, the relayer's address and its halt reason or refusal code only).

**The audit rows** are kept 24 months, then pruned by the cron, and go with the user's erasure.

**The billing records** (`evm_sponsor_billing` and its copy `usage.evm_sponsored_txs`, D852) are deliberately the
opposite: permanent, never pruned and kept through a user's erasure, because they are the business's record of what it
paid. So they hold no personal data: no account address, user id or IP; only the org, app, chain, the transaction hash
(public chain data), the costs, the calls' allowlisted targets and selectors, and times. What linked a hash to a
Journear user (the audit row, the directory) goes with the user. The ledger copy is written only by
`usage.record_evm_sponsored` (the writer role; every field validated, unknown fields refused) and read only by staff.
A slot lost to a transaction the relayer didn't send (`consumed_elsewhere`: a leaked or misused relayer key) is
Journear's loss, never the partner's (D869): its record is kept at 0 with no cost figures, everything the send took
from the app's, the env's and the user's budgets and counts is given back once (only the settlement that moved the
row), and the row is final: no later receipt, verdict or correction can charge it. A row settled at head, reorged
out and then closed is corrected to the same (a `fix:` record at 0, never an edit), once; a mistaken close whose own
transaction later mines raises `evm_relay_closed_slot_mined` for staff (watched for 7 days) and charges nothing.

**Open, before mainnet** (D847, D848): the app's and env's prepare minutes are still fixed windows that many sessions
could fill (each now needs a live session of its own); a per-user ETH budget; sliding windows; the sybil and IPv6
limits; a fork test of the gas constants on Base; success answered at head before confirmed depth (above); a cancel the
relayer or the fees caused is billed like any other (the billing record doesn't say whose doing it was); a reconciler
outage longer than the relayer's memory past a deadline leaves rows `lost` (errs high).

## The EVM transaction preview (D976; engine and window built; on in sandbox-dev's manifest since D1076, off in every other env)

**In force today: nothing reaches a user yet.** The engine (`packages/core/src/evm-preview/`, `architecture.md` "EVM
transaction preview: core engine") and the approval window's part (phase 2, "EVM transaction preview: the approval
window") are built, behind the manifest's `evm.preview` switch. Only sandbox-dev's manifest has it (D1076, decision
D3 of 2026-12-15: on for sandbox-dev after phase 4), and it reaches sandbox-dev's users only from its next page
deploy (PRs 415 and 419 are merged, and the Tech Lead's provider probe passed on both chains on 2026-12-15:
`operations.md` "EVM transaction preview"). Every other env is off, and only a testnet `local*`/`sandbox*` env can turn it on: the schema refuses the
block anywhere else, and so do both generators that write it and deploy:env's pre-flight (`evmPreviewDevEnvProblem`).
**A chain without a checked Permit2 pin can't be switched on**: the pages' build (`gen-envs`), the auth Worker's
config (`gen api`) and `deploy:env`/`deploy:all` refuse a block naming a chain with no keccak-256 in
`PERMIT2_CODE_HASHES` (`packages/core/src/evm-preview/permit2-pins.ts`, `evmPreviewPinProblems`; tests in
`packages/env`, `packages/web`, `apps/api` and `scripts`), since the preview trusts the logs and reads of Permit2's
address as Permit2's and the pin is what the probe checks the providers' code there against. With it off (tests for
each): the window shows no slot and calls nothing for it, `gen-envs` writes no `evmPreview`, the auth Worker gets no
`EVM_PREVIEW_ORIGINS`, and `/approve`'s CSP is as before (a production `/approve` still fetches nothing). The engine
is not in `@hana-id/core`'s published build, and a test fails if anything but its tests, the probe script, the
window's preview code, the build's env check and their tests imports it, or if the API's config generator and
deploy:env's pre-flight take anything from it but the pinned Permit2 table. The only other way to send anything is a
person running `scripts/evm-preview-probe.ts` against endpoints they name (`operations.md`), which sends zero-value
calls from the burn address `0x…dEaD` to itself (one with no fee, one paying the base fee) and nothing else.

What the engine guarantees (each a test in `packages/core/test/evm-preview/` or the anvil lane):
- **An estimate is never exact, and never makes anything safer.** Its rows are their own type
  (`EstimatedMovement`, `basis: 'estimate'`), which can't be put among the exact rows (`SummaryMovement`, a type test);
  `previewView` only reads the summary (a property over random runs checks it unchanged) and carries no reassuring
  words. It returns line codes, not sentences: the wording comes with phase 2 and goes to the Tech Lead first.
- **Rows only from a successful run two providers agreed on**, exactly: the same base block, the same outcome, gas,
  fee and every balance before and after for the same assets (since phase 3 every permission, since phase 4 every
  item, its id, owner or count, and every accounted-for collection count); any difference is `disagree`, one answer alone is
  `unavailable` (properties over random pairs). Two providers reporting different blocks at the same height is
  `stale` (quiet), since one provider can always cause it.
- **Only what it measures, and it says so**: the engine reads coin and ERC-20 balances and, since phase 3, the
  permissions the logs name: an ERC-20 `allowance(user, spender)`, `isApprovedForAll(user, operator)` and Permit2's
  `allowance(user, token, spender)` (only for logs Permit2 itself emitted), each read from the contract before and
  after the call, never from the log. The log is used only to distrust the read (review M1 of PR 270): a permission
  log counts as measured only when the read after the call equals what its last log says was set (Permit2: the same
  expiry, the amount no larger), so a contract that logs a grant its own view hides keeps the run partial. Every coin and ERC-20 balance it read and that changed is a row (completeness
  property), and every permission given or enlarged is a "You allow" row. Since phase 4 (D1076) it reads the
  collectibles the logs name, each from its collection's own state before and after the call: an ERC-721 item's
  `ownerOf(id)`, an ERC-1155 item's `balanceOf(user, id)` and a single item's `getApproved(id)`; the log only chooses
  the read (a test changes a log's value: no row moves), and it counts as measured only when the read agrees with
  it. A failed read means "no owner" (or "nobody approved") only on the side the log's zero address explains (before
  a mint, after a burn), so a contract can't fail `ownerOf` before the call to fake a "You get" for an item the user
  already had; anywhere else the item is left out and the run partial. A collection's own count leaves the rows only
  when its change is exactly the net of its read items (D2), so a contract logging collectible-shaped `Transfer`s
  while an ERC-20 balance falls still shows that balance row. It does NOT measure ownership, roles, collectibles no
  log names or a permission it couldn't read, so a run is `partial` (its rows and an amber "not every change was
  measured", never "nothing found") when the user's call logs anything naming the user's address in any topic other
  than an ERC-20 `Transfer` or a permission it read (or a standard event it can't attribute), and the view is always partial for a call whose
  selector may change something other than a balance (`approve`, `increaseAllowance`, `decreaseAllowance`,
  `setApprovalForAll`, `permit`, Permit2, `transferFrom`, ERC-721 and ERC-1155 transfers): those are previewed, never
  skipped, so a drainer can't opt out by naming its entry point `transferFrom` (the re-review of PR 230). The
  contract that emitted such a log is read too where it has a readable balance (a wrapped coin's `Deposit` and
  `Withdrawal`); one that can't be read is left out, the run staying partial. The view says whether it is complete
  (`complete`, also on every row, kept apart by the types). **Not seen at all**: a change made with no log
  (ownership, a role, an ERC-777 or ERC-6909 operator set by a plain storage write, assets held in a contract the
  user owns such as a Safe): such a run can show "nothing found", so phase 2 words that line as "no coin or token
  balance change found", never "nothing changes", and the window's own red line for an unknown call stays. A failure
  is never "nothing found"; more than 20 tokens is `too_many` with no rows, only when each provider nominates that
  many (one alone gets `unavailable`); a listed or `Transfer`-nominated token whose balance can't be read makes the
  run unavailable, never a partial list; more than 20 permissions, or (phase 4) more than 20 items, is `too_many` on
  the same rule (`TransferBatch` is parsed only in its canonical encoding, its length checked against the cap before
  anything else, so a hostile array costs no more than its size; after the security review of PR 419, a batch from or
  to the user declaring more than 20 ids, zero-value padding counted, is "too many" for the whole run, and any other
  ERC-1155 log from or to the user out of its standard shape makes the run unavailable: an honest drain padded past
  the cap can't lose its "You send" while a fake "You get" still shows, an anvil fixture each way); "short of funds" only
  when the provider's message names the user's address or, when it names nobody (anvil's and the spec's texts), when
  the account's coin at the base block, read from that provider, is below the value plus gas limit × fee cap (the
  node's own check before it runs anything; otherwise unavailable).
- **Amounts never come from logs**: logs only nominate tokens, permissions and items; every amount is a balance read just before and just
  after the user's call in one simulated block (fee-on-transfer, rebasing and lying-log fixtures on anvil). The reads
  are STATICCALLs: a token can't write or log while being read. Each read comes from its own fresh sender, both
  funded alike, so a token reading `BALANCE(ORIGIN)` sees the same in both (a fixture on anvil).
- **Red pills, limited**: validation on, the transaction's own gas, fees and nonce, a real fee recipient, base fee,
  gas limit and a fresh random `prevRandao`; the reader checks each from inside the EVM before and after the call, so
  a provider that ignores an override is refused (a fixture per zero-value test on anvil shows the drain).
  `BLOBBASEFEE` can't be overridden (anvil refuses it): it is checked non-zero and the same in both reads, not
  against the real next block's. The user as the base block's fee recipient is refused (their tip would come back as
  a false coin row). Not caught,
  and documented by fixtures: behaviour switched by time (the run is the next block, not the future), by the owner
  after signing, by `blockhash` or other state, and an unlisted token whose balance changes with no log at all.
  Phase 2 keeps the window's own red line for unknown calls in every case.
- **Bounded and strict**: at most 4 JSON-RPC calls per provider per run; answers over 512 KiB refused, while reading;
  each call raced against the caller's time limit (a transport that ignores it can't hold the run); strict JSON
  (duplicate keys refused), exact ids, shapes and hex; `run` never rejects (a seeded fuzz of broken answers gives
  `unavailable` or `disagree` and never a different estimate). Requests carry only the user's address,
  the transaction's own fields, block numbers and the reader's code and calldata (a test checks every key), sent with
  `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `cache: 'no-store'`, `redirect: 'error'`, to https
  endpoints, or plain http to the loopback only (`localhost`, `127.0.0.1`, `[::1]`: tests and the probe on a local
  node), never with credentials in the address.
- **Nothing a collection says about itself** (D1 of D1076): the engine never asks a collection for `tokenURI`,
  `uri`, `name` or `symbol` (a test reads the engine's source for their selectors, and the anvil lane records every
  request for a collection that calls itself "USDC" and has a `data:` picture); a collectible's only name is one on
  Journear's reviewed list (none today).
- **Test networks only**: the engine refuses any chain but Sepolia and Base Sepolia before any call.

**In force once an env's manifest switches it on and its pages are deployed (sandbox-dev's manifest does, D1076; live
from its next page deploy): who sees what** (decisions 1 and 2 of D976). For an EVM transaction the window can't fully read (no exact card, or one that says "and maybe more"), on
Sepolia or Base Sepolia in the manifest's list, the window sends the user's address and the unsigned transaction to
the two public providers the manifest names for that chain (from two companies: different registrable domains, a
manifest rule). With them go the user's internet address and the auth page's origin (the browser's `Origin` header);
never the Support ID, app name, app id, user id, the partner's origin or the session (a test with a recording fetch
checks every body). Today only the app's own chosen provider sees the unsigned transaction. What the window part
guarantees (each a test in `packages/web/test/auth/approval-preview.test.ts`, the Playwright spec
`apps/e2e/tests/approval-preview.spec.ts` or the CSP tests):
- **Only adds**: removing the slot and its place in the folded details gives today's window element for element,
  over every fixture and outcome; the window's own red and amber lines and the exact card stay above it, untouched;
  the summary it reads is frozen.
- **Permissions shown, never hidden** (phase 3): every permission the run gives or enlarges is a row in view ("You
  allow", "No limit" or "up to" the amount, "Through a shared permission service (Permit2)" when it is), with who may take it and the token's or
  collection's contract, each address written out whole once on the window. Only allowances on unlisted tokens the
  user doesn't have (balance read 0 before and after) fold, two or more of them, into one summary row in view that
  looks like many and names their count and the strongest permission among them ("18 unlisted tokens", "No limit on
  all of them"), with all of them, with their addresses, in the folded details (review L3 of PR 270: a spray of
  worthless tokens can't push the window's own facts and notes off the first screen; the Tech Lead's note on p3-6: a
  glance shows many, not one). The group's title carries its whole count. The summary row is the slot's only button:
  it opens the folded details at their card and answers nothing (`type=button`, so never a form's submit; the e2e
  spec checks no decision button lands under the pointer after the jump). Beside an exact card that says "and
  maybe more", any such permission adds the red line "The test run shows this also lets someone take your tokens or
  collectibles, which this request doesn't say.", first; at Approve's re-check, a permission given that wasn't, a
  larger one, or a Permit2 one lasting longer at the same or a larger amount (review L2 of PR 270) is worse. A run with a permission row is never "nothing found". A call whose selector is a permission
  call (`approve`, `setApprovalForAll`, Permit2's) stays partial whatever the run read.
- **Collectibles shown without anything the collection supplies** (phase 4, D1076): a row is the "#" disc,
  "Collectible", "Item 42", "Not on Journear’s list" (a real name only from the list), the count, and the
  collection's address written out whole once; never a picture, a link, or a name or symbol the collection gives
  itself (D1). A picture could say "Verified by Journear" or "+1,000 USDC", and fetching one would tell a stranger
  who is approving what, and when. `/approve`'s CSP allows `img-src 'self' data:` (Journear's own icons), so an
  on-chain `data:` picture would load if drawn: the rule is the renderer's, tested over every fixture and outcome (no
  image, link, frame, `src`, `srcset` or `style` in the slot or its fold; only Journear's own inline icons), and the
  CSP is unchanged. An item number is digits only; past 12 digits it is its first 6 and last 4 in view and whole
  once in the folded details, so a 78-digit number can't push Approve or break the layout. Items leaving are always
  in view; arriving ones fold past 2 like unlisted tokens. A single item's approval is a "You allow" row with "Who
  can take it". Collectible calls by their selector keep the amber line even when every item was read (D4). At
  Approve's re-check a collectible is its collection and its item number together: another item of the same
  collection leaving, fewer arriving, or an item's approval to someone else is worse. A run with a collectible row
  is never "nothing found".
- **Never sounds safe**: no "safe", "verified", "secure", "no risk", "checked" or "nothing changes" in its words; a
  listed token in the estimate reads "Real USDC (on Journear's list)" with no check mark (two bad providers, or a
  contract that behaves differently under test, could show a fake "+1,000 USDC": the list vouches for the token, not
  the amount); "nothing found" reads "In the test run none of your coins or tokens moved, apart from the network fee.
  It can't see every kind of change." and shows only for a complete run with no rows; a partial run says "may not show
  everything" and "It may miss other changes".
- **Bounded on screen**: every outflow is in view (an unlisted one with its contract). Up to 2 inflows are rows, with
  no contract rows (a screen-reader pointer to where each is written out); past 2, the coin and listed tokens among
  the first 2 stay rows and the rest are one summary row that looks like many ("15 unlisted tokens", "See all 15 ›"),
  the group's title carrying the whole count in a pill ("15 tokens"); every inflow again in the folded details, each
  unlisted one with its contract. Two or more allowances on unlisted tokens the user doesn't have are likewise one
  summary row ("18 unlisted tokens", the strongest permission among them), "You allow" carrying its whole count
  whenever it holds more than one, all of them with their addresses in the folded details. So many tokens arriving, or
  a spray of allowances on worthless tokens, can't push the window's own notes far down. **The first screen** (the Tech
  Lead's decisions of 2026-12-09, D976; the e2e specs measure in Chromium, after the fonts load, at 420 × 680 and 17 px
  narrower, a classic scrollbar's width): **"Your account" always, and "Network" whenever the request names one (a NEAR message, for one, names none), on every window that can be approved**: they are one block right under the
  app's header, before the title and every box, card and the test run (`dl.account-facts`), measured in every scene of
  the preview spec and in every window the approval-glance, -summary, -window-ui and -plain-shots specs open
  (`whoWhereOnFirstScreen`): 101–142 px in the preview scenes, 140–201 px in the worst padded case built (a long app
  name and origin, the red box, "and maybe more", 19 permissions and the test run's red line). **"Network fee", in the
  measured folded scenes**, with at least 20 px under it: 15 arrivals (64 px to spare) and 18 sprayed allowances (46 px;
  45 and 27 px at 403 px wide with the fallback font, when `font-display: optional` skips the brand's late font files
  and the red box wraps one more line, measured with the files blocked). **Accepted below the first screen
  (2026-12-09)** when rows that must stay in view (a listed token's permission, one through Permit2, a collection's, a
  token the user holds, each with its addresses) take the room: with no limit on USDC and one Permit2 permission beside
  6 folded ones (scene p3-7) the fee is at 857–876 px. (Before the decision, the account and the network were in the
  facts with the fee and fell below the first screen with it in p3-7, at 803–850 px; option 2 moved them.) Many outflows
  can still make the card long: they are never hidden.
- **Estimates and exact amounts never mix**: estimated rows only inside the card tagged "Estimate", under its "can
  differ" line, each named "Estimate: …" for screen readers; none in the exact card.
- **The Approve guard** starts again (1 s and a fresh pointer move) when the slot gains a card or a warning, when a
  summary row's "See all" is pressed (review L1 of PR 270's note round: `PreviewSlotContext.onJump`, wired to the
  same restart as `onAdded`), and when Approve's re-check starts or finds the result worse; the quiet "couldn't try"
  line doesn't restart it. Approve is never held for the preview. "See all" opens the folded details and scrolls to
  its card, past the window's facts: the fee may not pass through view on the way, and where the page's end stops the
  scroll (a small folded card, short call data, the row pressed low in the window: the calling app shapes that
  layout) whatever ends up under the pointer is not known in advance; the restart means a double-click's second
  click, or any click before a fresh wait and move, can't approve (unit test, and an e2e that presses it from the
  page's lowest scroll then clicks where it was pressed and on Approve).
- **Approve's re-check** (decision 5): after 10 s, at most 3 s; worse holds the answer and shows the fresh result
  with "This changed since you opened it.". Worse includes what was arriving gone or smaller (review M1 of PR 265: a
  "You get" card can't be approved after what it promised went away) and a re-check that now gives "too many" or
  "didn't agree": so one bad provider can force an extra press (it answers differently at the re-check), never an
  unsafe answer. Once a fresh result exists it is what is on show, never the older one. A re-check that gives nothing
  (unavailable, past 3 s) lets the press through (the user already saw the window's own warnings).
- **Bounded**: the 8 s limit aborts the run; at most 4 calls per provider per run; a late answer for a request no
  longer shown is dropped; the failing contract's own words only in the folded details, as text, at most 120
  characters.
- **The CSP** names exactly the providers' origins on `/approve` only, the header equal to the build's meta policy.
- **The digest** is the same with the switch on or off: the preview is never part of what is signed or answered.

The approval digest, the vault, auto-approve and what is signed do not change.

Limits of the providers to know before switching it on (review L5 of PR 265):
- **A shared quota anyone can use up.** Public providers rate-limit by the caller's address and can do so by the
  `Origin` header, which is the same auth origin for every user of an env: anyone can send requests with that
  `Origin` and use up the quota every user's previews share. It fails safe: the window shows "Journear couldn't try
  this out first." and the approval works as without the preview.
- **"Two companies" is weaker than it reads.** `sepolia.drpc.org` is an aggregator that forwards to third-party node
  operators, and Allnodes (`publicnode.com`) is in both of the design's pairs; so two providers agreeing is less
  independent than two separate node operators would be. A free-tier node account (decision 6) or a server-side check
  before mainnet (decision 2) is the fix.
- **Base's own endpoint** (`sepolia.base.org`) is described by Base as rate-limited and not for production use.

The choice of providers and running it in the window are decided again before any
mainnet (the server or a vendor then). Residual risks: two compromised or colluding providers can show a tempting
false "You get" (the card says the result can differ, and the warnings stay); the OP Stack's L1 data fee is not
counted (the probe reports a mismatch); the user's own pending transactions aren't in the simulated state; real-node
behaviour is unverified until a person runs the probe (`gasUsed` after refunds, an L1 data fee in a simulation,
`BLOCKHASH` and `BLOBBASEFEE` inside a simulated block on geth and op-geth). Phase 3's: a contract whose own
`allowance` or `isApprovedForAll` lies about its state (or keeps the grant elsewhere) shows no row, as a token whose
`balanceOf` lies shows none, and stays partial when its own log names the grant (the anvil lane's fixture; the
window's red line for an unknown call stays); one that lies in its log and its view alike can't be caught by reading
it; a permission given with no standard log isn't read; Permit2's expiry isn't shown; Permit2's code at its address
is checked by the probe against a pinned hash per chain (Sepolia and Base Sepolia pinned 2026-12-15, each read from
three public providers and matched with the explorer's verified Permit2; re-derived by the Tech Lead the same day on their own
machine, operations.md "Permit2 code hash pins"; a chain without Permit2 has no Permit2 rows, since only its logs
nominate it; on a pinned chain the probe fails endpoints that return no code there, review of PR 423). The pin is
checked by the probe only: the engine itself doesn't read Permit2's code at run time. "Would fail, short of
funds" is worded as a caution, not as harmless: an app holding the signed transaction can send it later, once the
account has the funds (review L1 of PR 270). A provider that invents a permission log only adds a read, which the other provider must match.
Phase 4's known gaps (D1076, each a fixture on the anvil lane): a collection whose own `ownerOf` or `balanceOf` lies
can show a false "You get" or hide its own item leaving (only its own items: an honest collection's standard code
can't move the user's item without the log, and the row is an anonymous "Collectible" below outflows and
permissions, with the window's red line for an unknown call); an ERC-1155 that moves an item and logs another id, or
logs nothing, is not seen for that item (no aggregate count to check against; logging another id keeps the run
partial); an `ownerOf` needing more than the reader's 100,000 gas (ERC721A scanning back through a large batch mint)
is left out, partial; a change with no log at all, as in phases 1 and 3. A long item number in view is its first 6
and last 4 digits, which hides its length: someone can grind a different item whose number looks the same there (the
whole number is written out once under "More details", and the collection's address is whole in view). An app
chooses the transaction's gas limit: within 13.4 million gas of the base block's limit (the room the reads at every
cap need) there is no test run, only the quiet "couldn't try this out first." line (fail-safe: no rows, the window's
own warnings stay). The recipient of an item leaving isn't
shown (the run reads the user's side only, as for tokens). "Nothing found" still says "coins or tokens" only (W8):
it makes no claim about collectibles.
The security review of PR 230, its re-review and their fixes: D976's dated blocks.

## The mainnet demo and key export (D428–D430)

Spec and self-review: `docs/mainnet-demo-and-key-export-spec.md`.

**The mainnet demo (D428, D429): an exception to D39.** A `pk_test_` app whose `apps.mainnet_demo` Hana staff set may
sign on Base (8453) and Stellar's public network, at most $9.99 per transaction, fee included. What protects what:

| Threat | What stops it, or bounds it | Where |
|---|---|---|
| The demo reaches a production env | Four independent layers, all on the env's own facts: the vault's build constants (`devEnv`, `network`), the API (`isDevEnv(ENV_NAME)` and `NETWORK = testnet`) before it serves `mainnetDemo: true`, the writers (CLI and `AdminRpc.setMainnetDemo` refuse outside a dev testnet env), and a D1 trigger that refuses the switch for a live scope. The manifest schema accepts only testnet today | `vault/vault.ts` `demoBuild`, `src/mainnet-demo-setting.ts`, `changes/settings.ts`, `scripts/lib/admin-settings.ts`, migration 0013 |
| A partner (or any script on its page) turns it on | No partner method or control; ConsoleRpc has none; a member actor is refused by AdminRpc; partners don't see the flag | `rpc/admin.ts`, `rpc/console.ts` |
| A page drains the wallet | Every demo request goes through the approval popup (never auto-approved, whatever policy) with the red banner and its value; at most $9.99 each. There is no daily cap (the user's choice): a user who approves N requests can lose N × $9.99, up to the balance, so the popup warns when the wallet holds more than $10 | `vault/vault.ts` `sign`, `auth/approve-page.ts` |
| Something moves more than it shows | Fail closed: only listed shapes are valued (plain sends, USDC transfers and approvals, Sodax deposits with exactly the expected hub calls (a swap's two, or a USDC bridge's four, D476), Stellar payments, account creation, a USDC trustline, Sodax's Soroban deposit with exactly its auth); every movement and the maximum fee are counted, rounded up; decoders are the approval page's canonical ones, so the vault values what the chain executes. An unknown call, token, operation, typed data or auth entry is refused | `packages/core/src/mainnet-demo.ts`; a Sodax deposit's shape: `packages/core/src/sodax-deposit.ts` |
| Earlier funds in the user's Sodax hub wallet are spent by a crafted deposit | A deposit's hub calls must be exactly `approve(intents, g ≤ amount)` on the deposited asset's hub asset and `createIntent` with that input and an amount ≤ g, or exactly the four calls of a USDC ⇄ USDC bridge (D476): `approve(sodaUSDC, amount)` and `deposit(srcHub, amount)` of exactly the deposited amount, `withdraw(dstHub, amount × 10^(18−srcDecimals))` and the hub asset manager's `transfer(dstHub, recipient, delivered, 0x)` with delivered the exact conversion, every `value` 0. So the bridge can spend only the deposit: it withdraws exactly the shares its deposit minted and delivers exactly what that withdrawal yields, as long as the vault charges no fee: `tokenInfo` read zero deposit and withdrawal fees for both hub assets on 2026-11-09 (D476), to read again before enabling. A non-zero fee would make it revert and strand the funds, or draw that fee from earlier sodaUSDC or destination hub-asset balance | `packages/core/src/sodax-deposit.ts` (`hubCalls`, `checkBridgeCalls`; internal, reached only through `readSodaxDeposit` and the per-chain readers, which check the contract and network first) |
| A page sends a bridge to someone else | The bridge's recipient must be canonical for the destination (20 bytes on Base; 44 bytes on Stellar with the `00000012` account prefix) and equal to the session's own address on that chain, compared in the encoded form the hub receives; the vault passes both session addresses (`{ wallets }`) and refuses before any popup. The popup holds only the signing chain's address, so it shows the recipient from the bytes instead (a popup-only `'shown'` mode that doesn't bind; without either a bridge is refused). EURC, ETH and XLM are refused: both hub assets must be the pinned USDC pair and differ. The deposit's spoke `to`, the hub wallet the funds reach first, must be exactly the signing address's own hub wallet, computed offline from the signing address (the vault and the popup both check it, so the popup names a recipient only once it's verified; D476, issue (r)). This binds a request of the bridge's shape only: a plain send, or a Sodax swap or plain deposit whose spoke `to` is another hub wallet, can still move up to the cap elsewhere, as before | `packages/core/src/sodax-deposit.ts` `checkBridgeCalls`, `ownRecipient`; `vault/signing.ts` |
| A page sends a swap or a deposit to someone else | Every Sodax deposit the demo signs, on Base and Stellar (a swap's two hub calls, a bridge's four, an empty-data deposit), must have exactly the signing address's own hub wallet as its spoke `to`, computed offline. A swap's intent must be the user's own: `creator` the own hub wallet, `srcChain` and `srcAddress` the signing chain and address, `dstChain` a demo chain with `dstAddress` canonical for it and equal to the session's own address there, `solver` zero, `data` empty, `outputToken` a listed asset of the destination chain, `allowPartialFill` false, and `deadline` non-zero and at most an hour ahead, so an intent can't lock the funds with no expiry (the demo won't sign a cancel). The vault refuses before any popup (`mainnet_demo_wrong_destination`, or `mainnet_demo_unknown_call` for the solver, data, output asset, partial fill and deadline). The popup checks everything but the other chain's address, which it doesn't hold, and names the recipient only once its checks pass (D492). The minimum output isn't enforced, so a compromised page can make a swap worth almost nothing to the user, under the $9.99 cap; the popup shows it (`Minimum you receive: …`, from its own decoding, with the pinned decimals and symbol) so the user can see that before approving | `packages/core/src/sodax-deposit.ts` `checkSpokeHubWallet`, `checkSwapIntent`, through `mainnet-demo.ts`; D492 |
| A bridge's funds get stuck | Accepted for the demo (D476), under the $9.99 cap: unlike a swap there is no solver refund path. A hub revert (for example no destination liquidity) leaves the funds in the user's hub wallet, where key export applies, since `sodax.recovery.withdrawHubAsset` (a `sendMessage` to the connection contract) stays refused; this assumes the hub wallet runs the four calls atomically, which is the SDK's comment, not verified. A missing Stellar trustline or an unfunded destination account fails after the hub transfer, so key export likely can't help and recovery depends on Sodax re-delivering (unconfirmed). Only the sample page blocks a missing trustline; the vault doesn't check the destination account. A Sodax redeploy of a pinned address fails closed (bridges are refused) | `MAINNET_DEMO.sodaxBridge` (the shared reader's `SODAX.bridge`); D476 |
| The price feed lies or fails (D436) | CoinGecko is trusted only within a per-asset band. The API takes live × 1.05, rounded up, clamped to floor (ETH $1,000, XLM $0.07, USDC $0.95, EURC $1.00) and ceiling (the fixed table); the vault re-checks every book against the same band and age limit (`parseMainnetDemoPrices`) and values with the fixed table for anything it refuses, or for an asset with no usable live price. **Worst case:** a lying feed makes the real value of a request worth at most ceiling ÷ floor more than the cap suggests: 8× for ETH (0.00999 ETH passes the cap; about $14.61 at the 2026-12-14 market, at most $79.92 with ETH at the band's top), about 14× for XLM (142.7 XLM; about $17.53 at the market, at most $142.71), about 1.1× for USDC ($11.04), 1.35× for EURC ($13.49) (D1066). It cannot lift the $9.99 cap or sign anything the valuation refuses. The balance warning uses the same prices, so it can be understated by the same ratio | `packages/core/src/mainnet-demo-prices.ts`, `apps/api/src/mainnet-demo-prices.ts`, `vault.ts` `appConfig` |
| The CoinGecko key leaks | The key (`COINGECKO_API_KEY`, optional) only ever goes in CoinGecko's own header to its own hosts; redirects aren't followed, it is never in a URL, cache key, log or answer, and CoinGecko's error text isn't logged. It's only used for a request about an app with the demo on, in a dev testnet env. Leaked anyway: CoinGecko's billing and quota for that key, nothing of Hana's | `apps/api/src/mainnet-demo-prices.ts` |
| The price table goes stale (the market rises above it) | Prices set well above the market; a request that depends on a fixed price is refused after the table's expiry (45 days after review) | `MAINNET_DEMO.validUntilMs` |
| The vault reads a stale "on" | `mainnetDemo` is re-read when older than 10 s; a failed read refuses | `freshMainnetDemo` |
| A lying balance | The balance is read by the popup (no key there) from Hana's pinned endpoints, never the partner's RPC; it only changes a warning, never what is signed. It tells Base's public RPC and Horizon the user's IP and address (public data; partners' pages already do this) | `auth/demo-balance.ts`, `/approve` CSP |
| The sponsored action's account read (D855; not live) | When a sponsored action is prepared, the vault asks the sponsored chain's public endpoints in the build (`rpc`, `rpcFallback`) for the account's code and transaction count: those providers see the account's address and the user's IP address, as with the balance read above (public data; the partner's own RPC sees the same when the page reads the account). No key or signature is sent | `vault/evm-sponsor.ts` `readAccount`, the vault page's CSP |
| Fake usage reports | Each report is proven by a live session (its key's signature over the event, single use) and by the address's own wallet proof for that session and app, so no one can report for another user or address; the row names the session's user. That the signature happened is still the vault's word: rate-limited per app, labelled "reported by the vault", nothing acts on them | `src/mainnet-demo.ts` |
| Hiding a key export from staff | Each user's events are capped per kind in the staff view, so no number of signature reports can push an export out; exports are written by the API itself | `src/directory/read.ts` `withEvents` |

Not bounded by any of this: the testnet MPC itself (D39's reason). Whoever can make the testnet MPC derive a user's key
(its operators, a compromise of it) can take everything at the address, cap or not. That is why the balance warning is
loud, the demo stays in dev envs, and keys can be exported (below).

**Key export (D40, D59, D111, D268, D430).** The key is derived only in a top-level window on the auth origin after a
fresh sign-in of its own (Google `max_age=0` or an email code), shown behind a typed `EXPORT`, a ticked checkbox (D765) and the approval popup's
guard (D430), hidden again after 60 s, erased after 5 min or at the session's end, never stored, sent, logged or put in
a URL (a source test checks the window's code for each), and never the CKD output or PRK (zeroed at derivation). No
SDK method returns a key; the partner-facing protocol's `hana_export` answers `null` and the export messages carry
public fields only (tested). The API records `key_exported` (user, app, chain, time) server-side for an export login
or a Home derive it answers with a key, best effort: written in the background after the answer, not retried, a failed
write only logged (`key_export_unrecorded`), and none for an outcome the page recovered from NEAR (open issue (t), D781).
Residual, accepted: a copied key leaves Hana's control (D268); screen capture and shoulder-surfing; a compromise of the
auth origin's code is a compromise of every key exported there (as of the login pages).

## Auto-approve policies

Code: `packages/core/src/policy/` (validator, matcher, `policyId`, usage); the vault enforces them
(`packages/web/src/vault/vault.ts`, `auto-approve.ts`).

- **Off by default, two opt-ins.** An app owner sets a policy (D1; set or change is pending until
  `auto_approve_effective_at`, 24 h, or `changeDelayMs` in dev envs; removal is immediate in D1). Each user then
  accepts that exact `policyId` in a Hana consent screen; any change to the policy changes the id and needs a new
  consent.
- **Never on a shared wallet (D915; partner-platform spec P0, H3).** An app on a scope Journear staff marked as shared
  by several partners' apps (`scopes.app_user_ids`), or not created by Journear staff (`apps.created_by_kind` other
  than `hana`: the platform's apps), can't get a policy: one partner's policy would let its site sign, without asking,
  from a wallet every other partner's site also uses. Where it is held:
  - **Writers:** `proposeChange` (AdminRpc and ConsoleRpc) refuses it `policy_invalid` ("Auto-approve is off for apps
    that share a wallet") in its plan read and again in its commit predicate (a scope marked in between commits
    nothing); the console's `policy.set` refuses it before any sign-in; `admin app:settings` refuses it in its plan and
    its write guard (and refuses any new policy on a D1 without migration 0026).
  - **Serving (after PR 145's review):** every reader of an app's settings (`GET /v1/app`, the vault page, the consent
    registration, the share checks, the identity token) reads the scope's mark with the app, and no policy is ever
    served for such an app, whatever D1 holds (a missing scope row or an unknown creator counts as shared); the vault
    then auto-signs nothing and a consent can't be recorded (`policy_not_in_force`); an error line
    `auto_approve_policy_shared_wallet` names the app, never the policy.
  - **The mark:** `AdminRpc.setScopeAppUserIds` (staff only), or `createApp`'s `appUserIds` for a scope it creates, in
    the same batch. One way, and refused while any app of the scope has a policy in force, waiting or proposed (code,
    commit predicate, trigger). Test scopes only for now (code, commit predicate, the admin route and a trigger): a
    live shared scope needs its own security review first. Migration 0026's triggers also refuse un-marking by an
    update, a replacing insert or an upsert, deleting a marked scope, and any change of `created_by_kind`.
  - **Drift:** the hourly check reports any policy, waiting policy or open `policy_set` on such an app as a
    `shared_wallet_policy` security event (a `drift` event with that `what` before migration 0027, D916) whatever
    explains it, again after each kill switch, counting a scope as marked also
    when the append-only ledger has its `scope.app_user_ids` row; and a scope whose ledger mark isn't in its column
    (`shared_scope_unmarked`, its own event kind too). Retention keeps every mark row. The kill switch (`turnOff`) still removes a policy.
  - **Not covered:** raw signing is not refused on a marked scope; test scopes refuse it anyway (D39), and before a
    live shared scope opens it must be (D915, to confirm).
- **Removal in an open tab.** The vault page inlines the policy at load; `GET /v1/app` also returns the policy in
  force. An open vault auto-signs only under a policy that a `GET /v1/app` confirmed less than 10 s ago
  (`POLICY_FRESH_MS`, D62), re-reading it first when the last check is older (also every 60 s in the background). A
  removed or changed policy, or a failed re-read, sends the request to the popup. So a removal stops auto-signing in
  every open tab within 10 s, plus the API's own read of D1 (no isolate cache on that read). A changed policy counts
  as none until a reload. An auto-sign also needs the consent's own status from that read, `'active'` within 10 s
  (below, "Auto-approve consents on the server", D465, D530–D535). Raw signing is re-read the same way before every raw request (`GET /v1/app` `rawSign`):
  `'off'` refuses raw requests in every open tab within 10 s, and a failed re-read refuses too (fails closed, D68).
- **Never covered**: `hana_signRaw`, `personal_sign`, `stellar_signMessage` (`NEVER_AUTO_APPROVED_KINDS`), EVM
  contract creation, fee-bump and v0 Stellar envelopes, Stellar classic operations other than a listed `changeTrust`,
  contract creation or upload host functions, anything that fails to decode. Stellar account-control operations
  (`stellarAccountControl`, `packages/core/src/decode/stellar.ts`: a `setOptions` that adds, re-weights or removes a
  signer, changes a threshold or the master weight, and `accountMerge`) are refused first, before any other check,
  as `account_control`, and the validator refuses a Stellar section that names classic operations (D110).
- **Validator** (`validateAutoApprovePolicy`, `validate.ts:459`): strict JSON, unknown keys refused at every level,
  `perDayCount` 1..500, `maxConsentMs` ≤ the app's `session_ttl_ms`, safe label and names, selector must equal the
  signature's, `addressArgs` required on an EVM function that takes an address, decoder ids must be shipped (none in
  batch B), and an EVM chain's `maxValueWei` may not be below its `maxFeeWei` (value plus fees counts against it, so
  such a rule could never auto-approve at its fee cap; D69). `addressArgs: 'any'` is refused on value-moving names
  (`isValueMovingFunctionName`, `validate.ts:112`) and execute/multicall-style names (`isExecutionStyleFunctionName`,
  `validate.ts:117`) on both chains. An EVM function with an opaque argument (`policy/opaque.ts`: `bytes`, `string`,
  `bytes20`–`bytes32`, `uint160`/`int160`, at any depth of arrays and tuples) is refused under either rule
  (`validate.ts:359`): it needs a protocol decoder.
- **Matcher** (`matchAutoApprovePolicy`, `match.ts:95`), every check must pass:
  - Opaque arguments are refused under either rule, on every request (defence in depth on EVM, the only check on
    Stellar, where a policy names functions without argument types): Soroban `Bytes`/`BytesN`/`String` at any depth
    of `Vec`/`Map` (`match.ts:165`), ABI values as above (`match.ts:393`), EIP-712 fields of those types.
  - Address rule `'self-or-listed'`: every typed address at any depth (Soroban invocation tree including auth
    entries, ABI-decoded calldata, EIP-712 structs) is the user, a listed contract or a policy `addresses` entry.
    `'any'` skips only this check.
  - Stellar: passphrase listed; fee ≤ `maxFeeStroops`; tx and op sources are the user; footprint operations only on
    listed contracts' data.
  - EVM (`matchEvmTx`, `match.ts:355`): chain listed; `to` and selector listed; calldata decodes against the listed
    signature; max fee (`gasLimit × maxFeePerGas`, or `gasLimit × gasPrice`) ≤ `maxFeeWei` (`fee_too_high`); `value` ≤
    `maxValueWei` (`value_too_high`); `value + max fee` ≤ `maxValueWei` (`value_plus_fee_too_high`); today's
    auto-signed spend + `value + max fee` ≤ `maxValueWeiPerDay` (`daily_value_exceeded`). The recorded spend is `value
    + max fee` (`usage.ts`), an upper bound on what the transaction can take from the native balance.
  - EIP-712: `(verifyingContract, primaryType)` listed for a listed chain.
  - Every match counts against `perDayCount` (UTC day, per device).
- **Consent** ends at `min(grantedAt + maxConsentMs, session expiry)`, logout, `hana_revokeAutoApprove` or "Stop
  auto-approving"; counters live inside the encrypted record.
- **Contract names on the consent screen (D44).** Each policy contract shows "✓ {verified name}" when `(chain,
  address)` is on Hana's verified list (`packages/core/src/verified-contracts.ts`: EVM by `chainId` and address
  compared lowercase, Stellar by passphrase and exact contract ID, and for Stellar on every listed passphrase);
  otherwise "{partner name} · named by {app}". A partner name whose skeleton (NFKC, accents dropped, case folded,
  Cyrillic/Greek/digit look-alikes folded, punctuation removed: `nameSkeleton`) equals a verified name, or contains a
  verified protocol's name, on a contract that isn't that entry is flagged inline ("— not the verified …", "— not a
  verified {protocol} contract") and with a warning at the top (`nameCollision`, `render-consent.ts`). Check marks are
  stripped from partner names, so only Hana's mark shows one. Every contract shows its short address (full one in the
  title) and an explorer link from the same pinned table (none for an unknown chain). The list is built into the popup
  bundle and never read from D1 or the API, so a D1 or API compromise can't verify a contract; an entry is added in a
  code release only after Hana confirms the address from the protocol's official sources, recorded in the entry
  (`test/verified-contracts.test.ts` requires sources, well-formed and unique addresses;
  `packages/sodax/test/verified-contracts.test.ts` checks the Sodax entries against the pinned `@sodax/types`). Journear's
  own demo check-in is listed on each chain where `demo-check-in.ts` pins it, from its checked-in artifact (D854).
  Everything is rendered with `textContent` (`dom.ts`). A verified mark says which contract it is, not that the listed
  functions or limits are safe.
- **The shorter consent window (simpler approvals piece 5, D1058; built; the manifest's
  `approvalWindow.simplerConsent`, on for sandbox-dev since D1070, off in every other env; the schema refuses it, and
  the other two approval-window switches, `true` outside a testnet `local*` or `sandbox*` env,
  `approvalWindowProblems`).** Switched on, the window shows a short main view and today's rows word for word
  under "More details" (`render-consent.ts` `simpleRows`, `technicalRows`). What stays in view, for every policy (a
  test holds each item outside `<details>`, over every fixture and generated policies): the app's name and website, the
  shared-wallet line, the test-app or real-money demo note, both red lines (now before the amber line), the amber line,
  "Until" with the date and "about … from now", "Requests a day", each network's name with "(real money)" or "(test
  network)", the coin amounts each time and a day (EVM) or the fee limit (Stellar), every "Can also send to" address
  whole (it widens "only to you or the programs listed here"; on EVM it also lists each typed-data verifier that isn't
  one of the programs, because `match.ts` `evmAllowed` counts the verifiers as listed addresses: a listed
  `approve(address,uint256)` may name one; the test holds that every address an action may send to is a program's line
  or there, whole), a Stellar network Journear doesn't know with its passphrase (the heading alone can't tell two
  unknown networks apart), every program's name (a program the app named with its
  short address and "Not checked by Journear"; a look-alike's red words), per program the number of actions and, in
  red, how many can send to anyone, the number of signature kinds and of tokens to hold, the note that approvals
  already given keep working, both buttons and the guard's line. What is folded: the app's own label (the app's
  wording, now not directly above "Allow"; the later "Auto-approving under {label} is on." names it), the actions'
  technical names, raw amounts, on EVM the "Most network fee each time" row and the amount rows' ", fees included"
  (the main view's "Most it can send each time" and "a day" are the same limits, `value + max fee`, without those
  words; the fee limit is in view on Stellar only), known networks' passphrases, network numbers, the explorer links,
  D116's full note. A test also holds
  that the fold holds today's rows word for word and in order, so nothing is dropped. **"Tokens: No limit"** is said
  in view on every network because no policy rule caps a token amount: `match.ts` checks `value + max fee`, the fee
  and the count only, and the decoder registry is empty, so a listed `deposit(uint256)` or `approve(address,uint256)`
  moves any amount of the user's tokens (D46); without the row, "0.001 ETH each time" would read as the most the user
  can lose. It is a plain bold row, not red: it is true of every policy, and a red line would turn every window's
  button into "Allow anyway" (piece 3) and teach people to ignore it. The fold is closed at first whatever the policy
  holds (D810: nothing a partner controls decides what is folded) and sits right above the buttons; this page turns
  scroll anchoring off, so opening it moves the buttons down, away from the pointer, and never moves the toggle (an e2e
  test measures that no button is under the pointer after an open or a close). Piece 3's marks stay as built:
  `data-red` on the view, `red-reason` on the first red line, outside the fold. The digest, the policy id check, the
  refusal and the answers are unchanged; with the switch off the HTML is byte for byte as before (golden test).
  Residual: the label is no longer in view (accepted, D1058 answer 5); a token limit in policies is separate work.
- **Residual risk (accepted):** signatures the partner page received under a consent stay usable after it ends or is
  stopped (a transaction until its time bounds, a Soroban authorization until its `signatureExpirationLedger`, typed
  data until its own deadline); the consent screen says so (D116, sweep CORE-3), and a ledger cap on auto-approved
  authorizations waits for a trusted current-ledger source. Within a policy, partner-page XSS can submit allowed
  calls at bad prices to the user's own address; token amounts other than native value aren't capped (D46); names of contracts not on the verified list
  are partner-supplied, labelled "named by {app}" (D44), and a look-alike outside the skeleton's folding (a
  misspelling, another script's look-alikes) isn't flagged; Sodax calls carry intents in opaque bytes and always get
  the popup until a `sodax-intent-v1` decoder exists (D24). Under `'any'`, a value-moving or execute-style function
  with another name (`withdraw(to,…)`, `claim`, `bridge`, `swap(…, recipient)`) can't be recognised by name, and its
  typed addresses aren't checked; only partner-listed contracts and functions are ever auto-approved, and the consent
  screen warns about every `'any'`. A contract that casts a `uint256` (or a Soroban `u256`) argument to an address
  isn't caught: only exactly 160-bit integers are treated as opaque, so that wider integers stay usable as amounts.

## Security sweep of 2026-10-29: core, web, SDK, demo and smoke findings

The sweep of `develop` @ 91609c4 (`security-sweep-hana-id-2026-10-29.md`, kept outside the repo; `.gitignore` ignores `security-sweep-*.md` so a
report copied into a checkout is never committed by accident). Status of the
findings in `packages/core`, `packages/web`, `packages/react`, `packages/sodax`, `apps/demo` and `apps/smoke`, on
branch `fix/sweep-web` (re-verified against `feat/governance` first). The API, scripts, env, contract and watchdog
findings are tracked with their own fixes.

| Finding | Status |
|---|---|
| CORE-1 (Medium) Stellar account-control operations shown as raw XDR | **Fixed** (D110): every operation decoded; red banner and per-operation warning for signer, threshold and master-weight changes and `accountMerge`; never auto-approved |
| AUTH-1 (Medium, with VAUL-5) export window keeps the key with no timeout | **Fixed** (D111): erased 5 min after deriving, at the session's end, or when the vault frame goes away |
| VAUL-1 refused key requests refresh the idle limit | **Fixed** (D112) |
| AUTH-2 app names unfiltered; AUTH-5/CORE-4 filters miss code points | **Fixed** (D118); the admin CLI's write-time check is OPER-11 (scripts) |
| AUTH-3 Tab, Tab, Enter approves | **Fixed** (D113): a keyboard Approve needs 500 ms of focus |
| AUTH-4 auto-translation on the approve and export pages | **Fixed**: `translate="no"` and `notranslate` on every auth page and the key |
| AUTH-6 revealed key in an `aria-live` region | **Fixed** (D111) |
| AUTH-7 export re-auth relies on Google honouring `max_age=0` | **Accepted** (D27), unchanged: with a live Google session one click in the chooser re-authenticates; the 5 min key lifetime (D111) bounds what an unattended window exposes |
| CORE-2 4+4 address display and narrow name-collision check | **Open**: deferred (consent-screen layout and its tests; no signing impact) |
| CORE-3 auto-approved signatures outlive the consent | **Partly fixed** (D116): said on the consent screen; the ledger cap waits for a trusted current-ledger source (API side) |
| CORE-5 looser EIP-712 hasher exported | **Fixed** (D114) |
| CORE-6 base64 decoders accept non-canonical input | **Open**: deferred (no caller depends on uniqueness; a stricter decoder risks breaking stored values) |
| CORE-8 CKD scalar and copies can't be zeroed | **Partly fixed**: the random bytes are zeroed; bigints and noble's copies can't be |
| PART-1 vault frame stays visible after the port dies | **Fixed**: the frame is hidden and `launcher {visible: false}` emitted; the guide says to sandbox third-party iframes |
| PART-2 `eth_sendTransaction` returns the RPC's hash unchecked | **Open**: deferred; the broadcast RPC is documented as trusted for liveness and ordering, and must be https for live apps (D115) |
| PART-3 plaintext http RPC URLs | **Fixed** (D115) |
| PART-4 Sodax EVM adapter switches the shared chain | **Open**: deferred (needs a send queue or chain restore in the adapter, and a chain name on the approval screen) |
| PART-5 `HanaClient` constructor public | **Fixed** (D114) |
| PART-6 `eth_sendRawTransaction` listed as read-only | **Fixed** |
| VAUL-2 clock can go backwards; counters reset | **Fixed** (monotonic clock; usage kept on a backwards day) |
| VAUL-3 consent counters can be rolled back from an old record | **Accepted**: needs write access to the browser profile (the device-compromise model) |
| VAUL-4 shared-mode check doesn't confirm a shared client | **Fixed** (D117) |
| VAUL-6 `ancestorOrigins` beyond the parent unchecked | **Fixed** |
| OPER-10 `spike.html` puts the `error` fragment into `innerHTML` | **Fixed**: state checked first, `textContent` only |

## Known open issues

- **What a party that served a Hana origin can leave in browsers (the page-serving trust root; older than D994,
  written down 2026-12-09 after PR 278's re-check).** Whoever serves `vaultOrigin` or `authOrigin` for a while (a
  taken domain or DNS record, the Cloudflare account, a deploy token) chooses the cache headers of what they serve,
  and can register a service worker. After the origin is back and clean code is deployed, a browser that visited in
  the window may still: show a page of theirs it kept (it does not ask us again; this includes a vault page, which
  loads whatever script they named); be answered by their service worker until the browser replaces or drops it.
  (Until 2026-12-09 a third item stood here: their `vault.js`, one name with no integrity value, running under our
  clean page for as long as their header said. The vault's script is now content-hashed and named with an integrity
  value, so a clean vault page refuses their copy and the asset epoch renames it: "Sign-in speed in the browser",
  "The vault's script".) Nothing in the product ends that at a known time; a user ends it by clearing the two origins' site
  data. What exists: the auth pages' scripts and stylesheet carry integrity values, so a clean page refuses their
  kept copy (not a chunk in Firefox and WebKit), the vault's one module carries one too (refused in every browser),
  and the asset epoch renames every script and stylesheet on both origins (D994, "Sign-in speed in the browser"); the
  playbooks `hana-origin-compromised` and `api-or-cloudflare-compromised` do both and give partners no end time.
  **Two things undo that, so never do either after a compromise:** lowering the asset epoch (the old names come
  back), and rolling the vault Worker back to a build from before 2026-12-09 (such a build serves the tag
  `src="/vault.js"` with no checksum, so a copy another party left at that name runs again in every browser that
  kept it).
  Built on 2026-12-09 (branch `perf/vault-js-kept`): the hashed, integrity-checked vault script this issue listed as
  not designed. Still not designed: a way for the clean origin to make returning browsers drop what they
  kept: a `Clear-Site-Data` answer. As the reviewer of PR 278 sharpened it: it has to be on **every** answer of the
  origin, 404s included, because the request that reaches us may be for anything. `"cache"` drops kept files and
  pages for a browser that asks the origin for something. `"storage"` also ends a service worker they left, and a
  browser's own service-worker update check does ask the origin, so that case is reachable. The cost, plainly: while
  it is served, `"storage"` wipes, for every returning user, what the vault origin stores (the stored sign-in, pins,
  device tickets) and the auth origin's storage, so everyone signs in again; it must therefore be time-limited, not
  left on. It reaches no browser that asks the origin for nothing (a kept page that loads only kept files). For the
  Tech Lead to weigh before mainnet.
- **NEAR's Ed25519 check accepts small-order keys: fixed in the v5 build, live once the v5 upgrade runs (D987; found
  2026-12-08, approved by the Tech Lead the same day).** The runtime's `env::ed25519_verify` (sandbox nearcore 2.13.4,
  and near-sdk's unit-test mock) accepts the identity point `01 00…00` as a public key with the trivial signature (R =
  the identity, S = 0) for **any** message, and two non-canonical encodings of it as well; it refuses S + L. Under a
  key of order 2, 4 or 8 the same signature verifies for 1 message in 2, 4 or 8, which an attacker can grind for
  (varying a free argument such as the app key), so every key on the list below was usable on v4, hence the full
  list. The v4
  contract sandbox-dev runs checks every session-key signature with it alone, so a session opened with such a key
  passes `create_session`'s proof of possession and `derive_key` with a signature anyone can make (sandbox test
  `small_order_and_non_canonical_session_keys_are_refused_and_were_accepted_by_v4` shows it on the v4 build). Reach:
  opening such a session needs a token whose nonce commits to that key. A client bug can't realistically produce one:
  a WebCrypto Ed25519 key is never small-order, and corrupted public-key bytes would fail the vault's own signature
  (the proof of possession is checked by the contract). So whoever opens one did it on purpose, and anyone who can do
  that holds a token and could already open a normal session with a key of their own and take the wallet's key; this
  gives them nothing more. **The real extra harm is to everyone else watching:** once such a session is open, any
  third party who reads it on chain can spend its remaining uses (a `derive_key` with an app key of their own
  choosing gets the wallet's key encrypted to them). Low severity, pre-existing (confirmed by PR 244's review). **The
  fix (v5):** the contract refuses the eight small-order points, the two x = 0 points with the sign bit set and any
  encoding with y ≥ p, as a session key where a session is opened and wherever its signature is checked, and as an
  Ed25519 updater key (`Session key is small-order or not canonical`, `Updater key is small-order or not canonical`);
  the TypeScript check refuses the same keys (`isWeakEd25519PublicKey`). Until the upgrade runs, sandbox-dev is
  exposed as above; the runbook checks before it that no stored session or updater key is one of these (a stored one
  becomes unusable at the upgrade either way).
- **An EVM sponsorship billing record a CHECK refuses is skipped silently (not live).** Its three statements
  (`apps/api/src/evm/sponsor-billing.ts`) keep `INSERT OR IGNORE`, which also covers the per-send unique indexes, and
  run in one D1 batch with the send's move to its outcome: turned into an error, a refused record would leave the
  send unsettled and counted in flight, which holds back the app's sponsored sends, so it is left for the Tech Lead to
  decide (look the record up after the batch and alert, as the NEAR relay's billing does, or let the settlement
  fail). Until then a send whose figures break a CHECK settles with no billing record and nothing says so.
- **NEAR delegate actions of test apps can be replayed on mainnet about a year later (D726, D729).** A DelegateAction
  names no network: nearcore runs it on any network whose own height H has nonce < H × 10^6 and H ≤ max_block_height,
  if the sender's key there has a lower nonce. Hana's bounds (nonce > (h − 10,000) × 10^6, max_block_height ≤ h +
  10,000, h = testnet's height at signing) pin that to a fixed window of at most 20,000 blocks (about 700 with
  `nearDelegateNonce` and a 600-block expiry). Mainnet was ~53.2 M blocks behind testnet on 2026-11-11 (224.0 M vs
  277.2 M) and grows at the same ~1.7 blocks/s, so it passes through the window about 361 days after signing.
  Preconditions for a replay then: someone kept the signed action (the test app's page can), the user's implicit
  account exists on mainnet with that key (anyone can create it with a transfer) and a lower nonce, and someone pays
  the gas. What it could do is limited by the test-app rule (`nearTestAppDelegateProblem`): only FunctionCall and
  Transfer, only to `*.testnet` accounts other than the user's own. `testnet` doesn't exist on mainnet (checked
  2026-11-11) and, being under 32 characters, can be created there only by the `registrar` account (NEAR's governance);
  `x.testnet` only by `testnet`. So a replayed call or transfer reaches a missing account and fails (its NEAR, the
  relayer's, is refunded to the user). Residual exposure: if `registrar` ever created `testnet` on mainnet and a
  contract appeared at the receiver, a zero-deposit call in the user's name; accepted for test apps, whose addresses
  must never hold mainnet funds (the guide and the partner page say so). Not built, considered: a mainnet RPC read
  that the key doesn't exist there (TOCTOU: the account can be created after signing, and the vault has no mainnet
  RPC). A live app's delegate action, and any NEP-413 message, is valid wherever the account has the key; the popup
  says so, and a live app's binding is a mainnet-readiness decision (row 1.21).

Status: **fixed** (a), (b), (c), (d), (f), (g), (n), (r) ((r) live on sandbox-dev); **fixed in code** (h) (the keys on chain change at each env's next `deploy-contract`); **fixed on sandbox-dev** (e) (the governance contract and watchdog run there
since 2026-10-30; mainnet ships with them once its delay, council and watchdog account are set up: D80, D81, D86);
**accepted** (k), (m), (p), (s) (testnet only; open before mainnet), and the residual risks named under (b)–(d) and
"Auto-approve policies"; **fixed for the CLI** (i); **open** (j) (sandbox-dev only; production envs
need D38's two domains), (l) (pre-mainnet: the identity token's KMS signer; the JWKS pin check is built as detection only, D210), (o) and (q) (the mainnet demo's, D428). The 2026-10-29 security sweep's items in the API, tooling and CI: "Security sweep
2026-10-29" below.

**(a) Unlock and touch don't re-check the app's current settings. Fixed.** Unlock and touch now read the app's
settings: `persistence = 'none'` revokes the share (`410 share_revoked`), and the share ends at `min(abs_expires_at,
created_at + current session_ttl_ms)` (`410 share_expired`, stored expiry lowered); the counter `UPDATE` applies both
rules in the same statement, so a change made after the first read still holds (`apps/api/src/vault/endpoints.ts`
`settingsRefusal`, `shares.ts` `advanceShare`; tests in `apps/api/test/vault.test.ts` "unlock and touch follow the
app's current settings"). As found:
- An app switched to `persistence = 'none'` keeps unlocking existing shares until each expires (up to 23 h 50 min).
  Only share creation checks `persistence` (`endpoints.ts:194`).
- `abs_expires_at` is fixed at creation (`endpoints.ts:216`); a lowered `session_ttl_ms` doesn't shorten live
  shares. `idle_until` does follow the current `idle_ttl_ms` on each slide (`apps/api/src/vault/shares.ts:104`), but
  stays capped by the old `abs_expires_at`.

**(b) EVM max fee isn't counted in the value limits.** Fixed (D37). Besides the per-transaction fee cap
(`fee_too_high`), the matcher counts `value + max fee` against `maxValueWei` (`value_plus_fee_too_high`) and against
`maxValueWeiPerDay`, and records `value + max fee` as the day's spend (`packages/core/src/policy/match.ts:405`,
`usage.ts`). Fees can no longer be burnt on top of `maxValueWeiPerDay`. What remains: the recorded spend is the
maximum fee, not the fee actually paid, so the daily limit is conservative; and a policy whose `maxValueWei` is below
the fees its calls pay (`"0"` included) never auto-approves an EVM transaction; the validator refuses `maxValueWei <
maxFeeWei` (`validate.ts`, D69), and the consent screen labels the limits "Maximum value plus network fees".

**(c) The `addressArgs: 'any'` denylist is weak.** Fixed as far as a validator can (D37). `'any'` is now also refused
on EVM functions with an opaque argument (`multicall(bytes[])`, `execute(address,uint256,bytes)`,
`aggregate((address,bytes)[])`, routers with a `bytes` path) and on execute/multicall/aggregate/delegatecall/call/
batch/invoke/relay/upgrade-style names on both chains (`isExecutionStyleFunctionName`, `validate.ts:117`); such
functions need a protocol decoder. Because a Stellar policy names functions without argument types, the matcher
refuses Soroban `Bytes`/`BytesN`/`String` arguments under `'any'` as under `'self-or-listed'` (`match.ts:165`), and on
EVM it refuses opaque values under `'any'` too, as defence in depth (`match.ts:393`). Residual risk (accepted, see
"Auto-approve policies"): a value-moving or execute-style function under a name the lists don't cover
(`withdraw(to,…)`, `redeem`, `claim`, `bridge`, `swap(…, recipient)`) still passes with `'any'`, and its typed address
arguments are not checked; only partner-listed contracts are ever auto-approved, and the consent screen warns about
each `'any'`.

**(d) 160-bit integers aren't treated as opaque under `'self-or-listed'`.** Fixed (D37, D63).
`isOpaqueToAddressRule` and `isOpaqueAbiValue` (`packages/core/src/policy/opaque.ts`) treat any integer exactly 160
bits wide (`uint160`, `int160`) as opaque, at any depth, in calldata (validator and matcher) and in EIP-712 fields.
Soroban has no 160-bit integer type, so the Soroban check is unchanged. Wider integers (`uint256` and the like) stay
allowed as amounts. Residual risk: a contract that casts a `uint256` (or a Soroban `u256`) argument to an address
isn't caught. Side effect: Permit2 typed data (`PermitDetails.amount` is `uint160`) and calls with a `uint160`
argument (Uniswap v3 `sqrtPriceLimitX96`) can no longer be auto-approved; they need a decoder.

Other issues and doubts found while verifying:

**(e) Issuer keys are a hot path to every user's key. Fixed by the governance contract (D33, D80–D86): built, and
deployed on sandbox-dev 2026-10-30 (migration, council DAO owner, watchdog, forged-key and pause drills); mainnet ships
with it. The text below is the original analysis.** `KEYS_UPDATER_KEY` is a
Worker secret that can call `set_issuer_key` (`apps/api/src/issuer-keys.ts`), and the owner account can too. Either
can add an RSA key, mint a "Google" token for any `sub`, and derive any user's key in any scope. The contract
account's full-access key can upgrade the contract (no lock). `docs/contract-interface.md` already calls the owner and
contract account total control; the point here is that one of those powers sits in the API Worker's secrets. Confirmed
plan (D33; built, and deployed on sandbox-dev 2026-10-30), specified in `docs/governance-spec.md` and confirmed by the user on 2026-10-29 (D80–D86):

- Delays (D80): a newly posted issuer key waits `issuer_key_delay_ms` (mainnet 2 h, provisional until Google's lead
  time is measured with `admin issuer-keys:lead-times`); upgrades, owner transfer and surplus withdrawals wait
  `governance_delay_ms` (mainnet 72 h). Emergencies are handled by pause, not short delays. Outside dev envs
  `deploy-contract` refuses an issuer-key delay below the security bound 3·(W + T) = 18 min (below it a stolen updater
  key proposes and executes a forged key before the watchdog's first run) and a governance delay below 24 h (mainnet
  72 h). sandbox-dev's 2 min / 60 s deliberately violate them for fast drills (D80) and warn.
- Owner (D81): a Sputnik DAO v2 council, 2-of-3 for every proposal kind; on mainnet the two founders' Ledgers and an
  offline backup key neither founder can reach alone. The DAO's code hash alone doesn't prove that: `deploy-contract`
  checks its `get_policy` against the manifest's council before an owner transfer and on every run once the DAO owns
  the contract, and the watchdog alerts critical on any later change of the owner DAO's policy or code (a
  `ChangePolicy`, `AddMember` or `RemoveMember`).
- Guided upgrades (D991; `scripts/lib/contract-upgrade.ts`, sandbox envs only, testnet only): `contract:prepare` builds
  and reads only; `contract:propose`, `contract:approve` and `contract:execute` each send one transaction after the env
  name is typed, and refuse without a terminal (no `--yes`). They add no power: the same council votes, the same
  governance delay, the same keys read by the same code (`loadMemberKey`, `loadLegacyCredential`) at signing time. A
  run casts at most one vote, as the member named with `--member` (required; no default, no `--approve-with`, a repeated
  flag refused). All three refuse unless the checkout is the recorded commit, clean, with the recorded wasm, and the DAO
  is the pinned code with the manifest's 2-of-3 policy, and refuse while another build is pending. `propose` and
  `approve` also refuse while another upgrade proposal is open; `approve` refuses unless the proposal is exactly one
  `propose_upgrade(<the recorded hash>)` call on the signer with the scripts' gas, no deposit and their description
  prefix, open, and not yet voted on by that member. `execute` refuses unless this build is the pending upgrade and the
  wait is over by the chain's clock, and sends the bytes it hashed just before. The build deletes any wasm an earlier
  build left and refuses `CARGO_TARGET_DIR`/`CARGO_BUILD_TARGET_DIR`, so an old file is never recorded as this commit's.
  What it does not give: an independent check of the code (on sandbox-dev the approver checks against the proposer's own
  record and wasm on the same machine; on another machine the non-reproducible build gives another hash, the approval
  is refused, and `admin owner:vote` checks no code); a vote tied on chain to the checked content (the pinned Sputnik's
  `act_proposal(id, action, memo)` takes no proposal kind, so one RPC, the env's `rpc`, is trusted for the proposal;
  its content can't change after it is added); and proof that a person answered (the check is `process.stdin.isTTY`,
  which stops accidents, not a pseudo-terminal wrapper). On sandbox-dev every council key is on one machine, so two
  different people approving is a rule the people keep, not one the tool can check (`operations.md` "Upgrading the
  contract", "Four eyes").
- Watchdog (D82, D86): its own service, key and Cloudflare account. It cancels a pending key Google doesn't publish,
  deletes the updater key that proposed one (not when it is Google's own material from the last 24 h, a retirement race:
  D153), and pauses only when such a key is active on chain; everything else is
  alert-only. An updater Add of a kid no fetch of the watchdog ever listed (Google's new key seen first by the API
  cron's edge, or a forgery) waits until min(proposed + 6 h, executable − 18 min) with an `unseen_key_change` warning
  before that cancel and deletion (D432): the cancel still lands 3·(W + T) before anyone may execute it, a forged key
  can only leave the wait by being cancelled (only Google's JWKS listing the same material confirms it), and the
  stolen updater key's extra time (mainnet: up to 1 h 42 min) buys more forged proposals, each cancelled by its own
  deadline and all of them once one is judged forged, and removals, which page at once as before. No grace when the
  watchdog can't act, for owner proposals, once a run finds the updater forging, or with a delay ≤ 18 min. The owner unpauses at once. Pause stops derivation and every token path, never governance. Built in
  `apps/watchdog`, deployed on sandbox-dev 2026-10-30. Pause stops derivation only for as long as it lasts:
  sessions a forged key opened before the pause would derive again after it (up to 24 h, any `max_uses`), so the
  runbook raises the owner's session floor (`set_sessions_valid_from_ms`) past the pause before unpausing, which
  retires every older session. Scope changes proposed with a forged key's owner tokens or client proofs can't be
  cancelled by OIDC owners while paused, so each unpause gives every pending change a full `change_delay_ms` again
  (`changes_unlock_floor_ms`) before anyone may execute it. *Review follow-ups (branch `gov/followups`):* a key change
  waits `governance_delay_ms` while no watchdog **may confirm** yet, not only while there is none, so a compromised
  owner adding its own fresh watchdog to an empty list gains nothing for `governance_delay_ms`; a watchdog can delete
  only updater keys whose `AddKey` the contract saw succeed (`pending_updater_keys` until then), so it can never delete a
  key that was already on the account with another permission (e.g. a full-access key); the watchdog cancels any change
  the updater proposes for a provider other than Google (the updater only serves Google) and deletes the updater keys;
  it re-reads the chain when its cancel finds the change gone and pages `protective_action_failed` if the forged change
  was executed instead (then pauses in the same run); it alerts critical on the owner's immediate `remove_issuer_key`
  and `set_issuer` (no pending state to see); and every on-chain string in an alert (kid, provider, proposer) goes
  through an allow-list or an escaped form, with header-safe titles and Slack-escaped text, so a hostile kid can't
  break a page, inject headers or `<!channel>`.
- Watchdog and the email issuer (email login, `docs/email-login-spec.md` "Watchdog", D190–D193; batch 5,
  deployed on sandbox-dev 2026-11-02, where the v2 contract has no email issuer yet): self-issued keys have no outside JWKS, so the watchdog trusts only the pins in
  its own manifest (`watchdog.pinnedIssuerKeys.email`, set on its own account: a pin change is the operator's
  redeploy, outside Hana's main account). A pending email key whose RFC 7638 thumbprint isn't pinned for its signer
  (or whose kid isn't that thumbprint) is cancelled; an active one pauses and deletes every updater key, also at the
  first run; it never confirms an email key (the contract refuses too). No pins means nothing is pinned, never "not
  checked" (D190); unreadable pins page `pins_invalid`, and unhashable on-chain key material fails closed.
  `get_issuer("email")` / `get_self_issued("email")` against the pins (D191): a **weaker** policy pauses with a
  critical alert: a lower `required`, an unpinned signer, active keys with no policy, or an overlap with the previous
  policy longer than the contract's 10 minutes plus one run (a `migrate` setting a long overlap to a weaker previous
  policy would otherwise keep, say, 1-of-1 tokens valid indefinitely; `get_self_issued` shows only the overlap's end,
  not the previous policy, so its length is what the watchdog can judge). An email issuer nobody pinned is critical
  without a pause. Differences a planned change passes through and that aren't weaker (a pinned signer not in the
  policy yet, the `set_issuer` → `mark_self_issued` gap, a higher `required` on chain, a normal-length overlap) are a
  warning, and every overlap is reported. So a compromised owner DAO can't install its own email key, and an upgrade
  weakening the policy is paused on as it executes (it was already public and alerted for `governance_delay_ms`).
  Hana's published email JWKS is compared with the pins as a warning only (Hana controls it), and is read only after
  every protective step, the alert delivery, the heartbeat, the run record and the lock release, with its body
  capped: Hana's API can't stall the watchdog's cancel or pause, or hold its lock (D86). Every third-party answer
  the watchdog parses (RPC, both JWKS) is size-capped. The **use of Hana's real key** by a compromised issuer isn't
  prevented on chain at 1-of-1. Takeovers by linking are counted there (D200): the watchdog reads `get_link_stats()`
  with the chain each run (current and previous hour, so nothing falls between runs) and pages
  `link_threshold_reached`; half the total threshold warns, a threshold raise is a critical governance change. These
  are alarms, not limits: the links went through. Logins into email-rooted wallets, or Google wallets that already
  have an email member, need no link and aren't seen; custody is their defence (D121). No third party is involved (the FastNear indexer scan of D192 is gone). A v2 contract
  reads as "no email issuer", and as "no link stats".
- Watchdog and the partner identity token (D210–D214; on sandbox-dev since 2026-11-02): Hana's identity
  JWKS is served by Hana's Cloudflare account, so the watchdog pins the keys' RFC 7638 thumbprints in its own manifest
  block (`watchdog.pinnedIdentityKeys`, a redeploy on its own account to change; no pins = nothing pinned) and reads
  the JWKS and the discovery document every run, after every protective step, with bodies capped and no redirect
  followed, over the public internet on every env (`global_fetch_strictly_public`, D1067: on an account it shares
  with the API it reads the public URL as partners do, not Cloudflare's same-account error 1042 or, for a same-zone
  URL that a Worker route serves, the zone's origin past that Worker and the zone's security settings; a service binding was rejected for the same reason). A sustained fetch
  failure records only its reason (a status, Cloudflare's error code digits, or a capped printable error message),
  never a body or a header value. Each key is judged by its material, never its kid, and only the public members are allowed. Unpinned keys,
  private members, a wrong `issuer` or `jwks_uri`, and any answer that can't be judged (a redirect, padding, not JSON,
  duplicate members, the wrong shape, 3 failed fetches) are critical, so content can't be shaped to downgrade a
  finding; nothing is paused (partners verify the token; the contract never holds or accepts an identity key: it
  stores RSA keys only). The schema refuses a manifest that publishes an unpinned key, and `identity-key` pins with
  `next` and unpins with `retire`, so a retired, possibly leaked key can't be republished silently.
  **Detection against a non-cloaking attacker only.** Whoever controls Hana's Cloudflare account can recognise the
  watchdog's fetches (Cloudflare's network, the watchdog's Worker) and serve them a clean JWKS while partners get
  another, or publish a key between two runs. A scheduled GitHub Actions probe (`scripts/identity-probe.ts`, every
  15 min, same rules, no secrets) reads from outside Cloudflare like a partner's `jose` verifier, which narrows the
  first; neither stops an attacker who singles out partners' traffic or times the key. Residual: partners that trust
  the JWKS URL can accept a forged key without Hana being alerted. Partner-side thumbprint pinning
  (`docs/integration.md`, the recommended default for anything of value) is the only prevention.
- Monitoring (D83): every watchdog check, action and alert surfaces in the admin portal's "Security & monitoring"
  view (a standing rule for future checks; built in C14, on sandbox-dev with the admin Worker: `apps/admin/test/monitoring.test.ts` fails when
  a watchdog check id has no portal rendering or an alert kind no playbook link); the watchdog sends its own alerts, so a compromised Hana Cloudflare
  account can't silence them.
- Alerts (D85): critical (paging app + Slack + email to both founders, re-sent every 15 min until acknowledged),
  warning (Slack + email), info (portal + daily digest). Every upgrade proposal is critical; no independent upgrade
  guardian at launch (D84).
- Signer full-access key: removed on staging and mainnet (mainnet: deleted in the creation batch); kept on sandbox-dev
  for speed (D86). Mainnet upgrades need a reproducible build with its hash published first (D86).
- Lead-time measurement (running): the API records when each Google kid first appears in the JWKS (every 15 min),
  when a token signed with it first arrives, and when it leaves the JWKS (D1 `issuer_key_observations`, migration
  0004, `apps/api/src/key-observations.ts`; kids and timestamps only); `admin <env> issuer-keys:lead-times --remote`
  prints the lead times (`docs/operations.md` "Issuer key lead times"). It changes nothing the contract trusts.

**(f) The API serves a stored auto-approve policy unvalidated. Fixed.** `effectiveSettings` serves a stored policy
only if `parseAutoApprovePolicy` accepts it against the app's `session_ttl_ms`, and logs `auto_approve_policy_invalid`
otherwise (`apps/api/src/vault/settings.ts`); `admin app:settings` validates before writing. As found: at 14e6fc3,
`effectiveSettings` only checked that the policy was a JSON object and the vault page inlined it. A bare D1 write can
still set a policy without the pending delay (see "What a compromise gives", D1); the vault validates again
(`validateAutoApprovePolicy`, `packages/web/src/vault/config.ts`), and the user must accept the `policyId`.

**(g) Replays across isolates still reach the chain. Fixed (D455).** A session's requests (`/v1/derive`,
`/v1/sessions/revoke`, `/v1/login`, `/v1/sessions`) now go through the relayer key chosen by their session key
(`relayer-pool.ts` `claimKeyIndex`, an HMAC under the pool's secret, D455's note: a client can no longer choose the key by grinding session keys), so every copy of one signed request meets at one Durable Object from any isolate; a relay that did not execute on that key moves to the next one once, with the same claim, so a bad key no longer strands its sessions.
It holds a copy while the original is in flight, refuses it once the original succeeded (`already_relayed`, answered
as `409 counter_used` or `409 session_exists`, no transaction) and relays it when the original failed, since that one
may still succeed. A claim is the session key, the session's expiry and the counter, so a new session of the same key
isn't refused. What it doesn't cover: a success is remembered in memory for 30 s (`CLAIM_MEMORY_MS`), past the API's
10 s session cache, and an evicted or redeployed object forgets it; a copy then fails on chain as before (~2.2 Tgas,
only when no isolate's pre-check catches it). Replaying a request costs an attacker a Worker request and costs Hana
only that gas, so a best-effort check is enough. Cost: nothing new (no extra class, cron or storage; one extra object
call on a relay that failed on its key). Concentration: each session's requests stay on its key (at most the contract's
`MAX_USES` per session); a client that opens sessions learns each one's key only afterwards, and can't choose it.

**(h) Allowlists are wider than the API's use. Fixed in code (D456); the keys on chain change at each env's next
`deploy-contract`.** `prune_sessions` (session pool) and `register_scope` and `apply_pending_config` (owner pool) are
out of `POOL_METHODS` and the deploy list: no endpoint relays them, the first and last can be called by anyone from
their own account, and `register_scope` needs public registration, which is off. It had been folded into batch B's
allowlist step, which never ran: state 2 waits on removing the split path (`/v1/sessions`, still the vault's fallback).
`deploy-contract` swaps a key whose permission differs in one transaction per pool, so sandbox-dev's relayer keys narrow
with no outage (`docs/operations.md` "Narrowing the relayer keys", D456's note); a new env gets the narrow keys from the start.

**(i) The 20-origin cap is enforced only by the vault page. Fixed for the CLI (batch C3).** `admin app:create` and
`app:origins:add` refuse more than 20 active-or-pending origins per app (`MAX_APP_ORIGINS`, `@hana-id/console-core`);
`AdminRpc.addOrigins` (batch C5) and `ConsoleRpc.changeOrigins` (batch C6, counting the removes sent with the adds)
apply the same cap. A direct D1 write can still exceed it; the vault page then answers
403 `too_many_origins` (availability, not safety).

**(j) sandbox-dev's two Hana origins are one site. Open (sandbox-dev only; outside dev envs the schema refuses a
same-site pair).** `hana-id-vault-sandbox-dev.tingtc.workers.dev` and `hana-id-auth-sandbox-dev.tingtc.workers.dev`
share the registrable domain `tingtc.workers.dev`; the schema allows this only in dev envs
(`packages/env/src/schema.ts:117`). The same exemption lets a dev env on Custom Domains put the vault, the pages and
the API under one registrable domain (`vault.`, `auth.`, `api.id-dev.hanawallet.io`, D404); there no Hana Worker may
set a cookie for the whole domain. Production envs must use two registrable domains (D38): the schema refuses that
layout under a non-dev name (`packages/env/src/cloudflare.test.ts`). Why: Chrome/Edge and
Firefox desktop always put different sites in different processes, so a renderer bug triggered by content the auth
popup shows (transactions, messages, app names) can't reach the vault's PRK. Not guaranteed on Chrome Android (partial
Site Isolation, ≥ 2 GB RAM) or WebKit (Safari, every iOS browser), where the vault iframe may also share a process
with the partner page; there, short unlock windows and zeroing PRK are the mitigation.

**(k) The approval digest binds no network for messages, typed data and raw requests. Accepted** by the user
(2026-10-28, `docs/decisions.md` D35): `contextString` is `''` for those kinds (`approval.ts` header,
`approvalContextString`). Typed data carries its chain in its domain; messages and raw requests name no network, and
the approve popup now says "This signature isn't tied to one network." on them (reworded by D886: "Your signature
counts on every network, real-money ones included. Sign only if you agree with what the message says."). Since D1007
piece 1 (2026-12-10, the Tech Lead's decision 7) a message Journear reads says in view "Read all of this. Sign only if you
agree. It counts everywhere, not only in {App}." (the last sentence from the security review of PR 300: a live app's user
is told in view that the signature is not tied to this app; the app named as every sentence names it, "this app" when no
name is shown) and its fold says "Your signature counts on every network, real-money
ones included."; a test app's note keeps its caution in view in the same box ("Read all of this. Sign only if you agree. This is a test app, but your signature counts with
real money too. Don't keep real money here.", with the real-money demo on "… Keep only small amounts here."), as the security review of PR 232 requires. A message it can't read and raw signing keep their notes
in view, unchanged.

**(m) The wallet record and an approved raw EVM signature. Accepted** (D311, as D179's residual). A raw EVM request is
any 32-byte digest, so a user who approves a raw EVM signature (the popup's red "can authorize any transaction"
warning) over a digest an attacker computed from the attacker's own session and path lets the attacker list that
user's EVM address under the attacker's own user in the wallet directory. It can't be prevented by any ECDSA proof
(the vault refuses its own session's record digest, the only one it can know); the approval already gives the
attacker the wallet; raw signing is off by default, a guarded change, never auto-approved and refused for test apps.
The false row is only under the attacker's own user, never another user's; `sharedWith` and the CLI's warning show an
address listed under more than one user, and neither staff nor partners may treat a listed address as proof of who
owns it. A BIP-340 proof with the same key was rejected (unproven joint security of ECDSA and Schnorr on one key).

**(n) The wallet record didn't bind the address to the session's holder. Fixed** (2026-11-04, security review,
MEDIUM; branch `feat/user-id-identity-sub`, before any deploy). `POST /v1/wallets/record` checked each address's own
signature and that the named session was live on the named path, but not who held the session: a session public key
is public (`get_session`), so anyone could sign a statement with their own Stellar or EVM key naming a victim's live
session and path and get their address listed as the victim's wallet. The request now also needs the session key's
signature over the whole body (D311, D313 amended; "Wallet directory" in the API's invariants). Not to be confused
with (m), which needs the victim's own approval and only ever lists a row under the attacker's own user.

**(o) The mainnet demo puts real funds behind testnet custody. Open, by design (D428; dev envs only).** A demo app's
users hold real funds on Base and Stellar at addresses whose keys the testnet MPC derives; the per-transaction cap
($9.99) and the popup bound what a page can take per request, not what the MPC's operators (or a compromise of the
testnet MPC) can take, which is everything at the address. Mitigations: the balance warning above $10, the demo only
in dev envs and only by staff, and key export. Remove the switch from every app when the Sodax demo ends.

**(p) Mainnet demo usage events are the vault's word. Accepted** (D429, as fixed after the security review of 2026-11-06).
`POST /v1/mainnet-demo/events` takes a report only with the session key's signature over it, the address's own wallet
proof for that session and app, a live session on chain and a fresh single-use proof, and stores the session's user;
so nobody can forge a report for another user or address. It still can't check that the signature itself happened:
a user's own vault (or devtools on it) could report signatures that weren't made, for their own wallet only; the rows
are rate-limited (120 per app per hour), labelled "reported by the vault" and acted on by nothing.

**(q) The mainnet demo's price table can be wrong. Open (to confirm, D429, D1066).** The prices are set well above the
market (re-reviewed 2026-12-14: ETH 5.5×, XLM 8.1×, EURC +25%, USDC +5%) and expire on 2027-01-28; if the market rose past them before then, the cap would let more than
$9.99 through per transaction (by the ratio). Review them against a live source before each demo (`docs/operations.md`
"Reviewing the prices").

**(s) The NEAR relay pays for anyone holding a publishable key while `requireKnownAccount` is off. Accepted on testnet only, open before mainnet (D735).** With the setting on (the default, sandbox-dev included) only accounts the wallet directory holds for one user of the app's scope are served, and every spend is bounded per directory user. Off (testnet only), anyone with an app's public key can activate fresh implicit accounts and relay zero-deposit calls to the allowlisted contracts from keys they make up, bounded by the per-IP, per-sender, per-app and env-wide limits and the NEAR budgets ("The NEAR meta-transaction relay"). With it on, sybil users with real sessions remain, bounded by the per-app and env budgets (about 18 users fill an app's day on sandbox-dev). Before mainnet: who pays and the budgets (readiness 1.21).

**(t) The `key_exported` row is best effort. Open, decision needed before mainnet (readiness 1.23, D781).** The export window's `/v1/login` and a Home derive write it with `inBackground` after the answer is built (`waitUntil`, errors swallowed): the key can reach the page before the row exists; a failed insert, or an env missing `USER_ID_KEY` or `IDENTITY_SUB_KEY`, is logged `key_export_unrecorded` (warn, request id only) and never retried; and when the API's answer is lost or it fails after the relay, the page recovers the outcome from NEAR (D581) and shows the key while the API wrote no row. So staff's "Key exports" list can miss an export; it is never written for a derive that didn't happen. The same for every chain; older than NEAR. Options: await the insert before the 200 (a D1 outage then fails exports), or keep best effort and alert on `key_export_unrecorded`.

**(u) Sodax can change its programs at any time, with no notice. Open (Sodax's design; watched by a person-run check,
not prevented).** Read from the chain on 2026-12-15 by `check-reviewed-programs`, two public providers per network
agreeing (values in `scripts/lib/reviewed-programs-record.ts`, `docs/operations.md` "Sodax upgrade watch"):
- Sonic's Intents, Hub Asset Manager and Hub Wallet Factory and Base's Asset Manager, the programs every Sodax deposit
  the mainnet demo signs goes through, are upgradeable proxies (UUPS). Their owner is a Safe (v1.4.1) needing **3 of
  4** signatures, the same four signers on Sonic and on Base, no module and no guard. **No timelock** sits between the
  Safe and the programs: three signatures replace a program's code in one transaction, effective at once.
- Stellar's Asset Manager (`CCGF…HCJ3`, a Soroban contract) stores as its `Admin` an account whose own key has weight
  0 and whose three signers of weight 1 meet thresholds of 2: **2 of 3**, no timelock seen. That this `Admin` is what
  can replace the contract's Wasm is assumed, not confirmed (no public source).
- What it gives: after an upgrade the same request bytes can do something else (send the deposit elsewhere, let
  anyone fill an intent), and the window would read them exactly as before. The owner can also choose which solvers
  fill and add spoke chains; those are not watched, nor the Stellar contract's `Connection`, `Executor` and `RateLimit`
  settings.
- What exists: `check-reviewed-programs <env>` (also `deploy-check <env> --only reviewed-programs`) compares the
  implementation, code hashes, owner and the Safe's signers, modules, guard and fallback handler (EVM) and the Wasm
  hash and admin's signers (Stellar) with the record, read-only, after checking that both providers are fresh and
  close to each other; any difference, a disagreement, a stale or lagging provider or an empty answer fails, and the runbook says to switch the
  reviewed calls off (simpler approvals piece 6's `approvalWindow.reviewedPrograms`, once built) until a re-review. It
  detects only when someone runs it; nothing alerts by itself until a watchdog probe exists. Not known (asked of
  Sodax, S4): who the signers are, and whether upgrades are announced.

**(r) The mainnet demo's USDC bridge didn't bind the spoke `to` (the hub wallet). Fixed, live on sandbox-dev (D476; security review of 2026-11-09, High).** A compromised page on the allowed app could build a correct bridge with the user's own recipient and set `to` to another hub wallet: the funds are delivered there first, and the popup still showed the user's own recipient. `checkBridgeCalls` now requires `to` to be exactly the signing address's own hub wallet, computed offline (`sodaxHubWallet`, the same maths in the vault and the popup, no network read at signing), so the vault refuses before any popup and the popup names a recipient only once the hub wallet is verified. Tests: `packages/core/test/mainnet-demo.test.ts` (the factory's own answers as vectors; empty, wrong length, another user's, the wrong chain's relay id, both directions and both modes), `packages/web/test/vault/mainnet-demo.test.ts`, `packages/web/test/auth/approve-page.test.ts`. Residual: the formula is what the factory's UUPS implementation `0x0b45be992010f95d428c03cc67751827ed65cf9a` computes on 2026-11-09; the owner can upgrade it, and a change that alters the derivation makes bridges refused until the formula is reviewed and rebuilt (fail closed). The check proves the address, not the wallet's code. Extended to swaps and plain deposits (from `fix/demo-swap-hub-wallet`, live on sandbox-dev, D492): the check now sits in `checkSodaxHubCalls` and covers every Sodax deposit, so a factory upgrade that changes the derivation refuses them all. A swap's intent is bound with it: creator, source, destination, solver, data and output asset (D492), closing the spec's R5 for where a swap's output goes. Still open: the intent's minimum output isn't enforced, so a compromised page can set it to almost nothing and a filler could take the deposit for dust, bounded by the $9.99 cap. The popup shows the minimum, so the user can see it before approving.

**(l) Identity token: testnet signing key. Open (pre-mainnet).** Build steps 1–4 sign with
a Worker-secret P-256 key (`IDENTITY_SIGNING_KEY`): anyone who can read the API Worker's secrets once can forge any
user's identity at every partner until the key is removed from the JWKS. Step 7's code is built (branch
`feat/identity-token-7`, D215–D219): the AWS KMS signer, the manifest's `aws-kms` signer and the `identity-key kms-*`
commands, tested against a fake KMS. Still open before mainnet: the AWS account's keys, IAM user and policies,
CloudTrail and alarms, and the hourly reconciliation of `Sign` events against `identity_issuance_hourly` (not built;
`docs/operations.md` "Identity token keys on AWS KMS"). A KMS credential still lets its holder forge tokens until it is
revoked; KMS makes the key unexportable and every signature visible, not misuse impossible. `gen` and the schema
already refuse a Worker-secret key outside testnet. Step 8 is built (branch `feat/identity-token-8`, D210–D214): the
watchdog pages critical for an unpinned or private key in the JWKS and a wrong discovery `issuer` or `jwks_uri`, an
answer it can't judge, and an identity key's thumbprint as an issuer kid on chain; it never pauses for them (the chain
isn't involved), and an outside probe from GitHub Actions applies the same rules every 3 hours (D383; turned off while only testnet runs, D387: until it is back, the watchdog is the only check). Both detect, neither
prevents, and only an attacker who serves everyone the same JWKS: one who controls Hana's Cloudflare account can cloak a
key from both or publish it between reads, and partners that trust the JWKS URL accept it until it is removed (≤ 10 min
of cache after). Partner-side thumbprint pinning is the recommended default for anything of value
(`docs/integration.md`). Until the KMS signer runs in production partners must not use identity tokens for anything
of value. The testnet standby is kept off the Worker, and `identity-key next / switch /
retire` rotate or replace keys (D177; playbook `identity-signing-key-compromised`). Also accepted for now: in an app that keeps logins, a browser that can't
store the session (no share) gets `identity_unavailable` (`data.reason: 'no_share'`): the share check is what makes a
logout or a revocation stop new tokens, and a missing share can't be told from a revoked and pruned one.

### Security sweep 2026-10-29: API, operator tooling and CI

The sweep of develop @ 91609c4 (report kept outside the repo) found 63 issues; those in `apps/api`, `scripts/`,
`packages/env`, `envs/`, the secret scan and CI were re-checked against `feat/governance` and handled on branch
`fix/sweep-api` (D100). The other areas (contract, vault, auth popups, core, SDK) are tracked separately.

Fixed:
- **OPER-1 (High)**: the pinned CKD network key came from the one RPC it is meant to protect against. Now read from ≥ 3
  independent providers at one final block, all agreeing, with the block recorded (`ckdNetworkKeySource`); https RPC
  and API URLs outside `local*` envs; `/envs/` under CODEOWNERS. sandbox-dev's key was re-read this way: unchanged.
- **APIW-1 (Medium)**: the per-app relay quota was spent before any check. Counted only before the relay now.
- **APIW-3 (Medium)**: one global owner-action cap let any invited owner starve `cancel_change`. Caps per owner,
  scope and global, `cancel_change` on windows of its own (see "Owner actions" above for the remaining limit).
- **OPER-2 (Medium)**: gitleaks caught none of this repo's secret shapes. Custom rules plus a self-test on fakes.
- **OPER-3 (Low)**: CODEOWNERS widened (D100), with the second owner `@mj-hana` on every owned path (2026-10-30);
  "Require review from Code Owners" on `develop` and `main` is still to do (a GitHub setting, not in the repo).
- **OPER-4 (Low; D452)**: the publish token and the OIDC permission are now only in a `publish` job on the
  `npm-publish` environment, which runs none of the repo's code; install, tests and packing are a separate job with
  neither. GitHub gives the job the environment's secret only on the environment's allowed branch, however a branch
  edits the workflow. The `gate` job (`scripts/publish-gate.mjs`, tests in `scripts/test/release-supply-chain.test.ts`)
  fails the run on a repository-wide `NPM_TOKEN` and on an environment not limited to `main`. **Still to do by a
  person before publishing**: create the environment (`docs/operations.md` "Releasing the SDK packages"). Required
  reviewers aren't available on a private repository on GitHub Team, so the branch rule is the control.
- **OPER-7 (Low; D457)**: `deploy-contract` reports a full-access key it doesn't know on the relayer, on an owner
  account, on a dev env's signer and on the council DAO: a warning in dev envs, a blocker elsewhere. A first deploy
  checks the code hash on chain against the wasm it sent (upgrades already did). Outside dev envs new code must be a
  file named with `--wasm` whose code hash is in `CONTRACT_RELEASES` (D86, D457's note): the script's own build and
  `--skip-build`'s `target/` are refused. Being listed there is a published-release check, not proof the file is a
  reproducible build (the release process, D86).
- **OPER-8 (Low; D453)**: CI installs the near-sandbox binary from a pinned URL with a SHA-256 check and points
  near-workspaces at it (`NEAR_SANDBOX_BIN_PATH`). Not covered: Playwright's browser downloads, fixed by the exact
  Playwright version but with no hash check; that job has `contents: read` and no secrets, so CI's own result is what
  a tampered browser could fake. Since 2026-12-11 a local `pnpm verify` doesn't let near-workspaces fetch the binary
  either: before any sandbox lane it takes `NEAR_SANDBOX_BIN_PATH` only if its SHA-256 is the one pinned in
  `NEAR_SANDBOX` (`scripts/verify.mjs`, darwin-arm64), or else a copy with that hash already in one of the clone's
  checkouts, and otherwise refuses with the commands to fetch and check one (`sandboxBinary`). A bare `cargo test` in
  `contracts/integration-tests` without the variable still downloads it unchecked.
- **OPER-9 (Low; D451, D454)**: `scripts/dep-audit.mjs` (`pnpm deps:audit`) runs `pnpm audit --prod` and `cargo audit`
  over the six Cargo.lock files (`CARGO_LOCKS`; the sixth, since 2026-12-09, is the test-only `contracts/webauthn-probe`, a subset of hana-signer's), and fails on anything not triaged in `scripts/dep-audit-allow.json` (each entry with
  a reason, the places it applies to and a review date). It runs in CI's `audit` job and in `pnpm verify --full`. The
  first run: react-router-dom moved to 6.30.6 (three open-redirect advisories); 19 findings (15 advisories) triaged, none reaching the
  contract's wasm. 2026-11-23: RUSTSEC-2026-0594 (cookie 0.18.2, private-jar nonces can repeat after a fork), reached only
  through `integration-tests`' sandbox downloader (near-sandbox → ureq → cookie_store), fixed by moving that lockfile to
  cookie 0.18.3. 2026-12-01: RUSTSEC-2026-0620 (curve25519-dalek 4.1.3, wrong scalar multiplication in the AVX-512
  backend), triaged until 2026-12-31 (D939): host and test builds only, never in a contract wasm, and 4.1.3 compiles
  that backend only on a nightly rustc on x86_64, which no crate here uses; fixed only in 5.1.0, out of ed25519-dalek
  2's reach. 2026-12-02: GHSA-7m2v-44vx-v55w (moderate: an open redirect through a tab character in `redirect()`
  paths) and GHSA-x8j4-g9rr-8j87 (high: slow, polynomial-time pattern matching in `matchPath`/`matchRoutes` on
  trailing slashes), from react-router 6.4.0 and 6.0.0 respectively to below 7.18.3, with no fixed 6.x release:
  not triaged; the partner console moved from `react-router-dom` 6.30.6 to `react-router` 7.18.5 (D948), which also
  fixes the two react-router advisories triaged since the first run (GHSA-wrjc-x8rr-h8h6, GHSA-337j-9hxr-rhxg), so
  their allow-list entries are gone; the audit then read 22 advisories, 22 triaged, 0 failing. The console SPA is no longer on a router line without fixes.
  2026-12-04, hana-signer's toolchain step (near-sdk 5.24.0 → 5.30.2): its lockfile no longer holds time 0.3.45,
  zstd 0.13.3, zstd-safe 7.3.0 or zstd-sys 2.1.1 (RUSTSEC-2026-0009, -0391, -0403, -0398, -0410 gone from it; the
  -0410 entry, hana-signer's only, removed), and gains RUSTSEC-2026-0387 (crypto-bigint 0.5.5, timing variability in
  operations meant to be constant-time) through near-sdk's unit-testing VM (near-vm-runner > p256): host unit-test
  builds only, not in the wasm, no secret in it; triaged until 2026-12-31, the fix (0.7.6) out of p256 0.13's reach.
  The audit then read 18 advisories, 18 triaged, 0 failing.
  2026-12-08 (D975): RUSTSEC-2026-0650 (serde_json 1.0.154: decoding a `Value` from untrusted input can overflow the
  stack through the `$serde_json::private::RawValue` key) and RUSTSEC-2026-0649 (a `RawValue` decoded from a `Map`
  skips its validity check), in all five lockfiles, both fixed only in 1.0.157 (2026-12-07 03:08 UTC, inside the
  7-day release age): triaged until 2026-12-15. Both need serde_json's `raw_value` feature, which no build here
  turns on (`cargo tree -e features -i serde_json`, wasm and host), and nothing here or in near-sdk uses `RawValue`,
  so neither reaches any contract or test build. On or after 2026-12-14 03:08 UTC hana-signer, mock-mpc and
  integration-tests move to 1.0.157 (a new hana-signer code hash, deployed to sandbox-dev only by a later governed
  upgrade of its own: the one of 2026-12-08 deployed `2Vv9ihza…`, on 1.0.154); the reviewed demo contracts (guestbook, stamps)
  stay on 1.0.154, their lockfiles pinned and their deployed code locked, renewed to 2026-12-31. The audit then read
  28 advisories, 28 triaged, 0 failing. A third serde_json advisory (`bool` map keys, fixed in 1.0.156, not yet
  numbered) does not apply: no contract decodes a map with `bool` keys.
  2026-12-08 (D981): that third advisory is now RUSTSEC-2026-0659 (serde_json 1.0.154: decoding JSON text with
  `from_str` straight into a map keyed by `bool` can build a non-UTF-8 error message, undefined behaviour, when a key
  starts with a non-ASCII character), in all five lockfiles, fixed in 1.0.156: triaged until 2026-12-15 beside the
  other two. No build here has a map keyed by `bool`: none in the repo's Rust, and in the 516 locked crates.io
  crates only in their own tests. Contract arguments are decoded with `from_slice`, which checks the bytes and returns
  an ordinary error, into structs with no map field; hana-signer's only `from_str` (the JSON-form token) decodes into
  strings. The same 1.0.157 update fixes it, on the same plan and dates. The audit then read 33 advisories, 33
  triaged, 0 failing.
  2026-12-11: the entries due 2026-12-31 reviewed (only releases past the 7-day age). Fixed: the sandbox tests'
  lockfile to zstd 0.13.4 and zstd-safe 7.4.0 (RUSTSEC-2026-0391, -0403, -0398; nothing else there moved), mock-mpc's
  to time 0.3.47 with time-core 0.1.8, time-macros 0.2.27 and num-conv 0.2.2 (RUSTSEC-2026-0009 there; never compiled
  in it). Renewed with fresh reasons, none reaching a contract wasm or a
  deployed Worker or deployed page: elliptic (no fixed release; the Workers shim secp256k1, the scripts sign with
  ed25519, and the only browser bundle with it is the never-deployed e2e partner test page),
  curve25519-dalek, crypto-bigint, rsa, time in the two pinned demo contracts, and rustls and rustls-webpki in the
  sandbox tests, which near-crypto 0.37's aws-lc-rs pin holds back until the move to near-workspaces 0.24. One of
  those has a real, narrow path: rustls-webpki (RUSTSEC-2026-0382, distrusted emSign intermediates) checks the
  certificate when near-workspaces' build script downloads the near-sandbox binary without `NEAR_SANDBOX_BIN_PATH`,
  so an on-path attacker holding such a key could swap that binary on a dev machine. Closed the same day: `pnpm
  verify` runs the sandbox lanes only with a binary whose SHA-256 is pinned (OPER-8, below), and CI uses its pinned
  copy; the entry still runs to 2027-02-28 (a bare `cargo test` there without `NEAR_SANDBOX_BIN_PATH` still
  downloads), the rest to 2027-03-31. The serde_json plan above now renews the guestbook's and
  the stamps' places to 2027-03-31. The audit then read 33 advisories, 33 triaged, 0 failing.
  2026-12-14 (D975, D981): hana-signer, integration-tests, mock-mpc and webauthn-probe on serde_json 1.0.157
  (published 2026-12-07T03:08:15Z, so past the 7-day release age; nothing else moved), which fixes RUSTSEC-2026-0650,
  -0649 and -0659; those four lockfiles left the three entries. The guestbook and the stamps stay on 1.0.154 (pinned
  lockfiles, locked deployed code; the advisories don't reach them, as above), renewed to 2027-03-31. hana-signer's
  new build (code hash `HFWuVq9J…`, `contract-interface.md`) reached sandbox-dev with the v5 → v7 upgrade of 2026-12-14. The audit
  then read 21 advisories, 21 triaged, 0 failing.
  2026-12-16: re-checked (branch `chore/dep-audit-renew-2026-12`): 21 advisories, 21 triaged, 0 failing; no fix in
  reach for any entry and every reason still holds against the code, so nothing was changed, pruned or re-dated (the
  earliest review date is RUSTSEC-2026-0382's, 2027-02-28; operations.md "Dependency advisories").
  Dependabot alerts: **on** since 2026-12-16 (turned on by the Tech Lead; off from 2026-11-09), alerts only, security
  updates (automatic PRs) off. Open decision: zod 3 → 4 (D451).
- **APIW-4, APIV-3, APIV-7, OPER-5, OPER-6, OPER-11 (Low/Info)**: as in D100. APIV-5: a "KEK compromised" runbook
  (`docs/operations.md` "`VAULT_KEK`"). Relay errors no longer echo RPC or fetch error text (sweep question 14).

Deferred, with the reason:
- **APIW-2** (cron reconciles issuer keys by kid only): needs a per-kid n‖e fingerprint view on the contract; the
  governance watchdog already checks proposed keys' n/e against Google's JWKS.
- **APIW-5** (dropped-tx detection may resend an executed call): changes the relayer's nonce/outcome logic; needs a
  runtime test against a lagging RPC first. Cost: wasted gas, a burned `max_uses = 1` login.
- **APIW-6** (export limit keyed on a client-chosen `keyIndex`, browsers only): a D59 change (per user, all
  origins); cost and availability only.
- **APIW-7** (D1 reads before any limit): needs a new Rate Limiting binding namespace ahead of the app lookup.
- **APIV-1** (re-created share after prune gets around revoke-all freshness): needs a `session_pk` tombstone
  (migration) or binding to the session's creation time. Availability only.
- **APIV-2** (vault app quota spent before the signature check): needs the share endpoints reordered around the
  per-location bindings; same shape as APIW-1, next.
- **APIV-4, APIV-8, APIV-9** (relay writer capability, relay polls before the key check, share-action check order):
  APIV-4 needs a client protocol change in `packages/web`; the others are cheap reorderings left for the vault pass.
- **APIW-8, APIW-9, APIV-6** (PII flag default, updater block hash, share partner origin on the server): small; next
  API pass.
- **`owner_action_nonce` recompute** (APIW-3's second recommendation): needs a borsh port of `Change`; the caps
  confine a wrong-nonce flood to its owner's own windows.
- **OPER-5's doc pipelines** (`node -e require(...)` in `docs/operations.md` "Create an environment"): still print a
  key fragment on a malformed file; replace with a script.

Open questions in `docs/batch-b-spec.md` that bear on security: Q22 (a timelock for new origins in shared mode) is
decided for batch C (D32, D34: 24 h delay, notice, cancel) and built in batch C3 (on sandbox-dev since 2026-11-03, migration 0006):
`admin app:origins:add` is a staff proposal that waits `appChangeDelayMs` (≥ 24 h on a production network; see
"Admin CLI writes" above), and the CLI refuses remote proposals until the API reports the 0006 reads (`hotDb` ≥ 6),
so a pre-C3 API never sees a proposed origin as in force; Q15 (production domains) is decided only as far as two registrable domains (D38). Decided on 2026-10-28
(`docs/decisions.md`): Q7 (D56, registry check at login), Q9 (D65, `rpcFallback`), Q14 (D53, `max_uses = 1`), Q16
(D54, KEK in `.secrets`, KMS later), Q18 (D59, export limits), Q27 (D39, test apps refuse mainnets), Q28 (D55,
in-memory idle limit), Q39 (D46, no token caps), Q40 (D45, consent without a fresh sign-in), Q41 (D44, verified
contract names, built).
