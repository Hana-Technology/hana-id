### D783. The export window's NEAR screens stay as they are, without D780's notes (proposed follow-up)
- Date 2026-11-12 · Status: decided while building 2026-11-12, confirmed by the user 2026-11-12 · Built: nothing (`packages/web/src/auth/export-page.ts` unchanged)
- Decision: this branch changes Passport Home only. The partner-opened export window (D724) shows NEAR with the shared warning alone. Adding `homeExportNearNotes` there is a small change to a separately reviewed flow, proposed as its own branch if the user wants the two to read the same.

