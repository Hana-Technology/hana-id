### D160. Sign in with Apple paused; the initial build is Google and email
- Date 2026-11-02 · Status: confirmed by the user · Source: conversation (Apple spec questions)
- Decision: Sign in with Apple is not built for the initial launch; it is built when partners ask for it. The spec
  (`docs/apple-login-spec.md`) stays as the starting point. Answers given so far:
  - Q1 = B: Apple users' emails through a second, email-only Apple client whose tokens never go on chain (like Privy:
    partners get the email), at the cost of a second Apple prompt at an identity's first login in an app.
  - Q2, provisional: the Apple developer team of the company that publishes Hana Wallet and Wend, for testnet. To be
    confirmed or changed at the production-readiness check, before the address freeze.
  - Q3 = A: every Apple client in Hana's team; partner-held Apple accounts only if customers ask, for partners that
    start on them.
  - Q4 = A: the shared client in a Hana app group, each Enterprise client in its own group.
  - Q5 = A: partners' native iOS apps use the web flow (`ASWebAuthenticationSession`). A native-sheet
    "partner-managed Apple" tier only if customers ask: with the native sheet the partner's app receives the Apple
    token and can open sessions for its own users' wallets (partner custody within its scope), and those wallets
    differ from the same users' wallets in Hana's team.
  - Q6–Q18: open, asked again when the work resumes.
- Why: focus the initial build on Google and email; Apple adds an issuer, a second client, a POST route, watchdog
  and playbook work for a method no partner has asked for yet. Nothing built so far depends on Apple: the path format
  and the issuer model already take a new provider without moving any address (D124).

