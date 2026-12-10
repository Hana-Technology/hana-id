### D988. Instant sign-in (option B): three calls the spec had made without the Tech Lead's explicit yes are confirmed: the sign-in window's shortened address for every app, kept shortened after the key confirms, and early addresses only from records a different, later sign-in confirmed; and the environment's switch is off by default
- Date 2026-12-08 · Status: **confirmed by the Tech Lead, 2026-12-08** (item 1: "ok go with your recommendation";
  items 2 and 3: "OK on 2 and 3") · Built: nothing here; docs only. The calls were already the spec's design, so
  nothing in the build changes · Docs: `instant-signin-spec.md` (the three calls marked confirmed; the confirm route's
  rules 4 and 6 corrected; the write's refusals completed; dated pointers to D986 and D987; the environment's switch
  corrected to an on switch, off by default, in every place) · Relates to D982 (the
  design and the evening's answers, which these calls sit inside), D967 item 6 (Passport Home keeps its rule) ·
  Number note: D986 (the spike rule for withdrawals) and D987 (the small-order key refusal) are reserved by two other
  branches in progress; none of D986 to D989 appeared on any remote branch on 2026-12-08 (`git grep` over every
  `refs/remotes/origin` ref).
- **What it rests on, said once** (earlier the same day, and not written this plainly in D982): **for a partner, early
  addresses are off by default at every layer.** A partner's app receives nothing early unless all three are on: the
  environment's switch (set by staff; off by default), the app's own setting (`earlyAddresses`, set by staff; off by
  default), and the partner's own code asking for them through the SDK.
- **1. The sign-in window shows the shortened address for every app.** Once the environment's switch is on, Journear's
  own sign-in window shows the user's shortened address, which can't be copied (like `0x3623…fE72`), during the wait,
  for every app, whether or not the partner opted in. The partner's app still receives nothing early unless all three
  layers above are on. Why (the recommendation): the window is Journear's own page and nothing in it reaches the
  partner's page, so the partner's opt-in has nothing to protect there; the environment's switch turns it off for every
  app at once. Alternative considered: show it in the window only for apps that opted in.
- **2. The window keeps the address shortened after the key arrives.** When the key arrives and confirms the address,
  the window keeps showing it shortened (the "still loading" mark goes); it closes a moment later. The full address
  is in the partner's app and in Passport Home. Why (the recommendation): the window never shows a full address,
  before or after, and the partner's app and Home are where a user reads one. Alternative considered: swap to the full
  address, copyable, once confirmed.
- **3. Early addresses come only from records a different, later sign-in has confirmed.** A wallet's first full sign-in
  after the contract upgrade writes the record; a second, different sign-in confirms it (its key derived the same
  address); the third is the first that feels instant. This holds for the sign-in window's shortened lines and for a
  partner's app alike. Why (the recommendation): a first record proves only that someone holding a session on the
  wallet wrote it, so one stolen session could write a wrong first record and have it shown at once (the review of PR
  240, finding 1). Alternative considered, and advised against: use the record from the second sign-in, with no
  confirmation.
- **4. A clarification: the environment's switch (the spec's decision 17) is an on switch, off by default.** B does
  nothing in an environment until staff switch it on. Staff can switch it off again at any time, and the API may
  switch it off by itself (decision 19, as refined by D986); the API never switches it on. This is what the Tech Lead
  was told on 2026-12-08 when confirming call 1 ("The environment switch, set by staff. Off by default."), and how the
  API piece builds it (branch `feat/instant-signin-api`: "off unless a person sets it"). The spec had described it the
  other way round, as a switch that stops B when set, so that B would run in an environment from its first deploy;
  corrected everywhere in the spec with this entry. Its purpose is unchanged: one setting that stops B for the whole
  environment. It is not decision 16's member pin switch, a separate per-environment setting, also off by default.
- **Corrections to the spec made with this entry** (not decisions; recorded so the record is whole): (a) the confirm
  route's rule 4 now reads "the session looked the record up **within the last 10 minutes**", and rule 6 ("never from
  an unlock") says what enforces it: that recency check, plus the vault never sending a confirm from an unlock. The
  earlier text said rule 4 enforced rule 6 by itself, which the review of PR 246 found wrong: an unlocked session that
  made a lookup during its original sign-in would have passed. The recency check is being built in the API piece. (b)
  The write's refusals now list an all-zero entry ("An entry can't be all zeros") and an entry that isn't exactly 32
  bytes, as the core builders (PR 242), the contract (PR 244) and the shared vectors' `refused_writes` already have it.
- Rejected: the two alternatives above (window only for opted-in apps; the full address in the window after
  confirmation), and the record from the second sign-in.
- **2026-12-08, built on `feat/instant-signin-api` (PR 246):** GET /v1/app's vault read has `instantSignin: true`
  when the env's switch is on (every app's window), beside `earlyAddresses: true` (the app opted in too, so its page
  gets them); a discard report from an app that hasn't opted in is refused quietly, and a `sentToPage` withdrawal from
  one is applied with `sentToPage` read as false and the claim logged (final check: a real "this isn't my address" is
  never dropped, e.g. when the app's setting was switched off after its page got the addresses). From
  the vault's review: the discard reason `page_closed` (a tab closed mid sign-in) is taken and counted in its own hourly
  bucket per app but never alerts alone; past 20 in an hour one `burst` alert says so, and it never uses up the budget
  that real failures (`other` and the rest) alert from.
- Address impact: **none.** Nothing here changes a path, a key, the derivation or a contract's code.

