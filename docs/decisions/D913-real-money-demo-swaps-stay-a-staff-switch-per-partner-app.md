### D913. Real-money demo swaps stay a staff switch per partner app; each app on a shared scope gets its own User ID, with linking for the scope's owner and staff; npm and the licence parked; the small items started; the platform API built on the origin recommendation; the spec's eleven questions answered
- Date 2026-11-24 · Status: points 2 to 6 and the eleven answers **decided by the Tech Lead 2026-11-24**; question 8
  **to re-confirm with the Tech Lead before piece P9 is built** (the security review advises against it); the design
  that carries them out **proposed, not built** (`docs/partner-platform-spec.md`, with nine further open questions)
  · Relates to D39, D51, D127, D346, D356, D394, D428, D704, D708, D760, D835, D894, D909 · Built: nothing
- **In the Tech Lead's words** (2026-11-24). Point 1 (one wallet across all of the network's partner sites, one app
  per partner, all on the network's one scope and organisation) is D909, unchanged.
  - **2.** Real-money demo swaps (the mainnet demo, D428) stay a **staff switch per partner app**, for a short pilot
    list, and are never part of the network's portal switch. D428 is unchanged.
  - **3.** Each app on a shared scope gets **its own User ID** in the identity token (today `sub` is per scope, so
    every partner backend gets the same ID for a person). Then the question: "if Sodax wanted to diagnose one user
    across multiple Sodax partner apps, is it still possible? some sort of linking is needed?"
  - **4.** npm publishing and the core package's licence: parked.
  - **5.** Start the small items now (naming the six EVM chains our approval window doesn't name yet; a "this wallet
    is also used on other apps" line in our windows; both on other branches) and build the portal connection on the
    recommendation of point 6, to be adjusted after the Tech Lead has talked to the network.
  - **6.** Who vouches for a partner's web address (parked in D909): build on the recommendation for now, adjust
    later. The recommendation: the network vouches for every partner site it adds (it is the customer and the scope's
    owner); a site added through the network's backend takes effect only after the usual guarded-change delay (at
    least 24 h on a production network; 60 s on the dev testnet env) with the usual announcement to the org's
    security contacts and its cancel link; Journear keeps a per-partner-app off switch and can revoke the network's
    credential at once; every call is audited.
- **The spec's answer to the linking question** (proposed, in plain words): yes. The person's IDs on each of the
  network's apps all come from one ID of the person on the network's scope, which only Journear can compute. So the
  network's owners (in our partner portal) and Journear staff (in the admin portal) can look a person up by any one
  app's User ID or Support ID and see that person's IDs on the network's other apps, each lookup audited, rate limited
  and alerted on in volume; a partner can't turn its IDs into another partner's. **Honestly:** on a shared wallet the
  wallet addresses are the same on every site and are in every identity token, so partners who compare addresses can
  match users anyway. Per-app IDs remove the ready-made join key (the shared `sub` and Support ID) and protect a
  partner that forgets to check `aud`; they are not privacy between partners. Existing apps keep their IDs exactly:
  only apps created on a scope that staff mark for it get per-app IDs.
- **The spec's eleven questions, answered by the Tech Lead** ("yes all" to the recommendations, 2026-11-24):
  1. requests are signed with ECDSA P-256 (ES256) only;
  2. the network's on-chain owners may register a platform key themselves, and it still waits the delay;
  3. platform keys expire after one year;
  4. no user lookup from the network's backend for now: linking is in our partner portal only;
  5. the cross-app view of one person is for the network's owners only, not its viewers;
  6. keep per-app User IDs, knowing partners can still match people by wallet address;
  7. a per-app Support ID as well;
  8. staff may restore, without the 24 h wait, an origin a stolen key removed. **The security review of PR 139 advises
     against it** (finding M1: a restore that skips the delay is the one path by which an origin comes into force
     with no time to object, and a staffer tricked by someone posing as the network could use it). **To re-confirm
     with the Tech Lead before P9 is built**; if built, only in the review's narrowed form: only an origin whose
     removal was by the `platform` actor, on the same app, in force when removed, within 7 days; only once that key
     is revoked or the org's platform switch is off; with a notice to the org's security contacts and owners before
     the origin is back; and with two people (one staff member proposes, a second approves, each with a reason);
  9. report a partner origin with no sign-in for 60 days to the network and staff, as a later piece;
  10. tell users in Passport Home that the network can see which of its sites they use;
  11. staff may **not** expedite a platform-proposed origin.
- **Proposed in the spec, not the Tech Lead's own words** (built on his answers above): per-org request signing
  rather than OAuth client-credentials tokens (follows from answer 1), with the env, method, path, body hash, a
  timestamp and a single-use nonce signed; registration by an owner of each scope or by staff with the owner's
  acceptance or a second staff member; the platform's reach (its own org, its scopes, test only, only apps it
  created) held in the SQL of every read and write; auto-approve refused in code on a shared scope before the
  platform is on for any org; the quotas, data model, endpoints and build plan. PR 139's security review findings
  (H1 to H3, M1 to M9, L1 to L16) are folded in as requirements, each tied to the piece it gates.
- **Open, for the Tech Lead** (the spec's N1 to N9, each with its recommendation): the platform acts only on apps it
  created (no); the same model for the future live scope (yes, with its own review); a platform minimum delay on dev
  envs (24 h everywhere but `local*`); auto-approve refused in code on shared scopes (yes); owner acceptance of a
  staff-registered key (yes); the "also used on other apps" line before the platform is on (yes); the network giving
  one partner another's ID (no); platform test apps in Passport Home on dev envs (yes); key notices to the org's
  owners (yes).
- Address impact: **none.** Nothing touches the contract, a key, a path or an address derivation. The per-app User ID
  is an off-chain pseudonym; its layout becomes final, for the partners that store it, from the day it ships.
- Note 2026-11-25 (D914): question 8 **re-confirmed by the Tech Lead as no**: staff may not restore a removed origin
  without the wait; nothing of the narrowed form above is built. The spec's N1 to N9 ("Open, for the Tech Lead"
  above) are **answered** in D914: all as recommended except N3, where a platform-proposed origin comes into force at
  once when an owner of the organisation confirms it, else after a 24 h platform minimum; platform keys follow a rule
  of their own (four eyes on a real-money setup). Point 6's "60 s on the dev testnet env" no longer holds for a site
  the network's backend adds: it waits at least 24 h unless an owner confirms it.


Superseded by: `docs/partner-platform-spec.md` A15 (not built): In force at once when an owner of the org confirms it, else after a 24 h platform minimum in every env but `local*` (D914, N3) (was: D913 (point 6): a site the network's backend adds waits the usual delay (60 s on the dev testnet env))
Superseded by: `docs/partner-platform-spec.md` A14 (not built): Refused: no staff restore; the network proposes it again and an owner confirms it, or a member adds it (D914, the Tech Lead 2026-11-25) (was: D913 (question 8): staff may restore, without the 24 h wait, an origin a stolen platform key removed (to re-confirm))
