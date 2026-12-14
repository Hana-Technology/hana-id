// The words of a change to a wallet's ways to sign in, shown in the sign-in window: a banner's Remove or Cancel (D881,
// email-page.ts) and, reused by the removal flow's set (D1027), the passkey holder's "Remove that sign-in" (piece 6-5,
// passkey-page.ts). Kept apart so /login's passkey step draws them without the email step's code.
/** How a sign-in is named when only its kind is known (D259, D874: never another sign-in's address). */
export const kindName = (provider: string): string => (provider === 'google' ? 'Google account' : 'email address');

/**
 * D881 (decided by the Tech Lead 2026-11-19: "we need a confirmation screen … it's too abrupt and I didn't even know what
 * happened"): a banner's Remove asks first, and a Remove or Cancel ends on a screen that says what became of it.
 */
export const CHANGE_TEXT = Object.freeze({
  confirmTitle: (kind: string) => `Remove the ${kind} from this wallet?`,
  confirmWhat: (kind: string) => `After you remove it, the ${kind} can’t open this wallet any more. Your money stays in this wallet.`,
  later: (kind: string) => `If you sign in with that ${kind} later, it opens a new, empty wallet of its own. It won’t be added back automatically.`,
  checkGoogle: 'Google will ask you to sign in again to check it’s you.',
  checkEmail: 'We’ll send one more code to your email address to check it’s you.',
  /**
   * D1059 (decision 6): the confirm screen's line when the wallet's own passkey proves the change: the Tech Lead's
   * line for Home's move (D1039 item 11), reused; Google's form has no passkey form.
   */
  checkPasskey: 'Confirm with your passkey first.',
  /** D1059: while the device's sheet is up for a change (W2, D1027; passkey-page.ts `PASSKEY_TEXT.useYours`). */
  usePasskey: 'Use your passkey.',
  /** D1059: another passkey than the one that signed in answered (D1041's line, export-page.ts). */
  wrongPasskey: 'Wrong passkey.',
  removeButton: 'Remove it',
  backButton: 'Go back',
  removingTitle: (kind: string) => `Removing the ${kind}`,
  cancellingTitle: 'Cancelling the link',
  working: 'This takes a few seconds…',
  removedTitle: (kind: string) => `The ${kind} was removed`,
  removedWhat: (kind: string) => `The ${kind} no longer opens this wallet. Removing it didn’t move any money.`,
  /**
   * links.ts `revokeAccountShares` (D233): every vault share of the wallet's path in the scope (every app of it) is
   * revoked. An open session holding one ends at its next share check (vault.ts: about a minute while the tab is shown,
   * every 5 minutes when idle, and before any signature); a session without a share ('none' persistence) ends with its
   * tab. Either way the next use asks to sign in again.
   */
  signInAgain: 'Devices signed in to this wallet, this one too, will be asked to sign in again.',
  /** Removing ends the access from now on; it can't take back what was done with it before. */
  /**
   * Removing ends that sign-in's access from now on only (a key exported meanwhile still works). Passport Home's words
   * for this risk (home-devices.ts: "move your money to a new wallet"), and how: signing in the same way opens this
   * same wallet; a different email address opens a new, empty one here (or another wallet app).
   */
  notYours:
    'Didn’t add it yourself? Someone else may have used this wallet while it was added. To be safe, move your money to a new wallet. Signing in the same way opens this same wallet, so use a different email address or another wallet app.',
  cancelledTitle: 'Link cancelled',
  cancelledWhat: (kind: string) => `The ${kind} is no longer being linked to this wallet, so it won’t open it.`,
  notRemovedTitle: (kind: string) => `The ${kind} wasn’t removed`,
  notCancelledTitle: 'The link wasn’t cancelled',
  stillOpens: (kind: string) => `Nothing changed. The ${kind} still opens this wallet.`,
  stillWaiting: 'Nothing changed. The link is still waiting.',
  notYou: 'We couldn’t check it was you.',
  /** `token_invalid` is also the vault's own failure to check the proof (its app settings or keys unreadable). */
  otherGoogle: 'If you picked a different Google account, try again with the one you signed in with.',
  changed: 'Nothing was changed. The ways to sign in to this wallet may have changed after this window opened.',
  busy: 'Journear couldn’t do this just now.',
  /** The check this change needed didn't finish (the vault does nothing with an answer that isn't a proof). */
  notProved: {
    email_cancelled: 'The check was cancelled before the code was entered.',
    email_code_invalid: 'The code was wrong.',
    email_challenge_expired: 'The code expired.',
    email_rate_limited: 'Too many codes were asked for.',
    email_unavailable: 'We couldn’t send a code to check it’s you.',
    google: 'Google didn’t finish checking it’s you.',
  } as Readonly<Record<string, string>>,
  unknownRemovedTitle: 'We couldn’t check the removal',
  unknownCancelledTitle: 'We couldn’t check the link',
  unknownRemoved: (kind: string) => `Something went wrong, so we can’t tell whether the ${kind} was removed.`,
  unknownCancelled: 'Something went wrong, so we can’t tell whether the link was cancelled.',
});
