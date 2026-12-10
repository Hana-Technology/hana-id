### D525. The server admits an exit client for any registered scope; D490's "only where the normal route is gone" stays Home's choice
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h3` (`checkHomeClientScope`)
- Decision: `POST /v1/home/login` accepts an exit client in force for any scope the chain has, exactly as the contract does; `homeCoverage` (D501) on the page chooses when to use it. Partner logins keep `checkClientScope`, closed to exit clients.
- Why: D490 says "this is Home's choice" and the coverage decision needs 60 s-cached views; a server-side refusal would reject legitimate exits in the window where a scope has just turned shared login off. Compromise of the page is already the single trust root (D468's analysis).
- Confirmed by the user: keep admitting exit tokens wherever the contract accepts them. The review's proposal to refuse one where the scope's normal route is up was considered and declined: the rescue route should have as few ways to fail as possible, and the only cost is a possible false alert on the exit counter.

