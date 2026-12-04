// An app's name as Journear's pages show it: Passport Home's list of the apps that use a wallet, and the sign-in and
// approval windows' list of the other apps that share it (shared-wallet.ts, D912). One rule for all of them.
import { isDisplaySafeLine } from '@hana-id/core';

export const HOME_NAME_MAX = 200;
/** How much of an app's name the page shows, in characters; a longer one ends in "…". */
export const HOME_NAME_SHOWN = 60;
/** What stands in for a name the page won't show (empty, too long, or with a control, bidi or invisible character). */
export const HOME_UNNAMED_APP = 'Unnamed app';

/**
 * D967: a run of characters shaped like a wallet address: 40 hex digits in a row (an EVM address, with or without its
 * `0x`; a NEAR implicit account's 64 contain such a run) or `G` and 55 base-32 characters (a Stellar account), in either
 * letter case. A partner's name or website that holds one would put an address on Journear's pages that Journear never
 * checked, so it isn't shown.
 */
export function hasAddressShape(text: string): boolean {
  return /[0-9a-f]{40}|g[a-z2-7]{55}/iu.test(text);
}

/** What stands in for a website the page won't show (D967: one of its labels has an address's shape). */
export const HOME_UNNAMED_SITE = 'Unnamed website';

/**
 * A website (an origin) as Passport Home shows it, or HOME_UNNAMED_SITE when a label of its host holds a run shaped like
 * a wallet address (`hasAddressShape`). Display only: nothing else is done with the origin.
 */
export function homeSiteShown(origin: string): string {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return HOME_UNNAMED_SITE;
  }
  return host.split('.').some((label) => hasAddressShape(label)) ? HOME_UNNAMED_SITE : origin;
}

/**
 * An app's name as the page shows it. The name is the partner's own words on Hana's origin, so it is held to the one
 * display-safety rule (no control, direction-changing or invisible character), may hold nothing shaped like a wallet
 * address (D967, `hasAddressShape`), and is cut short; a name that fails is
 * replaced by Hana's own words, never shown. The app stays listed either way: a user's wallet is never hidden by it.
 */
export function homeAppName(v: unknown): string {
  if (typeof v !== 'string') return HOME_UNNAMED_APP;
  const name = v.trim();
  if (name.length === 0 || name.length > HOME_NAME_MAX || !isDisplaySafeLine(name) || hasAddressShape(name)) return HOME_UNNAMED_APP;
  const chars = [...name];
  return chars.length <= HOME_NAME_SHOWN ? name : `${chars.slice(0, HOME_NAME_SHOWN).join('').trimEnd()}…`;
}
