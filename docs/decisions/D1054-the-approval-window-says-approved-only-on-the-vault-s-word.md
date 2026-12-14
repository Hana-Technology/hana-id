### D1054. The approval window says Approved only on the vault's word: Not approved otherwise
- Date 2026-12-14 · Status: **approved by the Tech Lead 2026-12-14 (the wording and the full fix); built on the branch, not merged, not deployed; the 3 s give-up amended the same day by D1055 (silence is "Still checking", never "Not approved")** · Branch: `fix/expired-request-closes-window`
- **Decision.** The full fix after D1053. The approval window says "Approved" (a consent "Allowed") only after the
  vault confirms it took the answer; otherwise it says, in the Tech Lead's words of 2026-12-14:
  **"Not approved"** (heading) and **"This request took too long. Nothing was sent or approved."**, with the
  usual countdown and Close now. The same words for every request type and for the automatic-approvals consent
  window (the plan named no other noun for it). `approve-page.ts` `NOT_APPROVED_TEXT`.
  1. **Two new vault → window messages** (`packages/core/src/protocol.ts`), never new fields on
     `hana:approve-request`, whose keys are exact: `hana:approve-answered {id, outcome: 'approved' | 'rejected'}`,
     sent for every result from the popup in use (`approved` only for an approval with the matching digest within the
     request's 5 min; `rejected` for a rejection, a mismatch, a late answer, an id no longer on show, a kind mismatch);
     and `hana:approve-confirms`, sent once per popup right after its first request (again after a reload's hello),
     saying this vault gives that answer. An older page drops both.
  2. **The window** (`answer`): Reject and Don't allow are shown at once as before ("Rejected", "Not allowed": true
     whatever the vault does). On Approve or Allow: no vault to take it (the opener closed, the partner page's vault
     frame gone, the post throwing) → "Not approved" at once; a vault that said it confirms → the screen stays, its
     buttons off, until the vault's word (`approved` → the answered screen; `rejected`, or nothing within
     `ANSWER_WAIT_MS`, 3 s → "Not approved"); a vault that never said so (an older vault in a partner tab left open
     across a deploy) → the answered screen at once, as before, so a request it really signed is never called "Not
     approved".
  3. **A late vault timer** (an answer after the 5 min whose timer had not fired) is now answered `rejected` and the
     window stays to say "Not approved" (D1053 had closed it); this closes the instant of "Approved" D1053 left.
  4. **Kept from D1053:** a request on show that reaches its 5 min with nothing after it closes the window.
  Unchanged: the approve path's checks, the digest binding and nonce, the result codes (4001, `{granted: false}`),
  the Approve guard and the reject-first switch (D1049) in both states.
- **Why.** These windows guard money: "Approved" must mean the vault took the approval. The capability message keeps
  the other wrong word away too: without it, an older vault (which never answers) would make every approval it signed
  read "Nothing was sent or approved".
- **Rejected.** Treating every missing answer as "Not approved" with no capability message (wrong after each deploy
  for open partner tabs, as above). Treating a missing answer as "Approved" (the plan's first sketch for older
  vaults) for every vault: a vault that said it answers and then didn't is not one to believe. Waiting for the
  signature itself before "Approved": the window's line has always meant the approval was taken; a signature that
  fails afterwards reaches the app as its error, as before.
- Address impact: **none**.

Amends: D1053
