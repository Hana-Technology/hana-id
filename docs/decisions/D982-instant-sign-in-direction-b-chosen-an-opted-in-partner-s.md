### D982. Instant sign-in: direction B chosen (an opted-in partner's page gets the wallet's addresses early, marked "not yet confirmed", for reading only); the design is to be approved by the Tech Lead before any code, with the scope and the open decisions put to them
- Date 2026-12-08 · Status: **direction chosen by the Tech Lead, 2026-12-08; the design awaits their approval.** They
  said "yes" to the main session's question "Shall I build option B (show read-only addresses early) on a branch for
  your review?", after the measurements below · Built: nothing; docs only · Docs: `instant-signin-spec.md` (status,
  measurements, option B designed, the providers checked, the two routes, build plan, decisions rewritten),
  `passkey-spec.md` (a dated note), `context.md` (the measurements), `roadmap.md`, `README.md` · Amends D967's
  direction (a dated line under D967; a row of "Superseded or amended") · Relates to D903 (operators), D961 and D962
  (the linked-wallet notice), D966 (the follow-up review), D977 (dRPC), D979 and D980 (the early reads) · Number note:
  D982 appeared on no remote branch on 2026-12-08 (`git grep` over every `refs/remotes/origin` ref); D978 is used by
  open PR 234.
- **The limits of the yes, recorded plainly.** The question described B only as "read-only addresses early, with a
  security review before merge". It did not restate that B needs a change to the `hana-signer` contract, the answers
  to the spec's decisions 1 to 8, or about 4 to 6 weeks of work. So this records: **direction B chosen; the design to
  be approved by the Tech Lead before any code; the scope, the timing and the open decisions put to them in the
  spec.** It is not yet an approval of the design, of reversing D967 item 5's display-only rule (for opted-in pages),
  or of a contract upgrade outside the passkey change (D967 item 2). Nothing is to be built until the decisions marked
  "before any code" are answered: 0 (approve the design), 10 (the route), 8 (the providers on testnet), 11, 12 and 1.
- **The measurements behind it** (five fresh Google sign-ins by the Tech Lead, Chrome, sandbox-dev's deployed demo at
  `develop` @ `9820ea49`, after D979 and D980 went live that day): token to addresses median **9.88 s** (range 8.20 to
  10.94 s; 11.72 s after the dRPC swap, 14.3 s before it); token to our checks done (`verify` end) median 2.40 s (2.84,
  2.69, 2.40, 1.06, 1.99); our checks before the transaction is sent about 3.5 s in all; NEAR and the MPC about 5.6 s
  (sent to outcome 5.55, 5.59, 6.42, 6.05, 5.59); about 0.5 s after. sandbox-dev's providers: FastNEAR about 227 ms,
  dRPC about 251 ms (D977).
- **What B would gain, estimated:** an opted-in partner's page gets the addresses about **2.75 s** after the token (the
  later of the sign-in's `chain` step and checks-done + about 0.35 s for the early check on fast providers), against
  9.88 s today. Not measured. **The spec's earlier "about a second" (and "≈ 0.5–1.5 s") was too optimistic**: nothing
  may show before the real sign-in has chosen its wallet, which comes after our checks.
- **The design put to the Tech Lead** (spec, "Option B: the design"): the opt-in in two layers (a per-app setting staff
  switch on after the partner accepts the terms, and the page's own SDK setting, through a new port request an older
  vault answers with "unsupported"); a separate event, `unconfirmedAddresses {attempt, addresses}`, then exactly one
  `unconfirmedAddressesEnd {attempt, outcome: confirmed | discard}` before `login()` settles; never through `login()`,
  `accountsChanged`, `hana.addresses`, `eth_accounts` or the wallet-kit adapters; sent only under the one rule (the
  real sign-in at `chain`, no link, the same path), so the linked-wallet notice always comes first; only records a
  later sign-in's key has already confirmed (new, decision 11); Journear's sign-in window shows words only; the early
  check shares D980's reads already in flight, never their judgement; a mismatch sends `discard` first, ends the
  sign-in and alerts staff with whether a page had the address; threat model additions; tests that no ordinary
  address surface carries an unconfirmed address; partner docs and a terms clause for the Tech Lead to approve.
- **Decision 8, checked against public sources** (2026-12-08): FastNEAR runs `test.rpc.fastnear.com` (by its domain and
  nodes; that name is in neither NEAR's provider list nor FastNEAR's docs, which list `rpc.testnet.fastnear.com`,
  served by the same four nodes); FastNEAR also maintains `rpc.testnet.near.org` (NEAR's deprecation notice; a shared
  node), confirming D903's note. dRPC says its providers are independent third-party companies and its free plan uses
  "public nodes only", without naming them; 20 reads all came from dRPC's `drpc-core-free` pool, from two nodes that
  are not FastNEAR's four. **Not confirmed**: who runs those nodes, or that dRPC never routes to FastNEAR. Recommended:
  accept for testnet on this evidence, ask dRPC in writing; production needs two operators named and confirmed in
  writing (D903).
- **Sequencing, two routes** (decision 10; the spec's "Sequencing"): no passkey contract code exists yet (the toolchain
  step is done and deployed; pieces 2 and 3 not started; the passkey spec not approved). (i) Wait for v5: B on
  sandbox-dev from about mid-February 2027 at the earliest (if the passkey contract work starts now and v5 comes to
  sandbox-dev early), more likely March to April 2027. (ii) A governed upgrade of its own (recommended): B on
  sandbox-dev about 7 to 9 weeks after approval, around February 2027; the Tech Lead runs one extra upgrade and
  migration; the passkey change becomes v6. Build plan for B: about 27 to 36 working days.
- **Decisions put to the Tech Lead, each with a recommendation** (the spec's table): 0 approve the design; 10 route
  (ii); 8 accept the providers for testnet, ask dRPC; 11 only confirmed records (yes); 12 two-layer opt-in (yes); 1 one
  fingerprint per chain (yes); 2 words only in the window; 4 a mismatch ends the sign-in; 5 a rebuildable salt; 6
  allow salts for partners with their own Google client (the identity token already carries a signed `wallets`
  claim for Stellar and EVM, checked in the code); 3 no staff restore; 13 the two wait messages (yes); 14 the terms
  clause (the Tech Lead approves); 7 only under route (i); 9 send NEAR's questions (not blocking).
- Rejected: nothing new. D967 item 4 (addresses from the database with no proof) stays rejected; A stays closed.
- **2026-12-08, later: the Tech Lead's answers** ("yes agreed with recommendations"): **decision 10, route (ii)**: the
  fingerprint goes in a governed upgrade of its own before the passkey change (its layout v5, the passkey change v6);
  this amends D967 item 2. **Decision 8**: accept FastNEAR and dRPC for testnet, and ask dRPC in writing who runs its
  nodes; production needs two named operators confirmed in writing. **Decision 11**: yes, only records a later
  sign-in's key already confirmed are sent to partner pages. **Decision 12**: yes, the two-layer opt-in. **Decision
  1**: yes, one fingerprint per chain, written once. **Decision 0 (approve the design) is not given**: it waits for
  the revision below.
- **2026-12-08, later: an independent security review of PR 240**, verdict "not safe to approve as written; safe with
  findings 1 to 4 changed; fix 5 to 7 before build". Each finding was checked against the code and held; the spec's
  "What the review of PR 240 changed" lists them. The design changes: (1) the confirm route accepts only a different,
  used session opened after the row went on chain, which looked the row up in this sign-in, never an unlock (the
  writing session is kept on the row); (2) one table of record states, the withdrawal covering `confirmed`, a restore
  replaying withdrawals over `confirmed` rows; (3) a member's sign-in sends addresses only where this device's pin
  already names that root, and any exit after sending other than `confirmed` or a cancel raises an alert with the
  reason (two NEAR providers lying together could otherwise deliver another real wallet's addresses); (4) a mismatch
  ends the sign-in only if something was sent; (5) wider leak tests; (6) off switches: the app setting re-read within
  10 s, an environment-wide switch, a playbook step un-confirming every record; (7) a withdrawal names the derived
  address and changes only a row that differs; (8) privacy notes (the second provider sees the `sub` at every
  sign-in; a leaked salt secret matches accounts to addresses with on-chain proof; decision 6's stronger reason, an
  own-client partner can already derive its users' keys); (9) the lookup has its own budget and never touches the
  app's quota; (10) the contract's storage key position, what stays if B is dropped, the view's finality; (11) A's
  leftovers rewritten. New decisions for the Tech Lead: 15 (replaces 4: refuse only if something was sent), 16 (the
  member pin rule; before any code), 17 (the environment-wide off switch), 18 (production privacy for the second
  provider). The build estimate grows to about 31 to 40 working days; B on sandbox-dev about 8 to 10 weeks after
  approval, around February to early March 2027. Still blocking any code: decisions 0 and 16.
- **2026-12-08, later still: a re-review of `271153a5`**, verdict "safe to approve with named changes"; the first
  review's findings 2 to 7 and 9 closed. Each point checked against the code and held; the spec's "What the re-review
  changed" lists them. The design changes: (1) the confirm route's "opened after" rule reads a new contract view,
  `get_session_opened` (the contract already stores `created_at_ms`, but `get_session` leaves it out), added in B's
  own upgrade as a new view so `get_session`'s answer and its callers don't change; the API's own relay record was
  the alternative, not chosen (the API's word, lost in a restore); a design choice, not a decision; (2) over a
  threshold of withdrawals the API holds them as `disputed`, sets the environment's off switch and alerts, and staff
  resolve them either way by a playbook (new decision 19, recommended yes); on the no-send path the withdrawal runs in
  the background; (3) the lookup's budget is per identity too, with an alert; (4) the pin is per browser and per
  partner site, and private windows or cleared frame storage give words only (decision 16's cost corrected); (5) the
  vault deletes a member's pin after "I didn't do this" or a removal from its notice; (6) no address is recorded by a
  withdrawal; `writer_session_pk` is the session whose payload is on chain; an own-client partner can also confirm a
  wrong record (it can already take keys); (7) a leaked salt secret needs nothing else, since paths are public; the
  fingerprint view is read at optimistic finality like the vault's other views; the sign-in window's text rewritten
  to words only. Estimate: about 35 to 44 working days; B on sandbox-dev about 9 to 11 weeks after approval, around
  late February to mid-March 2027. Still blocking any code: decisions 0 and 16. Settled the same day for the
  builders of piece 1 (PR 242): the contract requires the entries in the fixed order stellar, evm, near (a subset
  keeps it) because the order is signed; byte arguments are JSON number arrays as in every existing method; the
  contract accepts only its own generation (1) and derivation versions [1], never 0; piece 1 lives in the repo-only
  subpath `@hana-id/core/wallet-fingerprint`, and the entry's domain text, which has no terminator, is guarded by a
  scan test that no other text extends it.
- **2026-12-08, evening: the Tech Lead approved the design** ("yes approve decisions 0") and answered the rest of
  what blocked code. Decisions 15, 13, 17, 19, 5, 6 and 3: as recommended. **Decision 16: built as a staff switch per
  environment, off by default on sandbox and production** (their reason: two NEAR providers lying together is rare,
  "I think we're overthinking it"); with it off, a member's sign-in gets early addresses like any other, and the
  protection against a wrong linked wallet's addresses reaching a partner's app rests on the two providers being run
  separately, which makes decision 18's written confirmation more important before production; the pin clearing and
  alerts stay either way. **Decision 2 reversed from the recommendation: the sign-in window shows shortened addresses**
  (`0x3623…fE72`), not copyable or selectable, marked as still loading, replaced when the key confirms (their reason:
  a user who can't obtain the full address can't send money to a poisoned one); the look-alike counter-argument is
  known and accepted for a wait of about 6 seconds; the window is sent only the shortened strings and shows them only
  from key-confirmed records. **Confirmed by the Tech Lead the same evening:** Passport Home stays as it is (D967 item
  6 unchanged, no shortened forms), so the window and Home differ on purpose; a mismatch where only the window
  showed shortened addresses counts as nothing sent under decision 15; the display rule (unconfirmed status,
  shortened, no copy, never a deposit address until confirmed) applies in a partner's own app; the partner and admin
  consoles stay as they are. **New requirement of theirs:** the SDK tells a partner's app an early address is not yet
  verified: each address is an `UnconfirmedAddress` object (`status: 'unconfirmed'`, a shortened `display`,
  `readOnlyAddress`), not a string, whose `toString()`/`toJSON()` give no full address; the docs and terms clause
  carry the rule; the app still receives the full address, so the rule is in the terms, not enforced. From PR 242's
  review, decided by the coordinator: the entry's text gains a 0x00 terminator; strings must be well formed; a
  `refused_signatures` vector block; the TypeScript check's strictness against `env::ed25519_verify` open until piece
  2 pins it. Still open: 18 (before production), 14 (before real partners), 9. Estimate: 38 to 48 working days; B on
  sandbox-dev about 10 to 12 weeks after the approval, around mid-February to early March 2027.
- **2026-12-08: piece 1 built** (`packages/core`, PR 242): the fingerprint and write builders as the spec's "The
  fingerprint" and "What authorises a write", with the review's changes (the 0x00 after the entry's text, entries in
  the fixed order, lone surrogates refused, an all-zero entry refused as the contract refuses it); strict canonical
  addresses; shared vectors `wallet-fingerprint-v1.json` pinned by SHA-256, with `refused_signatures` for the contract
  piece to pin. A repo-only subpath, `@hana-id/core/wallet-fingerprint`, that nothing uses yet.
- **2026-12-08: piece 4b built** (branch `feat/instant-signin-window`, not merged, not deployed): the display half of
  piece 4, against a fake of the early check. Choices made in the build, each the stricter reading, to confirm at
  review: (a) the seam is pull-style, `VaultOptions.earlySource(milestones) → {result, verdict, shown}`, and the
  display re-checks every address it is given; (b) the page's send re-checks all three layers at that moment, and an
  answer of the app's setting other than exactly `true` is off; (c) the window waits at most 2 s for the verdict
  before the vault's last word, then goes back to the plain wait; (d) a first sign-in's "Creating your wallet" stays
  until the last word; (e) `readOnlyAddress` is a getter, so spreading or cloning an `UnconfirmedAddress` carries no
  full address; (f) the window's stop text for `wallet_check_failed` ("The sign-in stopped to keep your wallet safe.
  Nothing was moved. Please sign in again from the app.") is added beside the code piece 4a defines; (g) the SDK goes
  to 0.6.0 here, the version the vault's gate needs. The words are the Tech Lead's to approve from the screenshots.
- **2026-12-09: piece 4b after its review** (PR 250, "ready to merge after named changes"; same branch, not merged):
  (H1) the display compares the key's own addresses itself (from the sign-in's `key` milestone) at the verdict and
  again at the end against the session's addresses, so a source's `confirmed` with other addresses is `discard`;
  (M1) the display subscribes to the key, the verdict and the result when it is made, sends nothing new once the key
  or the verdict is in, and the read of the app's setting races them (a slow read never adds the 2 s wait or a discard
  after a confirmed verdict); (M2) an early notice's write is tried up to 3 times, and the window passes an empty slot
  only where it can only have been an early notice, keeping every other notice's strict order; (M3) the SDK holds a
  `confirmed` end until `hana.addresses` is set; (L1) a link closes the display and a result after the key is dropped;
  (L2) the opt-in says no at once without an early source, answers apply in send order on two clocks, a fresh answer
  is kept 10 s and a failed read is retried at most every 2 s; (L6) "Ethereum-style" in the demo too. The stop text
  is now "The sign-in stopped to keep your wallet safe. No money was moved. Please sign in again from the app."
  (pending the Tech Lead's approval of all the words). Refusing a sign-in on a mismatch (review M4) is left to the join
  with piece 4a, which now does it itself. Nothing of SDK 0.6.0 is published until all of B's SDK changes are in it.
- Address impact: **none, on either route.** The fingerprint is computed from addresses after the key exists; the
  contract's `migrate` adds an empty map and touches no session, account, path or `opened` mark; derivation v1 and
  the sign-in transaction are unchanged; the opt-in, events and the `confirmed` state are outside the contract.
- **2026-12-08: piece 3, first part built** (the API and its database; branch `feat/instant-signin-api`, not merged,
  not deployed, off): migration 0040; salts from one secret, `FINGERPRINT_SALT_KEY` (decision 5); `pending` rows and
  salts in the wallet record's answer; `POST /v1/wallets/lookup`; the confirm route with its six rules; the vault's and
  Passport Home's withdrawals with `disputed` and the threshold (decision 19); the discard report; budgets per app and
  per identity, never the app's quota; the env's switch (decision 17), the member pin rule (decision 16) and each app's
  `earlyAddresses`, with admin commands; five alert kinds with playbooks. Not in this part: the API's fingerprint write
  relay, which waits for the contract (PR 244) and the session-pool keys' new method (docs/operations.md "Instant
  sign-in"). Readings taken where the spec left room, each the safer one: Home's app list gets no salts (the spec's
  Passport Home item 2 leaves it open; Home needs none for its withdrawal); every "no" after a signature answers the same
  as success (`{known: false}`, `{confirmed: []}`, `{reported: true}`); the lookup checks the token's audience after the
  signature, so a forged request costs no chain read; while withdrawals are held only the held alert is sent, not one per
  wallet; alerts name the chain and flags, never an address; lookups and withdrawals are kept two days; a row enters
  `disputed` only keeping the state it had; the discard report is proved by the session's signature and the API's own
  lookup record, with no chain read; the API only ever turns the switch off. Address impact: **none** (records are
  computed from addresses after the key exists; no path, derivation or key changes).
- **2026-12-08: decision 19's mechanism refined (proposed, for the Tech Lead to see; what decision 19 is for is
  unchanged).** A review of the first build found the safeguard could be tripped cheaply: one hourly count of every
  withdrawal request, so a person with a few sessions, even reporting the `pending` rows their own sign-in had just
  made, could switch instant sign-in off for everyone. Built instead (`apps/api/src/fingerprints/withdraw.ts`):
  only established records count (`on_chain`, `confirmed`; a `pending` row is withdrawn quietly, with no alert);
  each wallet counts once (so each identity, Home identity and session at most once per scope); the scope is held
  first, past max(5, 1% of its hour's lookups) wallets (its lookups answer no, its confirms confirm nothing, its
  reports become `disputed`); the env only past max(10, 1% of the env's lookups) wallets with each scope counting at
  most its own threshold and half the env's (so it needs three scopes at least), or 3 scopes held in the hour; holds
  stay until staff release them (`instant-signin:release <scope>`, `instant-signin:on`). Why these numbers: 10 and 1%
  are the spec's; 5 per scope is half the env's floor so a faulty release is caught in a busy scope before it spreads,
  while one person needs 6 accounts of their own, each signed in with its entries written on chain, to hold one scope;
  3 scopes, because a faulty vault or Home release shows up in every scope with traffic, while one person must buy
  wallets in three. What one actor can still do: hold a scope they can create wallets in (6 accounts in an hour), or
  the env (over 10 accounts across 3 scopes, or 18 to trip 3 scopes); the effect is the early display off there until
  staff release it, sign-in unchanged, staff paged once.
- **2026-12-08, correction after PR 246's review: the attack costs above were wrong, and the rule is replaced by
  D986.** `COUNT(DISTINCT user_id)` is counted per scope, a wallet's `user_id` is a different HMAC in each scope, and
  the scopes' counts were summed: so **one** account with a wallet in 11 scopes (Passport Home's route takes any scope)
  tripped the env; 4 accounts in 3 scopes (4 + 4 + 4 = 12 > 10) tripped it with no scope held first; and the
  "3 scopes held" rule cost 6 accounts in each of 3 scopes. A held scope also took everyone's early display away there,
  not only the reporter's. The Tech Lead decided the replacement on 2026-12-08: D986.
- **2026-12-08: piece 4a built (the vault's early check, no display; branch `feat/instant-signin-vault`, PR 249, on
  top of PR 246, not merged, off).** Three readings where the spec left room, each the safer one:
  - **Each provider alone, always.** The early check reads `get_identity` (and a member's root) on each of the two
    providers separately. It does not reuse D980's first `get_identity`, which goes to the primary with a fallback to
    the second: one provider could then count as both. It shares only the single-provider reads with D980 (one
    request per provider, method and arguments), so it costs no extra request there.
  - **A pin that can't be read counts as "no pin".** With decision 16's member pin rule on, a member's addresses are
    shown only if this device's pin names the root; a pin that can't be read within 1 s (or fails) shows nothing. In
    the same way, a browser mismatch mark that can't be read in 1 s counts as set.
  - **A withdrawal only for a real difference.** The key's addresses are compared only on the path that was let
    through, and a withdrawal is sent only for a chain that passed the check and then differed, naming the key's own
    address. A vault bug that produced a non-canonical address on a chain counts as a difference there but never
    withdraws it (it can't withdraw a true record); since PR 249's review the comparison is per chain, so it doesn't
    hide a real difference on another chain either.
  Also built on the coordinator's word of 2026-12-08 (D988 point 1): the check runs on the env's switch (GET /v1/app's
  `instantSignin`, as the API piece named it), for the sign-in window's lines; the partner's page may
  get addresses only when the app's own `earlyAddresses` is on too. And every exit after addresses reached the page
  (a cancel, a newer sign-in, a logout, the time limit, the vault's page going away) ends the early part once and
  tells the page to discard them. A discard report to the API follows the spec's line "every exit other than
  `confirmed` or the user cancelling raises a staff alert" (the coordinator, 2026-12-08: the approved spec over a first
  instruction to report a cancel as `other`): **no report** for the user's own action, which the vault reads as every
  `login_cancelled` (a cancel, the sign-in window closed, a newer sign-in, a logout here or in another tab: each is
  something the user did, and the spec names no exception) and `popup_blocked`; **a report** for the time limit
  (`timeout`), the pairing check, an unchecked identity and any other error, and for the vault's page going away
  (`other`: the vault can't tell a user closing the tab from a page removing its frame or navigating mid sign-in, and
  the spec exempts only the user cancelling).
- **2026-12-08: after PR 249's review (the coordinator's named changes).** (1) The sign-in is refused (`refuse`) only
  when a chain that differs was sent to the page; a difference only on chains the page never got is "nothing sent":
  the sign-in finishes, the withdrawal goes in the background, and the page's chains (all equal to the key's) end
  `confirmed`. (2) The vault acts on `refuse` itself, not piece 4b: it awaits the reports (at most 3 s), revokes the
  session and fails with the new error code `wallet_check_failed` ("The sign-in stopped to keep your wallet safe.
  Nothing was moved. Please sign in again."). (3) `confirmed` reaches the page only when the sign-in is really done;
  a failure in the vault's last steps gives `void`. (4) The page going away is reported with its own reason,
  `page_closed` (added to core's closed list in this branch, so the API accepts it), and only a real `pagehide`, not
  one into the back/forward cache. (5) A browser's mismatch mark names the records' generation too, so new records
  after a withdrawal start unmarked. (6) `earlyAddresses: true` without `instantSignin: true` is now off: the API
  never sends it so (its env switch gates the app's setting), and the vault no longer reads an older API's answer.
- **2026-12-09: after PR 249's re-review.** Only a confirming outcome waits for the sign-in to be done; a discard (a
  moved path after addresses were sent) is told at once, since the vault's last steps can wait on the user. A refused
  sign-in zeroes the key before its waits, and a failed revocation is tried once more in the background (2 s later);
  a cancel during the refusal's wait still ends it with `wallet_check_failed`. `page_closed` sits before `other` in
  core's list, as the API branch has it.
- **2026-12-09: the Tech Lead approved the sign-in window's wording** ("wording is ok"), from the screenshots of piece
  4b. Approved strings: "Loading your wallet", "Creating your wallet", "Still loading", and the stop text for
  `wallet_check_failed`, "The sign-in stopped to keep your wallet safe. No money was moved. Please sign in again from
  the app." The join below changes none of them.
- **2026-12-09: pieces 4a and 4b joined** (branch `feat/instant-signin-join`, from `feat/instant-signin-vault` with
  `feat/instant-signin-window` merged in; PR against `feat/instant-signin-vault`, not merged, not deployed, off). The
  display is pushed by the early part's observer (`onResult`, `onOutcome`); the pull seam `VaultOptions.earlySource`
  and its milestones are gone, and every build connects the real check (with the env's switch off, not one extra
  request, port message or window notice). One ordering for "nothing after the key": the display stops sending at
  `keyArrived`, which comes before the early part's `settle` (after which it ignores `sentToPage`), and a page send
  reports `sentToPage(chains)` before `page.send` in one synchronous block, so an unreported send is impossible. The
  window gets `windowAddresses` (the env's switch, every app); the page only `sendableAddresses` and, at the moment of
  sending, the env's and the app's switches together, fresh (`earlySwitches(app).page`, also the opt-in's
  `{enabled}`). `confirmed` to the page needs the early part's `confirmed` page end and the display's own key check. A
  first sign-in keeps "Creating your wallet" to the last word; a `void` (a moved path, a check still running, any
  exit) discards to the page and the window at once. One attempt id per sign-in (the early part's). The display's port
  is renamed `EarlyPagePort` (the early part keeps `EarlyPage`). The refusal has one wording: the window's approved
  text (`WALLET_CHECK_FAILED_TEXT`); the SDK's `userMessage` is the same without " from the app" ("The sign-in stopped
  to keep your wallet safe. No money was moved. Please sign in again.", was "Nothing was moved"); for the Tech Lead to
  approve. New: `loginProgress` stages `wallet_found` / `wallet_new` (SDK 0.6.0 only; core `LOGIN_STAGES`), React's
  `useHana().loginStage`, the demo's progress words "Loading your wallet…" / "Creating your wallet…" (the window's
  approved words; for the Tech Lead to confirm). Left out on purpose: "requests before the key is ready are held".
  SDK stays 0.6.0, unpublished. Address impact: **none.**
- **2026-12-09: the Tech Lead approved the join's three small wordings** ("ok on the three small wordings"): the SDK's
  `userMessage` for `wallet_check_failed`, "The sign-in stopped to keep your wallet safe. No money was moved. Please
  sign in again."; the demo's progress words "Loading your wallet…" / "Creating your wallet…"; and the partner docs
  paragraph on unconfirmed addresses (`integration.md`).
- **2026-12-09: after PR 251's review** (branch `feat/instant-signin-join`). A held `confirmed` in the SDK always
  ends: every `accountsChanged` settles it, also one that changes nothing (a sign-in back into the wallet the page
  already has, e.g. "Continue signing in", which has no `login()` answer), and a backstop settles it 2 s after
  `loginProgress: done` (`EARLY_CONFIRM_BACKSTOP_MS`); settling means `confirmed` when every unconfirmed address is
  the page's signed-in one, else `discard`. The window reads ahead past an empty slot only in its
  early wait and only to the last word: with instant sign-in off it makes exactly the reads it made before (tested
  by request count); a lost `early_found` / `early_new` waits for the window's limit like any lost notice. The
  operations order says the sign-in pages go before or with the vault (`deploy:env` deploys the vault first, which is
  safe only because the environment's switch is off for the whole deploy). The partner docs say a debugger or
  `console.log` of the object may show the full address. No new user-facing words. Address impact: **none.**
- **2026-12-09: after PR 251's re-check: a refusal keeps its `early_discard`.** The review's item 5 (send the window
  straight to the stop) was dropped by the reviewer on the re-check: the stop can come seconds later (up to 3 s of
  reports, then the revocation's network calls), and the window would keep showing lines from a record the vault
  already knows is wrong, marked "Still loading". Removing wrong lines at once matters more than skipping a brief plain
  wait: the window goes back to "Finishing sign-in…" at once, then shows the stop. The SDK's backstop now runs on
  injectable timers (`HanaClientDeps.timers`, default the global ones).
- **2026-12-08: piece 3's second part built (the fingerprint write; branch `feat/instant-signin-relay`, off, not
  deployed).** `POST /v1/wallets/fingerprints` relays `record_wallet_fingerprints` only for entries the API works out
  again from its own rows, reads the view first, relays at most 3 times per session key, sets a row's writer once, and
  raises `fingerprint_conflict`; the session pool's method list and gas (30 Tgas, the contract measured under 6) gain
  the method; usage migration 0012 adds the `wallet_fingerprints` endpoint. **The ordering constraint:** the
  session-pool keys can't call the method until a person re-adds them (`deploy-contract <env> --yes`), so the API
  checks the relayer account's keys before every relay and sends nothing until all of them can (no lost request, no
  nonce spent), and `instant-signin:on` refuses until then too. Readings taken (the safer one each time): a write is
  not stopped by held reports (D986 holds only reported records; the env-wide spike switches the env off, which
  stops writes); the pre-flight requires **every** key in `RELAYER_KEYS`, not most, since the failover may pick any;
  a malformed key list counts as "not ready" and is not cached; usage migration 0012 is checked by the deploy
  (`deploy:env`'s `migrations-ledger` pre-flight stops while a usage migration is pending; corrected 2026-12-08 after
  the re-review, B1: the first text said it wasn't; the runbook still orders it first). Address impact: **none**.
- **2026-12-08, PR 248's re-review:** (B3) the contract's `env::ed25519_verify` is cofactorless (ed25519-dalek's
  `verify`; checked by running a signature whose R carries a small-order part through near-sdk 5.30.2's unit-test
  host, which runs the node's host function: refused, while `@noble/curves` with zip215 off accepts it), so
  `verifyWalletFingerprintWrite` now also checks the cofactorless equation; the API never relays a signature the
  contract would refuse. The shared vectors gained this case in `refused_signatures` ("the valid key with R moved by a
  point of order 2"), pinned in both the TypeScript and the contract tests (SHA-256
  `81757d64689e5299bc374d0c4620675092f330a150d702925223fcc4f74c6ff8`). (B4) `on_chain_at` is the time after the view or the relay answered, not the request's start,
  since confirm's rule 3 has only a 5 s margin. (B5) the pre-flight and `instant-signin:on`/`status` also require the
  relayer account to be in `get_config().sponsors`: a function-call key can't attach the storage deposit a
  non-sponsor pays, so every write would fail on chain. Address impact: **none**.
- **2026-12-09: piece 4c built (the vault's record write; branch `feat/instant-signin-write`, from
  `feat/instant-signin-join` with `feat/instant-signin-relay` merged in; off, not merged, not deployed).** Session
  uses: none, so no change was needed: the contract's write is the session message at counter 0, which `derive_key`
  and `revoke_session` never accept, it doesn't move `used` and needs `used >= 1` (the sign-in's own derive), so it
  can't starve a derive or fail a sign-in in `'none'` persistence. The safer readings built: (1) the write needs this
  sign-in's early part (the env's switch in its GET /v1/app answer and the second provider, as the check does), the
  one rule held at `chain` (no link attached, the same identity), the key's path unmoved and no mismatch; anything
  else writes nothing. (2) Never after an unlock (the spec's "After an unlock too, possibly" settled as no: an unlock
  has no early part and no fresh lookup). (3) Only `pending` rows whose address is exactly the key's derived canonical
  address; the row's address is never used in its place; chains the check found on chain with the key's address are
  skipped. (4) A row `on_chain` or `confirmed` with another address is reported as a withdrawal (the spec's write path
  step 3), naming the key's own address, `sentToPage` and `shownInWindow` false; a `pending` row with another address
  is left alone. (5) The write starts once the record has answered and the sign-in is done, at most once, never
  retried, 15 s limit, every failure dropped, nothing sent once the session is no longer the signed-in one. (6) The
  writing sign-in never confirms what it writes (its confirm names only records found on chain before it). The e2e
  stack now makes records by real sign-ins (the Worker's own write route, a relay stand-in applying
  `record_wallet_fingerprints` after the contract's checks, each stack API's session-pool key on the mocked relayer
  account); its seed route is removed. Address impact: **none** (no path, key, address or derivation change; with
  either switch off nothing is sent and nothing changes).
- **2026-12-09: after PR 253's review** (branch `feat/instant-signin-write`). (F1) No write plan in an env without
  its second NEAR provider: the early part still starts there (D980's reads), so the plan was made; a record nobody
  can check early shouldn't be written, and the stated rule said so. (F2) Tests added: a member with no link attached
  at this sign-in writes under the root's path; a hostile record answer (a `pending` address differing only in case,
  odd salts) writes nothing wrong. (F4, documented, not built) the residual of an entry written with a salt the API
  later doesn't serve (`security.md`, the record write), with a detection idea for the alerts piece. Address impact:
  **none.**
- **2026-12-09: Home's withdrawal and the pin clearing built** (branch `feat/instant-signin-home`, stacked on
  `feat/instant-signin-join`, not merged, not deployed). Passport Home, after opening a wallet, sends
  `POST /v1/home/fingerprint-withdraw {scopeId, chain, address}` once per chain whose directory address differs from
  the derived one (the derived address; fire and forget), beside its D967 report, **only where the page went on** (the
  own path with the API's own answer). Not covered: a fingerprint row that is wrong while the
  directory row matches (covering it would send a full derived address on every open; the vault's own check catches
  it at the next sign-in). Home's screens and words don't change. The vault deletes an identity's root pin (memory
  synchronously, then this app's store, not waited for, so a stuck IndexedDB never holds up the removal) at the start
  of `MemberRemove`, which covers both "I didn't do this" in the
  linked-wallet notice and "Remove this email" after a cancel found the link active; signing out still keeps pins;
  another app's pin is untouched. No new user-facing words. Address impact: **none.**
- **2026-12-09, PR 252's review: the narrow reading of "the same report also withdraws", to be shown to the Tech
  Lead.** Home withdraws only where the page went on, not where it stopped (a linked member's root path, or an answer
  the page looked up on NEAR itself): there the derived address may be the wrong one, and withdrawing a true
  established record is final (no way back but a raised generation). Nothing is lost: the D967 report still alerts
  staff when the page stopped, and the vault's own check withdraws a truly wrong record at the wallet's next sign-in.
  Chosen on review on 2026-12-09.
- **2026-12-09: the alerts piece built (piece 6), on the API side** (branch `feat/instant-signin-alerts`, stacked on
  `feat/instant-signin-write`, not merged, not deployed, off). As agreed in review the same day: the spec's watchdog
  row can't be built in the watchdog (it makes view calls on one RPC only, the contract has no counter view, and it
  can't read the environment's switch), so both checks run in the API and reach staff through the admin's security
  feed, inert while the switch is off. No watchdog code, no contract change (v5 stays as reviewed), no alert channel
  added or changed. (1) The "unverified record" report: the vault tells staff when a record the lookup served fails
  its check while both NEAR providers agree on the entry (PR 253's F4 detection idea); chains only, once per sign-in,
  never when the providers disagree or after the check stopped; the API takes it only for chains a lookup by that
  session key served, writes one `fingerprint_record_unverified` alert per wallet and chain (past 20 an hour for one
  app, one `burst`), and changes no record (a vault's word never moves a record). (2) The hourly count of records
  written: past max(200, 5 × the previous 24 hours' hourly average), one `fingerprint_write_volume` alert for the hour;
  the two numbers are first guesses, to tune on real traffic. **Later choice, option (a):** a counter view on the
  contract (like `get_link_stats`), so records written straight to the contract are counted too and the watchdog could
  read it; it needs a contract upgrade, so it waits. Migration 0041 (the two kinds, an index on `on_chain_at`); the
  API's deploy now requires 0041. Two playbooks. No new user-facing words. Address impact: **none.**
- **2026-12-09: after PR 254's review** (branch `feat/instant-signin-alerts`). The unverified report is the vault's
  claim, never proof, so: the alert carries the wallet's Support ID; its id covers the generation and a short hash of
  the served row (a changed record alerts again, so one early false report, for example a linked member's about the
  root's wallet, can't silence a later real one); only a report with a new alert counts toward the 20 an hour, and a
  report folded into a burst leaves a trail line with its Support ID; the lookup that backs a report is one lookup in
  the last 10 minutes (the confirm route's rule 4) covering every reported chain; the route reads the switch before
  any limiter (fully inert while off); the vault's request is keepalive. The playbook checks one row before acting and
  switches the environment off only on a real difference (a few accounts must not be able to make staff switch the
  feature off), names the real causes, and says the salt key can't cause this alert; the write-volume playbook says
  only the environment's switch stops writes. security.md says which alert catches which form of the known residual
  (a direct write first: `fingerprint_conflict`; a served row changed later: the unverified report). Address impact:
  **none.**
- **2026-12-09: after PR 254's re-check: a read-only staff check instead of a salt query.** The playbook's "check one
  first" printed `hex(salt)` from D1 to the staff terminal, against 0040's rule that salts are never shown or logged.
  It now uses `admin <env> instant-signin:check-record <support id> [--chain …]`: it reads the wallet's rows, reads
  `get_wallet_fingerprints` for its path on both providers, recomputes each entry in the process, and prints per
  chain only the record's state, whether the providers agree, and `matches` / `differs` / `no entry on chain` /
  `providers disagree`: never a salt, an entry, an address, the path or a sub. Read only, whatever the switch says;
  refuses an env with one provider. Address impact: **none.**
- **2026-12-09: after check-record's review: only a difference on a served record is real.** `differs` also covered
  cases that aren't a corrupted served record, and the playbook treated every `differs` as a reason to switch off. Now
  a separate outcome, `generation differs`, is checked before any entry (the contract and the API at different
  generations: a release mismatch, as the vault's `generation_differs`, never a reason to switch off; raised with
  engineering). A real difference is ONLY `differs` or `no entry on chain` on an `on_chain` or `confirmed` record; on
  any other state (pending, refused, disputed, withdrawn) the check prints the comparison marked as expected, not a
  served record. The playbook always runs it with the alert's `--chain` and says what to do for each outcome.
  Address impact: **none.**
- **2026-12-09: piece 7, the two test gaps before instant sign-in is switched on for partners** (branch
  `test/instant-signin-e2e-gaps`, tests and the test stack only). (1) A wrong record end to end: a planted EVM record
  both providers verify is shown and sent, then the sign-in stops (`wallet_check_failed`, `discard`, no session), the
  record is withdrawn and staff alerted (`fingerprint_mismatch`; `fingerprint_record_unverified` for a planted
  Stellar record in D1 only), and the next sign-in shows no line for it and signs in normally. Passport Home's
  withdrawal works end to end too. (2) The whole-run "no ordinary surface" sweep in a real browser (every message,
  storage, IndexedDB, URL and console line of the page, the vault's frame and the window, and the page's reads, proved
  live by a canary on each channel), plus unit tests for the React hooks and the Stellar Wallets Kit module. The tests
  found no leak and no wrong behaviour. Two test-stack changes: `/__e2e/fingerprint-forge` and
  `/__e2e/security-events` (Node test stack routes, never the Worker's); and the env's switch control is now counted,
  because the suite's instant sign-in tests run in parallel and one test's `off` switched the switch off under another
  (in the first runs a confirm never came). What these runs don't cover is listed in `security.md` ("what the
  end-to-end tests prove"). Address impact: **none.**
- **2026-12-09: piece 7 after PR 256's review** (same branch, tests and the test stack only). The sweep's allowance is
  now exact: an `unconfirmedAddresses` event may carry in `data.addresses` exactly the addresses the test expects
  (that field alone is taken out; the rest of the event is scanned), `unconfirmedAddressesEnd` none, and the window
  only the shortened form in its own markup (the window's message allowance was never used, a debug run showed, so it
  is gone). Scanned besides: each frame's DOM, title and window name, and every request body (none exempt: neither
  run reaches a route that carries an address before the key). Each address is looked for in full, as bytes in hex,
  in base64 and base64url (of its text and its bytes), shortened in any case, and as 12-character head and tail
  fragments. A canary on each recorded channel (a window message to itself, a cookie, a port read with
  `addEventListener`, history and the URL in every frame, a request URL and body). The wrong-record test has its own
  scope (D986's hold could make its record `disputed` on a reused stack), and global-setup resets the counted switch
  at every run's start (`{reset: true}`), so an `on` left by a killed run doesn't outlive it. The stricter scans found
  no leak. Address impact: **none.**
- **2026-12-09: the whole-feature review, API side** (branch `fix/instant-signin-review-api`, not merged, not
  deployed). Fixes to the design as written, no new product choice:
  - **The generation raise needs a matching release.** The generation is a constant in two places, the contract
    (`FINGERPRINT_GENERATION`, fingerprints.rs) and core (fingerprint.ts, used by the API, the vault and the staff
    CLI); a raise is one branch changing both, the contract upgrade, then `deploy:env`, with the switch off between
    (either order is safe: the vault shows nothing on `generation_differs`, the API relays nothing on
    `write_generation`). The procedure is docs/operations.md "Instant sign-in: raising the generation"; the playbooks
    that name a raise link it.
  - **Rows follow the final chain only.** The write reads `get_wallet_fingerprints` at final finality, and the relay's
    answer (optimistic) marks nothing: rows are marked from the final view, read again up to 3 times 1 s apart; a
    chain not final by then stays `pending` and the next request settles it. A reverted block can't leave a row
    `on_chain` with nothing on chain.
  - **Rule 3 compares two chain times.** `on_chain_at` is now the block time of the final block whose view showed the
    entry (one `block` read), so the confirm's "opened after the record reached the chain" compares chain time with
    chain time (`get_session_opened` is the opening block's time). Rows written before carry the Worker's clock, within
    about a second, inside the rule's 5 s margin.
  - **A withdrawal is applied when the app's setting can't be read** (read as not sent to a page), instead of being
    dropped with a 503: a dropped report would let the same wrong address be shown again.
  - **Not built: a `discarded {reason: mismatch}` report applying the withdrawal.** It names the chains the page was
    sent, not the chain whose address differed and no address, so applying it would withdraw records the vault found
    right: more power than a withdrawal. The vault already sends one withdrawal per differing chain (browser side).
  - **The lookup's identity budget counts by the path's identity** (a member's lookups count against its root), so one
    person can't multiply the budget with member wallets. Alerts: the app's budget once per app and hour; the identity
    budget once per env and hour with no app, org or scope; the session-key budget none (a log line).
  - **The compromise playbooks** (origin, API or Cloudflare, email issuer key, both Google clients) switch instant
    sign-in off, wait 24 hours (the longest session on chain) or retire every session, then stop sending or raise the
    generation: the contract takes a record from any live session whatever the env's switch says.
  - **One session read, no retry, on write, confirm and withdraw** (`singleRead`): every honest call comes after
    `derive_key`, so the session is long visible; a key that isn't there costs one read. Withdraw and confirm check
    the signature before any read; the write can't (its message names the session's path, which only the chain has).
  - **The write checks for a pause before relaying** (`write_paused`, rows stay `pending`, no relay spent), and the
    `fingerprint_conflict` alerts stop at 10 per scope and hour, then one summary.
  - **0041 (unmerged, applied nowhere) gains** a `security_events (kind, scope_id, detected_at)` index, the records'
    trigger re-created without `pending → withdrawn` (a pending record is deleted; 0040 isn't edited in place because
    wrangler tracks migrations by name, so a D1 that applied 0040 would never see the edit), and two small tables:
    `fingerprint_hold_releases` and `fingerprint_pending_withdrawn` (below and D986).
  - **A pending record reported wrong stays gone.** It is remembered with its address; a write already in flight
    that lands it on chain is moved on to `withdrawn` in the same batch. A report losing its compare-and-swap 3 times
    is logged at error level (`withdrawal_lost`).
  - **Staff tools:** `instant-signin:status` shows whether the API has `FINGERPRINT_SALT_KEY` (its name, from
    `wrangler secret list`, never a value) and `instant-signin:on` refuses without it; `env-secrets` never replaces
    a salt key the API already has without `--replace-salt-key` (asked for by name it refuses; a run of every secret
    leaves it as it is; each row keeps its own salt, so a new key is used
    only for rows made afterwards, and a row rebuilt after a D1 loss with another key ends `refused`; after a leak the
    key is replaced at once); `app:settings --early-addresses` now needs `--reason` and writes only with `--yes` (the
    reason in its `app_changes` row; the other flags still write at once, as before); the playbooks show each command
    as a dry run first. The D1 restore runbook switches instant sign-in off before and after the restore.
  - **The hourly prune** goes on while full batches come back, up to 100 rounds or 20 s a run (was at most 20,000 rows
    per table), and logs `prune_backlog` at error level if rows are left.
  - **Known gap:** a direct `pnpm --filter @hana-id/api deploy` checks only the API's D1 migrations, not usage
    migration 0012 (only `deploy:env` checks the usage ledger); documented in operations.md.
  - Address impact: **none.** Nothing here changes a path, a key, a salt already stored or a contract's code; the
    generation raise is documented, not done.
- **2026-12-09: after PR 258's re-check** (same branch). (1) **A relay clears the chain's remembered pending
  withdrawal first.** Without it a correct record could be withdrawn for good: a pending row withdrawn, the next full
  sign-in re-records the same address, the API relays (`recorded`) but the rows don't settle in that request (block
  not final in 3 reads, a timeout, an unreadable block time, a D1 failure), and the next request found the entry with
  no relay of its own and took it for the old write. A relay sent after the withdrawal is the legitimate re-record; the
  write in flight at the withdrawal relayed before the row was remembered, so it is still caught. What remains: if the
  in-flight write's entry is not yet final when the next sign-in's write reads the view (a few seconds), that write
  relays over it (`same`), clears the memory and settles `on_chain`; the next mismatch reports it again. Another device's
  write through the API clears it the same way (a full sign-in proved the address). `withdrawn_after_pending_withdrawal`
  stays a warning log, not an alert: it now means the in-flight write (or a direct contract write) landed after a
  pending-row report, and pending-row reports are quiet by design (alerted only past 20 a scope and hour); nothing for
  staff to do, the record is withdrawn as reported. (2) **A release's time is D1's clock**, not the staff machine's:
  reports are stamped by the API Worker's `Date.now()`, and D1's clock is the closest to it a command can reach (a
  laptop ahead by X minutes would have made every report final for X minutes after a release). (3) **The discard
  alert carries the wallet's Support ID**, and the playbook `early-addresses-discarded` replays a `mismatch` whose own
  withdrawal report was lost (`instant-signin:replay`, a dry run first). Address impact: **none.**
- **2026-12-09: after PR 258's second re-check (playbook only).** For a `mismatch` discard whose own withdrawal report
  was lost, `instant-signin:check-record` will most likely print `matches`: the record was written the same way in D1
  and on NEAR, and what disagreed is the person's key, which the check can't see. The step in `early-addresses-discarded`
  now uses the check only to read the record's state (and that the providers agree), says `matches` is expected there
  and is no reason to stop, and replays the chain named in the discard while it is still `on_chain` or `confirmed`, as
  the lost report would have done (it costs only that wallet its early display). `fingerprint-mismatch` and
  operations.md don't use the check for this case (operations.md's reading is for `fingerprint_record_unverified`,
  where it is right). Address impact: **none.**
- **2026-12-09: the whole-feature browser-side review's four low findings fixed** (branch
  `fix/instant-signin-review-browser`, from `test/instant-signin-e2e-gaps` @ `2bd000c8`; vault and tests). (1) A
  refused sign-in no longer waits without limit on its revocation: one try awaited for at most 6 s
  (`EARLY_REVOKE_WAIT_MS`, its request aborted), then `wallet_check_failed` and the window's `stop`; one more try in
  the background, bounded the same, holding only the session's keys, the NEAR view and the API client. (2) A lost
  `early_found` or `early_new` (every try failed) no longer hides the rest of the sign-in from the window (the `done`
  banners, the `stop`): before the follow-up channel closes, each early slot whose write hadn't landed is written
  again with `early_discard` (bounded, in the background; the window's reads are unchanged, so nothing is read ahead
  with instant sign-in off), and `shownInWindow` is reported only once the lines landed. (3) security.md now names the
  `wallet_found` / `wallet_new` stages as an accepted disclosure (decision 13: any SDK 0.6.0 page learns, once the env's
  switch is on, whether the account already has a wallet in this scope, before the sign-in completes); behaviour
  unchanged, raised with the Tech Lead. (4) The sweep also records every request's headers, and covers an opted-in
  app's page that doesn't ask and the sweep after a user's cancel; the rest is listed as not covered. Address impact:
  **none.**
- **2026-12-09: PR 257's review** (same branch). A rewrite of an early slot now supersedes the first write: it stops
  trying, and a 409 it gets after the rewrite began no longer counts as landed, so `shownInWindow` can't be reported
  for lines the window never showed. The sweep's device E proves its recorder with a canary after the discard, and
  every sweep waits for its pending header reads before it reads the records. Address impact: **none.**
- **2026-12-09: the secret-scan self-test's chance failure, fixed at its cause** (same branch, scripts only). The self-test
  failed once by chance. The cause: `gitleaks dir` skips a file whose first bytes look like an executable or an
  archive (`MZ`, `BZh`, `%PDF`, `Cr24`), and a random base64 key file starts with `MZ` about 1 time in 4096. Load
  played no part. The pre-commit hook (`gitleaks git --staged`) and CI's history scan read the text and catch such a
  file (checked by hand on `MZ` and `BZh` files), so the hook never passed one; only the self-test's directory scan
  could miss it. The self-test now scans staged in a throwaway git repository, as the hook does, checks the number of
  files staged, has two cases that start `MZ` and `BZh`, and is never retried.
- **2026-12-09: checking a deployed environment, and timing the early display** (branch `feat/instant-signin-smoke`,
  not merged, not deployed; items 6 and 7 of piece 6's list). (1) The read-only check is a Node script,
  `check-instant-signin <env> --key <pk_…>` in `scripts/` (beside `check-reviewed-near`), not a page in `apps/smoke`:
  the smoke pages are run by a person in a browser, and the routes to check answer only the vault's origin, which a
  page can't send. It keeps the smoke pages' model: a test app's public key and origin, no secret, no D1 access of its
  own (`--d1` uses the operator's wrangler login for two reads, as `deploy-check --d1` and `instant-signin:status` do).
  Every request is refused or answered before any row, alert or relay (empty bodies; an unsigned lookup only while
  the switch is off); an API test sends the same requests to the Worker and finds every table and the relay
  unchanged. (2) The timing spec on the local stack only reports (no limit on speed: the mocked chain answers at once);
  sandbox-dev's five timed sign-ins per browser are by hand, read from the vault's `hana-early:*` marks and its last
  `login-relay` answer on the vault's own clock (operations.md). The repo had no written procedure for saving a Chrome
  profile: operations.md now has one. (3) The partner sentence and the 0.6.0 release notes' rule are written and
  marked as waiting for the Tech Lead's approval. Address impact: **none.**
- **2026-12-09: PR 259's review** (same branch). If the switch is turned on between the check's GET /v1/app and its
  unsigned lookup, the check reads GET /v1/app again and says so ("run again with --expect on") instead of reporting a
  wrong answer; an API test pins that such a lookup is refused at the token (401 `invalid_token`) with nothing written
  and no lookup budget counted. The timing steps say to reload before each sign-in, how to find the vault frame
  (`hana-vault-…`), and to paste only the given line. The partner wording is shorter, still awaiting approval.
  Address impact: **none.**
- **2026-12-09: the Tech Lead approved the wording** ("both ok"): the two staff labels in the admin console's alert
  list ("Instant sign-in: a wallet record Journear served doesn’t match the one on chain" and "Instant sign-in: many
  more wallet records written in an hour than usual"), the partner guide's paragraph on addresses before sign-in
  finishes (`docs/partner-start-here.md`) and the SDK 0.6.0 release-notes rule (`docs/integration.md`). The "awaiting
  approval" markers are removed. Address impact: **none.**
- **2026-12-09: the check's first run on a deployed env (sandbox-dev, after the deploy of `beba91b6` and the v5
  upgrade) failed twice, both faults of the check, not of the env.** It required the off lookup's answer to be exactly
  `{known: false}`, but the API adds `requestId` to every answer (its unit tests used a made-up answer without it); and
  it failed a switch with no row, which is the switch never set (`instant-signin:status`: "off (never set)"). Fixed on
  `fix/instant-signin-check-real-api`: `known: false` with at most a string `requestId`; no row reads as off. Lesson:
  a check of a deployed env needs one run against a real answer before it is called done. Address impact: **none.**
- **2026-12-09: decision 13's stages are kept as they are** (the Tech Lead: "keep the stages as they are"). The
  whole-feature review pointed out what they disclose: whenever the env's switch is on, every page on SDK 0.6.0 or
  later gets `loginProgress: wallet_found` or `wallet_new`, so it learns whether the chosen account already has a
  wallet in its scope before the sign-in completes, even if the sign-in is then cancelled (no address goes with it).
  Asked whether to keep that, the Tech Lead confirmed decision 13 on 2026-12-09: every partner on the new SDK can show
  the right wait. Nothing changes in the code; security.md's "being asked" wording is removed. Address impact: **none.**
- **2026-12-09: on sandbox-dev records never confirmed and no early address was ever shown; step 0 of the rethink
  fixes the confirm** (branch `fix/instant-signin-confirm-real-network`, not merged, not deployed; the rethink's other
  steps are not decided and nothing of them is built). **The defect:** on sandbox-dev (build `beba91b6`, switch on) the
  first sign-in wrote the records (on chain 5 s later); the next six each made a lookup that found the wallet, and none
  confirmed; a seventh did. **The cause, from the code:** the vault sent the confirm only when that sign-in's early
  check had finished and passed before the key arrived (`decide`, gate `released`); the check gave up quietly when the
  lookup took over 1 s (the request was aborted) or the whole check over 2.5 s, or when either provider's read failed
  once; and the confirm was sent once, with no retry. The deployed confirm route took 1.5 s, so the lookup is likely
  near or over 1 s (not yet measured). No confirm meant no `confirmed` record, so no early display the next time
  either. **The fix (vault only; no API, contract, SDK or wording change):** the lookup belongs to the sign-in's early
  part, not the check, and runs until it answers, the sign-in ends or 15 s; the check has no display deadline (15 s
  outer bound) and shows its result whenever it comes before the key; a provider read that fails is made once more on
  that provider; the confirm is decoupled from the display: sent once the key has arrived and the lookup has answered,
  in either order, for `on_chain` records equal to the key's address, when the one rule held at `chain`, the path did
  not move, the lookup named that path, every record it served equals the key's address, the page has not stopped
  after a mismatch, the sign-in has not failed and this sign-in's own record write doesn't cover the chain (the writer
  now tells the early part before it sends); up to 3 tries 2 s apart on a network failure, a time-out or a 5xx (a 4xx
  or a 200 is final; the API allows 3 a day per session key). "Not failed" holds when the key arrives: the first try
  can go before `done`, so a sign-in that fails at a later step may already have confirmed (this key did derive those
  addresses; the old code had the same timing); only tries 2 and 3 are dropped (PR 266's review). A check that ends
  after the key and disagrees with it is
  compared then, as "nothing sent": withdrawn, the page stopped, the browser's mark. A new mark,
  `hana-early:looked-up`, times the lookup's round trip. **What a confirm means now:** "a later key agreed with the
  row", no longer also "that vault saw the chain agree"; security.md "Instant sign-in: the vault's early check" argues
  why that adds no trust in the database. **The test lesson:** every instant sign-in e2e held POST /v1/login until the
  check had ended (`holdLogin`), and the vault's own login tests did the same, which forced the one order in which the
  old code worked and hid the race. `apps/e2e/tests/instant-signin-real-network.spec.ts` never holds it (a fixed delay
  where a real derivation's seconds are needed); its three tests fail on the old code and pass on the new. **Still
  unmeasured:** the lookup's real round trip on sandbox-dev (the new mark shows it at the Tech Lead's next timed
  sign-in). Address impact: **none.**
- **2026-12-09: contract layout v5 means the wallet-fingerprint layout, for good.** sandbox-dev runs it since that
  day (`state_version` 5, code hash `7VG1jN2v…`; `operations.md` "What sandbox-dev runs"). The parked second-signer
  work (the governed signer-policy change, on the local, unpushed branch `feat/second-signer-s1`, its decisions there
  only) also called its layout v5 with events `1.4.0`. Before it merges it becomes **v6**: its field appended after
  `wallet_fingerprints`, a `migrate` from this v5 that keeps the v4 → v5 step, events **`1.5.0`**, and its tests,
  fixtures and docs renumbered with it (`contract-interface.md`, "Layout numbers: one number, one layout"). Nothing
  of that branch is changed here. Address impact: **none** (the second-signer change touches no path or derivation;
  it changes who can sign email login tokens, through the council).
- **2026-12-09: the lookup's `budgets` phase, partly side by side** (branch `perf/wallet-lookup-budgets`, not merged,
  not deployed). Measured on sandbox-dev (one real request at `f8589993`, entering at SIN): `POST /v1/wallets/lookup`
  200 `lookup_known` in 1867 ms, phases `app` 86, `checks` 72, `budgets` 1244, `path` 364, `rows` 101 (for comparison,
  a `/v1/wallets/fingerprints/confirm` in 1547 ms: `app` 96, `checks` 507, `session` 513, `d1` 431). **From the code:**
  `budgets` was five waits, one after another: step 5b's chain reads (`scope_for_client`; for a shared client
  `get_config` then `get_scope`; `get_config` and `get_issuer` for the chain gate; each cached 60 s per Worker
  instance only), the identity budget's hit on its own `lookup-id:<identity key>` limiter object (one object per
  identity, created in the env's `durableObjectLocation`), the app's budget on `app:<id>`, then the session-key count in
  D1. **Inferred, not measured:** most of the 1244 ms is cold NEAR reads (`path`, a single `get_identity` read, took
  364 ms) and the identity's object, used about once per sign-in and so likely asleep or new (the confirm's `checks`,
  one hit on a brand-new per-session-key object, took about 500 ms). **The change:** the identity budget's hit runs
  beside 5b's reads, then the app's budget beside the session-key count. The answers are judged in the documented
  order and every budget is charged as before: an identity hit that counted is given back when 5b refuses (only then,
  only in its own window; a failed give-back leaves the count), and the app's budget is never asked for a request 5b or
  the identity budget refuses. Four new phases (`audience`, `identityBudget`, `appBudget`, `sessionCount`, each its own
  round trip, overlapping) show after the next deploy which part is slow; `budgets` keeps its span, so it compares
  with the 1244 ms. **Expected:** `budgets` shrinks by the smaller of (5b's reads, the identity hit) plus the smaller of
  (the app hit, the D1 count): a few hundred ms when 5b's reads and the identity's object are both cold, little when
  5b's reads come from the cache. **Not changed:** `get_identity` (the `path` phase) stays after every budget (the
  budgets are what keeps a flood from reaching the NEAR RPC, which sign-ins share); the app's budget stays after the
  identity budget (one object for the whole app, which `/v1/login`'s limits share too); the identity budget stays one
  object per identity (moving the counters elsewhere would reset them once). Address impact: **none.**
- **2026-12-09: PR 272's security review (Medium), fixed** (same branch). The token's audience is checked only by
  step 5b (`verifyLoginToken` doesn't look at `aud`), and Google's `sub` is the same across OAuth clients: anyone
  running a "Sign in with Google" site holds validly signed tokens of its users with its own `aud` and any nonce.
  With the identity hit beside 5b, such a request touched the victim's `lookup-id:` object: a dropped connection
  before the give-back left a count (about 30 such requests an hour per victim and scope would keep the victim's
  lookups refused all hour and raise the env-wide alert), about 30 in flight refused the victim's real lookups
  meanwhile, and a 5b refusal's timing showed whether the victim's object was warm (recently signed in at this
  partner) and whether its budget was used up. **Fixed:** the identity hit goes beside 5b only when the audience is
  known good without a chain read: a Google token for the app's own web client (`google_web_client_id`), or an
  unexpired `scope_for_client` answer this instance cached naming the app's scope. Otherwise 5b runs first and a
  refused request never touches the identity's object, as before the change. Such a token is the signer-in's own
  (only that client's own sign-in mints one with a chosen nonce), so 5b's refusals that can still follow (paused, a
  key not yet on chain, a failed read, an app row whose client the chain no longer lists) are nobody else's to cause;
  the refusal is answered without waiting on the hit, and its give-back is registered with `waitUntil` before the
  first wait. **Expected saving, revised:** the app hit and the D1 count always overlap (tens of ms); the identity
  hit overlaps 5b's reads only for an app with its own web client or a warm instance, which is where the few hundred
  ms can come from; an app signing in through a shared client on a cold instance gets only the tens of ms. The next
  deploy's phases tell which.
- **2026-12-09: the lookup warms its two request-independent views, as `/v1/login` does (D979)** (branch
  `perf/wallet-lookup-warm-reads`, stacked on `perf/wallet-lookup-budgets`, not merged, not deployed). `get_config` and
  `get_issuer("google")` start once the switch is read on, beside the token, nonce and signature checks, through the
  same `warmLoginViews` (`jwtShape` moved to `apps/api/src/jwt-shape.ts`, shared). A request must first pass what
  `/v1/login` asks before it warms (the gate with the app's key, the per-IP limit, the body's shape) and more (a fresh
  `issuedAtMs`, the switch on), and a token that looks like a JWT naming a key; each read only with no unexpired answer
  (60 s) and none in flight, so the reads are bounded per instance as for `/v1/login`. No limit moved; answers judged
  in 5b as before; `audience` now counts what is left of them after `checks`. **Expected saving: small** (from 0 to a
  few tens of ms on a cold instance): the reads overlap only what comes after the switch read, the token check (no
  time on the Workers clock unless Google's keys are fetched), the nonce and the signature (CPU, no clock time);
  starting them earlier would mean before the switch (a chain read with the env switched off, against decision 17)
  or before the body (looser than `/v1/login`). **`path` can't start earlier:** `get_identity` takes the verified `sub`
  and is cached nowhere, so started before the identity budget it would be one NEAR read for every signed request the
  budget refuses (an account past its 30 an hour replaying its request for 5 minutes, each past the per-IP limit), and
  before the app's budget one for every account's request in a flood that budget stops: exactly what the budgets keep
  off the NEAR RPC that sign-ins share. Address impact: **none.**
- **2026-12-09: the lookup's rows are read beside `get_identity`; the design's "path read beside the budgets" is not
  built** (branch `perf/signin-api-cuts`, from `next` @ `654edb1e`, not merged, not deployed; cut 5 of the sign-in
  speed design of that day, written against the code before PRs 272 and 274). **What the design asked:** the identity
  budget, the app's budget, the session-key count and the path's `get_identity` all at once, judged in today's order.
  **What was already built or refused:** PR 272 put the identity budget beside 5b's reads (only for a known-good
  audience, after its review) and the app's budget beside the session-key count; it left the app's budget after the
  identity budget, and `get_identity` after every budget (the two lines above). **Not built here, because it
  conflicts with that ruling:** `get_identity` beside the budgets. It would save about one budget round's time on the
  short addresses (the app's limiter object and the D1 count, which already overlap: tens of ms when warm, more when
  the object is cold), and its cost is exactly the one the review named: every signed request a budget then refuses
  (an account past its 30 an hour replaying for 5 minutes; every account's request in a flood the app's budget
  stops) would make one uncached NEAR read on the RPC that sign-ins share, bounded only by the per-IP limit. **Not
  built either:** the app's budget beside the identity budget (a request the identity budget refuses would count, or
  hold for a moment, in the budget every user of the app shares; D78 rejected the same shape for the vault).
  **Decided by the Tech Lead, 2026-12-09: `get_identity` beside the budgets is not built.** Asked "Are you fine with
  'no' on both refused trade-offs?" (this one, and the share's rows beside the app's quota, D78's dated line of this
  day), the Tech Lead answered: "also no on the two refused API trade-offs." Don't re-propose it. **Built, the part
  that keeps the ruling:** once 5b and step 6's three budgets (the identity's, the app's, the session-key count) have
  admitted the request, the D1 read of the wallet's rows starts beside `get_identity` instead
  of after it, for the wallet the token's own identity roots (the user id from the verified token and the directory's
  key, as `pathWallet` works it out from a path; never from a directory row). The rows are used only when the chain
  then names that same wallet (the chain's path gives the same user id) and the read started no more than 1 s before
  the chain answered (`EARLY_ROWS_MAX_AGE_MS`); otherwise (a member, whose rows are its root's; a failed read; a slow
  or failed-over chain read) they are dropped and the path's wallet's rows are read as before, so a failed early read
  gets one more try. The path answered, the record written and every "no" and its code are as before.
  **Calls the old code skipped** (D979's convention): one D1 read of the token's own wallet's rows for a request that
  is refused after the budgets (an unread path, a pending member, a member whose root's budget is used up), and for
  every member's lookup (its own wallet's rows, read and dropped). An env without directory keys reads nothing. No
  request that 5b, the identity budget, the app's budget or the session-key cap refuses reaches it. **Accepted by
  the Tech Lead, 2026-12-09 (after PR 276's security review):** "after every budget" is not true of the fourth one.
  A member's root's budget (step 7, `pathBudget`) needs the path, so it is judged after the early rows read has
  started: a member whose root's budget is used up costs one D1 read it did not cost before, behind the token
  identity's own 30 an hour, the app's budget and the session-key count; the gain is about 0.05 s per lookup. Asked
  "Accept this one small case, or drop the cut?", the Tech Lead answered: "just accept the one small lookup case".
  The cut stays as built. **Freshness:** an answer's rows may be up to 1 s older
  than before (before: read after the chain answered). **Expected saving:** one D1 round trip on the short addresses,
  about 50 ms (the two statements of `rows` took 101 ms in the one measured lookup); `rowsRead` and `standing` in the
  request log show it. Also in this branch: the lookup's parts of a lap (`switch`, `tokenCheck`, `standing`,
  `pathBudget`, `rowsRead`, `record`; D979's dated line of this day). Address impact: **none.**

- **2026-12-09: the gate's app read is one D1 round trip** (branch `perf/app-read-batch`, not merged, not deployed).
  `getAppByKey` (`apps/api/src/apps.ts`), the read behind the relay gate (`appGate`, uncached, every `/v1/app`,
  `/v1/sessions`, `/v1/login`, `/v1/derive`, `/v1/link*` request) and behind the vault and preview gates' 30 s cache
  (`getAppByKeyCached`), sent two statements one after the other: the app's row by its key, then, for a key that had
  a row, its origins in force. They now go as **one batch**. **What is read is the same:** the first statement is
  unchanged, text and values; the second finds the app by the key through the first one's key and app tables and all of
  its conditions (a subquery in place of the row's id); origins are used only when the first answers a row, and then
  they are that app's. The order of the checks, every limit, every response and every code are untouched (the gates were not
  edited). The vault page keeps its own two reads (`appRowByKey`, `appWithOrigins`; D78's dated line of this day).
  **Three things differ, none in an answer:** a key without a row now has the origins statement run in the same
  round trip (before: not sent; it reads no rows for an unknown key); a batch is one transaction, so the row and the
  origins are of one moment (before, the origins could be a moment newer than the row); and **a read for a key that
  has a row reads 2 more D1 rows** (see the next paragraph).
  **The origins statement finds the app through `app_keys` and `apps` only (asked for by the coordinating session,
  2026-12-09, because D1 bills rows read and sandbox-dev is on the free tier, D417).** As first built it went
  through all four of the row statement's tables and read 4 rows more than the by-id statement; seen only once the
  fallback was gone (`home-devices.test.ts`'s counting database could not send a batch, so the fallback had quietly
  answered it with the two statements: the reviewer's first reason, in practice). Now: the key's row and the app's,
  with **every condition of the row statement, as the same text and the same bound key and `now`** (`k.key = ?1`,
  `k.revoked_at IS NULL OR k.revoked_at > ?2`, `a.deleted_at IS NULL`; all three are on those two tables, and
  `active_from <= ?2` stays on the origins). Measured rows read for a key with a row: the row statement 4 (as
  before), the origins statement 2 plus what the by-id statement reads (one per origin row of the app, at times one
  more where the index scan stops); so a gate read of an app with one origin is 7 rows where the two statements
  were 5 and the four-table form 9. An unknown key reads 0, a revoked one at most its own key row per statement.
  Both statements go by unique indexes (the plan: `app_keys` by `key`, `apps` by `id`, `app_origins` by `app_id`),
  so the count does not grow with the number of apps. The minute read's pinned budget is 17/20 (was 15/18).
  *What the two tables left out decide:* `scopes` and `plans` are inner joins with no condition of their own, so
  they decide one thing only: no row at all when the app's scope or plan row is missing. Can that happen? Not
  through SQL the schema accepts: `apps.plan` is a foreign key to `plans` (D1 enforces them; changing an app's plan
  to a missing one, deleting or renaming a plan in use are refused), and for the scope, which has no foreign key,
  triggers refuse an app inserted or moved to a scope with no row (`apps_scope_insert`, `apps_scope_update`), a
  scope's id changed (`scopes_id_fixed`) and a scope with apps deleted (`scopes_no_delete_with_apps`, 0034). All
  six are tried in `app-read-batch.test.ts`. Only a database edited around the schema could hold such an app.
  *In that state:* the row statement answers no row and the origins statement answers the app's origins; the code
  drops them (`row ? … : null`), so the answer is null, `401 unknown_app`, exactly as the two statements (where
  the second was not sent). **So "no origins leave D1 for a key without a row" is now "no origins are used for a
  key without a row":** they can leave D1 only in that one schema-refused state, and then go nowhere but the
  Worker's memory for that request (not cached: the cache keeps apps, and there is none; not logged; not in any
  response). The key states where the two forms could differ were checked one by one: unknown key (no key row:
  both nothing), revoked or past its grace (same condition, same `now`: both nothing), in its grace (both the
  app), deleted app (same condition: both nothing), suspended app or a key of the other environment (the row is
  there in both; the gate refuses after the read), an origin not yet in force or never announced (the condition is
  on `app_origins`, unchanged). No case changes an answer.
  **A batch that fails is the gate's failure: `503 config_unavailable`, as any failed read, with no second try
  (decided 2026-12-09 by the coordinating session on the recommendation of PR 285's reviewer; the Tech Lead will be
  told).** As first built, a failed batch was followed by the two statements one after the other, so that every
  failure stayed the old code's own. Dropped after the review: the bare catch hid programming errors (a broken
  origins statement, or a database object without `batch`, would have made three round trips with correct answers
  and nobody would have seen it), it doubled the attempts and the time to a `503` exactly when D1 is failing, and
  the cached path has no single flight. **The one accepted difference in an answer:** a batch fails as a whole, so a
  key without a row while the origins statement cannot run answered `401 unknown_app` (the second statement was not
  sent) and now answers `503 config_unavailable`. That state needs a database behind the code's schema, which the
  deploy already refuses (`--require-migrations`) and in which every key that has a row is `503` anyway. Every
  other failure answers as before: the gates turn any thrown read into the same `503`.
  **Expected saving:** one D1 round trip on every relay-gate request and on each vault-gate cache miss; not measured
  on a deployed env. From the measurements of this day's cuts (two statements of the lookup's `rows` took 101 ms),
  about 50 ms where D1 is that far away, less where it is near; the `app` phase of the request log shows it.
  Tests: `apps/api/test/app-read-batch.test.ts` (the count: one batch of the two statements for a known key, an
  unknown, revoked or deleted one and a suspended app; the answer equal to the two statements' at every `now`; the
  gates' 200, 401, 403 and 503; each failure, the accepted difference pinned as `503`; the rows read; the schema's six refusals; origins
  answered without a row discarded), `app-cache.test.ts`, `home-devices.test.ts` (the row budget). Address impact: **none.**


Amends: D967
Superseded by: D986: A held report disputes only its own record (lookups and confirms go on); the env switches itself off only when 3 scopes each have ≥ 50 wallets looked up and ≥ 10% (and ≥ 2) of them reporting (the Tech Lead, 2026-12-08) (was: D982, decision 19 as refined: a scope held past max(5, 1%) wallets stops its lookups, confirms and reports; the env held past max(10, 1%) wallets summed over scopes, or 3 scopes held)
