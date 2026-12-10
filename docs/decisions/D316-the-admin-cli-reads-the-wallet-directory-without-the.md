### D316. The admin CLI reads the wallet directory without the statement in a process argument
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (decided while building D310) · Built on `feat/wallet-directory`
  (`scripts/lib/d1.ts` `apiPrivateD1Execute`, `scripts/lib/admin-users.ts`, `scripts/admin.ts`) · Source: D269's CLI
  rule, D310 point 5
- Decision: the hot DB now holds subs and wallet addresses, so `user:*` read it as they read the issuer's D1: locally a
  0600 file in `.secrets/tmp/` passed as `--file`, remotely D1's REST query endpoint, wrangler's log file off, errors
  never quoting the statement. `user:list` / `user:find --email|--sub` add each identity's user id, Support ID, role and
  the account's wallets per scope; `user:find --address <G…|0x…>` (every user listing the wallet, a warning when there
  are several) and `--user <hu_…|HANA-XXXX-XXXX>` start from the wallet directory and join each identity's address from
  the issuer when the env has one (they also work without one); a stdin line is read as whichever it is. The other
  app commands keep `wrangler --command` (their statements hold no personal data).
- **Amended 2026-11-04 by D346:** every user line shows all three ids (`u1_… (HANA-XXXX-XXXX; internal hu_…)`), and
  `--user` takes `u1_…` (exact case), `hu_…` (any case) or a Support ID.

