### D1246. One wallet per person: the check takes fewer trips, and its log lines say which kind it was
- Date 2026-12-23 · Status: **built on `feat/one-wallet-speed`, not deployed** · Branch: `feat/one-wallet-speed`
- **Decision.** Only what is faster whatever a measurement says, with every rule of the check as it was. The times are estimates, from the trip
  times measured earlier (a database trip about 45 ms, a NEAR round 0.24 to 0.34 s); nothing was measured on sandbox-dev.
  1. **The mark is tried before anything is looked up**, wherever there is one sign-in and it could pass unread: every email sign-in, and Google in a scope where every
     wallet has a mark. Before, only a new wallet in such a scope did so. One trip instead of two for a new email person in an older scope and for a sign-in added to a
     wallet. In an older scope it is written only while no Google account is known at the address (`WRITE_EMAIL_UNKNOWN`).
  2. **A late Google address** is waited for with that same write: one trip fewer after it arrives.
  3. **google-match and google-record** read `get_config` and Google's public keys beside `get_scope`, once the app has passed: up to 0.26 s less on an instance
     that holds nothing yet. A link's fresh `get_config` runs beside its judgement: 0.2 s less.
  4. **The email code's `verify`** looks the app up beside the mailbox's counts, and reads the Google accounts beside the device ticket's registration: about 0.09 s less.
  5. **A login that links** (`/v1/login`) reads what the link's check needs beside the other chain reads: one NEAR round less. Judged after them, in the same order.
  6. **For measuring:** `complete` and `google` (true or false) on the `wallet-check` line; the marks `hana-signin:google-seen` and `hana-wallet:sent`, `refused`, `clear`;
     `matchRtt` also when the match ran beside the login. Names, times, yes and no only.
- **Why.** A new person waits for the check, and the deploy that would have measured it is not today. A read started earlier decides nothing: every answer is judged where it was, in the
  same order, and a failure gives the same code.
- **Rejected for now.** Each of these needs a measurement or changes what the check guarantees:
  - NEAR read for an older scope before the check is asked (perhaps 0.3 to 0.7 s): more time between reading NEAR and writing the mark, and NEAR reads for people who have a wallet.
  - An address counted as fresh for longer than 15 minutes.
  - Google's `userinfo` beside `tokeninfo` in `google-seen`: two calls to Google for any string anybody sends, and an address read before its token is known to be ours.
  - The head start sent earlier in the sign-in, and a shorter wait between two looks for a late address: only a measurement says whether they help.
  - `verify`'s own counts side by side: they limit guessing, and their order is part of that.
  - One read of the signed-in identity for both the standing and the link's check: it saves a NEAR call but no time, and the link would be judged on an older read.
- **Accepted.** A login refused by the first chain reads has now asked NEAR for the link's too, up to four views more; both its tokens were verified before.
  The link is judged on a read about one NEAR round older; the contract judges it again.
  With the switch off too, every google-match with `link: true` in an app with email login makes one more fresh `get_config` read, even with nothing to link.
  And `google-seen` with any string, or a valid app key with a bad commitment, can start a `get_config` read: a cached one, behind the rate limits.
- Address impact: **none**.

Amends: D1230, D1231
