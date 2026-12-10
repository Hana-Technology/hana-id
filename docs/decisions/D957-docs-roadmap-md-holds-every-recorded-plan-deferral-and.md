### D957. `docs/roadmap.md` holds every recorded plan, deferral and parked item in one place; "more chains" and "end-user passkey sign-in" are roadmap items; the order is proposed, pending the Tech Lead's confirmation
- Date 2026-12-03 · Status: **asked for by the Tech Lead 2026-12-03** ("a roadmap so we can keep track"); the two
  items **entered at the Tech Lead's request 2026-12-03**; the horizons and the order **proposed, not yet confirmed by
  the Tech Lead** · Built: `docs/roadmap.md`, its row in `docs/README.md` (branch `docs/roadmap`, from `next` @
  `86d29403`, docs only, not merged) · Number note: D951 (`feat/staff-directory-rate-limit`) is taken by an open branch and D956
  (`fix/flaky-tests-1203`) merged into `next` 2026-12-03 (PR 187), so this is D957.
- Why: plans were spread over this log, `mainnet-readiness.md`, the batch specs and build plans; the Tech Lead wants
  one page to keep track.
- Decision: the roadmap is a current-state doc with three tables (Now, Next, Later). Each row gives the item, its
  status (decided, recommended, idea, deferred, parked), what it waits on, whether it needs a change to the
  `hana-signer` contract, and where it is recorded. It decides nothing itself: each row points to its decision, spec,
  checklist row or study. It links `mainnet-readiness.md` and names its top blockers rather than copying its rows.
  Items leave when they ship; a decision that changes an item updates its row in the same branch.
- **More chains** (Next): the direction of D909, with which chains and their order still open
  (`sodax-sdk-integration.md` section 6 proposes one). No contract change: chain keys are derived in the browser from
  the one CKD secret, and a new (name, curve) pair moves no existing address, but is final from the day it ships (from
  the address freeze if it ships before it; `architecture.md` "Key derivation").
- **End-user passkey sign-in** (Next): from a feasibility study of 2026-12-03 (kept outside the repository); its eight
  questions are listed in the roadmap with the study's recommendations, **recommended, not decided**. Not to be
  confused with passkeys for partner console members (D34, D242, D698), a separate deferred item. The study finds no
  contract change needed before the address freeze; passkeys checked by the contract would be a separately audited
  upgrade; the identity rule, the provider name and the passkey domain (the auth domain, D38) are worth deciding early.
- **The external audit** (Later) also takes its scope tiers and its open question (the core tier before or after the
  address freeze) from a scoping note of 2026-12-03 kept outside the repository; no auditor or commercial term is
  recorded here.
- Also on this branch: `security.md` "What a compromise gives" said the signer account's full-access key had no
  upgrade lock (open issue (e)), although (e) is fixed by the governance contract; the row now says the key exists only
  on sandbox-dev (D86) and how upgrades go elsewhere. No security property changed.
- Address impact: **none.** Docs only; no contract, key, path or derivation change.

