### D667. The email exit reaches any registered scope; D544 is the stop
- Date 2026-11-10 · Status: documented; **confirmed by the user 2026-11-10** · From H10's security review (Low 4) · Notes D485, D616
- Decision: documented, not checked at the issuer: the issuer reads no `get_identity` for a `derive` today, and checking `opened` there would add a chain view to every per-app code. `POST /v1/home/login` already refuses an identity that never opened a wallet in the scope (D544, before anything is counted or relayed), where links are open.

