### D605. A partner's Home line stays uncapped for now; to settle before mainnet (review M1)
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built: nothing (no change) · Source: H11's independent review, M1; `docs/security.md` "Open: a partner's Home line can be run up by strangers"; `docs/mainnet-readiness.md` 1.20
- Decision: while an app is active its org pays for every Home login in its scope (D461, D586), with no cap and no alert on the partner's side, for now. The question is settled before mainnet.
- The exposure: anyone can make one ordinary login in a partner's app and then derive through Home up to 20 times a day per Google account, until the env's daily ceiling (500 by default). At about $0.02 each that is about $10 a day, about $300 a month, for the whole env.
- Options put to the user: (a) Hana pays for every Home login, no partner line (one line in `HOME_PAYER`; reverses D461); (b) the partner is billed up to N per scope per day and Hana pays the rest, never refusing a derive (about a day's work: a per-scope daily counter in D1); (c) a monthly allowance or cap per org (2–3 days: it changes the one billing rule and the statement's billed figures).
- Chosen: none yet. (b) was the recommended alternative and was declined for now.
- Why it can wait: testnet only, usage capture is off on sandbox-dev, and no statement has been issued to a partner.

