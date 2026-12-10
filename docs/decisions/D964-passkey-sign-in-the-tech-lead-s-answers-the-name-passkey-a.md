### D964. Passkey sign-in: the Tech Lead's answers (the name `passkey`; a passkey can be a user's only sign-in, with a skippable prompt to add a backup; Face ID, fingerprint or PIN on every use, ES256 and RS256; one passkey per account for now; meant for the mainnet launch; the identity a fingerprint of the passkey's public key; the contract checks the passkey, on testnet and mainnet alike; staging's passkey domain `passport-staging.hanawallet.io`, production's left open)
- Date 2026-12-04 · Status: **decided by the Tech Lead 2026-12-04** (answers to the passkey study's questions; the
  launch scope as an intention; items 6 to 11 answered later the same day) · Built: nothing · Docs: `roadmap.md` (the
  passkey row, its questions, open decisions 2 and 5) · Relates to D957 (the roadmap and the study of 2026-12-03, kept outside the repository), D960 (the audit), D124
  (a new sign-in kind in the wallet path, as planned for Apple) · Number note: D963 is gas sponsorship's, on this
  branch; D964 appeared on no remote branch on 2026-12-04.
- Decided:
  1. **The name.** "yes go with passkey alongside google and email": the sign-in kind is named `passkey` in the
     wallet path (`scope#passkey#…#key_index`), next to `google` and `email`.
  2. **Passkey-only accounts.** "users should be able to login with just pure passkeys and without needing to bind
     email/google": a passkey can be a user's only sign-in. (The study had recommended an added method first.)
  3. **Every use asks for Face ID, a fingerprint or the device PIN, and both common signature kinds (ES256 and RS256)
     are accepted:** "yes".
  4. **One passkey per account:** more than one, "not for now".
  5. **Launch scope, as an intention.** "we won't launch mainnet anytime soon so we might include passkey as part of
     mainnet": passkey sign-in is meant to be part of the mainnet launch, not a later upgrade. Worded as an
     intention ("might"), not a commitment.
- Decided later the same day (the Tech Lead, 2026-12-04):
  6. **Staging's passkey domain:** "for staging let's go with passport-staging.hanawallet.io". Why a sub-address of
     its own and not the bare `hanawallet.io`: any site under a passkey's domain can ask to use that passkey, so a
     passkey made for `hanawallet.io` could be asked for by every site under it. Staging and production never share a
     passkey domain, so a passkey made on staging will not work in production. **To do, not done:** set up the
     domain's DNS where staging runs. A colleague of the Tech Lead controls that domain's DNS; a handover note for
     them is owed when the build starts.
  7. **Production's passkey domain: deliberately left open for now** ("mainnet is still a couple months away and
     we're still undecided on final branding"). It must be chosen before any real user makes a passkey, and never
     changed after: a passkey works only on the domain it was made for.
  8. **The identity rule:** "go with A, assuming we can link backup i.e. email/google in case the user lost their
     passkey". A passkey sign-in's identity is a fingerprint (a hash) of the passkey's public key, the same whoever
     checks it. A backup sign-in (email or Google) can be linked to the wallet through the existing linking.
     **Condition, to confirm at design time:** that linking works when a passkey is the wallet's first sign-in.
  9. **A prompt to add a backup sign-in** after a passkey-only sign-up, which the user can skip: "yes agreed".
  10. **The audit:** "yes add a line saying passkey is planned". **Done 2026-12-04:** the audit's scope document
     (kept outside the repository) says, under "Current state and timing", that passkey sign-in is planned for the
     mainnet launch, is not built or counted in the tiers yet, is intended to be in scope and built before the code
     freeze, and that the contract verifies it.
  11. **The contract checks the passkey, on testnet and mainnet alike:** "ok let's go with contract then", and "should
     we just do contract for both mainnet and testnet as well? otherwise how would we validate and test that it in
     fact is working properly before going mainnet?". The `hana-signer` contract checks the passkey itself on both
     networks. No server-checked version is built, not even as a stepping stone, so what is tested on testnet is what
     ships. This is a contract change, built and tested on testnet before the audit's code freeze (D960). What was
     weighed: a fix to the contract on mainnet goes through the governed, delayed upgrade (`governance-spec.md`),
     which is slower than deploying a server; but checking a passkey is fixed maths on a published standard, with no
     outside keys to rotate, so upgrades for it are expected rarely (a bug in the checking code, or a new signature
     kind). The identity rule (item 8) is the same either way, so this choice moved no address.
- Still open, not decided here:
  - passkeys in the audit: whether they are in the first audit or get a review of their own after it. The scope
    document says they are intended to be in scope (item 10), but the audit's timing isn't firm (it may come in 3 to
    4 weeks, D965), so this is open again, pending the passkey spec's timeline. Either way they are reviewed before
    the address freeze (D965);
  - production's passkey domain (item 7; D38);
  - a passkey confirmation for exports and large approvals.
- Address impact: **none now** (nothing is built). The name `passkey` and the identity rule fix the addresses of
  passkey users from the day passkeys ship; no existing address moves.
- 2026-12-04, later (a pointer, no decision): the design is written up as a draft in `docs/passkey-spec.md` (branch
  `docs/passkey-spec`, PR 195; revised twice the same day after an independent review and its re-check; not approved,
  nothing built). On
  item 8's condition it found that linking does **not** work today when a passkey is the wallet's first sign-in (the
  link methods take tokens only) and designs what is missing, with a way to remove and replace a lost passkey. On
  the open audit question it estimates 10 to 14 weeks for contract-checked passkeys and recommends a follow-up
  review of the passkey change after the first audit, which departs from item 5's and item 10's intention in that
  one respect. Its 14 open decisions, listed at its top in the order to answer them (the toolchain step, the audit
  variant, a backup active at once at sign-up, the wait before a passkey is removed, production's passkey domain
  among them), are the Tech Lead's to answer; none is decided here.
- 2026-12-04, later still: the Tech Lead accepted the spec's recommendation on all 14 ("agree to all", D966). That
  settles the three points left open above: passkeys are reviewed on their own after the first audit, not inside it
  (so item 11's "before the audit's code freeze" now holds for the toolchain step only); production's passkey domain
  is a registrable domain of its own, its name chosen before the mainnet contract is configured; and no passkey
  confirmation for exports and large approvals in this build. The scope document's passkey line now reads that
  passkeys will either be added to the scope before the code freeze or reviewed separately before mainnet; item
  10's description above is out of date.


Superseded by: `docs/passkey-spec.md` "Two variants for the audit" (not built): The first audit covers today's system; passkeys get a follow-up review of the change after it, before the address freeze. Only the toolchain step comes before the first audit's freeze (D966 items 1 and 2, the Tech Lead 2026-12-04, "agree to all") (was: D964 item 11: the passkey contract change is built and tested on testnet before the audit's code freeze (D960); D964's open point on the audit: passkeys intended to be in the first audit's scope)
