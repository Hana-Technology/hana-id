### D528. `ckd_failed` gives back the wallet's window and keeps the per-user and daily counts
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h3` · From H3's security review (L1)
- Decision: a derive that fails in the MPC after the session was committed gives back its per-wallet hour. The per-user windows and the day's `home_usage` stay counted, since gas was spent.
- Why: a Home session is one use, so D486's retry in the same session doesn't exist; three MPC failures would otherwise lock the wallet for an hour with no key delivered. A client can force this outcome with a mismatched app key (the pairing precheck is off on the free plan), so only the wallet window comes back: the user's 10 an hour and 20 a day still bound it, and no key is released.

