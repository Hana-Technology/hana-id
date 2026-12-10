### D222. The writer: checked in the Worker, one retry for transient errors only, relayed by the relay result
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/usage/record.ts`, `relayer-key.ts`, `near/tx.ts`) ·
  Source: spec "Write", "Gas", tests "Topology and config"
- Decision: the event is checked against UsageEvent v1 (`console-core`, zod) before it is sent; a refusal is
  `usage_write_rejected` and never sent. One new `pg` connection per event over `USAGE_DB` (Hyperdrive pools), 5 s to
  connect and 5 s for the statement. Retried once after 250 ms: an error without a SQLSTATE (connection, timeout) or of
  class 08, 40, 53, 57, 58; `22023` (the function's shape refusal) is `usage_write_rejected`; any other SQLSTATE (e.g.
  `23514`, no partition) is `usage_write_failed` without a retry. Logs carry the SQLSTATE (`pg_<code>`) or
  `connection`, never the driver's message or the URL. `relayed` follows the relay *result*, not the response code:
  ok, or `contract_rejected` / `timeout` / `near_error` with a `nearTx`; `near_rejected` and `relayer_busy` are not
  relayed even though they name a transaction (it can never execute), and their `near_tx`, key and nonce are still
  recorded. The `RelayerKey` result carries the signing key and nonce on every result naming a transaction (the last
  sent, after a retry) and the BigInt gas sums of a settled outcome; a malformed amount gives no gas fields, never a
  guess. Without `USER_ID_KEY` (or with a malformed one) events are recorded without a uid (`usage_uid_unavailable`,
  once per isolate); a path that doesn't parse for its scope gives no uid either.
- Review fixes (2026-11-02): a SQLSTATE is read only from a `pg.DatabaseError` (the server's answer); any other error,
  an errno code such as `ECONNRESET` included, is a connection error and retried. The provisional gas pair is dropped
  when either figure is past the event's bounds (gas ≤ 2^63 − 1, tokens < 10^39), so the rest of the event is kept.
  `recordUsage` first yields (`scheduler.wait(0)`), so the uid's HMAC, the check and the connection all run after the
  response. Settlement (C12) must bill a relayed event only for its own transaction (`near_tx` unique, the
  transaction's signer key and nonce equal to `relayer_pk` and `relayer_nonce`): an obligation in the build plan's C12.
- Why: the spec's "connection error or timeout" retry and "never on a validation error", with a test for each class;
  a shape refusal is a bug that a retry can't fix; the nonce cross-check needs every relayed row's key and nonce.

