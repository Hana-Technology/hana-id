### D402. sandbox-dev's `STATEMENTS` bucket lock is 1 day; production keeps 2557 days (amends D308)
- Date 2026-11-05 · Status: agreed by the user (2026-11-05) · Written: `docs/operations.md` "Files Worker and logos"
  step 2 · Amends D308 (one rule of 2557 days in every env).
- Decision: the lock rule's retention is per env: 1 day on sandbox-dev (rule `statements-1d`, `--retention-days 1`),
  2557 days (7 years with the leap days, D90) on every production env. A sandbox* env other than sandbox-dev takes 1 day
  too unless its operator chooses longer.
- Why: sandbox-dev's statements are testnet drills; a 7-year lock would keep every test statement (and the bucket,
  which can't be deleted while it holds locked objects) for 7 years. One day still exercises the lock (the admin
  Worker can't overwrite a statement it just wrote).
- Main trade-off: sandbox-dev doesn't test the real retention period; nothing reads it but R2.


Amends: D308
