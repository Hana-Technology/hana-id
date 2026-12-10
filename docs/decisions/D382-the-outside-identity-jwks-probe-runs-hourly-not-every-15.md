### D382. The outside identity-JWKS probe runs hourly, not every 15 minutes
- Date 2026-11-05 · Status: **confirmed by the user** · Built: `.github/workflows/identity-probe.yml` (`17 * * * *`) ·
  Amends D210
- Context: on 2026-11-04 the Hana-Technology org's GitHub Actions stopped starting jobs ("recent account payments have
  failed or your spending limit needs to be increased"): the org's included minutes are shared by every repo, and
  GitHub bills each job at least a minute. The probe takes about 3 s but every 15 min is 96 jobs a day, about 2 900
  billed minutes a month on its own, more than a whole free allowance.
- Decision: hourly, at minute 17 (off the top of the hour, when GitHub's scheduler delays and drops the most runs):
  about 720 billed minutes a month. The watchdog's own pin check (every run, from Cloudflare) is unchanged.
- Trade-off: a key of an attacker's own that is served to the probe is now caught within the hour rather than 15 min
  (the watchdog still catches one it is served within one run). Neither check closes D210's gap (an attacker can
  single out partners' traffic), so the probe's interval narrows less than it costs.
- Revisit at the mainnet-readiness check: 15 min again (about $17 a month at GitHub's Linux rate) or a cheaper outside
  runner.
- Rejected: keeping 15 min on testnet (it alone uses up the org's minutes and blocks CI); dropping the probe (the
  watchdog's fetches can be told apart, D210).


Amends: D210
Superseded by: `.github/workflows/identity-probe.yml`: Every 3 hours, at minute 17 (D383) (was: The outside identity-JWKS probe runs hourly (D382))
