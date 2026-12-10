### D668. A Home code's route is read before the code is spent, and again before a resend
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `handlers.ts` (`handleVerify`, `handleResend`), `challenge.ts` (`peek` with `purpose` and `scopeId`) · From H10's security review (Low 5) · Amends D616
- Decision: `verify` reads the Home route from the chain before comparing the code, so a refusal or a chain that can't be read never burns the single-use code (the token is minted on that reading); `resend` reads it first and mails nothing once the exit is removed or the scope is gone.

