### D1040. The wallet lookup starts get_scope beside its warm views for an app with no web client of its own, and times the audience check's four reads
- Date 2026-12-11 · Status: **built (branch `perf/instant-signin-lookup`, not merged, not deployed), with choices 2
  and 4 below built on the same branch; choice 2 decided by the Tech Lead on 2026-12-11, security review of PR 360
  to follow; choice 5 decided the same day and filed as its own decision on its own branch; choices 1 and 3 not
  built** · Branch: `perf/instant-signin-lookup` · Docs: `docs/api.md`,
  `docs/architecture.md`, `docs/operations.md` · Follows D982 (the lookup and its dated lines of 2026-12-09), D979
  and D983 (reads side by side), D1010 and D1016 (why a linked account waits for the email check).
- **What was measured** (the Tech Lead, 2026-12-11; Chrome on a Mac in Malaysia; sandbox-dev at develop `e907409b`;
  returning Google sign-ins; three lookups' request lines, entering at SIN, ms). `latencyMs` 4307 / 1834 / 2104.
  `audience` 3379 / 808 / 968 (the largest part every time), `identityBudget` 140 / 238 / 238, `budgets` 3597 / 1122 /
  1311, `standing` 277 / 260 / 278, `pathBudget` 248 / 261 / 256, `path` 525 / 521 / 534, `record`, the gate's `app`
  and `switch` about 50 each, `rowsRead` about 100. In the browser: the lookup's round trip 1.8 to 4.6 s; addresses
  shown 2.3 to 6.7 s after the token reached the vault (about 2.7 s typically); the window gone at 2.6 to 7.2 s; the
  wallet ready at 8.7 to 14.2 s. Every run marked `hana-match:why-pin-other-root`, and the sign-in's email check took
  1.1 to 4.5 s.
- **What `audience` reads, from the code** (`runBudgets` in `apps/api/src/fingerprints/lookup.ts`). Views of the
  `hana-signer` contract over the NEAR RPC, each one round trip of about 0.26 to 0.35 s from SIN (`standing`, a
  single `get_identity`, is the yardstick): `scope_for_client(provider, aud)`; `get_config`; for a shared client only,
  `get_scope(the app's scope)`, which was started **only after `get_config` answered** (D983: it is read only for a
  client `get_config` names shared); and `get_issuer("google")`. `get_config` and `get_issuer` are started a moment
  earlier, beside the token check (D979), which takes no time on the Workers clock, so they are still out when
  `audience` begins. **Read from the numbers, not measured part by part:** `budgets` was `audience` + `identityBudget`
  + about 80 in all three lines, so the identity budget did not run beside the reads: the token was not for the
  app's own web client. That, and `audience` being two to three round trips, fits a sign-in through Hana's shared
  Google client: `scope_for_client` (null) and `get_config` side by side, then `get_scope`. The 3379 ms line is the
  same chain of reads with a slow RPC or a new Worker instance; the four new parts below say which read it was at
  the next measurement.
- **Why the 60 s cache missed every time.** The caches are per Worker instance and short: `get_config`, `get_issuer`
  and a `scope_for_client` that names a scope 60 s; a `scope_for_client` that names none (every shared client) and
  `get_scope` only 10 s. The sign-ins were 50 to 60 s apart, from one tester, and Cloudflare does not keep one
  instance per place. So a shared-client sign-in never finds `scope_for_client` or `get_scope` cached unless another
  sign-in of the same app reached the same instance within 10 s, and `get_config` and `get_issuer` only within 60 s.
  The caches work under steady traffic and do nothing for a lone tester. Nothing was wrong with them.
- **Decision (built).**
  1. **`get_scope` starts beside the warm views.** For a token whose unverified `iss` is Google's, on an app with no
     web client of its own (`google_web_client_id` null: the only kind that signs in through a shared client, as
     GET /v1/app already has it), the lookup starts `get_scope` of **the app's own scope** where it starts
     `get_config` and `get_issuer` (`warmScopeView`, `apps/api/src/views.ts`). 5b's check (`checkClientScope`) then
     joins that read instead of starting it after `get_config`: the shared-client `audience` is one round trip, not
     two. **Expected saving: one NEAR view round trip per such lookup, about 0.3 s on the typical lines (808 and 968 ms
     toward 450 to 600), more when the RPC is slow (the 3379 ms line).** Nothing for an app with its own web client
     (it never read `get_scope`).
  2. **`audience`'s own reads are timed.** Four parts in the lookup's request line, inside `audience`, not added up:
     `audClient` (`scope_for_client`), `audConfig` (`get_config`), `audScope` (`get_scope`, absent when 5b never asks
     for it), `audIssuer` (`get_issuer`). Each is the wait this request saw: about 0 for a cached answer, the rest of
     a read in flight when joined. Durations under names, as every phase.
- **What this changes for security: nothing in what is decided, and nothing in how long a change takes to apply.**
  - The answers are judged where they always were (5b), in the same order, with the same "no". The view, its
    arguments and its 10 s cache are the same; it is only asked a moment sooner (by the time of the token, nonce and
    signature checks, which is about 0), so the answer judged is as fresh as before. A partner switching shared
    sign-in off, or a change to the scope's clients, reaches lookups as fast as today (10 s per instance for the
    scope's view and for "no scope"; 60 s for a client's scope and for the shared list).
  - The read takes **nothing from the request**: the scope is the app's, from the row the vault gate read with the
    app's key. The unverified token only decides whether it is started (Google's `iss`), as for `get_issuer` (D979).
  - It starts only past what the two warm reads already need (the vault gate, the per-IP limit, the body's shape, a
    fresh `issuedAtMs`, the env's switch on, a token shaped like a JWT naming a key). **Calls the old code skipped**
    (D979's convention): one `get_scope` for a request refused after that point (a bad token, nonce or signature, a
    token for a registered client), bounded to one per scope and instance while an answer is held (10 s) or a warm
    read is out, and none once the instance's own `get_config` lists no shared client. An attacker gains a view of a
    public contract method at most once per 10 s per instance and scope, behind the per-IP limit. No limiter object
    and no D1 row is touched earlier than before; D982's rule (a token for another client never touches the
    identity's limiter object) is untouched and tested again here.
  - **A read in flight is shared only when a warm call started it.** A caller after an owner action relayed in this
    instance (`forgetScope`) never joins a read that started before it and reads the chain itself; that earlier
    read's answer is then not cached. `fresh` reads (the owner and client checks) never join. A warm read older
    than 10 s is not joined (as `get_config`'s shared read). A failed warm read caches nothing; 5b reads again, and no
    warm read of that scope is started for the next 5 s (the warm read starts before the token is checked, so a
    failing provider is not asked again by every request; added after the security review of PR 360).
- **`path` and `pathBudget` (about 0.78 s): nothing built.** `standing` is the one `get_identity` read; D982's
  ruling of 2026-12-09 keeps it after every budget ("Don't re-propose it"), and nothing measured today is different
  in kind: its cost is still one uncached NEAR read for every signed request a budget then refuses. `pathBudget`
  ran in all three lines because the account is a **member of a linked wallet** (the path is its account root's, so
  the root's budget is counted too). It needs the root, which only the chain names, so it cannot start before
  `standing` answers; its about 250 ms is one round trip to a limiter object used about once per sign-in (asleep
  or new, as `identityBudget`'s). The only overlap left is small and is a choice (3 below).
- **The vault's slow match: described, nothing built.** `hana-match:why-pin-other-root` is the same finding as
  D1010 and D1016: this browser's pin names the wallet's root (another identity: an email one when D1016 measured it), and the
  Google identity signing in is a member of that wallet, so D995's rule makes the sign-in wait for the email issuer's `google-match`. The
  1.1 to 4.5 s is that request's round trip (`matchRtt`: the issuer's own gate, its check of the Google access token, its
  chain reads and its directory write). The early display waits with it because it is let out only once the sign-in
  reaches `chain` (the spec's one rule: no link attached, the identity still the token's, the same path), and a
  member's sign-in reaches `chain` only after the match. The fix is the design D1016 parked
  (`docs/linked-match-skip-spec.md`): it needs a security review and six decisions, so it is not "clear and safe".
  Today's numbers meet D1016's own bar for looking again (the wait "usually well above 0.6 s").
- **Choices put to the Tech Lead on 2026-12-11** (the outcome of each is in its line):
  1. **Longer or wider caches for the audience reads** (a `scope_for_client` answer and the shared list held longer
     than 60 s, "no scope" and `get_scope` longer than 10 s, or one copy per Cloudflare place in the Cache API). It
     would take `audience` to about 0 for most lookups (about 0.3 to 0.5 s more). **Cost:** a partner removing a
     Google client from its scope, or switching shared sign-in off, would keep being honoured by lookups for the new
     lifetime instead of 60 s / 10 s (the lookup only: `/v1/login` and the contract still refuse, so no wallet
     opens; what leaks meanwhile is the lookup's answer, addresses and salts, to a holder of a token for the removed
     client). A copy per place with **today's** lifetimes changes no bound but gains nothing for a lone tester.
     Recommended: **no** for now; decide with real traffic numbers.
  2. **The identity budget beside the reads for Hana's shared clients too** (D982's "known good" rule has two
     cases today: the app's own web client, a cached `scope_for_client`). A token for a shared client is minted only
     by Journear's own sign-in window, so the reasoning is the same; it saves `identityBudget` (140 to 240 ms). It
     needs the shared list without a chain read: the instance's cached `get_config` (helps only under traffic) or
     the list in the Worker's config (always). It changes a rule a security review set. Recommended: yes, with the list in
     the Worker's config, after a security review of that one rule. **Decided by the Tech Lead, 2026-12-11: yes.
     Built on this branch** ("The identity budget for shared clients" below); PR 360's security review covers it.
  3. **A member's root's rows beside `pathBudget`** (about 50 ms for linked accounts): the same kind as the one
     small case accepted on 2026-12-09 (a member whose root's budget is used up would cost a second D1 read).
     Recommended: **no**, too little.
  4. **`/v1/login` starts `get_scope` early the same way** (its `scope` part has the same two reads in a row for a
     shared-client app when `get_config` is not cached): about 0.3 s off the wait for the wallet, same reasoning as
     here. Recommended: yes. **Built on this branch at the coordinating session's request, 2026-12-11** (no decision
     needed: the same views, cache lifetimes and judging): `/v1/login` starts `get_scope` of the app's own scope
     beside `get_config` and `get_issuer` under the same conditions (a Google-shaped token, an app with no web
     client of its own, never a passkey proof), and its request line carries the four parts for the session token's
     check (`audClient` and `audScope` inside `scope`, `audConfig` and `audIssuer` inside `chainGate`; a pk_test_
     app's `timings` carries them too). Everything said under "What this changes for security" holds for it; the
     calls the old code skipped are the same one `get_scope`, for a login refused after the body's shape.
  5. **Take D1016 (the linked-account skip) up again.** It is the larger delay for linked accounts (1.1 to 4.5 s
     before the display, and before the sign-in's own chain step). Recommended: yes. **Decided by the Tech Lead,
     2026-12-11: yes, reopen D1016 and build the skip per its design on file.** Its own decision and branch
     (`perf/linked-match-skip`); nothing of it is in this branch.
- **The identity budget for shared clients (choice 2, built).** D982's "known good" rule gains a third case: a
  Google token whose audience is one of Journear's shared Google clients **as the env's config lists them** (the new
  Worker var `SHARED_GOOGLE_CLIENTS`, a JSON array written by `gen-wrangler` from the manifest's
  `sharedGoogleClientIds`; absent or malformed counts as none). For such a token the identity budget's hit is sent
  beside 5b's chain reads, exactly as for the app's own web client. **Expected saving: about the smaller of
  `audience` and `identityBudget` per shared-client lookup (140 to 240 ms on the measured lines).**
  - **Why it keeps the review's protection.** The rule exists so that a token minted by somebody else's Google
    client (same `sub`, any nonce) never touches a victim's limiter object. A token for a shared client is minted
    only by Journear's own sign-in window (Google gives a client's tokens only to that client's registered
    origins), with the nonce of a session key made in the vault, and it goes to the vault, never to a partner's
    page. So it is the signer-in's own, like one for the app's own web client. Every other audience is treated as
    before: tested again with the list set.
  - **The list admits nothing.** Whether the client is shared on chain and the app's scope allows shared sign-in is
    still 5b's answer from the chain, with the same "no". When 5b refuses such a token (shared sign-in off for the
    scope, a client the chain no longer lists, paused, a key not yet on chain, a failed read) the hit is given
    back in the background, as for the app's own client; the app's budget is never asked.
  - **A list that is out of step with the chain** (the manifest names a client the council has since removed, or
    not yet added) changes only when the identity's own budget is asked, for tokens only Journear's window could
    have minted; a client missing from the list is simply asked one after the other, as today.
  - **What that rests on.** "Only Journear's window mints these" is true only while the shared client's allowed
    origins in Google's console are Journear's own and nobody else's. Whoever changes that client's origins must
    keep it so; if another origin were ever allowed there, this third case must be removed first.
  - **Only for an app with no web client of its own** (added after the security review of PR 360): an app that has
    its own client keeps the order it had before this decision, exactly.
  - **When the chain's list changes**, the manifest's `sharedGoogleClientIds` must change with it and the API be
    deployed again (docs/operations.md, timing step 5).
  - **Deploy.** The var is written by the deploy's own config step; an environment deployed without it behaves as
    before this change.
- **Rejected.** `get_identity` beside the budgets, and the app's budget beside the identity budget: ruled out on
  2026-12-09 (D982). A cache keyed on the scope's change counter: reading the counter is itself one view round trip,
  the same cost as the read it would save. Asking two RPC providers at once and taking the first answer: the API
  never puts one question to two providers (D435). Waking the identity's limiter object early without counting: it
  would touch the object for a token whose audience is not yet checked, which D982's review refused.
- **Tests added with choices 2 and 4.** `apps/api/test/instant-signin.test.ts`: a listed shared client's identity
  hit starts while 5b's reads are out and every count is as before; unlisted or no list: one after the other; a
  listed client 5b refuses (scope closed, not shared on chain) is the same "no" with the count given back and the
  app's budget never asked; any other client's token never touches the identity's object with a list set; malformed
  lists; another provider's token. `apps/api/scripts/test/gen-wrangler.test.ts`: the var. `apps/api/test/login.test.ts`
  and `timings.test.ts`: `/v1/login`'s early `get_scope`, its unchanged refusals, no read for an app with its own
  web client, the four parts.
- **Tests.** `apps/api/test/instant-signin.test.ts`: `get_scope` is asked while `get_config` is still out and each
  view is read once; 5b's three "no" answers through a shared client are unchanged and another client's token never
  reaches the identity's limiter object; no `get_scope` for an app with its own web client, a token that is not
  Google's, or an env with no shared client; the bound per scope and instance; a failed warm read; an owner action
  while a warm read is out; no read without an execution context; the four new parts in the request line.
- Address impact: **none** (no path, key or derivation input is touched; the lookup's answer is unchanged).
