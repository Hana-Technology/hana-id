### D293. An invite link that names no live invite is refused at the start; invite refusals at completion are logged, not audited
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-9`
  (`auth-flow.ts` `createLoginFlow`, `sign-in.ts` `membershipRules`)
- Decision:
  - `POST /api/auth/start` with an `invite` whose sha256 matches no open, notified invite answers `403
    invite_invalid` and starts no flow (the spec's "`invite_id` if the hash matches a live invite" read as fail closed:
    a sign-in that would end `not_invited` isn't started, and the person learns why at once). A valid invite's address
    is the Google `login_hint`.
  - At completion, `invite_invalid` and `already_member` are logged only; `not_invited` and `user_disabled` are audited
    (`signin.refused`, system actor `console-sign-in`; `not_invited` with the address's sha256 only, `user_disabled`
    with the user id as target), as the spec says. The spec's "a refused acceptance inserts no … audit row" is kept
    literally. Sign-ins and logouts are audited (`session.signed_in` with `invite: true|false`, `session.signed_out`),
    with no org (they aren't org events).
  - The stored address of an existing user is replaced by the one Google verified at each sign-in (display and notices
    only; identity stays `(provider, sub)`).
- Rejected: an oracle-free start that silently drops a dead invite (the person signs in for nothing, then reads
  `not_invited`); auditing invite refusals (the spec's test row says none is written).

