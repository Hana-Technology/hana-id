### D571. When a held channel gets its credentials, only alerts still open are sent on it
- Date 2026-11-10 · Status: **confirmed by the user 2026-11-10** · Built on `fix/testing-1110` (`deliverAlerts` `open`, `Store.alertsToDeliver`)
- Decision: "open" is what the status endpoint already calls open: the condition still holds (`resolved_at` null), or the alert is critical and unacknowledged. For those, the run after the channel is configured sends it as a first delivery (not waiting for a 15-minute round, and also past a warning's one-day retry window). An alert that closed meanwhile (a resolved condition, a warning event, an acknowledged critical event) is never sent on that channel; it keeps its one `not configured` row.
- Why: a channel set up weeks later must not replay history into Slack or a pager, but someone should hear about what is wrong now.
- Alternatives: (a) send every held alert: a flood of stale alerts on the day a channel is added. Not recommended. (b) send none, only alerts raised afterwards: an unacknowledged critical alert would still reach the new channel at its next re-send, but an open warning condition never would. Not recommended.
- If a held channel's send then fails, it becomes an ordinary outstanding first delivery (retried, counted as failed).


Amends: D85
