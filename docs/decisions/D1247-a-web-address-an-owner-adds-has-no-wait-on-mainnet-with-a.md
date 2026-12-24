### D1247. A web address an owner adds has no wait: on mainnet with a passkey or a second owner (amends D34)
- Date 2026-12-24 · Status: **decided by the Tech Lead 2026-12-24.** Testnet: built, not deployed. Mainnet: decided, to be built during mainnet preparation, before the first mainnet partner · Branch: `feat/origins-no-wait` · Amends D34 (the 24 h delay on web addresses; second-owner approval no longer deferred for them)
- **Decision, for a web address (origin) an owner of the organisation adds to their app.** The wait counts from the notice email being accepted, as before; an address never works before that.

  | Network | How it is approved | Wait |
  |---|---|---|
  | Testnet | the owner's sign-in, as today | none |
  | Mainnet | the owner's passkey, touched for exactly this address, set up at least 24 h ago | none |
  | Mainnet | two different owners; the second has been an owner for at least 7 days | none |
  | Mainnet | neither | 24 h |

- **With every no-wait route.** The email goes to every owner and every security contact at the moment of adding, with a remove link that works for 7 days, also once the address is live. On mainnet, a limit on how many addresses a partner can add without a wait in a day (3 proposed); after it, the 24 h wait applies.
- **The passkey route.** A new or replaced passkey waits 24 h before it can skip a wait: otherwise a thief adds their own. The API itself checks it against the exact address.
- **The two-owner route.** The second owner sees the full address, who added it, and a warning when it is on a domain the partner has not used before. A new owner already stays a viewer for 24 h, with every owner told (D89); the 7 days come on top. It builds on the confirmation that exists for staff and platform proposals (D931).
- **A hint to set up a passkey, on mainnet** (asked for by the Tech Lead), shown to owners without one, never to viewers, and gone once they have one:
  - where they add a web address: "Set up a passkey today and new web addresses work right away from tomorrow." with the button "Set up passkey";
  - on an address that is waiting: "Works in 24 hours. Another owner can approve it now." (the second sentence only when such an owner exists), and the same button;
  - once in the app's set-up steps, so that the passkey's own 24 h have passed before the first address is needed after launch.
  It never blocks anything. It ships with the passkeys, not before.
- **Unchanged.** Addresses that staff or a platform key ask for (24 h unless a second person confirms), auto-approve policies, raw signing, request labels, and the contract's timelock. So web addresses get a setting of their own, apart from `appChangeDelayMs`; and because that setting is today the timelock's only floor on mainnet, the timelock gets its own 24 h floor before mainnet.
- **Why.** The wait stops one thing nothing else does: somebody using the owner's own Google account, because the console's "fresh sign-in" is that same account. It only works when an independent person reads the email in time, and it delays every honest partner by a day. Asking for a second proof stops that thief better than time does. A new address starts with nothing here: users sign in again, sessions and consents are tied to the address, and signing needs an approval in our own window, which names the site, unless the user accepted an auto-approve policy there. Coinbase's documentation says added domains take effect immediately; Privy's, Magic's and Dynamic's mention no wait, and none was confirmed. Privy offers a second factor on its dashboard; ours has none yet. Six independent reviews (four Opus, two Fable, 2026-12-24) agreed on proof over time.
- **Rejected.** A flat shorter wait (1 to 4 h): a thief picks the night. No wait on mainnet with Google sign-in alone. Skipping the wait for another address on the same domain, and a proof file on the partner's live site: both work, but the passkey is simpler and covers more. An authenticator code instead of a passkey: it can be phished.
- **Accepted risk.** A passkey does not stop a dishonest owner, malware on the owner's computer, or a hacked console that shows one address and has another approved. Two owners do not stop one person holding both accounts, or a takeover of the company's Google admin. On testnet, a stolen Google account can add an address at once; mainnet-demo apps there can move small real amounts. In each case users must still sign in on the bad site and approve, and the remove link ends it.
- **To settle when the mainnet part is built** (its security review): the exact daily limit, and whether auto-approve policies and raw signing stay off for an address's first 24 h (recommended by one review).
- Address impact: **none**.
