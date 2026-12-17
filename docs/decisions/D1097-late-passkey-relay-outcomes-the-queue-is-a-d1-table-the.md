### D1097. Late passkey relay outcomes: the queue is a D1 table the relayer writes and the API's minute cron reads
- Date 2026-12-16 · Status: **decided: the Tech Lead confirmed it as built on 2026-12-16** (relayed through the
  hana-id-decisions session: option A, a D1 table plus the existing every-minute cron, no Cloudflare Queues); the
  build's choices inside D972 T8 ("the relayer writes late outcomes to a queue the API reads and records"); built
  on `feat/passkey-late-relay-outcomes`, merged into `next` 2026-12-16 (PR 453), not deployed · Branch: `feat/passkey-late-relay-outcomes` · Relates to D972 (item 21,
  T8), D1003 (what counts as a mismatch), D1077 (the minute cron)
- **Decision.** How T8's queue is built:
  1. **The queue is a D1 table**, `passkey_late_outcomes` (migration 0051), keyed by the public transaction hash.
  2. **The relayer object writes** a row, before it answers (at most 3 s), for every passkey relay that ended in a
     failure naming a transaction that may have run: a refusal, the deadline's `timeout` after the send, an unread
     outcome. Not for a success, nor for a transaction that certainly never ran. It judges nothing and stores the
     API's ticket as given. Only a passkey relay carries a ticket (with its deadline); every other caller's relay is
     unchanged.
  3. **The request's own wait takes the row** when it hears a refusal (`pending` to `on_time`) and records it as
     before. **The API's minute cron reads the rest** a minute after the write: it reads the outcome from the chain,
     judges it with the request's rules, takes the row with one conditional UPDATE, on a mismatch holds the
     address's slot for an hour, and records it with `late: true` in the event and the log line. It never gives a
     slot back (leases end by themselves). Whoever takes the row records it, so a refusal is
     recorded once.
  4. **What a row holds**: the hash, the relayer key's public key and nonce, the relayer's answer code (never the
     contract's text, which can echo the request), and the ticket: the app (null for Home), request id, endpoint,
     the proof's passkey domain and web address, whether that pair was in force, and the slot's lease with the two
     rate limiter objects' Durable Object ids. No proof, token, key, `sub` or IP address.
  5. **Bounds**: at most 10 rows, one `tx` read each (no polling) and at most 20 outbound calls a run (or one row's worst
     case when that is more: 21 with four RPC endpoints); an outcome
     not known yet, or a second look that could not read the address list, waits for the next run and is given up
     24 h after the write (logged); a transaction unknown with the key's nonce past it in two runs is dropped (no
     verdict, logged); rows are deleted 7 days after the write. If the request can't write its claim (D1 down) it records
     the refusal itself, so the cron may count it again: stricter, never laxer.
- **Why.** A D1 table needs no new Cloudflare product, binding or paid tier (sandbox-dev stays on free tiers), the
  relayer object already has the binding, and the API already has a minute cron (D1077). A row keyed by the
  transaction makes the on-time and late writers race on one row, which one conditional UPDATE settles. Reading the
  outcome from the chain keeps the refusal text out of storage and covers the deadline case, where nobody knew the
  outcome when the relay answered.
- **Rejected.** Cloudflare Queues (a new product and binding, a remote queue to create on each env, and the on-time
  and late writers would still need a shared record to agree on who records). The relayer recording the mismatch
  itself (D972 item 21: the object knows neither the app, the address nor what a mismatch is, and the brake's logic
  would sit inside the key's critical path). A longer `waitUntil` (its allowance is the gap). Reconciling on the next
  request (an address that stops sending is never reconciled).
- **After the security review of PR 453 (2026-12-16; none of it needed a decision).** The first build polled each
  unknown row for 5 s (about 13 calls), so five rows could pass the run's 50 subrequests; it now reads once a run
  within a 20-call budget (on re-review: or one row's worst case, so a late address refusal with four endpoints is
  never always deferred; a row read but not judged goes first next run, the oldest first; the budget alone never gives a row up, and only an
  outcome the node reports EXECUTED_OPTIMISTIC or later is judged). It also gave slots back on a no-verdict, which could lift a one-hour hold the request had
  already placed under the same lease, and filed an unreadable second look as uncounted; it now never gives a slot
  back and retries an unreadable look. Also: a dropped transaction needs two runs and is logged, the claim's write
  is bounded (3 s), a late record's counting time is documented, the limiter id's pseudonymity is stated, the
  prune has an index, and each route's log lines carry its own endpoint.
- Address impact: **none**.

Amends: D972
