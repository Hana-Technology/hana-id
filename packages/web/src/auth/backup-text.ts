/**
 * Piece 6-4 (docs/passkey-spec.md 6.3 E, 6.13): a passkey wallet's backup added later, in the Tech Lead's words (D1027:
 * W11, W12 to W16, W18, W19, W35; the buttons "Continue with Google" and "Continue with email" reused, except on the
 * offer after a passkey sign-in, D1084). Nothing else is drawn in words; a failure reuses D881's change lines
 * (CHANGE_TEXT) under W12.
 */
export const BACKUP_TEXT = Object.freeze({
  /** W12. */
  heading: 'Add a backup',
  /** W13. */
  body: 'If you lose this passkey, you lose this wallet. Nobody can get it back.',
  /** W14: a passkey that stays on its device (the authenticator's backup-eligible flag is 0). */
  bodyDeviceBound: 'This passkey is only on this device. Lose the device, lose the wallet.',
  google: 'Continue with Google',
  email: 'Continue with email',
  /**
   * The offer after a passkey sign-in (the email step's follow-up mode; option 1 of the Tech Lead's 2026-12-15 choice,
   * D1084): W12 as a question, its box "Signed in to" (the sign-in is done), and buttons that say what they add.
   */
  offerHeading: 'Add a backup?',
  offerAsker: 'Signed in to ',
  offerGoogle: 'Add Google as backup',
  offerEmail: 'Add email as backup',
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

