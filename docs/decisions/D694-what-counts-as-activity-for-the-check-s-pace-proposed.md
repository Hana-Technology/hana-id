### D694. What counts as activity for the check's pace (proposed)
- Date 2026-11-10 · Status: **confirmed by the user 2026-11-10** · Built: `noteStatusActivity`
- Decision: activity is any request from the partner page on the port (reads such as `hana_status` included), any `hana:` message from a Hana window on the auth origin (the approval, consent, login, export and sharing popups: a person at work), and the tab being shown. It only sets the pace of the background check; it never extends a session (the idle limit counts key requests only, D55).
- Abuse: a hostile page can keep the pace at a minute by asking anything (costing requests, gaining nothing) or stay silent to slow it to 5 minutes, which doesn't help it: it can't get a signature or a cached token without D682's fresh answer.

