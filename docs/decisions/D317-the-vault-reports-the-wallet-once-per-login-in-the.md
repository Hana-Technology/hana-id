### D317. The vault reports the wallet once per login, in the background, with a 15 s limit and no retry
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (decided while building D310) · Built on `feat/wallet-directory`
  (`packages/web/src/vault/wallet-record.ts`, `vault.ts` `recordWallets`, `test/vault/wallet-record.test.ts`) · Source:
  D310 point 3
- Decision: when `finishLogin` adopts a new session (the login succeeded and its key passed the pairing check), the
  vault signs both records with PRK on a 0 ms timer right after (so the signatures never delay the login's result;
  nothing if the session already ended or went dormant), each chain key inside `withChainKey` and zeroed, for the session's
  path (a linked member's is its account root's) and its server-corrected clock, and starts `POST /v1/wallets/record`
  without awaiting it: one call, aborted after 15 s (`WALLET_RECORD_TIMEOUT_MS`), every failure dropped silently, no
  retry (the next login writes the rows; the rows are upserts). Never at an unlock or a reload: "last used" is the last
  login (D310). The session keeps the record's EVM digest and refuses a raw EVM request for it (D179's rule, D311).
- Rejected: awaiting it (a slow API would slow every login); retrying (a storm against an API that is down, for rows
  the next login writes); sending it from the export window (its login opens no wallet session).
- **Amended 2026-11-04 (security review; D311 and D313 as amended):** after the two chain keys sign (synchronously,
  PRK checked live first), the session key signs the whole request (`signWalletRecordSession`, asynchronous WebCrypto);
  the record's EVM digest is set on the session before that first await, and nothing is sent if the session changed
  meanwhile.

