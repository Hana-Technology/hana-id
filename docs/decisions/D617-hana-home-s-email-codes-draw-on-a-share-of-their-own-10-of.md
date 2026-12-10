### D617. Hana Home's email codes draw on a share of their own: 10% of the daily send budget
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `limits.ts` `HOME_BUDGET_SHARE`, `handleHomeStart`
- Decision: every Home code mail goes through the mailbox, domain and IP limits as any login's, then the general pool within a share counted under `hana-home`: the flat share of an app with no usable plan (`BUDGET_APP_SHARE`, 10% of `dailySendBudget`). There is no partner quota (there is no partner).
- Options: (a) this; (b) no share of its own (Home could use up the general pool every app shares); (c) a larger share (Home is the rescue route; to revisit with real traffic).
- Why (a): Home can't empty any app's share, and no app can empty Home's.
- Amended 2026-11-10 (H10's security review, D628, confirmed by the user 2026-11-10): the 10% is split into 6% for anyone and 4% for returning mailboxes, with Home's own per-IP and per-prefix windows and the 50% alert.

