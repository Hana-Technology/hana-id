// Which Cloudflare account a script's wrangler child process acts on (2026-12-09, D989): the manifest's
// `cloudflare.accountId` (every Worker of the env but the watchdog) as CLOUDFLARE_ACCOUNT_ID, so a login that sees
// several accounts still reaches the env's own, and the command names its account. Without it in the manifest nothing
// is set, as before. The watchdog's commands keep their own account (`watchdog.cloudflare.accountId`, D86).
import { type Manifest, accountIdEnv } from '@hana-id/env';

/**
 * `{CLOUDFLARE_ACCOUNT_ID}` for a wrangler command on the env's main account, or `{}` when the manifest names none.
 * Throws, in plain words, when the shell's CLOUDFLARE_ACCOUNT_ID names another account (nothing is overridden).
 */
export function mainAccountEnv(m: Pick<Manifest, 'name' | 'cloudflare'>, env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  return { ...accountIdEnv(m.cloudflare.accountId, `envs/${m.name}.json cloudflare.accountId`, env) };
}
