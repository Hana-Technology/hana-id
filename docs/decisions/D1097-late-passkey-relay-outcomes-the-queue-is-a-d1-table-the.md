### D1097. Late passkey relay outcomes: the queue is a D1 table the relayer writes and the API's minute cron reads
- Date 2026-12-16 · Status: **in force on `feat/passkey-late-relay-outcomes`** (the build's choices inside D972 T8,
  which chose "the relayer writes late outcomes to a queue the API reads and records"; not merged, not deployed;
  for the Tech Lead to confirm at review) · Branch: `feat/passkey-late-relay-outcomes` · Relates to D972 (item 21,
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
     judges it with the request's rules, takes the row with one conditional UPDATE, settles the slot's lease and
     records it with `late: true` in the event and the log line. Whoever takes the row records it, so a refusal is
     recorded once.
  4. **What a row holds**: the hash, the relayer key's public key and nonce, the relayer's answer code (never the
     contract's text, which can echo the request), and the ticket: the app (null for Home), request id, endpoint,
     the proof's passkey domain and web address, whether that pair was in force, and the slot's lease with the two
     rate limiter objects' Durable Object ids. No proof, token, key, `sub` or IP address.
  5. **Bounds**: 10 rows a run; an outcome not known yet waits for the next run and is given up 24 h after the write
     (logged); rows are deleted 7 days after the write. If the request can't write its claim (D1 down) it records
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
- Address impact: **none**.

Amends: D972
