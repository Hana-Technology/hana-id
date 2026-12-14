// D990: what the sign-in window says as it leaves at the sign-in's `chain` step. Seen only where the browser won't let
// the window close itself (pending the Tech Lead's ok). Shared by the email step's follow-up mode (email-page.ts) and
// /login's passkey step (passkey-page.ts), which leaves by itself when the vault has nothing more to show.
export const LEAVE_TEXT = Object.freeze({
  // Not "Signed in": the sign-in hasn't finished yet (the wallet is still loading in the app).
  heading: 'Almost done',
  text: 'You can close this window. Your wallet is loading in the app.',
});
