### D917. The Tech Lead confirms groups A to E of the open points of D906 to D914, HyperEVM stays, and staff proposals on a shared scope need a second person ("four eyes") instead of a flat 24 h wait
- Date 2026-11-25 · Status: the points below **confirmed by the Tech Lead 2026-11-25**; item 17 **decided by the Tech
  Lead 2026-11-25 differently from D914's proposal** ("four eyes"); its details **proposed, to confirm**; every point
  not put to the Tech Lead stays as its entry left it (listed at the end) · Relates to D906, D907, D908, D910, D912,
  D914 · Built: nothing (docs only; item 17 is a design change in `docs/partner-platform-spec.md`, piece P10)
- **How it was put.** A numbered list in groups A to F, recommending "yes" to every item unless noted, then items 20 to
  22 added. **The Tech Lead's words** (2026-11-25), in this order: "ok for A to E except E's 17, what does it mean …?";
  "ok for items 20 to 22 as well."; then, on 17, after a four-eyes rule was proposed instead of a flat wait and they
  asked "if we go with four eyes, we no longer make it 24 hrs?" (the answer: correct, 24 h stays only as the fallback
  when nobody confirms): "four eyes".
- **A (1 to 5): the "also used on other apps" line** (PR 141): confirmed; recorded in D912 on that PR's branch.
- **B (6): "HyperEVM"** (the chain's own name) or "Hyperliquid", recommended HyperEVM: **HyperEVM stays** (D910's first
  to-confirm point).
- **C: the Request labels form** (D907, D908 and their "After PR 135's review" list), as put and what each maps to:
  - **7.** A payment's verbs are pay, send, donate, deposit, repay, lend, buy, stake and bid; sell, borrow, withdraw,
    unstake and swap are refused: confirmed (D907 to-confirm 5, the narrowing, built by the review's item 2).
  - **8.** The refused words in phrases and names: me, us, user, this, back, return, undo and similar (`text_self`);
    "says" (`text_says`); outcome words in names (`text_outcome`); authority words in names (`text_authority`); told
    that honest phrases such as "this ticket" and "the return fare" are refused too: confirmed (the review's item 2).
  - **9.** The account's name counts towards the sentence's 40 partner characters: confirmed (D907 to-confirm 2).
  - **10.** Names that look alike are duplicates: confirmed (D907 to-confirm 6, built by the review's item 8).
  - **11.** Screen readers: partner values are not announced differently (not built; recommended to leave it):
    confirmed as **leave as it is** (the review's item 7).
  - **12.** The small wording: the example's text (D908 to-confirm 1, its words and "pay for the order"), the hints
    (D908 to-confirm 4, the memo label's hint; and the hints of D907 to-confirm 4, the "Name shown to users" field's
    hint per kind) and "usually within a few minutes" (D908 to-confirm 5): confirmed.
- **D (13): the spinner** (D906's to-confirm): the pulse's values (2 s a cycle, 60% at the middle; D906 to-confirm 1)
  and the loading placeholders staying still (to-confirm 2): confirmed.
- **E: D914's proposals:**
  - **14.** Revoking a stolen key also cancels everything it proposed that isn't in force yet (with the switch-off and
    a freeze): confirmed.
  - **15.** The one-click removal link in the "address confirmed" email, valid about a week: confirmed (D914 proposal
    3, its origin half). The key's revoke link in a key's confirmation notice was not put separately: **not read as
    covered**, still to confirm.
  - **16.** The org's owners also get the "new address proposed" email: confirmed (D914 proposal 6).
  - **17. Not as proposed** (D914 proposal 5, a flat 24 h wait for staff proposals): **four eyes**, below.
  - **20.** What "a different person" means for four eyes on keys (a different console account, Google account and
    email, and already an owner before the key was registered; told what it can't catch): confirmed (D914 proposal 1).
  - **21.** An owner's acceptance of a staff-registered key counts as its confirmation: confirmed (D914 proposal 2).
  - **22.** Switching the org's platform off or freezing it also cancels waiting keys: confirmed (D914 proposal 4).
- **Item 17, decided** (the Tech Lead: "four eyes"). An origin Journear staff add to a platform-created app, and (the
  reach D914's proposal had) to any app on a flagged shared scope, comes into force **at once when a second person
  confirms it**: a different staff member in the admin portal, or an owner of the org in the console with the same bar
  as for a platform proposal (console `owner`, on-chain owner of the scope, fresh Google sign-in). With no
  confirmation it comes into force after the 24 h platform minimum, unless cancelled; no waiver, no expedite by the
  proposer alone. The staff member who proposed it can never be the one who confirms it. **The catch, told to the
  Tech Lead:** they are the only staff member today, so until a second admin exists a Sodax owner confirms it or it
  waits the day.
- **The Tech Lead's direction**, already in D914 in their words ("sounds good, I like this "four eyes" rule, please
  suggest this for future decisions similar to this."): item 17 is the first decision taken under it.
- **Proposed for item 17, to confirm with the Tech Lead** (`docs/partner-platform-spec.md` A15, A7, P10):
  1. **How the second staff member proves who they are:** the admin portal's existing identity, the Cloudflare Access
     application token on every `/api/*` request (`Cf-Access-Jwt-Assertion`, verified by `AccessJwtVerifier`,
     `type = 'app'`, a non-empty `sub`, so no service token) and the email on the manifest's staff list
     (`STAFF_EMAILS`), as `apps/admin/src/access.ts` does; "different" is a different Access `sub` and a different
     email, with a reason of at least 20 characters. What it can't catch: one person with two identities on the staff
     list (bounded by the reviewed manifest and Access's two seats).
  2. **Held in the database write:** a `second_person` flag written once by the proposal's insert, a
     `confirmed_by_kind`, the confirm trigger refusing the proposer (`confirmed_by IS NOT proposed_by`), the
     earliest-time triggers covering these proposals, and `AdminRpc.confirmStaffOrigins` sharing the console
     confirmation's commit predicate.
  3. **The notices:** the proposal's announcement (alias, security contacts, owners, with the cancel and Confirm
     links); the confirmation's notice naming both people, with the removal link, as for other confirmations.
  4. **Built in P10**, with its tests (the proposing staffer's confirm refused; a second staffer's confirm brings it
     into force; an owner's confirm brings it into force; nobody: 24 h; no waiver or expedite path) and an independent
     security review.
- **Still open after this** (not put to the Tech Lead, or put and not answered; each stays as its entry says):
  - D907: the joining word per verb, the same with or without a phrase, and "pay to Coffee Club till" with no phrase
    (to-confirm 1, and the review's final table, deposit and lend keeping "to"); the plain form keeping the account
    beside the name on the staff screen, the notices and the console's lines (to-confirm 3); the editor's field label
    "Name shown to users" and the note under a payment's sentence parts (to-confirm 4, beyond its hints).
  - D908: the note not blocking Review (to-confirm 2); no example for NEAR and Soroban (to-confirm 3).
  - D908's "After PR 135's review": item 1 (the example leaves the account empty, its message, the public-seed
    refusal and its wording, the amber note's wording); in item 2, Phantom, Bitget and Wend on the other-names list
    and the words judged too broad and not added ("treasury", "tax"); item 3 (every account in the previews and the
    diff); item 4 (re-parsing stored documents before labels go on); item 5 (the sandbox-dev timing note); item 6
    (focus after the example's question); item 9.
  - D906: the stamps site's marching outline staying still (to-confirm 3); the demo's `.result` fix (to-confirm 4).
  - D910: the approval window's folded details writing a Hedera value's raw number as "wei".
  - D914: the `local*` guard (proposal 7); the standby-key advice; the key's revoke link (proposal 3, its key half);
    item 17's four proposals above.
  - F, put and not answered: the readiness page's Owner column split row by row; the deploy timing.
- Address impact: **none.** Display wording, parser rules already built and off-chain design; nothing touches the
  contract, a key, a path or an address derivation.


Amends: D914
