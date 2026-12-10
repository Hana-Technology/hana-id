### D153. A key Google just retired isn't a forgery: cancel, keep the updater key, warn
- Date 2026-10-30 · Status: built (branch `fix/watchdog-retired-key-race`) · Source: a false
  positive on sandbox-dev (watchdog alert #10)
- What happened: at 16:30:07 (UTC+8) the API cron's JWKS fetch still listed Google kid `f10f8740…`, which wasn't on
  chain, so it proposed adding it (change 2). Google dropped the kid at about that time: the watchdog's next two
  fetches didn't list it, so it cancelled the change as forged and deleted the updater key. The proposed `n`/`e` were
  byte-for-byte what the watchdog itself had fetched from Google at 16:10. No attack: the two services saw Google's
  JWKS a few minutes apart, across a key retirement.
- Decision: an Add **by the updater** of a kid Google doesn't publish now, whose `n`/`e` equal what this watchdog
  fetched from Google (`seen_kids`, source `jwks`, not a first-run baseline) within the last 24 h
  (`RETIRED_KEY_GRACE_MS`), is a `retired_key_change`: the watchdog cancels it (a retired key has no use), keeps the
  updater keys, and raises a **warning** (Slack, email; no page). Everything else that was forged stays forged: a kid
  Google never published, other key material, a kid last seen more than 24 h ago, an owner proposal (the owner path
  never deletes updater keys), and any non-Google change from the updater. If the watchdog can't read `seen_kids` the
  change is treated as forged (fail safe).
- Why: a stolen updater key gains nothing from it. It can only re-propose Google's own key material, which is useless
  without Google's private key, and it would be cancelled anyway. Deleting the updater key on every retirement race
  stops Google key sync until a council member reprovisions it, and pages someone for nothing.
- Playbook: `retired-key-change`. The incident's alert #10 was acknowledged; the deleted updater key is reprovisioned
  through the council (`forged-key-change` step 5).


Superseded by: `apps/api/src/issuer-keys.ts`, `apps/watchdog/src/run.ts`, migrations API 0012 and watchdog 0002: Retired only when known > 7 days, unlisted > 6 h and missed by 3+ fetches over 30+ min (else left pending); removal after 24 h missing from every fetch of 3 a run, never with a token in the last 24 h; a Remove confirmed early only after 3+ fetches over 10+ min and no listing for 24 h; `stale_active_key` after 27 h (D422) (was: D153 (an updater Add of a kid Google listed with the same material within 24 h is retired: cancelled), the JWKS cron's 55-min removal grace, the watchdog's Remove confirmed on two fetches 60 s apart)
Superseded by: `apps/watchdog/src/run.ts` `newKidDeadline`: It waits until min(proposed + 6 h, executable − 18 min) with an `unseen_key_change` warning, confirmed if a fetch lists it; forged at the deadline, at once when the watchdog can't act, the owner proposed it, the run found the updater forging, or the delay is ≤ 18 min (D432) (was: D153, D422: an updater Add of a Google kid the watchdog never saw listed is forged once two fetches 60 s apart miss it (cancel, every updater key deleted))
