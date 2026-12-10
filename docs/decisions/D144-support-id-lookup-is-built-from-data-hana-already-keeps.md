### D144. Support ID lookup is built from data Hana already keeps
- Date 2026-10-30 · Status: confirmed by the user; built in C15 on `feat/batch-c-15` (not merged; D394–D397, the uid
  through the wallet directory's internal id since D346) · Source: batch C1 open question 4 (D96)
- Decision: staff resolve a user's Support ID in the admin console from the usage ledger's pseudonymous user id plus
  each app's change history (`app_changes`): which apps it used, recent logins, errors and app setting changes. No
  dedicated support table and no email or name stored. A short spec section, reviewed by the user, comes before
  batch C15.
- Why: no new store of user data to protect or keep under retention rules.
- Rejected: a dedicated support table with more detail per user.

