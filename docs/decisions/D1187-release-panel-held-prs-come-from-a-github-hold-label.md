### D1187. Release panel: held PRs come from a GitHub hold label
- Date 2026-12-18 · Status: **decided by the Tech Lead 2026-12-18; built** · Branch: `feat/console-release-panel`
- **Decision.** The deploy console's Release panel (read only, phase 3 item 8) lists as held the open PRs with the GitHub label `hold`, read with one fixed `gh pr list --repo Hana-Technology/hana-id --label hold --state open --json number,title` (the same env refusals and repo pin as its other `gh` reads). Titles are escaped and the list is capped. To hold a PR out of a release, add the `hold` label; remove it to release it.
- **Why.** One click to hold or release on GitHub; no commit needed.
- **Rejected.** A held-PRs file in the repo, which needs a commit per change. Leaving held PRs out of the panel.
- Address impact: **none**.

Amends: D1180
