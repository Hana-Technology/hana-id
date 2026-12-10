### D967. Instant sign-in: an on-chain fingerprint of the wallet's addresses is designed and parked (not built now; A, B or C decided before the passkey contract work reaches it); the stay-unlocked window is lengthened inside the on-chain session, with a stored last-use time (D610 reopened); Passport Home shows no recorded address until the wallet is opened there
- Date 2026-12-04 · Status: **decided by the Tech Lead 2026-12-04**, in steps the same day: the seven items below;
  item 3 as corrected; then, after an independent review of the spec (PR 198), **the direction: C, parked**; then
  the Passport Home decisions and D610 · Built: nothing on this branch (item 3 on `feat/longer-stay-unlocked`, the
  last-use time as its follow-up, item 6 on `fix/home-address-copy`, PR 201) · Docs: `instant-signin-spec.md` (new:
  the design, a draft, parked, revised after the review), `passkey-spec.md` (a pointer: the fingerprint map may join
  v5), `roadmap.md`, `README.md` · Relates to D179, D263, D310 to D317, D539, D610, D755, D762, D903, D960 to D962,
  D964 to D966 · Number note: D967 appeared on no remote branch on 2026-12-04.
- The problem: a full sign-in takes about 7 seconds (our checks about 1.4 s, NEAR about 1.3 s, the MPC about 4.5 s;
  measured from Malaysia in October 2026, split from the Tech Lead's study of 2026-12-04), because the key is derived
  through NEAR's MPC each time. A return to the same site within the stay-unlocked window takes about 0.9 s from the
  vault's saved record. The aim was to show the wallet's addresses about a second after the sign-in is recognised,
  in every situation except a first-ever sign-in, while the key is still derived in the background.
- **The direction (the Tech Lead, 2026-12-04, after the independent review): C, do not build the on-chain
  fingerprint now.** The spec stays in the repo as a draft marked "parked: direction to be decided".
  - Why, in plain words: the design as written is safe but delivers little on a fresh sign-in: a "your wallet is
    loading" message. Partner screens still take about 7 seconds, and today the sign-in window is on screen for
    that whole wait. The change that removes the wait for returning users is the longer stay-unlocked window (item
    3). The fingerprint would ship inside the passkey contract change, whose contract work is weeks away, so
    nothing is lost by waiting.
  - To be decided later, before the passkey contract work reaches that part (`passkey-spec.md` build piece 3):
    **A**, build as designed but shown in the sign-in window; or **B**, also give the partner page the addresses
    marked "not yet confirmed" for read-only use (balances, a greeting) through a separate opt-in event, with copy,
    deposit and signing still waiting, which would reverse item 5's display-only rule; or stay with **C**.
  - Inputs suggested (the review's) before that decision: the timings re-measured on sandbox-dev, Safari included; NEAR's answers to
    the three questions (the spec's Appendix A); and how much the stay-unlocked change solved in practice.
  - The other points below stand as recorded: the main contract if built (item 2); the plain database read
    rejected (item 4); the display-only rules, unless B is later chosen (item 5); the stay-unlocked limits (item
    3); Passport Home fixed now (item 6).
- Decided:
  1. **If built: a fingerprint on chain, with the database as the carrier.** At the first session for a wallet path
     the vault writes on chain, once, authorised by the live session, a salted hash of (a domain tag, the salt, the
     path, the derivation version, the chain list, the addresses). The database, through the API, holds the full
     record and the salt and hands it only to a caller that presents the fresh sign-in token. At a later sign-in
     the browser recomputes the hash, reads the on-chain value through two independent RPC providers, and shows
     the addresses only if all agree. Anything missing or different falls back to today's wait.
  2. **If built: in the main contract, `hana-signer`**, in the same upgrade and migration as the passkey contract
     change (the v5 work in `passkey-spec.md`), not in a separate contract.
  3. **The stay-unlocked window is lengthened, and stays inside the on-chain session.** The Tech Lead first agreed
     to 24 hours idle and 7 days absolute. The 7-day figure turned out not to be possible as a change of limits:
     the app setting `session_ttl_ms` is at once the on-chain session's length (the contract's cap is 24 hours,
     `sessions.rs:43`, `:388`), the server share's absolute life (`apps/api/src/vault/endpoints.ts:306` ends the
     share at the session's expiry), the saved record's end and the cap on auto-approve consents, and the database
     caps it at 23 h 50 min (`migrations/0003_vault.sql`). A share that outlived its chain session would break
     everything behind `checkChainSession` (`apps/api/src/identity/token.ts:174`: identity tokens, email-sharing
     decisions, the wallet record, sponsorship) and weaken the owner's lever that ends every session at once
     (`set_sessions_valid_from_ms`), since an unlock doesn't read the chain. **Decided the same day: the defaults
     become 23 h 50 min absolute and 23 h 50 min idle (from 12 h and 2 h), applied to all existing apps too (all
     are test apps).** The 7-day window (a share outliving the chain session) was looked at and not chosen, for
     those two reasons. It is its own change, on branch `feat/longer-stay-unlocked`, with its own independent
     review; this entry and the spec only describe it. Two things go with it:
     - **A fixed 2-hour limit on the key in memory** (not a Tech Lead decision: added to the stay-unlocked change
       as the safer default, and told to the Tech Lead): the key is zeroed in a tab that has been idle for 2 hours,
       and the next action re-opens it quietly from the server share.
     - **D610 is reopened: a last-use time is stored per signed-in browser** (the Tech Lead said yes on
       2026-12-04). A column on `vault_shares`, written by the same UPDATE that an unlock and a touch already run.
       Why: with the idle limit equal to the session's length, the old calculation (`idle_until − idle_ttl_ms`,
       D610) can no longer give a last-used time, so Passport Home would lose "Last opened or approved here" and
       auto-approve-only sessions would lose their 2-hour check that a person is there (D539); the stored time
       restores both. Built as a follow-up change right after the stay-unlocked change merges, with its own
       review, so both can go out in one deploy with one combined database step.
       **2026-12-04: built** on `feat/share-last-use` (D971; migration 0038; not merged, not deployed). D971
       records how, and the choices made in building it that this entry left open.
       **2026-12-07: the Tech Lead decided D971's two open choices.** When the 2 hours have run out the next
       auto-approved request is shown in the approval window and nobody is signed out; and a sign-in that isn't
       saved (`'none'`) gets the same 2-hour rule from its tab's own memory. Both built on the same branch.
  4. **Addresses read from the database with no proof are rejected**, as a new way to lose funds.
  5. **Rules, if built.** Early addresses are display only (no copy, not returned to the partner's app, not usable
     as deposit addresses) until the derived key confirms them. A mismatch after derivation signs the user out and
     raises an alert. For a linked sign-in nothing is shown before the linked-wallet notice (D961, D962) is shown.
     From the plan put to the Tech Lead on 2026-12-04, which they accepted as a whole: a transaction requested
     before the key is ready waits behind a "Loading wallet" state (that state was part of the Tech Lead's own
     original idea), and a first-ever sign-in shows a "creating your wallet" message. No address or derivation
     changes. **The sign-out on a mismatch is the
     vault's rule. Passport Home's is different on purpose** (item 6): Home warns the user, shows the derived
     addresses and alerts staff, and keeps going.
  6. **Passport Home's Addresses tab is fixed now, on its own branch** (`fix/home-address-copy`, PR 201), not left
     for the fingerprint. Today it shows the directory's addresses with a Copy button and no browser-side proof
     (`apps/api/src/home/apps.ts`, `packages/web/src/auth/home-page.ts`; the accepted risk in `security.md`,
     Home's residual). Decided by the Tech Lead on 2026-12-04:
     - **Before the wallet is opened in Home, a database-only address is not shown at all**, not even its start
       and end: only the chain's name, with "hidden until you open your wallet". Reason: a short form of 6 and 4
       characters gives no protection (a look-alike matching both ends takes seconds for EVM and hours for Stellar
       and NEAR) and can seem to confirm a wrong address from a phishing message. (The fix's first version showed
       that short form; this replaces it.)
     - **Home gets an "addresses only" way to open the wallet**: the user signs in again, the page works out the
       addresses, wipes the key at once (never stored, no 5-minute key timer) and returns to the Addresses tab,
       with no private-key wording or key buttons. It reuses the existing derive code, with no new key handling.
       Reason: sending someone who only wants an address through the key-export screen makes that screen routine
       and gives scammers a script.
     - **A mismatch found in Home** (the database's address differs from the derived one) **alerts Journear's
       staff as well as warning the user.** Home keeps going and shows the derived addresses on the user's own
       path, as today.
     - Also in the fix, not a Tech Lead decision: an app name supplied by the API that contains an address-shaped
       run of characters is shown as "Unnamed app" in Home.
  7. From the plan put to the Tech Lead on 2026-12-04, which they accepted as a whole: **Not built:** the sign-in
     window remembering addresses across partners (the fingerprint covers that case); a
     passkey-signed record (the 32 reserved bytes in the passkey design stay, D966 decision 5); handing the full
     key across partners. A possible later upgrade, a proof signed by the MPC (a CKD answer on a path that encodes
     the record's hash, checked offline against the pinned network key), depends on three things only NEAR's MPC
     team can confirm: whether the MPC accepts arbitrary and longer path strings, whether publishing a CKD answer
     for a dedicated path is safe, and whether the network key is stable across resharing. The three questions are
     in the spec's Appendix A, worded to send.
- Why the fingerprint and not a plain read (item 4): the database is written by the API and readable by staff
  tooling; an address shown on its word alone is one changed row away from a deposit to someone else's wallet. With
  the fingerprint, a wrong address needs the chain's own record to be wrong, or two RPC providers to lie the same
  way, and even then it is never copied or handed to a partner before the key has confirmed it.
- Three things the design found that change how item 1 would be built, recorded here because they correct its
  wording: (a) "a caller presenting the fresh login token" is not enough, because every sign-in token is public in
  its transaction for up to an hour: the read also needs a signature by the session key the token is bound to; (b)
  the write can't spend a session use (a spare use on every session could derive the key a second time), so it is
  authorised by a session-key signature of its own that counts no use; (c) the contract can't check that a
  fingerprint is true, only that a session on the path wrote it, so the comparison with the derived key (item 5)
  is what makes a wrong one harmless.
- What the independent review corrected in the design (all in the spec, "What the review changed"): the sign-in
  window is still on screen during the wait wherever an email issuer is configured, so that is where an early
  wallet would show, not a panel in the partner's page, whose words reach the partner's page; nothing is shown
  until the real sign-in has chosen its wallet with no link attached; the written-once protection holds per chain
  only; a session whose one use was spent on a failed MPC call can write though nobody got a key; a salt with its
  address is a proof anyone can check against the public chain for good, stronger than a leak of the directory; the
  signed payload names the signer and the path; a mismatch withdraws only the chain that disagreed, with no staff
  restore; and "two RPC providers" protects only when two operators run them, which the repo's own notes say is
  not so on sandbox-dev today (D903 accepted that on testnet for the existing checks), so it is a named condition
  for building at all.
- Open, for when it is taken up again (the spec's table; none decided here): one fingerprint per chain; where the
  early wallet shows and whether any address characters show before the key confirms them (the Home decision's
  reasoning reaches the sign-in window too, and words alone would need no fingerprint: the spec's "Words only, with
  no fingerprint", the author's note); whether a mismatch should refuse the sign-in at all; a rebuildable salt;
  whether the lookup may hand salts to partners that run their own Google client; bringing contract v5 to
  sandbox-dev early; the two separately run RPC providers; sending the three questions to NEAR.
- The audit: the first audit covers contract v4 (D960, D965); passkeys, contract v5, are reviewed on their own
  after it (D966). By item 2 the fingerprint, if built, is in v5, so it is reviewed in the passkey follow-up review
  and is on mainnet only after it, before the address freeze.
- Rejected: the plain database read (item 4); a separate contract (item 2); the three "not built" items (item 7);
  a stay-unlocked window that outlives the on-chain session (item 3); a short form of an unproved address in
  Passport Home (item 6).
- Still to do, not done: the three suggested inputs (the measurements, NEAR's answers, how the stay-unlocked change did); the
  Tech Lead's choice of A, B or C before passkey piece 3; the changes on `feat/longer-stay-unlocked`, its last-use
  follow-up and `fix/home-address-copy`, each with its own review.
- 2026-12-08, the Tech Lead ("let's close A"): **A is closed** (the fingerprint as designed, shown only in the
  sign-in window). The reason, put to the Tech Lead and accepted: A brings no speed. It turns a roughly 7-second
  blank wait into a 7-second wait with "Loading your wallet" and the addresses on screen, while adding contract
  code, a database carrier and a new way to fail. **Still open: B or nothing.** B is the fingerprint plus the
  not-yet-confirmed addresses for the partner's page to read through a separate opt-in event, with copy, deposit and
  signing still waiting, which would reverse item 5's display-only rule; nothing is C, today's state, which stays
  in place. Still decided before the passkey contract work reaches its piece 3, with the same three suggested
  inputs (the timings re-measured on sandbox-dev, Safari included; NEAR's answers to the three questions; how much
  the longer stay-unlocked window solved). The "A, B or C" wording above is kept as written on 2026-12-04. Nothing
  is built; docs only (`instant-signin-spec.md`, `roadmap.md`, `README.md`).
- 2026-12-08: items 3 and 6 are **deployed to sandbox-dev** (`develop` @ `11f0c820`). Migrations 0036 and 0037 were
  applied with 0038 and 0039 in one apply. No app's limits had been moved off the old defaults, so 0036 overwrote no
  one's choice; afterwards all 4 apps are at 23 h 50 min for both limits, and `ledger-check` read `identical`
  (`operations.md` "What sandbox-dev runs").
- 2026-12-08, later: **direction B chosen** (the Tech Lead's "yes" to "Shall I build option B (show read-only
  addresses early) on a branch for your review?", after the measurements recorded in D982). Recorded as: direction B
  chosen; the design to be approved by the Tech Lead before any code; the scope and the open decisions put to them in
  `instant-signin-spec.md`. That question did not restate that B needs a contract change, answers to the spec's
  decisions 1 to 8 or about 4 to 6 weeks, so this is not yet an approval of the design, of reversing item 5's
  display-only rule, or of item 2's alternative (an upgrade of its own). "Decided before the passkey contract work
  reaches its piece 3" no longer applies to the direction. See D982.
- Address impact: **none.** Nothing here is an input to a path, a key or an address; the fingerprint would be
  computed from an address after the key exists. Item 3 changes how long a wallet stays unlocked and how long its
  key stays in memory, not any key. Item 6 changes what Home shows, not what a wallet's addresses are; its
  "addresses only" opening derives the same key as the export does and stores nothing. The last-use time is a
  timestamp.


Superseded by: D982: Direction B chosen by the Tech Lead on 2026-12-08; the design awaits their approval, with the open decisions put to them (`instant-signin-spec.md`); item 5's display-only rule stands until they approve the design (decision 0); item 2 amended (row above) (was: D967 (the direction): C for now, parked; A, B or C decided before the passkey contract work reaches its piece 3 (A closed 2026-12-08))
Superseded by: D982: In a governed upgrade of its own before the passkey change (its layout v5; the passkey change becomes v6): the Tech Lead's answer to the spec's decision 10, 2026-12-08 (was: D967 item 2: the fingerprint, if built, in the passkey upgrade (v5), in the same migration)
Superseded by: D995: 7 days, by raising the contract's own ceiling on a session's length (never a share outliving its session, which stays refused), shipped with the passkey contract upgrade (layout version 6); decided by the Tech Lead on 2026-12-09, not built (was: D967 item 3: the stay-unlocked window stays inside the on-chain session's 24 hours; 7 days looked at and not chosen)
