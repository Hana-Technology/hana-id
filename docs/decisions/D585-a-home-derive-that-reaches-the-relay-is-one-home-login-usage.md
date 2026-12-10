### D585. A Home derive that reaches the relay is one `home_login` usage event: a scope, no app, no uid
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built on `feat/hana-home-h11` (`apps/api/src/usage/event.ts`, `home/login.ts`, `packages/console-core/src/usage-event.ts`, Neon `0008_home_logins.sql`) · Ends D526's "no usage event"
- Decision: `POST /v1/home/login` opens its event right before the relay, after every check and limit passed, and closes it with the response, as every captured endpoint does (`relayed`, `near_tx`, the Home key and its nonce from the relay result). The event's endpoint is `home_login`, its `app_id` is null (a Home derive names a scope, as an owner action does), and it carries no uid. A request refused before the relay writes no event.
- Why not D221's "every answer past the gate": Home has no app gate, so "the gate" is only the Home identity. Events for every refusal would put a stranger's failed attempts (`home_no_wallet`, `rate_limited`) into a partner's failure counts, though they cost no gas and the partner can do nothing about them. The request log still has each one. The nonce check and settlement need exactly the relayed ones, and those are all recorded, the failed ones included (`contract_rejected`, `ckd_failed`, a timeout).
- Why no uid: a uid counts an app's users (`usage.app_users` is keyed by app), and a Home derive belongs to no app. So a Home login adds nothing to MAU or new users. It also keeps the path out of the usage code entirely.
- Options: (a) this; (b) an event per answer past the Home gate; (c) reuse `login` with a null app (it would mix into login counts and latency percentiles).


Amends: D221, D526
