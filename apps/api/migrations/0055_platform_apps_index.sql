-- D1132, phase 2 (PR 505's review): a partial index on the platform's live apps, `apps (org_id, id)` where
-- `created_by_kind = 'platform' AND deleted_at IS NULL`, so the platform usage report's read (src/platform/usage.ts)
-- walks one org's apps in id order from its cursor's app and, per app, only its rows of the asked range down
-- `app_usage_days`' primary key: a page reads about its own 500 rows (and the apps it walks), never every row of the
-- range of every app before its LIMIT. Partial, so only a statement that names both terms (the platform's reach,
-- `platformReach`) can use it: every other read of `apps` keeps its plan (the user-linking view's pinned cost moved
-- when a plain `apps (org_id, id)` index was tried). Additive: one index, no table or row changed; an API from before
-- it runs unchanged on top (only slower on the report). Running it twice fails on the CREATE INDEX ("already
-- exists"), which `d1_migrations` prevents.
CREATE INDEX apps_platform_org_id ON apps (org_id, id) WHERE created_by_kind = 'platform' AND deleted_at IS NULL;
