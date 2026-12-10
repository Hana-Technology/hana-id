### D626. H8's "can't move this wallet yet" is gone
- Date 2026-11-10 · Status: built; **confirmed by the user 2026-11-10** · Built: `home-export.ts` (`HOME_EXPORT_OFF_TEXT`, `homeExportRoute`) · Amends D578, D584
- Decision: coverage `exit` opens through the exit client (a Google account) or a code (an email account); coverage `email` through a code. Where neither applies the section says "Hana can't open this wallet from here. If the app still runs, use the app itself." For an email account the section's button reads "Continue with a code", its step "Get a code to open this wallet".

