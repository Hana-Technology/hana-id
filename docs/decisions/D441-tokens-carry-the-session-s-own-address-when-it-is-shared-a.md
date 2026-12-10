### D441. Tokens carry the session's own address when it is shared; a session without a readable seal gets the latest shared one
- Date 2026-11-06 · Status: decided while building, **confirmed by the user 2026-11-09** · Built: `apps/api/src/identity/email.ts` `mintEmail`
- Decision: setting `off` → `emailStatus: 'off'`. A seal that opens → its own consent decides (`included` with that
  address, `declined`, `not_asked`). No seal, or one that can't be opened (the issuer was unreachable at login, a key
  rotated past its overlap) → the account's most recently shared address for the app (`included`), else `missing` /
  `invalid`. A D1 or key failure gives no email, never a failed mint.
- Why: a linked second address isn't shared until asked (D411 point 5), but a session that simply lacks a blob
  shouldn't lose an address the user did share.

