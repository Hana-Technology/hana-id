### D1087. Passkey instant sign-in: a design study first, decided from its options
- Date 2026-12-16 · Status: **decided by the Tech Lead, 2026-12-16** (relayed through the hana-id-decisions session):
  run a design study; **design only, nothing built**; the study's options come back to the Tech Lead for a decision,
  and that decision is recorded here or in a decision of its own once made · Branch: `docs/passkey-instant-signin-study` ·
  Relates to D966 (the 32 reserved bytes in what a passkey signs), D967 and D982 (instant sign-in, direction B), D990
  (the window leaves at the chain step), D1009 (quiet sign-in), D1028 (passkey sign-in's design) · Number note: the
  three numbers between D1083 and this one are left for branches being worked on beside it (the first is on open PR 432).
- **What was seen.** The Tech Lead tried passkey sign-in on sandbox-dev on 2026-12-16 and noticed that the app shows
  no short addresses while the wallet loads, as it does after a Google sign-in. That is as built: a passkey sign-in
  starts no early part and writes no address record (`packages/web/src/vault/login.ts`, `passkeyLogin`: "No early
  part (instant sign-in) … a passkey sign-in has neither in this piece"), and the API's lookup takes a token only.
- **Decision.** Before anything is built, a design study sets out: the second-by-second picture of a passkey sign-in
  today, on the same device and on a new one, beside Google's with instant sign-in; two to four options (among them
  reusing today's address record under the passkey's path, using the 32 reserved bytes, and a same-device copy), each
  with what the person sees and when, its security, whether it needs a contract change and a council upgrade, its
  address impact (the aim: none) and its effort; a recommendation; and the questions that are the Tech Lead's. The
  Tech Lead decides from that. No product code, no contract change and no deploy comes from this decision.
- **Why.** The Tech Lead's rule for sign-in (2026-12-09): it must feel instant, the person is never blocked, and the
  second-by-second picture is agreed before a build. The reserved bytes of D966 were kept for exactly this question,
  and using them is a contract change, so the choice is made from options laid side by side, not inside a build.
- **Rejected.** Building the instant sign-in spec's "Passkeys later" line straight away (no agreed picture, and the
  reserved-bytes question would be settled by default). Leaving passkey sign-in as it is without looking (it misses
  the rule above).
- **The study** is a working paper outside the repository. Its conclusions are linked from here only once the Tech
  Lead has decided.
- Address impact: **none** (a study; and every option it weighs must move no address).
