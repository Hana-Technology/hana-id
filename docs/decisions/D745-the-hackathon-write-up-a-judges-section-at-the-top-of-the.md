### D745. The hackathon write-up: a judges' section at the top of the root README, the detail in `docs/hackathon*.md`
- Date 2026-11-11, rewritten 2026-11-13 · Status: **asked for by the user 2026-11-11; the layout decided while
  building, to confirm; 2026-11-12: paused by the user; 2026-11-13: resumed and refreshed against what is live** ·
  Built: `README.md` ("For judges and screening agents"), `docs/hackathon.md`, `docs/hackathon-demo-script.md`,
  `docs/hackathon-public-checklist.md`, `docs/README.md`'s rows (`docs/hackathon-license-draft.md` too until 2026-11-13,
  when it was folded into D747 and `LICENSING.md`)
- Confirmed by the user 2026-11-13.
- Note 2026-11-13 (branch `docs/hackathon-stamps`, asked for by the user): the write-up now leads with the NEAR-only
  stamps demo (`apps/stamps`, `contracts/hana-stamps`, D794–D807), deployed, hand-checked by the Tech Lead and locked on
  testnet that day. The README's "Reproduce it" is A the stamps site (its "do X, see Y" steps, view calls anyone can
  run, the Tech Lead's run's transactions), B the hosted demo (unchanged, the broader one), C local; the claim table has
  rows for the stamps contract's rules, its on-chain NEP-413 check and vector, the relay paying for it and the lock;
  the video's shot list is on the stamps site. The layout above is unchanged.
- Note 2026-11-13 (the same branch): the Tech Lead's answers that day, recorded in `docs/hackathon.md` and
  `docs/hackathon-public-checklist.md`: nobody on the team enters a second project (Q-015 met); the owners of the
  earlier proof of concept agree to `legacy/` being public; the two admin Google accounts are secured with strong
  sign-in; the tracks are chosen and the form filled in by the colleague who submits, its lead (no form value goes in
  the repository); the stamps contract stays as deployed and locked, with its 120-second Layover wait; the Tech Lead runs
  the final steps on 2026-11-13 (deploy, branch clean-up, tags, public flip, secret scanning and push protection), then
  the colleague records, posts and submits (checklist step 11).
- Decision: the root README opens with a section for judges and the screening agents (Claude Code and Codex, the
  event's Q-017): what Journear Passport is in three sentences; NEAR's role as a table of claim, file and check;
  "Reproduce it" as "do X, see Y" on the hosted demo, read-only view calls on public RPCs, and the local runs (each
  measured on 2026-11-13); the window's facts; what is judged and the other chains; the AI use and libraries; the
  tracks with what they don't meet; ten lines of limits. The developer README follows under "Developer reference" with
  its headings and anchors unchanged (the playbooks' docs check reads its commands). `TODO(submit)` marks only what
  the team does before submitting; the Tech Lead's 2026-11-13 steps are among them: the repository is flipped public
  "towards the end, but not now", and a colleague records the video.
- Why: the rules want the disclosures (other chains, libraries, AI code, the diff link) in the README, and the README
  written for a machine reader ("do X - see Y", "No marketing"). A root `HACKATHON.md` would share its name with the
  organisers' own instructions file for agents, which a screening agent may look for.
- Rejected: a root `HACKATHON.md`; a new README that drops the developer reference; merging `docs/near-hackathon`
  (96 commits behind and partly wrong by 2026-11-13).
- Address impact: none.

