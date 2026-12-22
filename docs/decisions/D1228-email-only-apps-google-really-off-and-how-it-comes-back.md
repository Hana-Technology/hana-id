### D1228. Email-only apps: Google really off, and how it comes back
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22** (through the hana-id-decisions session; the server and staff side built on this branch, the wallet pages and console pages on their own) · Branch: `feat/email-only-settings`
- **Decision.**
  1. Build "email stands on its own" before the Sodax handover.
  2. Google is really off in an email-only app: "it should be Really off, and also doesn't require any setup related to
     google (i.e. oauth clients etc) until they actually turn google on". Adding Google later waits about 1 minute on
     testnet and 24 hours in production (the scope's timelock); the wait may be chosen again before mainnet.
  3. Sodax starts with email only, if they agree when asked at release: "email only, but also they shouldn't need to set
     up anything related to google (i.e. oauth clients), we want to make it as easy for them as possible". A hard
     requirement: no Google client, no shared-login setting to understand, no Google test-user list for their users, and
     no Google wording in the set-up steps, errors, sample or docs an email-only partner reads.
  4. Rules: adding Google never turns email off; Google can't be turned off once people have used it; new apps that
     share a wallet use the same sign-in methods.
  5. Partner staff keep signing in to our console with Google for now, with the line "You use Google to sign in here.
     Your users don't have to." Open: whether the owner needs the console at all in an email-only handover.
  6. "Add Google" stays hidden until the one-wallet fix is live. The handover doesn't wait for that fix.
  7. Exception to "Google can't be turned off once people have used it" (the Tech Lead, 2026-12-22): on the wallet
     settings, turning shared Google login off or removing the last Google client stays possible after Google was used, as
     a safety action (a misused client). The owner is warned and may go on: "People who use Google to sign in will be
     locked out. Turning it back on can take 24 hours." The sign-in settings keep refusing. Where nothing would be left
     to sign in with, the warning is "This stops all sign-in, email too." instead: the owner sees the one that is true,
     never both. An app that lists Google and loses it doesn't open, with email on too, so this second one is what the
     owner of a single app sees.
  8. Apps that share a wallet change their sign-in methods together, accepted for the pilot. The emergency stop for one
     of them is suspending it. The mail about email turned on says so, only for such an app: "Several of your apps share
     this wallet: to stop email sign-in, suspend the app or ask Journear."
- **How this branch applies it.** `email` alone is a value of the app's sign-in methods everywhere they are set. A scope
  can be registered with our email client and nothing else (`scope:register --email-only`), and its apps are then email
  only without anyone choosing it. Google can be turned off only while nothing shows that anyone ever signed in on the
  scope, by any method, and only once the scope takes no Google sign-in on chain. Google can be added to an email-only
  app, or let into a scope that has one, only with the manifest's `addGoogleToEmailOnly` on: off in every env. A Google
  token is refused for an app that doesn't offer Google, whatever its scope takes on chain. Email can't be turned off on a
  scope that takes no Google. Apps on one scope that offer the same can no
  longer be changed one at a time; staff change them together.
- **Why.** A partner who only wants email shouldn't meet Google at all. The rules keep one person to one wallet: an email
  wallet can be found again from the address, but a Google wallet has no such record everywhere, so Google can't be taken
  away from someone who may have used it, nor added beside email before the wallet page can match the two.
- **Rejected.** Hiding the Google button while the scope still takes Google (not really off). Asking the partner for a
  Google client or a shared-login choice they would never use. Guessing from the records we have that nobody used
  Google: a sign-in isn't recorded with its method everywhere, so any sign of a sign-in counts.
- Address impact: **none** (no path or key derivation changes; a scope's id is only read ahead).
