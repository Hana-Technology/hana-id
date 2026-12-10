### D491. The exit client's only redirect is its own callback page, `/home/callback` on the auth origin
- Date 2026-11-09 · Status: **decided by the user 2026-11-09**
- Decision: the dedicated Google client (D484) allows exactly one redirect URI, `{authOrigin}/home/callback`, used only by Home, so normal login flows can't produce exit tokens.

