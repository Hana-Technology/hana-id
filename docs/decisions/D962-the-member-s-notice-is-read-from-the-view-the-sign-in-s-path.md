### D962. The member's notice is read from the view the sign-in's path came from; a view that disagrees, or a path that moves to a shared wallet after the read, refuses the sign-in, never skips the notice
- Date 2026-12-03 · Status: **decided** (the Tech Lead, 2026-12-03: "yes for small safety fix", after PR 192's
  security review; items 3 and 4 after its re-check the same day) · Built: `packages/web/src/vault/login.ts`
  (`ownPath` returns the path and its view; `memberNotice` takes the view; step 10's moved path),
  `packages/web/src/path-check.ts` (`confirmPath` compares a member's `effective_at_ms`); tests
  `packages/web/test/vault/linking.test.ts` ("D962: …", each failing before the fix),
  `packages/web/test/path-check.test.ts` · Amends D865's "the root's own read can't be had: the notice is skipped"
  and D263's moved path (a root's path both providers confirm after a pairing failure was taken)
- Context: before the chain step, `memberNotice` read the member's `get_identity` a second time, after `ownPath` had
  already read it and confirmed it on both RPC providers (D263). When that second read failed, or answered other than
  "active member of the wallet's first sign-in, since a known time", the notice was skipped and the sign-in went on
  into the shared wallet: a fail-open, against `security.md`'s "the notice is never skipped in an interactive
  sign-in". A failed RPC read at that moment, or a provider that answers differently on a second ask, was enough.
  PR 192's re-check found two more ways round it. A primary RPC that answers "own" for the member (an "own" view is
  never checked on the second provider) sent the vault down its own path with no notice; the contract derived the
  shared wallet's path, the key failed its check, and the pairing re-read (D263's moved path), now true on both
  providers, opened the shared wallet with no notice. And `confirmPath` compared key, status and root only, so the
  link's start time the notice shows, and its link id hashes, was the primary's word alone.
- Decision:
  1. `ownPath` hands `memberNotice` the view the path was resolved from and confirmed; there is no second read.
  2. The path's owner must be a known identity, and the view must say this identity is an active `member` whose
     root is the path's owner, with `effective_at_ms` set; anything else refuses the sign-in with `api_unavailable`
     (`data.reason: 'identity_unchecked'`, as `ownPath`'s own mismatch already does), before anything opens the
     wallet. The user sees the usual "try again" and nothing is stored.
  3. After a pairing failure, a moved path whose owner isn't the signed-in identity is refused the same way
     (`api_unavailable`, `identity_unchecked`), before the key is read, even when both providers confirm it. A moved
     path back to the identity's own (a link removed meanwhile) is still taken: no notice is owed there. The cost: a
     link that really takes effect between the read and the transaction (an explicit link whose 24-hour wait ends at
     that moment, or an automatic link made by another login a moment earlier) gives that sign-in one "try again";
     the next sign-in reads the member view and shows the notice.
  4. `confirmPath` also compares a member view's `effective_at_ms` on both providers (a difference is
     `path_disputed`), so the date shown and the link id are the chain's. A forged date could otherwise hide the
     notice only in a browser that already holds "That was me" for the same wallet and member (after a removal and a
     new link).
  A login without the follow-up channel, or on the identity's own path, is unchanged (no notice); so is case A's
  silent link.
- Rejected: retrying the second read (still one read more that can fail or disagree; the confirmed view is already
  in hand); going on without the notice on a failed read (the fail-open this fixes); asking the notice on a moved
  path from the re-read view (that view comes after the transaction; refusing keeps one way in, through `ownPath`).
- Added 2026-12-04 (branch `docs/catchup-1204`): a test of item 3's other half in `linking.test.ts` ("D962: a path
  that moves back to the identity's own …"): a Google member whose link is removed between the vault's read and the
  chain step signs in to its own wallet, with no notice. It passes on the code as built (item 3 kept that move); it
  fails if the check refuses an identity's own path.
- 2026-12-08: **deployed to sandbox-dev** with D961 (PR 192, in `develop` @ `11f0c820`; `operations.md` "What
  sandbox-dev runs").
- Address impact: **none.** No contract, key, path or derivation change.


Amends: D263, D865
