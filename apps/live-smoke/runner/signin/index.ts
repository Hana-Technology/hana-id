// The live smoke test's sign-in helper: the ordinary email login into the env's test inbox. runner/main.ts loads
// `signIn` from here (the runner's seam, runner/signin-seam.ts); the core is signin.ts.
export { signIn, makeSignIn, verdictFor, defaultMailboxPath, type SeamDeps } from './seam.ts';
export { signInCore, SEL, MAIL_WAIT_MS, POLL_MS, MAX_INBOX_READS, SIGNED_IN_MS, DEBUG_SWITCHES } from './signin.ts';
export { mailboxPath, readMailboxSecret, MailboxFileError, type MailboxSecret } from './mailbox.ts';
export { AGENTMAIL_API, AGENTMAIL_HOST } from './agentmail.ts';
export type { CoreContext, CoreContextOptions, CoreResult, SignInFailure, SignInPage } from './types.ts';
