### D613. `/home?view=devices` is the address the "Manage in Hana Home" links will use; nothing links to it yet
- Date 2026-11-10 · Status: built on `feat/hana-home-h9`; **confirmed by the user 2026-11-10** · Built: `home-devices.ts` (`devicesLinked`)
- Note 2026-11-23 (D893): "Devices and auto-approve" is now its own view under "Your account"; `?view=devices` opens that
  view after each new account's sign-in (one read, focus on its `h1`, a history entry over the list, so Back shows
  "Your wallets").
- Decision: exactly `?view=devices` opens the devices section after sign-in, with one read and focus on its heading. It carries no `appId`, so it never names an app whose wallet the page would then refuse to move (D600). The plan's H9 scope lists the links, but its rule ("nothing ships half-wired"; `/home` is linked from nowhere until H12) and H12's scope ("link `/home` from the consent screen and the approval popup") put the links themselves in H12: H9 built only the address.
- Address impact: none.

