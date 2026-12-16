/**
 * Piece 6-4 (docs/passkey-spec.md 6.3 E, 6.13): a passkey wallet's backup added later, in the Tech Lead's words (D1027:
 * W11, W12 to W16, W18, W19, W35). The three screens that offer a backup (after a passkey sign-in, at sign-up after
 * Create, and the app's `linkAccount` window) share one title and buttons that say what they add (D1084, confirmed by
 * the Tech Lead 2026-12-16). Nothing else is drawn in words; a failure reuses D881's change lines (CHANGE_TEXT) under
 * W12.
 */
export const BACKUP_TEXT = Object.freeze({
  /** W12: the screens after a choice (the email step, the way to Google, "Now confirm", a refusal). */
  heading: 'Add a backup',
  /** W13. */
  body: 'If you lose this passkey, you lose this wallet. Nobody can get it back.',
  /** W14: a passkey that stays on its device (the authenticator's backup-eligible flag is 0). */
  bodyDeviceBound: 'This passkey is only on this device. Lose the device, lose the wallet.',
  /**
   * The offer screens (D1084): W12 as a question, and buttons that say what they add. The same on the offer after a
   * passkey sign-in, the sign-up's offer after Create, and the `linkAccount` window's first screen.
   */
  offerHeading: 'Add a backup?',
  offerGoogle: 'Add Google as backup',
  offerEmail: 'Add email as backup',
  /**
   * The box on the offer after a passkey sign-in (the email step's follow-up mode): "Your wallet in {App} at
   * {address}". Not "Signed in to": that offer can show at `leave`, before the chain step has finished (D1084).
   */
  offerAsker: 'Your wallet in ',
  /**
   * The offer after a passkey sign-in, once Add Google as backup or Add email as backup is tapped, until the vault's
   * last word brings the next screen (the Tech Lead, 2026-12-16, D1090): a polite status line on the offer.
   */
  adding: 'Adding your backup…',
  /**
   * The finish after a choice on the offer when nothing was added and the wallet may still have no backup (the Tech
   * Lead, 2026-12-16, D1090); the offer then comes back at the next sign-in.
   */
  notAdded: 'Backup not added. Try again next time you sign in.',
  /** W15. */
  notNow: 'Not now',
  /** W16, from the second time the offer is shown in this browser. */
  never: 'Don’t ask again',
  /** W35, then W11. */
  confirm: 'Now confirm with your passkey.',
  continue: 'Continue',
  /** W18, split at its sentence: the heading, then the date line. */
  added: 'Backup added.',
  worksFrom: (date: string) => `It works from ${date}.`,
  /** W19 (the email form from the existing "This email already has a wallet"). */
  taken: (provider: string) => (provider === 'google' ? 'This Google account already has a wallet here. Use another one.' : 'This email already has a wallet here. Use another one.'),
  /** The vault couldn't tell from the chain whether the link landed (`link_unknown`): the Tech Lead's line, 2026-12-11 (D1038). */
  unknown: 'We couldn’t tell if the backup was added.',
});

