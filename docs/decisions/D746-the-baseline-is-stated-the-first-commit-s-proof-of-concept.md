### D746. The baseline is stated: the first commit's proof-of-concept import; both window tags, pushed by the user
- Date 2026-11-11, decided 2026-11-13 · Status: **decided by the user 2026-11-13: the baseline is stated (the first
  commit's proof-of-concept import), the rest is in-window work; tags: both, decided by the user 2026-11-13** (2026-11-12:
  the user did not want the first wording; 2026-11-13 morning: open, while a colleague checked the rule) · Built:
  `README.md` "What was built in the hackathon window" and "AI tools and third-party code" (our own earlier code),
  `docs/hackathon.md` "Git tags the rules name" and "Baseline: what is stated and why", `docs/hackathon-public-checklist.md`
  step 6
- Confirmed by the user 2026-11-13.
- Decision: the README says that the first commit, `e0c831fc` (2026-10-26), started the repository from the team's
  earlier proof of concept, wend-widget-demo (a first `hana-signer` and the reference code in `legacy/`, with three
  docs and config), that Q-005 makes it baseline, and that everything else, in at least 1,180 further commits, was
  built in the window. It lists `legacy/` and the first contract under Q-005's own earlier code and gives
  `git show --stat e0c831fc` to check. To make the claim checkable, `docs/hackathon.md` gives `git blame` counts of
  what survives: 124 of the contract's 4,337 non-test lines (2.9%; 201, 4.6%, with `-M -C -C`), 531 of 368,520 lines
  outside `legacy/` without lockfiles (0.14%).
- Tags (Q-003): `pre-hackathon` on `e0c831fc`; `hackathon-submission` on the final submitted commit of `develop`, put
  on last, after everything is merged and just before the repository goes public, and moved to the new final commit
  if anything changes after. The user creates and pushes both; no branch creates them. The README links
  `compare/pre-hackathon...hackathon-submission` only (it opens once both tags exist).
- Why: every commit is dated inside the window, but the first one imports code written before the announcement; the
  rules allow that as baseline if it is separated (Q-003) and listed (Q-005). Stating it, with numbers anyone can
  recount, is safer under screening than leaving it out.
- Rejected: a new repository or a squashed history (it would break every link in the docs, and the rules don't ask
  for it); saying nothing about earlier code; the commit-based compare link beside the tags' one (nobody sees the
  README publicly before the tags exist).
- Address impact: none.

