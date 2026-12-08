// An app's name as Journear's pages show it: Passport Home's list of the apps that use a wallet, the sign-in and
// approval windows' list of the other apps that share it (shared-wallet.ts, D912), and the requesting app's own name in
// the sign-in, approval, export and email-sharing windows (`windowAppName`, D967 as extended by the Tech Lead on
// 2026-12-04). One rule for all of them.
import { isDisplaySafeLine } from '@hana-id/core';
import { hasAddressShape } from '@hana-id/console-core/address-shape';
import { hasUnusualSpace, testAppWordIn } from '@hana-id/console-core/test-app-words';

export const HOME_NAME_MAX = 200;
/** How much of an app's name the page shows, in characters; a longer one ends in "…". */
export const HOME_NAME_SHOWN = 60;
/** What stands in for a name the page won't show (empty, too long, or with a control, bidi or invisible character). */
export const HOME_UNNAMED_APP = 'Unnamed app';

/** D967: text shaped like a wallet address, which Journear never checked, so a page of Journear's doesn't show it. The
 * one rule, shared with the app-name rule the API applies at save time (console-core `address-shape.ts`, where it is
 * described in full, with what it doesn't catch). */
export { hasAddressShape };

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
  const name = windowAppName(v);
  const chars = [...name];
  return chars.length <= HOME_NAME_SHOWN ? name : `${chars.slice(0, HOME_NAME_SHOWN).join('').trimEnd()}…`;
}

/**
 * The requesting app's own name as the sign-in, approval, export and email-sharing windows carry it: the same rule as
 * `homeAppName` (display-safe, nothing shaped like a wallet address, none of the test-app badge's words), not cut short (the API keeps names to 64
 * characters, and these windows have always shown them whole), and `''` for a name a window doesn't show. Each window
 * then words it by where it stands (D970, the Tech Lead 2026-12-07): `appTitle` in a heading and in the "From …" and
 * "… at {website}" lines ("Unnamed app"), `appAtStart` and `appInLine` in a sentence ("This app", "this app"). Display
 * only: the app still signs in and asks for approvals as before, and each window shows its website beside the name.
 */
export function shownAppName(v: unknown): string {
  if (typeof v !== 'string') return '';
  const name = v.trim();
  if (name.length === 0 || name.length > HOME_NAME_MAX || !isDisplaySafeLine(name) || hasAddressShape(name)) return '';
  // The test-app badge's words (after the security review of PR 232): a name stored before the API refused
  // them could put the badge, or what it says, beside itself (console-core `test-app-words.ts`).
  if (testAppWordIn(name) !== null) return '';
  // A blank other than the ordinary space (the final review of PR 232, F1): the API refuses it now.
  if (hasUnusualSpace(name)) return '';
  return name;
}

/** What a sentence of a window says for a name it doesn't show (D970: one form for every window, as "this app"). */
export const APP_IN_LINE = 'this app';
/** The same at a sentence's start. */
export const APP_AT_START = 'This app';

/** A shown name (`shownAppName`) in a heading or a "From …" / "… at {website}" line: "Unnamed app" when not shown. */
export const appTitle = (name: string): string => (name.trim() === '' ? HOME_UNNAMED_APP : name);
/** A shown name at a sentence's start: "This app" when not shown. */
export const appAtStart = (name: string): string => (name.trim() === '' ? APP_AT_START : name);
/** A shown name inside a sentence: "this app" when not shown. */
export const appInLine = (name: string): string => (name.trim() === '' ? APP_IN_LINE : name);

/** The requesting app's name as a heading or a "From …" line shows it: `appTitle(shownAppName(v))`. */
export const windowAppName = (v: unknown): string => appTitle(shownAppName(v));
