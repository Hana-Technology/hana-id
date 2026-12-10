### D450. The test page is not an alert: no row, no dedupe, one send per 5 min, every channel reported as answered
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built: `apps/watchdog/src/test-page.ts`,
  `apps/watchdog/src/store.ts` (`claimTestPage`, `TEST_PAGE_META`) · Asked for by the user (it must not create an open
  alert or affect the dedupe)
- Decision:
  - No `alerts` or `deliveries` row, no alert kind, no dedupe key: nothing to acknowledge, no re-send, not in `/alerts`
    or the digest, and a real alert can't be suppressed by it. Its message id is negative, so PagerDuty's dedup key
    (`…-<alertId>`, ids from 1 up) can't equal a real alert's and a real alert never folds into a test incident. The
    record is the Worker's `test_page` log lines and the command's output.
  - Title `TEST (no action needed): paging check`, so `CRITICAL: TEST` is what a phone's lock screen shows; the body
    says nothing is wrong and how to quiet the paging app's own repeats. Pushover's 15-minute emergency repeats and
    PagerDuty's open incident stay, because they are part of what a critical page is.
  - One send per 5 min, claimed in one D1 statement before sending (`meta` key `test_page`): a leaked token or a loop
    can't ring phones at will, two racing requests send once, and it is short enough to fix a channel and retry.
  - Each channel as its provider answered; no credentials counts as failed; any failure exits non-zero; no retry (the
    real path retries every run, here a failure is the finding). "ok" means accepted: both founders confirming it
    arrived is the proof (`docs/operations.md` "Test page").
- Alternatives: a `test_page` alert kind acknowledged by hand: it needs a playbook, shows in the open-alerts list and
  re-sends until someone acts, all of which this must not do. No cooldown: one bad loop rings phones without limit.

