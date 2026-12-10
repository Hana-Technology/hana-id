### D466. Hana Home may use the wallet directory to show a user their own apps and addresses
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batch H2) · Amends D98's "no user index", which
  predates D310
- Decision: Home reads the wallet directory (`end_user_identities`, `end_user_wallets`, `end_users`) to show a user their own
  apps and addresses, disclosed in the privacy notice (`docs/mainnet-readiness.md` 9.2, 9.10).
- Options: (a) use it, disclosed; (b) keep D98's directory-only listing, with addresses only after a derive.
- Why (a): the data exists since D310, for staff and partners, and it lets a user see their apps and addresses with no chain
  transaction or re-auth (D98's item 7). Home shows only the signed-in user's own rows.

Amends: D98
