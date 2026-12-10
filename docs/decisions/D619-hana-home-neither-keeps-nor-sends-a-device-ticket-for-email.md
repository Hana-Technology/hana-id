### D619. Hana Home neither keeps nor sends a device ticket for email
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `handleHomeStart` (no owner claim), `homeVerified` (no ticket issued)
- Decision: the Home route takes no device ticket or unlock grant, and its `verify` issues none.
- Why: Home keeps nothing in storage (D553), and a ticket issued and thrown away would push one of the user's devices' tickets out of the mailbox's five.
- Cost (to weigh): during a code drain on the mailbox (someone using up its windows), the user can't sign in to Home by email until the windows reset; the login popup's owner path doesn't help Home. Option not built: read (never write) the auth origin's stored ticket for that address.

