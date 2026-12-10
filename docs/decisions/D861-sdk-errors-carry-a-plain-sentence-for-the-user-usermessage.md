### D861. SDK errors carry a plain sentence for the user, `userMessage`, beside the developer's `message`
- Date 2026-11-18 · Status: **confirmed by the user 2026-11-18** (a plain sentence in the SDK's errors approved in
  principle by the Tech Lead 2026-11-18, the shape below confirmed with PR 78); the review amendments and the merge with
  PR 76 below amended while building, to confirm · Built: `packages/web/src/client/user-messages.ts` (new:
  `userMessageFor`, `DEFAULT_USER_MESSAGE`), `client/errors.ts` (`HanaError.userMessage`, `ProviderRpcError.userMessage`,
  getters), `src/index.ts` (exports `userMessageFor`); `packages/brand/src/plain-words.ts` (new, `@hana-id/brand/plain-words`:
  `JARGON`, `jargonIn`, `sentencesIn`); tests `packages/web/test/client/user-messages.test.ts`,
  `test/auth/plain-words.test.ts`, `apps/stamps/test/ui/plain-words.test.ts`, `apps/email-issuer/scripts/test/mail-links.test.ts`;
  docs `docs/integration.md` section 13 ("What to show your user") and section 2 ("After 0.4.1"), `docs/api.md` "Conventions"
- Cause: partners show an error's `message` as it is, and the vault's and the SDK's messages are developer text ("The
  user rejected the request", "The Google token carries a claim outside the allow-list", "The key derivation failed",
  "Test apps (pk_test_ keys) can sign only for test networks…", the CSP and origin advice of `vault_unavailable`). The
  partner guide says to match on `code`, never on `message`, and its vault-load table quotes those messages as the
  developer's help, so rewording them for users would take that help away.
- Decision: `message` stays as it is, the developer's. Every `HanaError` and `ProviderRpcError` also has `userMessage`,
  one or two short plain sentences (what happened, whether anything was done, what to do; no code, key or chain word),
  for the partner to show. It is worked out in the SDK from `code` and `data.reason` (or `data.stage`, Google's
  `data.error`) only, each a short lowercase code, from a fixed table: one sentence per code the SDK can reject with
  (every `ErrorCode`, `RpcCode` and `STRING_ERROR_CODES` entry, tested), closer ones for a few reasons (a test app on a
  mainnet, too many waiting requests, a request too large to show, a reserved raw domain, a NEAR request for another
  network, signed out, a sign-in left unfinished, an old browser, a cancelled Google screen), and "Something went
  wrong in Journear Passport. Try again." for anything else. After PR 78's review: each sentence says only what is true
  for every error that can carry it. The generic 4100 no longer says "Nothing was signed" (a sponsored action, PR 76,
  answers 4100 after signing or sending); `api_unavailable` and the SDK's internal error say to check whether something
  went through before trying again; `busy` is "Journear Passport is finishing something else for this wallet. Wait a
  moment, then try again."; `session_consumed` adds "If that wasn’t you, start again and tell the app’s support." (the
  sign-in page and Passport Home say the same). The sponsored action's reasons (`SPONSOR_REASONS`: the vault's refusals
  and the API codes PR 76 passes on as `data.reason`) take PR 76's own `SPONSOR_TEXT` sentences word for word, for the
  codes those errors come with; `reverted` and `not_executed` take the one that is true with or without the one-time
  setup, and an unknown outcome says to check first. With PR 76 merged, the test reads the reasons and their
  `SPONSOR_TEXT` sentences from `vault/evm-sponsor.ts` itself (its refusals and `apiMessage`'s cases) and holds each
  `SPONSOR_REASONS` sentence identical to the vault's, so a new reason or a reworded sentence there fails until this
  table follows; `HanaSponsorError`, a `HanaError`, has `userMessage` too (tested), and the plain-words scan covers
  `vault/evm-sponsor.ts` and `NOT_OFFERED`. A getter on the class, so the errors' own fields, their
  equality and their JSON are unchanged. `userMessageFor(code, data)` is exported for a code read elsewhere (the SWK
  module's `ext[0]`, a provider error a library wrapped). No protocol change: the vault sends what it sent, and an SDK
  of any version works with any vault.
- Also on this branch: the "Hana" leftover in a message, "This raw request is a Hana signing domain and is never
  signed" (`reason: 'raw_reserved_domain'`, `packages/web/src/vault/signing.ts`), reads "This raw request is in one of
  Journear Passport’s own signing domains and is never signed" once PR 76 had merged (`test/vault/approval.test.ts`). The test-env banner of user mail is reworded
  (the row of "Superseded or amended"). Passport Home's coverage badges read "Safe if the app closes", "Needs the app",
  "Can’t be opened here" (the other apps' "Supported" too, one set of words), their sentences say what happens if the
  app shuts down, without making the risk smaller.
- Why: the Tech Lead's rule (D853) is for every text an end user reads, and a partner page is where most users meet an
  error. Computing the sentence in the SDK from the code keeps it safe to show (nothing a page receives can put words
  in it) and needs no change to the vault's port replies, whose strict shape (`exactKeys`) an older SDK would refuse.
- Rejected: rewording `message` itself (partners log and some may match it; the guide quotes it as the developer's
  help); a `userMessage` sent by the vault on the port (an older SDK refuses an error with an unknown key, so it would
  need a version gate in `vault.ts`, which PR 76 edits, and would put vault-chosen text in front of users); putting it
  in `data` (it is per code, not per call, and `data`'s fields are documented per code).
- Address impact: none.


Amends: D419
