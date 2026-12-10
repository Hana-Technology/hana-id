### D158. The Google-hosted rule compares `hd` exactly
- Date 2026-11-02 · Status: confirmed by the user (2026-11-02); merged · Source: build of
  `docs/email-login-spec.md` "The four cases" ("`hd` is present and equal to the address's normalized domain")
- Decision: `isGoogleHosted({ email, emailVerified, hd })` takes a normalized address (it throws otherwise) and
  needs `emailVerified === true` (anything else is false). Then: `hd` absent (`undefined` or `null`) → true only for
  the domain `gmail.com`; `hd` present → true only when it is a non-empty string **exactly equal** to the normalized
  domain (so a `gmail.com` address with another `hd` is false; review L1). `hd` is not lowercased, IDNA-mapped or
  trimmed first. A subdomain or parent of `hd` doesn't count.
- Accepted: Cloud Identity accounts, and Workspace accounts without Gmail, have `hd` equal to the domain while the
  mailbox is hosted elsewhere. The rule still treats them as Google-hosted because the same domain administrator
  controls both the Google account and the domain's mail.
- Why: a false "not Google-hosted" only costs the user a code (case A) or the 24 h delay (case B); a false "hosted"
  links silently. Google returns `hd` as the Workspace's lowercase ASCII domain, so the exact form is the expected one.
- Rejected: normalizing `hd` with `normalizeDomain`; matching `hd` against parent domains.
- **Reasoning corrected (2026-11-02, tokens review L3; the rule is unchanged):** for a Workspace account without Gmail
  or a Cloud Identity account, Google does **not** host the mailbox, so "whoever passes Google's sign-in can read the
  mailbox" isn't a fact about Google there. The rule treats such an `hd` account as Google-hosted on the domain
  administrator's word: the same administrator issues the Google account and the mailbox, and can already reach both.
  A silent link then trusts that administrator, as every address on that domain already does.

