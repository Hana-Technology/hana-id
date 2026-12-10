### D674. Operational mails keep their plain form (a follow-up)
- Date 2026-11-10 · Status: decided while building, **confirmed by the user 2026-11-10**
- Decision: the admin Worker's change notices (guarded changes, owner grants, login methods), digests, on-chain watcher mails, ledger and settlement alerts, statement notices, retention and directory alerts; the issuer's own alert mails (`daily.ts`); and the watchdog's alerts (text only) stay as they are.
- Why: an alert must reach and read in any client, including terminals, forwarding rules and paging bridges; their content is key-value tables, lists and JSON (a policy up to 20 KB) that the plain HTML already shows faithfully; a staff alert gains nothing from branding. The partner-facing change notices are the best candidates: `render(..., design)` already maps every block kind (a warning to a callout, a link to a button with the URL as text), so moving one is a one-line change plus its snapshot.
- Follow-up: decide per mail after reviewing the invite in real clients; the watchdog's mail would need an HTML part first.
- Amended by D700 (2026-11-11, asked for by the user): the security notices partners receive get the designed layout.


Superseded by: `apps/admin/src/email/messages.ts` `notice`: The security notices partners receive (pending change, invite notice, owner grant, login methods, on-chain proposal and change) get the designed layout; digests and staff alerts stay plain (D700) (was: D674: the admin Worker's change notices (guarded changes, owner grants, login methods) and on-chain watcher mails keep the plain form)
