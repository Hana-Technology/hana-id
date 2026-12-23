// The sign-in window's words for "one wallet per person": Google and email with the same address open the same wallet, so
// a first sign-in may be asked to use the other one, or to link the two. Each case in as few words as say it.
import { BRAND } from '@hana-id/brand';

export const ONE_WALLET_TEXT = Object.freeze({
  withGoogle: 'Continue with Google',
  usedGoogle: 'You just used Google here. Use it again to sign in.',
  withEmail: 'Continue with email',
  usedEmail: 'You just used email here. Use it again to sign in.',
  googleBefore: 'Used Google here before?',
  /** Of an email being added to a wallet: about that email only, and of a wallet with Google, about another account. */
  googleBeforeAdding: 'Used Google here with the email you’re adding?',
  anotherGoogle: 'Used another Google account here with the email you’re adding?',
  yes: 'Yes',
  no: 'No',
  hasWalletTitle: 'This email already has a wallet',
  linkLine: 'Link Google to open it.',
  linkContinue: 'Link and continue',
  homeTitle: 'This email already has a wallet.',
  homeLine: `Open it in ${BRAND.home}.`,
  notOffered: 'You can’t sign in to this app with this email yet.',
  unverifiedTitle: 'Google hasn’t confirmed this email.',
  unverified: 'Confirm it with Google, then try again.',
  otherAccount: 'You picked another Google account. Try again with the first one.',
});
