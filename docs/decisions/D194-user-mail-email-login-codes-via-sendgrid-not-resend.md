### D194. User mail (email login codes) via SendGrid, not Resend
- Date 2026-11-02 · Status: confirmed by the user as likely, final once the colleague agrees · Source: conversation
  (before email login batch 4)
- Decision: the email issuer sends login-code mail through SendGrid (v3 Mail Send API), which Hana already uses for
  Hana Wallet and Wend. It replaces Resend for user mail (D87's provider). It sits behind the issuer's one sender adapter, so
  a later switch is a new adapter, not a redesign. Same rules as D87: a dedicated sending subdomain with SPF, DKIM and
  DMARC (SendGrid domain authentication), a send counts only when SendGrid accepts it (`202`), and its own API key
  restricted to Mail Send, used only by the email issuer (not shared with Hana Wallet or Wend; a separate SendGrid
  subuser if the account allows it, so reputation and suppression lists stay apart).
- Not changed yet: the watchdog's alert email and the admin Worker's notices still name Resend (D87); whether they
  move to SendGrid too is decided separately. **Settled by D401 (2026-11-05): they do, each with its own key, never
  through the issuer's subuser.**
- Why: one provider the team already operates and pays for; the adapter keeps the choice reversible.
- **Amended (2026-11-02, independent review M3; to confirm):** a SendGrid **subuser for the issuer is required**, not
  "if the account allows it": the issuer's suppression handling trusts only events of its own categories, and a shared
  account mixes other mail's bounces and suppression list with the issuer's.

