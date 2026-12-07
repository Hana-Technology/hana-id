# Roadmap

What is planned, deferred or parked for Journear Passport (Hana ID), in one place. Each row points to where the item
is decided or studied; this page holds no decision of its own (D957).

**The order is proposed, not yet confirmed by the Tech Lead.** The horizons and the order within them were proposed on
2026-12-03 and are for the Tech Lead to correct.

Last verified: 2026-12-07 (branch `docs/roadmap-clean-approvals`, from `next` @ `9abc0486`, docs only, not merged: two new rows under "Next", the Tech Lead's: cleaner, at-a-glance approval windows, and an investigation of transaction simulation (an outside service or our own), D808's dated line; no other row changed); 2026-12-04 (branch `fix/budget-window-at-midnight`, from `next` @ `afaff4a7`, not merged, not deployed: the Test stability row's product edge, now fixed on this branch; no other row changed); 2026-12-04 (branch `feat/longer-stay-unlocked`, merged with `next` @ `ffdecc91`, not merged: the checklist's row count under "Mainnet preparation" is 141, with readiness rows 1.24 and 1.25; nothing else re-checked); 2026-12-04 (branch `docs/d968-ckd-domain`, D970, docs only, not merged: a row under "Next" for the address-shape rule in the sign-in, approval and export windows (in progress on `fix/app-name-windows-and-support`), and one under "Later" for the mismatch warning's wording once Journear has its own end-user support; checked against `decisions.md` to D970); 2026-12-04 (branch `docs/d968-ckd-domain`, from `next` @ `afaff4a7`, docs only, not merged: the Mainnet preparation row names CKD domain 6 and the checklist's 140 rows; a new row under "Later" for a CKD domain retired after launch; blockers 3 and 8 name domain 6, staging with fresh accounts; checked against `decisions.md` to D968); 2026-12-04 (branch `fix/midnight-sensitive-tests`, on `next` @ `2e20825c`, test-only, not merged: the Test stability row: PR 199 merged, and the tests that failed by time of day; no other row changed); 2026-12-04 (branch `feat/passkey-core`, from `next` @ `39678870`, merged with `next` @ `ef42ca42` and `91aa4536`, not merged: the passkey row says the core module, piece 4 of the spec's build plan, is built and not used yet, and was reviewed independently; checked against `decisions.md` to D966); 2026-12-04 (branch `docs/instant-signin-spec`, merged with `next` @ `31fcf377`, docs only, not merged: three new rows under "Next" (instant sign-in, parked, D967; the longer stay-unlocked window with its 2-hour memory limit and stored last-use time; Passport Home's hidden addresses) and open decision 10; checked against `decisions.md` to D967); 2026-12-04 (branch `fix/fixed-date-tests`, from `next` @ `39678870`, test-only, not merged: the Test stability row after the fixed-date tests moved off fixed dates, with `evm-relayer` and `directory-rpc`'s 2030 dates found by the same search; no other row changed); 2026-12-04 (branch `docs/d966-passkey-decisions`, from `next` @ `eeff1265`, docs only, not merged: the passkey row, the 8 questions' intro, questions 1, 4, 5 and 8, the paragraph after them, the Simpler approvals row and open decision 2 after the Tech Lead's answers to the passkey spec's 14 decisions, D966; checked against `decisions.md` to D966); 2026-12-04 (branch `docs/passkey-spec`, merged with `next` @ `28c47789`, docs only, not merged: the passkey row and question 1 point to `passkey-spec.md`; no status changed); 2026-12-04 (branch `docs/catchup-1204`, from `next` @ `437a6ecf`, docs only, not merged: Sodax's first look sent and waiting on Sodax's feedback; the Staff directory limit deployed 2026-12-03; a Now row for the link notice, D961 and D962, merged into `next`, not deployed; gas sponsorship parked, D963: its row moved to Later, and open decision 6; the Automatic deploys row after `pnpm deploy:env`'s first real run, D958; open decision 9, D961's point (d); the passkey row, its questions and open decisions 2 and 5 after the Tech Lead's answers, D964 (staging's passkey domain, the identity rule, the backup prompt, the contract check on testnet and mainnet, the audit scope's line); the audit before the address freeze, D965: its paragraph, blockers 3 and 7, open decision 4, the audit row's timing, passkeys in the first audit open again; the Test stability row after PR 194 (the tests that failed by date, and those still on fixed dates, D956); checked against `decisions.md` to D963 and `operations.md` "What sandbox-dev runs").

**Status words:** **decided** (recorded as decided in the decision log) · **recommended** (a study or spec recommends it;
nothing decided) · **idea** (written down as possible, no recommendation yet) · **deferred** (decided not now, with a
trigger to revisit) · **parked** (set aside until someone raises it again).

**Contract change?** means a change to the `hana-signer` contract on NEAR, which on mainnet goes through a governed,
delayed upgrade (`governance-spec.md`). "No" also means no existing address moves.

## Now

| Item | Status | Waits on | Contract change? | Recorded in |
|---|---|---|---|---|
| **Sodax's first look**: the Tech Lead sent the first-look note to Sodax on 2026-12-03, with both hosted demos (the wallet-kit demo and the main sample site) rebuilt that day on SDK 0.5.2 and sandbox-dev on `develop` @ `1a4d31f1` (D959's fixes included); one real Base-to-Stellar swap went through on the main sample site the same day. Next: act on what Sodax reports | decided; sent, waiting | Sodax's feedback | no | D949 ("Sample repository"), D959, `operations.md` "What sandbox-dev runs" |
| **Staff directory limit**: in any 5 minutes, each staff member reads at most 300 user records in at most 30 look-ups, of which at most 5 broad searches (by part of an email, or by a filter alone); past 2 000 records in a day the security contact is emailed once. The user directory's search index is due before it reaches 300 identities or a third staff member is added (`mainnet-readiness.md` 4.26) | decided (built; deployed to sandbox-dev 2026-12-03) | revisit before mainnet | no | D951, D947 |
| **Test stability**: chance test failures under load fixed at their cause, no retries; the latest batch, D956, merged into `next` 2026-12-03 (PR 187), and closes D942's "To confirm" 7. Tests that fail **by date**: three D951 tests ran at fixed dates and failed from 2026-12-04, fixed in PR 194 (merged into `next` 2026-12-04; test-only). The rest moved off fixed dates in PR 199 (merged into `next` 2026-12-04; test-only): api `rate-limiter-marks`, `home-identity`, `platform-request`, `platform-guide` and `evm-relayer` (`evm-relayer` found in the same search; each would have failed from 2027-01-15), email-issuer `limits`, `adapters`, `review`, `support-links` and `dev-limits` (mid-January to March 2027) and `directory-rpc`'s daily-alert tests (2030-01-15). Each now runs a year ahead of the real clock, or with the test's clock at its fixed test vectors' time; every suite also passed with its clock and the Workers' object alarms moved two years ahead. Nothing else found; the dependency-advisory triage's review date (2026-12-31) is an intended expiry and stays. Tests that fail **by time of day** (found by an independent review 2026-12-04): tests on the real clock that assumed they stay inside one minute, hour or UTC day, fixed on branch `fix/midnight-sensitive-tests` (test-only, not merged): email-issuer `limits`, `env-overrides` and `adapters`' revoke-tickets cap (a second to an hour or more on from the real clock, now from a morning a year ahead); api `evm-sponsor` and `evm-sponsor-relayer` (rows aged back across a midnight settled into the day before their reservation: near a midnight the file runs 12 hours on, `midDayAhead`), `identity`, `home-login` and `rpc-evm-relay` (an hour or day row read on one side of a boundary and written on the other) and `home-link-cancel` (a minute window with no start a second into a minute); api usage `ledger` (events of the file's start day reported for the database's today); admin `email-views` and `users` (today's rows read back through the API's and the issuer's own clocks: they wait out a day's last 15 s, `dayHeadroom`); console web `reports` (the Usage page's default range taken once when the file loaded, now when each test runs). Each proven with the clock moved to 23:59:50 UTC and xx:59:50. The same runs found a product edge: the EVM sponsorship's (and the NEAR relay's) daily budget was spent on the limiter object's clock and settled on the caller's earlier time, so a reservation that reached its object across a UTC midnight was never given back (the new day erred high) and a charge above it was dropped. Fixed on branch `fix/budget-window-at-midnight` (not merged): a budget counts in the UTC day of the request's time, where its settlement lands too, and that day takes counts until 5 s after it ends, then refuses with a 1 s retry (D956's dated line) | decided | the branch's review and merge into `next`; any new chance or date failure is fixed the same way | no | D942, D944, D953, D956 |
| **The link notice in plain words**: a person whose email or Google account was linked to someone else's wallet is told so in plain words before that wallet opens, and answers "That was me" or "I didn't do this"; the notice is never skipped: when the wallet's link can't be confirmed, the sign-in stops and asks the person to try again | decided (built; PR 192 merged into `next` 2026-12-03, not yet deployed) | the next deploy; the Tech Lead's answer to D961's point (d) (open decision 9) | no | D961, D962 |
| **Rest of the first post-freeze deploy**: switch CI on, review the email budget, refresh the hackathon docs, a week of watching | decided | the Tech Lead's steps in the checklist | no | `go-live-after-freeze.md` phase 5, D940, D950 |

## Next

| Item | Status | Waits on | Contract change? | Recorded in |
|---|---|---|---|---|
| **Passkey sign-in for users** (open the wallet with Face ID, a fingerprint or a device PIN) | partly decided (D964, 2026-12-04): the name `passkey`; a passkey as a user's only sign-in allowed, with a skippable prompt to add a backup; Face ID, fingerprint or PIN on every use; one passkey per account for now; meant for the mainnet launch; the identity a fingerprint of the passkey's public key; the contract checks the passkey, on testnet and mainnet alike; staging's passkey domain `passport-staging.hanawallet.io`. The spec's 14 decisions answered (D966, 2026-12-04, each as the spec recommended): the contract's toolchain raised now; passkeys reviewed on their own after the first audit; a backup chosen at sign-up works at once; a lost passkey can be removed and replaced after 7 days; production's passkey domain a domain of its own (its name not chosen) | the build: the core module is built and independently reviewed (piece 4 of the spec's build plan, `packages/core/src/passkey`: the identity rule, the proof and its checks, shared test vectors; nothing uses it yet), the toolchain step and every other piece are still to do; the spec's approval as a whole; staging's DNS (the handover note goes to the colleague who controls it now, D966); production's passkey domain name, before the mainnet contract is configured | yes: the contract checks the passkey, a contract change built and tested on testnet; the toolchain step comes before the first audit's code freeze (D960), and the passkey change gets a review of its own after the first audit, before the address freeze (D965, D966); it moves no existing address | passkey study (2026-12-03, outside the repo); D957, D964, D966; the design: `passkey-spec.md` (draft of 2026-12-04, revised after an independent review and its re-check, not approved as a whole; its 14 decisions answered, D966) |
| **Instant sign-in**: showing which wallet is loading about a second after a sign-in is recognised ("Loading your wallet", or "Creating your wallet" the first time), from a fingerprint of the addresses recorded once on chain and checked by the browser on two NEAR RPC providers. It makes the wait a known wallet loading, not a shorter wait: the partner's own screens still take about 7 seconds | **parked (D967, 2026-12-04):** designed in a draft spec and reviewed once; the Tech Lead chose not to build the on-chain fingerprint now. Nothing built | the Tech Lead's choice of A (as designed, in the sign-in window), B (also unconfirmed addresses for the partner's page to read, which reverses a decided rule) or staying as today. **Revisited before the passkey contract work reaches its piece 3**, with three suggested inputs first (the review's): the timings re-measured on sandbox-dev (Safari included), NEAR's answers to the three questions, and how much the stay-unlocked change solved | only if built: one map, one method and one view in `hana-signer`, in the passkey upgrade (no address moves) | D967, `instant-signin-spec.md` |
| **A longer stay-unlocked window**: a user who returns to the same site within about a day opens their wallet in about a second with no sign-in. The defaults go from 12 hours absolute and 2 hours idle to 23 h 50 min for both, for existing apps too; it stays inside the on-chain session's 24 hours (a 7-day window was looked at and not chosen). With it: the key is wiped from an idle tab's memory after 2 hours and re-opened quietly at the next action (the build's own addition, not a Tech Lead decision); and a last-use time is stored per signed-in browser (D610 reopened), so Passport Home keeps "Last opened or approved here" | decided (D967 item 3, 2026-12-04); being built as its own change with its own review; the last-use time as a follow-up right after it | the build on `feat/longer-stay-unlocked` and its review; then the last-use follow-up and its review, both in one deploy | no | D967, `instant-signin-spec.md` "The stay-unlocked limits" |
| **Passport Home shows no recorded address until the wallet is opened there**: only the chain's name, with "hidden until you open your wallet"; an "addresses only" way to open the wallet that wipes the key at once; a mismatch warns the user, shows the derived addresses and alerts staff | decided (D967 item 6, 2026-12-04); being built as its own change | the build on `fix/home-address-copy` (PR 201) and its review | no | D967 |
| **The address-shape rule in the sign-in, approval and export windows**: the requesting app's own name there reads "Unnamed app" when it is shaped like a wallet address, as on Passport Home. Not for partners' auto-approve policy labels (an honest description may need to name an address); device labels and email-sharing entries stay as they are | decided (D970, 2026-12-04); in progress: being built as its own change on `fix/app-name-windows-and-support`, not merged | that build and its review | no | D967, D970 |
| **More chains** (Solana, Sui, Bitcoin, Injective, ICON, Stacks are Sodax's chains we lack; which ones, and in what order, is open) | decided as a direction ("as many chains that Sodax supports as possible in the long run"), no dates | the Tech Lead's choice, checked with Sodax's usage numbers | no (see below) | D909, D910, `sodax-sdk-integration.md` section 6, D957 |
| **One wallet across Sodax's partner sites**: Sodax's backend creates its partners' test apps on Sodax's one shared scope (the platform API) | decided; built (pieces P0 to P8, P10 to P12), on sandbox-dev, switched off for every organisation | the Tech Lead's talk with Sodax about who vouches for each partner's web address (built on the recommendation); the live check of the per-IP address before the switch goes on; Sodax's Stellar change in its own kit; P9 (unused-address report) later | no | D909, D913, D914, D926, D943, D950, `partner-platform-spec.md` |
| **Cleaner approval windows, "at a glance"**: the signing and confirming windows are still full of text and scare most users ("it feels like reading a legal document", the Tech Lead). Redesign them so a user can tell what is happening without reading paragraphs, drawing on the leading wallets (the Tech Lead's example: Phantom's "Confirm Transaction"): the app's icon and website at the top; what leaves and what arrives as short coloured rows of amounts; the network and the fee as rows; auto-approve as one row; one short caution line; everything else behind one "Advanced" fold; two clear buttons. The design has to keep every warning in view (D809) and still state the risk of a request Journear can't explain (D810), and say which requests can show amounts at all (what each chain's decoding gives today) | decided as a direction (the Tech Lead, 2026-12-07); nothing designed or built | a design with mockups for the Tech Lead's "ok", then the build and its review | no | D808 (dated line of 2026-12-07), D809, D810 |
| **Transaction simulation: showing which tokens move**: the leading wallets run a request before the user approves it and show what would leave and arrive (the Phantom example: "+0.18 USDC, −0.0027 SOL"). The cleaner approval windows above need this for any request Journear can't read from its bytes alone. To investigate first, nothing chosen: use an outside service (the Tech Lead named Portals' Foresight, `foresight.portals.fi`, as one to look at) or build our own; for each: which of our chains it covers (EVM, NEAR, Stellar), how right and how fast it is, what it costs and whether a free tier fits testnet, what it learns about our users (every request and address would go to it), what the window shows when it is down or wrong ("estimated, not guaranteed"), and whether a wrong or forged result could mislead a user into approving | idea (the Tech Lead, 2026-12-07): an investigation with a recommendation, nothing built | the investigation; then the Tech Lead's choice | no | D808 (dated line of 2026-12-07) |
| **Simpler approvals, next steps**: approvals already lead with a plain summary (on sandbox-dev). Written down as possible: a partner setting that starts the details open; a passkey confirmation before exports and large approvals (not in the passkey build, D966); "one more approval is coming" between linked requests | idea (what comes next is to be confirmed) | the Tech Lead's choice | no | D808 to D814, D807, passkey study option C |

**Passkey sign-in: the study's 8 questions.** All answered by the Tech Lead on 2026-12-04 (D964, and the passkey
spec's 14 decisions, D966); only production's passkey domain name is still open:

1. In the mainnet launch? **Answered (D964), as an intention:** passkey sign-in is meant to be part of the mainnet
   launch, not a later upgrade ("we might include passkey as part of mainnet"). The audit's scope document (D960)
   says so: passkey sign-in is planned for the mainnet launch, is not built yet or counted in its tiers, will either
   be added to the scope before the code freeze or reviewed separately before mainnet, and is checked by the
   contract. **Decided since (D966):** passkeys get a review of their own after the first audit, not a place in it,
   unless the firm can't start until passkeys have finished their testnet period, because the audit's timing isn't
   firm (it may come in 3 to 4 weeks, D965) and the spec (`passkey-spec.md`) estimates 10 to 14 weeks to build them.
   The audit never waits for passkeys; they are still reviewed before the address freeze locks the path (D965).
2. Must a passkey wallet be safe even from Journear (the contract checks the passkey) or may Journear's server check it,
   as for email today? **Answered (D964): the contract checks it, on testnet and mainnet alike.** No server-checked
   version is built, not even as a stepping stone, so what is tested on testnet is what ships (the study had
   suggested a server check on testnet as a bridge). Weighed: a contract fix on mainnet goes through the governed,
   delayed upgrade, slower than a server deploy; but passkey checking is fixed maths on a published standard with no
   outside keys to rotate, so upgrades are expected rarely (a bug in the checking code, or a new signature kind). The
   identity rule (5) is the same either way, so this moved no address.
3. Passkey as the only way in, or only as an added sign-in method? **Answered (D964):** a passkey can be a user's only
   sign-in, with no email or Google account needed. After a passkey-only sign-up, a prompt to add a backup sign-in
   (email or Google), which the user can skip (agreed).
4. Which web domain do passkeys belong to? **Staging answered (D964):** `passport-staging.hanawallet.io`, a
   sub-address of its own, because any site under a passkey's domain can ask to use it; staging and production never
   share one, so staging passkeys won't work in production. To do: the domain's DNS where staging runs (a colleague of the Tech
   Lead controls it; the handover note goes to them now, D966). Until testnet moves to company accounts the build
   runs on sandbox-dev with a throwaway passkey domain (D966). **Production: decided in shape (D966)**, a registrable
   domain of its own, used for nothing else, not on `.io`, held like the contract's owner keys, and the production
   auth domain's exact host (D38). Its name is still open on purpose (the final branding isn't decided); it must be
   chosen before the mainnet contract is configured, and never changed after.
5. The identity rule? **Answered (D964):** the identity is a fingerprint (a hash) of the passkey's public key, the
   same whoever checks it, provided a backup sign-in (email or Google) can be linked through the existing linking: to
   confirm at design time that linking works when a passkey is the wallet's first sign-in. The provider name is
   `passkey`, alongside `google` and `email`. The spec found that linking doesn't work yet in that case and designs
   it; the rule is approved in principle, and final once its test vectors are written and reviewed (D966).
6. Biometric or PIN on every use, and accept the two common signature kinds (ES256 and RS256)? **Answered (D964):** yes
   to both.
7. More than one passkey per account? **Answered (D964):** not for now.
8. Build a passkey confirmation for exports and large approvals now, in Journear's pages only? **Answered (D966):**
   not in the passkey build. If partners or the non-Web3 direction ask for it later, it is worded as a confirmation,
   not as wallet protection (it remains an idea under "Simpler approvals").

No contract change is needed before the address freeze: the wallet path `scope#provider#sub#key_index` already takes a
new sign-in kind without moving any existing address (as planned for Apple, D124). The contract checking passkeys
itself (D964) is a contract change, built and tested on testnet and reviewed before the address freeze (D965), in
a review of its own after the first audit (D966). Worth recording early, because each is fixed once real users have
passkeys: **the identity rule** (a fingerprint of the passkey's public key, D964; approved in principle, final once
its test vectors are written and reviewed, D966), **the provider name** (`passkey`, D964) and **the passkey domain**
(staging's chosen, D964; production's a domain of its own, its name not yet chosen, D966).

**More chains and the address freeze** (checked in `architecture.md` "Key derivation"): the NEAR MPC gives each user
one secret, and the browser derives every chain's key from it, so a new chain needs no contract change and moves no
existing address ("New chain tuples … no (additive)"). Each new chain adds a (name, curve) pair whose name, curve and
key rule are final from the day it ships, or from the address freeze if it ships before it (D909). Every chain also
needs a signer in the vault, an SDK provider, a plain approval window, its test-network rule, key export and, for Sodax,
a decoder that binds a swap to the user's own wallet (`sodax-sdk-integration.md` section 6). NEAR is not planned for
the Sodax swap (D909).

## Later

| Item | Status | Waits on | Contract change? | Recorded in |
|---|---|---|---|---|
| **External audit** (live keys are issued only after it), planned for **Q1 2027** with an outside firm. Scope in three tiers: core (must) about 16.7k lines, should about 26.8k, optional pentest-style about 71.5k; EVM gas sponsorship is left out. The contract and key-handling code are frozen at an agreed commit before it starts; fixes are re-reviewed; the report is published after the fixes | decided; the scope document goes to a firm for a rough quote, no firm chosen | the quote and the choice of firm, and funding; the timing isn't firm (the Tech Lead, 2026-12-04: "it may be in the next 3-4 weeks time"). It comes before the address freeze (D965, below) | no (it reviews the contract) | D960, D965, D2, readiness 6.1, audit scope document (2026-12-03, outside the repo) |
| **Mainnet preparation**: everything on the checklist (141 rows); its top 9 blockers are below. Mainnet is to launch on NEAR MPC CKD domain 6, to be confirmed at the address freeze (D968) | decided (D2; the domain D968) | the blockers below | depends (the freeze deploys the final accounts; row 1.11 offers one later contract change) | `mainnet-readiness.md`, D968 |
| **If NEAR retires a CKD domain after launch**: a way for users to move or export their wallet themselves, since NEAR can add new domains again (it added domains 4 to 7 in November 2026). Key export and Passport Home's move both work only while the old domain still answers | decided as a mainnet checklist item (D968); what to build not chosen | the Tech Lead's choice; NEAR's answers on retiring domains (questions listed in D968; no NEAR MPC contact at present) | depends on the design | D968, readiness 1.25 |
| **Passport Home's address-mismatch warning points to Journear's own support**: today it sends the user to support with their Support ID, which means the app's support team (partners are asked to forward such reports to Journear at once; Journear's staff are alerted automatically anyway) | decided (D970, 2026-12-04) | Journear having its own support channel for end users | no | D970 |
| **Production domains**: the auth domain users see and a separate vault domain | decided in shape; names not chosen | company accounts and zone (readiness 4.1, 4.2) | no (but passkeys and own-client redirect registrations bind to the auth domain) | D38, readiness 4.1, 4.2 |
| **Sign in with Apple** | deferred (paused): built when partners ask | partner demand; questions Q6 to Q18; the Apple team is provisional and confirmed before the freeze | depends: the issuer is added by owner calls; the spec also proposes a per-provider cap on pending key changes (Q8, open), which would be an upgrade | D124, D160, `apple-login-spec.md` |
| **Native apps** (iOS, Android, React Native and Expo): Journear's pages in the system browser sheet first | recommended (draft spec, 19 open questions, nothing decided) | the Tech Lead's answers | no (and no derivation change, for the recommended option) | `native-apps-spec.md`; readiness (not a blocker) |
| **SDK on npm** (partners get tarballs today) | deferred / parked | the company accounts; the registry and the core package's licence | no | D706, D913 point 4, readiness 1.13, 4.17 |
| **Auto-approved Sodax swaps** | deferred | a commercial agreement with Sodax to build on | no | D708, D909 |
| **Console passkeys for partner members** (a second factor on console sign-in) | deferred; required on mainnet before a second partner joins | the build | no | batch C spec "Deferred", D34, D242, D698, readiness 7.8 |
| **Other console extras**: second-owner approval of guarded changes; Journear restoring revoked keys and removed web addresses; a partner app-request queue; partner secret keys (`sk_…`); off-Cloudflare copies of the audit log and metrics (R2, Analytics Engine); billing tools (billing stays manual, D31) | deferred | demand (secret keys: an endpoint that accepts them) | no | batch C spec "Deferred" |
| **Automatic deploys** for the parts that can be automated safely (never the contract, the watchdog, secrets or keys) | decided as intent; not designed. A first step is built: `pnpm deploy:env <env>` runs the hand deploy of an env's Workers, the watchdog included, as one command that a person starts and watches in their own terminal with their own login: not an automatic deploy (D958; first run on sandbox-dev 2026-12-03, all 29 steps passed) | CI back on (off since D387), then the company accounts | no | D415, D958, readiness 4.20, 4.22 |
| **Account move**: testnet's Cloudflare, Neon and the Google Cloud project of the sign-in clients to company accounts | decided; timing open | agreement on timing | no, if the Google Cloud project is transferred (a new project means new client ids to register) | D404, D414, readiness 4.21, `operations.md` "Moving an env to another Cloudflare account" |
| **Gas sponsorship on more EVM chains** (users pay no network fee) | parked (the Tech Lead, 2026-12-04: "park gas sponsorship enabling for now"); built, switched off, nothing removed. Before that: decided for Base Sepolia only, "for now" | the Tech Lead raising it again; then switching Base Sepolia on (checklist phase 4) and the choice of chains; it is refused outside testnet today | no (each chain needs the existing EVM delegate deployed there, an entry in core's pinned delegate table and its own relayer; details to be confirmed when chosen) | D831 to D852 (section "EVM gas sponsorship"), D834, D846, D963, `go-live-after-freeze.md` phase 4 |

**The audit comes before the address freeze** (decided by the Tech Lead 2026-12-04, D965). The order: the audit's
code freeze, the audit, the fixes re-reviewed, then the address freeze (the first mainnet deploy: the final accounts,
the mainnet MPC key pinned), then the launch. Why: a finding in the code that derives addresses can still be fixed
without moving any address; freezing first would put contract code nobody has audited on mainnet under names that
can never change; nothing needs final addresses today; and passkeys (D964) add a new part to the address path that
should be reviewed before it is locked. The address freeze deploys the final contract accounts on mainnet but is not
the launch (no users, no live keys), and it needs mainnet support in the manifest schema and the scripts first
(blocker 2). The audit's code freeze (D960) is a separate, earlier step. The audit's timing is not firm: quotes and
funding are still being arranged (the Tech Lead: "it may be in the next 3-4 weeks time").

**Mainnet's top 9 blockers** (in the checklist's order; each row there has its status and owner):

1. Company Cloudflare account, zone, the two production domains, and every production service on company accounts.
2. Mainnet support in the manifest schema and the scripts (both accept only testnet today).
3. The address freeze: final accounts deployed, the mainnet MPC pinned (CKD domain 6, D968), the Apple team and
   governance question 17 settled; after the audit and its re-reviewed fixes (7), and after mainnet support (2) (D965).
4. AWS account and KMS signers for the email issuer and the identity token (the code is merged; the AWS side isn't started).
5. Passport Home (D40): H12, its links and real testnet runs, not started (the checklist's own count of live batches is out of date).
6. A paging app and live alert channels.
7. The external audit (planned for Q1 2027, D960; the timing isn't firm, D965): before the address freeze (D965).
8. A staging rehearsal, which needs a staging environment (planned on CKD domain 6 with fresh accounts, D968).
9. Batch C and email login set up on production.

## Open decisions for the Tech Lead

1. Confirm or correct this order and the horizons.
2. ~~Passkey sign-in: the questions still open above.~~ Answered 2026-12-04 (D964, and the passkey spec's 14
   decisions in D966). What is left is production's passkey domain name, with the production auth domain (5).
3. Which chains come next, and in what order (to confirm with Sodax's numbers).
4. ~~The audit: before or after the address freeze.~~ Decided 2026-12-04: before it (D965).
5. The production auth domain (D38), which production's passkey domain and the freeze both depend on (left open on
   purpose until the final branding is decided, D964).
6. Gas sponsorship: parked by the Tech Lead on 2026-12-04 (D963). When the Tech Lead raises it: when to switch on
   Base Sepolia, and which EVM chains follow.
7. Simpler approvals: which of the recorded next steps, if any.
8. Who vouches for a Sodax partner's web address, after the talk with Sodax (D913 point 6).
9. The link notice: whether "I didn't do this" should read "Remove this link" or similar, so a person who made a
   link and later wants it gone isn't asked to say they didn't make it (D961, point (d)).
10. Instant sign-in, parked: whether to build it as designed (A), also give partner pages unconfirmed addresses
    to read (B), or stay as today (C, chosen for now); decided before the passkey contract work reaches its piece
    3, after three suggested inputs (timings, NEAR's answers, how the stay-unlocked change did). The points to settle if it
    is taken up are at the top of `instant-signin-spec.md` (D967).

## How to keep this current

- When a decision changes an item, update its row (status, what it waits on, where it is recorded) in the same branch
  as the decision, and bump the "Last verified" line.
- An item leaves this page when it ships; the decision log keeps its history.
- A new plan, deferral or parked item gets a row here when it is decided, with its decision number.
- The detail stays in its source: link to it, don't copy it here.
