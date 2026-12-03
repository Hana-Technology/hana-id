// The status lines the apps' config generators (`apps/*/scripts/gen-wrangler.ts`) print, in one place so that `pnpm
// deploy:env` (scripts/lib/deploy-env.ts, D958) judges a gen by the very strings it prints, and a test holds the two
// together. A gen exits 0 with each of these; deploy:env treats the placeholder, the "off" lines and the rehearsal
// line as a stop.

/** Appended to a gen's "wrote …" line when the config got the local-only placeholder D1 id. */
export const LOCAL_D1_PLACEHOLDER = ', local D1 placeholder id';

/** The API gen's line on the usage ledger's binding. */
export const usageCaptureLine = (hyperdriveId: string | null): string =>
  hyperdriveId ? `usage capture: on (USAGE_DB → Hyperdrive ${hyperdriveId})` : 'usage capture: off (no USAGE_DB binding; pass --usage-hyperdrive-id <id> to turn it on)';

/** The admin gen's line on its 5-minute feed and watcher (the ledger's admin binding). */
export const adminFeedLine = (hyperdriveId: string | null): string =>
  hyperdriveId ? `feed and watcher: on (USAGE_DB → Hyperdrive ${hyperdriveId})` : 'feed and watcher: off (no USAGE_DB binding; pass --admin-hyperdrive-id <id> to turn them on)';

/** The API gen's warning when its D1 binding points at a rehearsal database (`--d1-name`). */
export const rehearsalLine = (envName: string, d1Name: string): string =>
  `The D1 binding points at the rehearsal database ${d1Name}: run gen ${envName} again (with the env's own --d1-id) before any deploy or admin command on the env`;
