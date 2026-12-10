### D801. The site's messages are its own table, over the demo's error parsing
- Date 2026-11-13 · Status: asked for by the user 2026-11-13 (a NEAR-only passport stamps demo for the hackathon); details decided while building, to confirm · Built: `apps/stamps/src/messages.ts`, `src/stamps.ts` (`CONTRACT_ERRORS`, `contractErrorCode`), `test/messages.test.ts`
- Confirmed by the user 2026-11-13.
- Decision: the demo's `errorInfo` and `relayTransaction` read the SDK's errors; the words are the site's (no guestbook or "Log in with Google" button names); only a known `ERR_*` code is matched in a contract's or NEAR's error text, never echoed.
- Address impact: none.

