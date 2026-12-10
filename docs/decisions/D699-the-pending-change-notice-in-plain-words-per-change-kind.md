### D699. The pending-change notice in plain words per change kind
- Date 2026-11-11 · Status: **asked for by the user 2026-11-11** (from the partner's inbox in the onboarding dry run: the notice "reads like a log"); the words below decided while building, **confirmed by the user 2026-11-11** · Built: `apps/admin/src/email/messages.ts` (`KIND_SUBJECT`, `KIND_ACTION`, `changePending`); tests `apps/admin/test/email.test.ts`, `test/notices.test.ts`, `test-ops/budget.test.ts`
- Decision: the subject names the change in words and keeps the env prefix (D419): "New allowed origin proposed for {app}" (`origin_add`), "Auto-approve policy proposed for {app}" (`policy_set`), "Raw signing proposed for {app}" (`raw_sign_on`), "Change proposed for {app}" for a kind the mail doesn't know. The "Change" row reads "Add an allowed origin (gc_…)", "Set an auto-approve policy (gc_…)", "Turn on raw signing (with approval) (gc_…)", the id kept for support (an unknown kind: its code). "Proposed at" reads "11 November 2026, 05:01 UTC" (D697's form). Unchanged: the purpose and message key (`change_pending:{id}`), the recipients (the org's security contacts and the alias), the suppression bypass, "It is not in force yet.", the cancel link and "opening the link alone changes nothing", and no approval from email.
- Address impact: none.


Amends: D697
