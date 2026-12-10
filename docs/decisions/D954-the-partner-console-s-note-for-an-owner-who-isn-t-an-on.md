### D954. The partner console's note for an owner who isn't an on-chain owner: why, and what to do next, in plain words
- Date 2026-12-02 · Status: **wording shown to the Tech Lead 2026-12-02 (screenshots, before and after) and stands** · Built on
  `feat/console-on-chain-owner-wording` (`apps/console/web/src/pages/app/ChainOwner.tsx` and its users: Origins,
  Signing, Labels, Email login, the scope page; `apps/console/web/src/messages.ts` `not_owner`), not merged, not deployed.
- Found (the Tech Lead, 2026-12-02, on sandbox-dev, an owner of the organisation, app "Sodax Demo" → Web addresses →
  "Add web addresses"): "Adding web addresses needs an on-chain owner of this app's scope, and your Google account
  isn't one (its on-chain owner is the NEAR account hana-id-admin-dev1.testnet). No owner of your organisation is an
  on-chain owner yet, so ask Journear to add you; the scope page shows who can sign." The reaction: "I can't seem to
  figure out how to add", "can you explain to me why I can't add? I have owner role". The line was accurate but read
  as a dead end, used terms a partner doesn't know ("scope", "on-chain owner"), and "ask Journear to add you" was
  misleading: for a scope owned only by a NEAR account no tool adds a Google owner (D654).
- Decision (the Tech Lead, 2026-12-02): no tool for that case for now; Journear's staff add the web address for the
  partner instead (a staff **Propose origins**, which waits the usual period).
- The note now says, in order: what you can't do here; why, in one sentence ("Only an on-chain owner (an account allowed
  to change this app's wallet settings) can": "wallet settings" is the console's word for a scope, as on Platform keys
  and in the confirm words); what to do next. The cases the code tells apart (no behaviour change: only who sees which
  text):
  - (a) another owner of the organisation is an on-chain owner: "Ask {them} to add them, or to make you an on-chain
    owner on the on-chain owners page; after a waiting period, any owner (you too) clicks Execute on that page." (`set
    it`, `turn it on`, `do it` on the policy, raw signing and request labels.) Nothing executes an unlocked change by
    itself, so the note names the Execute step (from the review of PR 182).
  - (b) no owner of the organisation is one (a NEAR account, a Google account outside it, a member who isn't an owner):
    the on-chain owners are named, then, for web addresses, "For now, contact Journear with the web addresses you need:
    Journear adds them for this app, and they become active after the security delay." For a policy, raw signing and
    request labels only "For now, contact Journear about it.": no promise is made beyond web addresses (below). The
    scope page's case (b) likewise promises only "Journear adds new web addresses for your apps".
  - Email login's two on-chain steps (that page doesn't read the owners, so one text): ask one of the people on the
    on-chain owners page; if none of them is an owner of your organisation, contact Journear. The scope page's note
    splits (a) and (b) likewise; its (a) ends "after a waiting period, any owner, you too, clicks Execute under “Pending
    on-chain changes”". On Request labels the note shows only while labels are switched on here and not switched off by
    Journear (otherwise those notes speak alone), and the editor's reason points at "the note above" only when there is
    one (not while the owners are read, nor after a failed read). The loading line reads "Checking who can change this app's wallet settings…". A viewer, a frozen
    organisation and a failed read keep their texts. A pending owner change that would add you isn't told apart.
  - If the API refuses anyway (`not_owner`, a race): before the sign-in, the console's text ("Your Google account isn't
    an on-chain owner of these wallet settings (an account allowed to change them), so it can't confirm this. Ask an
    on-chain owner.") is shown with the server's detail for an owner action under it ("The on-chain owners page lists
    who can do this; if none of them is an owner of your organisation, contact Journear."), so "contact Journear"
    appears once; neither says "SetOwners" or "staff proposal". After the sign-in, the action page says "Your Google
    account isn't an on-chain owner of these wallet settings (an account allowed to change them). Nothing was changed.
    The on-chain owners page lists who can." (as text: that page doesn't always know the organisation to link).
- Contact: "contact Journear", as the console says elsewhere ("This account is disabled. Contact Journear."); the
  console has no support address or link, and none was invented. The Tech Lead, 2026-12-02: "Fine for now without a
  support address for contact Journear."
- Staff help for a policy or raw signing: staff can propose both from the admin app page, but the Tech Lead was asked
  whether the note should promise that and did not answer, so the safe option was taken: the note promises nothing
  beyond web addresses (the one case decided).
- Not planned for now: a tool that adds a Google owner to a scope owned only by NEAR accounts (D654 stays declined).
- Docs: `operations.md` onboarding step 10 and "An owner who joins later", `integration.md` "On-chain owners",
  `partner-start-here.md`. The console preview gains the `near-chain-owner` scenario (case b).
- Follow-ups from the review of PR 182 (done in D955, which renamed the link "wallet settings page"), **not done** here: the link's name differs between notes ("on-chain owners
  page" here, "scope" in Email login's step text); the scope page's header still uses "scope" and "hana-signer contract";
  the notes don't mention that a scope has at most 5 on-chain owners; the notes don't say that a staff web-address
  proposal waits the full period (24 hours on production deployments, no localhost waiver).
- Address impact: **none.** Console wording only; no contract, key, path or derivation change.

