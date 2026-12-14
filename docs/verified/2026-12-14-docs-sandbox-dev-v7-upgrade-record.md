# Verified on 2026-12-14: `docs/sandbox-dev-v7-upgrade-record`

- `docs/operations.md`: "What sandbox-dev runs" records the contract at layout v7 since 2026-12-14 (code hash `HFWuVq9J…`, removal wait 10 minutes); "Upgrading the signer to v7" says it ran on sandbox-dev that day and gains "Done on sandbox-dev on 2026-12-14" (key swap, prepare, proposal #21, approvals, execute, verify, proposal #22, the demo sign-in); the v6 section, D991's contract steps, "Longer sessions", the unpause note, the removal's API part and the serde_json entry no longer say sandbox-dev runs v5; checked against the Tech Lead's run of 2026-12-14 (docs only, nothing deployed by this branch)
- `docs/contract-interface.md`: sandbox-dev runs v7 since 2026-12-14 (the intro, the layout list, v6's status, "Changed in the removal upgrade" with proposal #21, the execute transaction and the removal wait, "Changed in the passkey upgrade", the v5 sandbox test's hash note); checked against the same run
- `docs/architecture.md`: the three contract passkey sections and the v7 sign-in table say the code is on sandbox-dev since 2026-12-14 and unused (passkeys off); one in-page link fixed to its heading
- `docs/security.md`: the three contract passkey sections, the verifier note and the advisory entry say the code reached sandbox-dev on 2026-12-14; passkeys off
- `docs/api.md`: "Link relays"' layout v7 note says sandbox-dev's contract is v7 since 2026-12-14
- `docs/mainnet-readiness.md`: row 4.30's contract part is on sandbox-dev since 2026-12-14, unreachable while passkeys are off
- `docs/roadmap.md`: passkey sign-in (and removing a passkey) now wait on switching passkeys on and SDK 0.8.0 (PR 378, not released); stay unlocked for 7 days waits on `longSessions`; the shorter deploy's contract steps had their first real run 2026-12-14
- `docs/README.md`: the `operations.md` row names the API release `50746418` (tag `sandbox-dev-2026-12-14`) and the contract at v7; the `passkey-spec.md` row's v7 status
