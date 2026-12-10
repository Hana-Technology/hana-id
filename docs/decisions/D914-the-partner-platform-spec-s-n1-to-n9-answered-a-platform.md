### D914. The partner platform spec's N1 to N9 answered: a platform-proposed web address is in force at once when an owner of the organisation confirms it in the portal, else after 24 h; a new platform key the same way, with four eyes on a real-money setup; staff may not restore a removed web address without the wait
- Date 2026-11-25 · Status: N1, N2 and N4 to N9 **decided by the Tech Lead 2026-11-25** as recommended; N3 **decided
  by the Tech Lead 2026-11-25, differently from the recommendation**; who may confirm (with the fresh sign-in)
  **decided by the Tech Lead 2026-11-25**; how a platform key comes into force **decided by the Tech Lead 2026-11-25**
  (four eyes on a real-money setup); question 8 of D913 **re-confirmed by the Tech Lead 2026-11-25 as no**; several
  points of the design **proposed while writing the spec, to confirm with the Tech Lead** (listed below); two points
  **open**; the design that carries them out **proposed, not built** (`docs/partner-platform-spec.md`, A3, A14, A15,
  pieces P2 and P10) · Relates to D51, D89, D127, D235, D356, D428, D909, D913 · Built: nothing
- **How the questions were put, and the Tech Lead's words** (2026-11-25), in this order:
  1. The spec's N1 to N9 as a table numbered 1 to 9, plus "The re-check (earlier question 8)" with the recommendation
     no, and the line: Reply "yes all, restore no" to accept everything. The Tech Lead answered **"yes to all except
     for number 3"**: the recommendations accepted for N1, N2 and N4 to N9, the recommendation on the restore being
     no. "Number 3" is N3, not D913's question 3. The reply "Noted: yes to the other eight, and no to staff restoring
     without the wait" drew no objection.
  2. After a discussion of N3 and of the risk that an owner's Google account is taken over: "I think this is too
     pessimistic, if an owner's own Google account is taken over, then more is at risk (other than these stuff), his
     banking etc"; then, to the rule below, "go".
  3. On platform keys: asked whether a 24 h wait would block an urgent key rotation, then "what if we made this also
     use confirmation emails? is it secure enough?", then, to the key rule below, "sounds good, I like this "four
     eyes" rule, please suggest this for future decisions similar to this. also ok with this."
  4. On who may confirm, after it was explained as the owner proving it is them with Google at the moment they press
     Confirm, the same bar as adding a web address by hand today: "ok with fresh sign in when confirming".
- **The Tech Lead's answers:**
  - **N1. No:** the platform sees and changes only apps it created; the network's own site and staff-made apps stay
    outside its reach.
  - **N2. Yes:** the same credential model will serve the network's future live scope, with a separate key and its
    own security review before any live app is opened to it.
  - **N4. Yes:** auto-approve is refused in code for every app on a shared scope (piece P0).
  - **N5. Yes:** a key that staff register works only once the network's owner (or a second staff member) accepts it.
  - **N6. Yes:** the "also used on other apps" line ships before the platform is switched on for any org.
  - **N7. No:** the network may not give one partner another partner's ID for the same person.
  - **N8. Yes:** platform-created test apps are listed in Passport Home on dev envs, like any app a person used.
  - **N9. Yes:** key-registration notices also go to the org's owners.
  - **Question 8 (D913): now no.** Staff may not restore, without the wait, an origin a stolen key removed, as PR
    139's security review advised (M1). The spec's A14 now says only that it was considered and refused, and why;
    piece P9 keeps only the 60-day unused-origin report.
  - **N3, decided differently from the recommendation** (which was a 24 h minimum for platform-proposed origins and
    keys in every env except `local*` test envs). The rule, the same in every env except `local*` test envs:
    1. An origin proposed by the platform starts waiting and is announced as today.
    2. It comes into force **at once** when an owner of the organisation confirms it: signed in to the console,
       pressing Confirm on a page that shows the app and the origin. The email's Confirm link only opens that
       console page; a GET never confirms (mail scanners open links, emails get forwarded). The cancel link stays
       one click from the email with no sign-in, as today.
    3. If nobody confirms it, it comes into force after a platform minimum of 24 h, unless cancelled.
  - **The accepted risk**, in the Tech Lead's words above: one owner's Google account taken over can propose nothing
    through the platform, but it can confirm an origin a stolen platform key proposed, or both can be in one
    attacker's hands, and then an attacker's origin is in force at once.
  - **Who may confirm** (origins and keys alike): a console member whose role is `owner`, who is an on-chain owner
    (`Owner::Oidc`) of the app's scope (for a key: of each scope it names), with a fresh Google sign-in when pressing
    Confirm.
  - **Platform keys:**
    - A newly registered platform key is announced as today (security contacts, owners, the alias) and waits the
      24 h platform minimum, unless confirmed. Revocation stays immediate.
    - **Test setup** (dev envs; not `local*` test envs, which keep their own short delay): any owner who meets the
      confirmation bar may confirm it in the console, including the owner who registered it, and it is in force at
      once. That is "no wait" in practice for an owner-registered key. Accepted there because an owner can already
      add an origin by hand with the 60 s delay, test funds are worthless, and partner testing and an urgent rotation
      need the speed.
    - **Real-money setup** (production envs): **four eyes.** The confirming owner must be a different person from
      the one who registered the key; the registrant's own confirmation is refused; with no second owner's
      confirmation the key waits the 24 h. An org with one owner therefore always waits.
    - The same mechanics as the origin confirmation: the email's link only opens the console page; a GET never
      confirms; the confirmation is a console route the platform key can never reach; the one-click cancel from the
      email stays.
  - **Direction** (the Tech Lead): suggest the "four eyes" rule for future decisions of the same kind.
- **The spec's reading, not the Tech Lead's words:** a stolen platform key alone gets only the slow, cancellable path.
  What still bounds the accepted risk: the approval window names the app and its web address; the "also used on other
  apps" line; staff suspend an app at once; origins can be removed at once; the confirmation's notice to every owner,
  the security contacts and Journear, with its removal link (proposed).
- **Proposed while writing the spec, to confirm with the Tech Lead** (`docs/partner-platform-spec.md`):
  1. **"A different person"** for the four-eyes rule (A3): a different console user (one console user is one Google
     account), a different verified Google `sub`, a different email address (compared without dots and `+tags`), and
     an owner of the org since before the key was registered. The user and `sub` checks are in the database write
     (a CHECK and the commit predicate); the email and owner-since checks in the console's server. What it can't
     catch: one person with two separate Google accounts, both owners long enough; two owners who collude; a
     compromised console server skipping the email and owner-since checks.
  2. **A staff-registered key** (A3, N5): an owner's acceptance counts as its confirmation (on a test setup because
     any owner may confirm; on a real-money setup because a staff registration and one owner's acceptance are two
     people), and the key is in force once its announcement is sent; a key a second staff member approved waits the
     24 h unless an owner confirms it.
  3. **The confirmation's notice carries a one-click removal link** valid 7 days (A15), because the announcement's
     cancel link no longer works once the origin is in force and security contacts need not be console members;
     and the same for a key: a one-click revoke link (A3).
  4. **Waiting key registrations** are cancelled by staff's switch-off of the org and by a freeze (A3).
  5. **Staff proposals on a shared scope**: staff's `addOrigins` on a platform-created app or a flagged scope waits
     the platform minimum, with no waiver and no expedite (A15). If the Tech Lead prefers today's staff path there,
     it is recorded as an accepted risk instead.
  6. **The org's owners on a platform proposal's announcement** (A15, A6), as N9 decided for key notices, since
     only owners can confirm.
  7. **The `local*` guard** (A15): the exemption from the 24 h minimum holds only for a `local*` env on testnet with a
     loopback API, enforced by the manifest schema, the API's start-up check and the deploy wrapper; today only the
     name is tested.
- **Advice to the network** (proposed): keep a second key registered and in force as a standby (the two-credential
  quota exists for this), so an urgent rotation needs no wait at all.
- **Open (not decisions):**
  - To revisit at mainnet preparation: on a production env an origin a member adds by hand in the console still waits
    the full guarded-change delay (at least 24 h), while an owner's confirmation of a platform proposal is in force at
    once. So confirming the platform's proposal is faster than adding one by hand, and an on-chain owner who also
    holds the platform key could use the platform to skip the production delay. Not changed now.
  - With the key rule, on a real-money setup one taken-over owner account alone still can't get a key in force at
    once; on a test setup it can.
- **Proposed in the spec as requirements** (from the design and PR 142's review, not questions for the Tech Lead):
  the confirmation is a console route (`ConsoleRpc.confirmOrigins`, `ConsoleRpc.confirmPlatformKey`, after the
  console's step-up, each nonce with its own label), never a platform route, and refuses every actor but a member;
  only an announced, waiting, unconfirmed platform proposal can be confirmed; a confirmation names 1 to 20 changes of
  one app and one proposing request and writes one `origin.confirmed` row for the set, all or nothing, with the
  proposing key in force, the switch on, the app in the key's reach and not suspended by Journear in the commit
  predicate; each revocation route, expiry, the switch-off and a freeze cancel the key's waiting proposals in the same
  batch; the origins sent with a create are platform proposals; the proposal's email goes to the owners too and
  states the 24 h wait "or sooner if an owner confirms"; the CLI's announce refuses a platform proposal; triggers keep
  a stored earliest in-force time so no writer brings a platform origin or key forward without a confirmation; the
  four-eyes rule held in a `platform_keys` CHECK. The key confirmation is built in **P2** (credentials); the origin
  confirmation in a new piece **P10**, after P2, P4 and P5; each with its required tests and an independent security
  review. The platform switch stays off for every org until P0, P2, the platform minimum (P4) and P10 are built,
  reviewed and deployed, and the "also used on other apps" line has shipped (N6).
- Address impact: **none.** Nothing touches the contract, a key, a path or an address derivation; the confirmations
  and the delays are off-chain records of which web addresses and platform keys may act for an app.
- Note 2026-11-25 (D917): **confirmed by the Tech Lead**: proposals 1 ("a different person"), 2 (a staff key's
  acceptance as its confirmation), 3's removal link for origins, 4 (switch-off and freeze cancel waiting keys) and 6
  (the owners on a proposal's announcement), and the requirement that a revocation cancels the key's waiting
  proposals. Proposal 5 **replaced** by the Tech Lead's "four eyes": a staff proposal on a shared scope is in force at
  once when a second person (another staff member or an owner) confirms it, else after 24 h (D917). Still to confirm:
  proposal 3's revoke link for keys, proposal 7 (the `local*` guard), the standby-key advice.
- Note 2026-11-26 (D928): the standby-key advice **confirmed by the Tech Lead** ("ok" to PR 149's screenshots: two
  keys at a time, with the Platform keys page suggesting a standby). Still to confirm: proposal 3's revoke link for
  keys (built as D918's point 15) and proposal 7 (the `local*` guard).


Amends: D913
Superseded by: `docs/partner-platform-spec.md` A15, P10 (not built): Four eyes: in force at once when a different staff member (admin portal) or an owner of the org (console, fresh sign-in) confirms it, else after 24 h; the proposer never confirms (D917, the Tech Lead 2026-11-25 "four eyes") (was: D914 (proposal 5): a staff proposal on a platform-created app or a flagged shared scope waits the 24 h platform minimum, with no waiver and no expedite)
