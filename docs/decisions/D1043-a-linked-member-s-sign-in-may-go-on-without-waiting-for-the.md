### D1043. A linked member's sign-in may go on without waiting for the email match
- Date 2026-12-11 · Status: **decided by the Tech Lead on 2026-12-11; built on `perf/linked-match-skip`;
  security-reviewed and re-reviewed (PR 364), then confirmed by the Tech Lead as the second person on 2026-12-11;
  not deployed** · Branch: `perf/linked-match-skip` · Docs: `docs/architecture.md`, `docs/security.md`,
  `docs/operations.md` ("Sign-in step 4"), `docs/linked-match-skip-spec.md` (the design, now history),
  `docs/README.md`, `docs/roadmap.md` · Follows D995 (sign-in step 4), D1010 (the `hana-match:why-*` marks) and
  the measurements of 2026-12-11 (recorded with PR 360, branch `perf/instant-signin-lookup`, not merged yet).
- **Decision (the Tech Lead's, 2026-12-11).** D1016's parking is lifted: the linked-account skip is built from its
  design on file. A Google sign-in of an app with email login goes ahead, with `google-match` in the background
  (`link: false`), also when both NEAR providers, each asked alone, agree that the identity is an **active member**
  of root `R` (`get_identity` and `get_account`: the same root, epoch, link time and `auto` flag; listed once,
  active, not unlinked, no removal of the root waiting or in force), this browser's pin names `R`, and this browser
  remembers the word this very link's notice has. In every other case it waits as before. The path, its
  confirmation on both providers, the pin check, the member's notice, the contract call and the pairing check are
  unchanged: the rule only removes the wait.
- **Why now.** D1016 said: revisit if linked users usually wait well above 0.6 s. On 2026-12-11 (PR 360's
  measurements) every run of a linked account waited 1.1 to 4.5 s for the email check, marked
  `hana-match:why-pin-other-root`, before the addresses could show and before the sign-in's own chain step.
- **Why it is safe.** For a member the match can attach no link (the only join a plain Google sign-in carries
  needs an identity with no wallet), is not a gate (D255: a member signs in when the issuer is down) and does not
  choose the path (the contract does; the vault confirms it on both providers and checks the key). Its one other
  use is the wording of the member's notice, which the rule requires to be known without it.
- **The design's six open decisions, as answered.**
  1. Build it: **yes** (the Tech Lead, after the measurements above).
  2. Automatic links: **yes** (the Tech Lead, 2026-12-11). An automatic link (a Google account joined to the email
     wallet of its own address) goes ahead when this browser remembers that the last awaited match judged this very
     link `silent`. **Accepted: after the Google account's address changes, one sign-in shows no member's notice
     where it would have shown one.** The same wallet opens; the word is forgotten when that sign-in goes ahead and its
     background match does not confirm it (`hana-match:disagreed`); the next sign-in waits and shows the notice.
     **Built so that it is one sign-in whatever the match does (confirm or forget, after the security review of
     PR 364):** a `silent` word is forgotten at the go-ahead and written again only when that sign-in's own
     background match answers `linked` and Google-hosted with nothing contradicting. A match that fails, is
     refused or never answers leaves it forgotten. The forgetting is a marker of that one sign-in, written and
     waited for before going ahead (if the store can't record it, the sign-in waits for the match); the word is
     written back only over that very marker, so a late confirmation never undoes anything newer.
  3. The switch: D995's one staff switch (`late-match:off`) turns this off with the rest. No switch of its own.
  4. Skipping the notice's round trip for a link this browser already kept: not built.
  5. A pin naming the root is required: a new browser waits and shows the notice.
  6. Review: a security review of the built rule, and a second person confirming it, before merge.
- **Review and confirmation (decision 6).** PR 364 had an automated security check, a security review and a
  re-review; their findings are built in (confirm or forget with a per-sign-in marker, a contradicting answer
  forgets either word, the word read from the store, the marker's write waited for). **Confirmed by the Tech Lead,
  as the second person, on 2026-12-11:** the go-ahead on a remembered `silent`, with the one sign-in without the
  member's notice as the accepted cost.
- **One deviation from the design, and why (stricter; agreed with the coordinating session, no one is slower).**
  As designed, every sign-in whose pin names another root would wait for both providers (up to the 300 ms grace)
  before it could decide to wait for the match; today the pin ends that at once. So a member who must still wait
  would have started the email check up to 0.3 s later than today. Built instead: the browser remembers the word
  for **both** kinds of link (`chosen` for a link made by choice, `silent` for an automatic one), and **only a
  sign-in with a word remembered for the pinned root asks the providers anything more**. Everyone else waits at
  once, exactly as before, with the same mark (`why-pin-other-root`) and not one read more. The cost: the first
  sign-in on each browser after the deploy (and after a link is made again) waits as today; the gain starts at the
  next one. For a link made by choice the word is only a hint that lets the sign-in ask: both providers must still
  say `auto: false` for it to go ahead.
- **What is stored.** One entry beside the pin, per identity, in the vault's own store (`pinlink|…`): the root's
  identity key, the link's id (the hash the notice already carries: root key, member key, link time) and one word.
  Hashes of public chain values only: no address, no `sub`, no token. Written after a sign-in whose key passed the
  pairing check: `chosen` when the chain alone worded the notice so, `silent` when the awaited match judged an
  automatic link the same person's Google-hosted address; any other wording forgets it. Forgotten also with the
  pin, when the pin is written with another root, at the go-ahead for `silent` (above), and, for either word, when
  a background match contradicts both providers (`case_a`, a link token or a code challenge in its answer). A page
  trusts its own copy only when it says "forgotten"; a word is read from the store. A missing, unreadable or malformed
  entry is "nothing remembered".
- **Cost.** For a sign-in with a word remembered: one `get_account` on the second provider more than a member's
  sign-in made before (the first provider's is the one the notice already read). No contract, API, issuer or SDK
  change. New mark names only (`hana-match:ahead-member` and nine `hana-match:why-*` names).
- **Not changed.** D995's own rule (`judgeStanding`); the 300 ms grace; the notice for a link made by choice (it
  is still written and answered through the sign-in window).
- **Rejected.** The design as written for the providers' reads (above: it could delay the email check by up to
  0.3 s for members who must still wait). Its own staff switch. Going ahead without a pin, or on one provider's
  word. Remembering `chosen` for an automatic link the match judged "not Google-hosted" (only `silent` was put to
  the Tech Lead; such a link keeps waiting).
- Address impact: **none** (no path, key or derivation input changes; the wallet a sign-in opens is chosen
  exactly as before).

Amends: D1016
