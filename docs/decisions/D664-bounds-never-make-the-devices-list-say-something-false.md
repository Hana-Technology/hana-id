### D664. Bounds never make the devices list say something false
- Date 2026-11-10 · Status: built on `feat/hana-home-h9`; **confirmed by the user 2026-11-10** · Built: `home/devices.ts`, `home-devices.ts` · From H9's review (lows 4–6) · Amends D607
- Decision: each device's consent is read with the device (joined by its share), so no other list's bound can hide it and show "Auto-approve is off". The apps read takes only apps the rows name (at most 100), and a device whose app wasn't read is shown, never dropped. Past 25 devices the page says "others are signed in too". Each app's origins are parsed once per request. A 'none'-mode consent reads "A tab (may be closed)": Hana can't tell whether that tab is still open.
- Address impact: none.

