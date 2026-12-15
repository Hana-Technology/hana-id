### D1071. The link notice's second answer reads Remove this link
- Date 2026-12-15 · Status: **decided** (the Tech Lead, 2026-12-15: D961's open point (d), the roadmap's open decision 9,
  answered "Remove this link"; the words from the screenshots before merge) · Branch: `feat/link-notice-remove-this-link`
- **Decision.** The member's link notice (D865, words D961) answers **That was me** or **Remove this link** (was "I
  didn't do this"), so a person who made a link and later wants it gone isn't asked to say they didn't make it. The
  lines that assumed "not me" now serve both:
  1. The notice: "If you linked this email address to a Google account yourself and want to keep the link, choose
     That was me. If not, or you're not sure, choose Remove this link. Nothing is removed until you confirm." (was
     "… yourself, choose That was me. If you didn't, or you're not sure, choose I didn't do this. …"). The same for a
     Google member, and for the backup of a passkey wallet ("to a passkey", D1048).
  2. Passport Home's line for the member's own row: "Didn't link it yourself, or want it gone? Sign in to this app
     with it, choose "Remove this link", then "Yes, remove it". …" (was "Didn't link it yourself? … "I didn't do
     this" …"); an automatic Google link: "Remove this link" or "I don't recognise it".
  Unchanged: the confirmation ("Remove this email address from this wallet?", Yes, remove it / Sign in to move money
  out / Go back), the removal's outcomes (the "removed" screen's "If you didn't set up the link, change your …
  password." was already said only to whoever didn't), the automatic case's "Only I read that email" / "I don't
  recognise it" (D961 point (c), not part of the question), the button's id (`member-not-me`) and everything a
  partner sees (`login_cancelled`, `data.reason: 'link_remove'`).
- **Why.** The security signal is kept: the answer never said who made the link. "I didn't do this" only opened the
  confirmation; "Yes, remove it" answers `{choice: 'remove'}` either way, and no event, alert, mail or log ever
  depended on the reason, so one button serves both cases without losing anything. A person who didn't make the link
  is still sent to it ("If not, or you're not sure"), and still told to change their password after the removal.
- **Rejected.** Two buttons, one for each reason (a third choice on a screen whose two answers are meant to be of equal
  weight, for a difference nothing acts on); asking the reason after the removal (the same: nothing would use it);
  changing "I don't recognise it" too (not asked: D961 settled the automatic case's labels separately).
- Address impact: **none**. Words only: no contract, key, path, derivation, stored value or API change.

Amends: D961
