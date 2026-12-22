# Verified on 2026-12-22: `feat/app-list-sign-in`

- `docs/operations.md`: "Admin CLI", "An email-only app" and "Pages that open an app without Google" against `scripts/lib/admin-apps.ts` `appList` and `scripts/lib/admin-settings.ts` `signInWords`: the sign-in line of `app:list` and `app:settings`, `--email-only`, and "unknown" before migration 0048 (`admin-apps.test.ts`, `admin-settings.test.ts`; not run against a deployed database)
