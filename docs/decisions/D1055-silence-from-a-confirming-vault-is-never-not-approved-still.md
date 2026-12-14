### D1055. Silence from a confirming vault is never Not approved: Still checking
- Date 2026-12-14 · Status: **chosen by the Tech Lead 2026-12-14 (fix 1 of the security review of PR 385, and the wording); built on the branch, not merged, not deployed** · Branch: `fix/expired-request-closes-window`
- **Decision.** The window never says something negative just because a vault that said it confirms
  (`hana:approve-confirms`) has gone quiet. D1054's 3 s give-up decided "rejected" in the window alone and told the
  vault nothing. A vault whose thread was frozen past 3 s (on a phone the window opens as a new tab and the partner
  tab is suspended) still had the result queued, took it on waking and signed, relayed or registered the consent.
  So the window said "Nothing was sent" for something that was sent, and a retry could pay twice. Now:
  1. **After `ANSWER_WAIT_MS` (3 s) with no word**, the window shows, in the Tech Lead's words of 2026-12-14,
     **"Still checking"** (heading) and **"See {App}."** (`approve-page.ts` `STILL_CHECKING_TEXT`; the app's name as
     every window shows it, "this app" when it isn't shown, D967), with the existing Close now (as on the other end
     screens; after the re-review of PR 385) and no countdown. It keeps waiting. Every second (`VAULT_CHECK_MS`) it
     checks whether the vault is gone by the strict rule below. If it is, the window shows "Still checking" at once,
     never "Nothing was sent": the answer was delivered at the press, so the vault may have signed before it went.
     The window keeps the id, so a late `approved` for it still draws "Approved".
  2. **"Approved" / "Allowed"** only on the vault's `hana:approve-answered` `approved`, as in D1054.
  3. **"Not approved. This request took too long. Nothing was sent or approved."** only on the vault's explicit
     `rejected` answer (including a late answer), or when the vault is verifiably gone at the press, so that nothing
     was delivered: the opener closed, the partner page's vault frame no longer there, or the post throwing. A vault
     that is merely silent or suspended is not gone. Even then a late `approved` for that id redraws "Approved".
  4. The local `rejected` on the timer is removed. Nothing else in D1054 changes: an older vault (never says
     `hana:approve-confirms`) still gets the answered screen at once, and Reject is unchanged.
- **Why.** These windows guard money: a wrong "Nothing was sent" can make someone pay twice, which is worse than a
  wrong "Approved". The window can't know what a silent vault will do, so it says to look at the app, which gets
  the real outcome.
- **Rejected.** Telling the vault on timeout to drop the answer (a cancel message): a suspended vault would read the
  cancel only after the result it queued earlier, so it would still sign first. A longer timeout: no length is
  long enough for a suspended tab.
- Address impact: **none**.
- **2026-12-14, merged with piece 7's queue line (D1056).** The two meet only on the screen after an Approve with more
  requests waiting. "Still checking. See {App}." stays as it is (no "Loading the request…": the next request comes
  only after the vault's word); the vault's word `approved` then draws piece 7's "Approved" with "Loading the
  request…", and "Not approved" keeps its own line only (no vault may be there to send a next one). The vault always
  sends its word before the next request, and a next request that comes first replaces the screen (a late word for
  the earlier id then changes nothing). Close now on "Still checking" says bye; a bye comes only from a screen with no
  request on it, so a request the vault sent while that bye was on its way was never seen: the vault now queues it
  again for the launcher instead of rejecting it (`approvals.ts`, `hana:approve-bye`). A window closed any other way
  still rejects the request it shows.

Amends: D1054
