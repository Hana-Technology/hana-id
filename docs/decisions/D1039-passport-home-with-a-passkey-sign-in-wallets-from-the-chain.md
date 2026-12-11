### D1039. Passport Home with a passkey: sign-in, wallets from the chain, Keep this passkey, opening a wallet (piece 6-6)
- Date 2026-12-11 · Status: **built, not merged, not deployed, unreachable in every env** (`PASSKEYS` is off
  everywhere, so the API never sends `passkeySignIn`; the builder's choices where the design left a detail open, for
  the Tech Lead's review) · Branch: `feat/passkey-6-6-home` · Relates to D1028 (the design's answers), D1032 (the
  API's side, P5-c), D1023 and docs/passkey-spec.md 6.13 (the words), D1021 (Home's removal cancel)
- **Decision.** `docs/passkey-spec.md` piece 6, row 6-6, built as follows.
  1. **When Home offers a passkey.** "Continue with a passkey" (W1) shows only when the build has a passkey domain,
     that domain is the auth origin's own host, and `GET /v1/home/config` says `passkeySignIn: true`. The API sends
     the field only with `PASSKEYS=on`, and then `true` only while `("passkey", "hana-home")` is in force on the
     contract's exit list; with `PASSKEYS` off the answer is byte for byte as before. Under the button: W33 ("Lost this
     passkey? Sign in with your backup."); a browser without WebAuthn gets W23 in its place. W4 isn't shown on Home.
  2. **Home checks its own proof first.** Home builds the sign-in proof (`aud` `hana-home`, the Home key's nonce, the
     Home sign-in's own end) and, before it uses it, checks it as the vault checks a window's answer: the record and
     the passkey domains read on both NEAR providers, this env's domain, and the auth origin as the browser-signed
     address. A doubt is W22, a missing record W20 + W21, a closed sheet W3, a set-up fault "Sign-in stopped". After
     the sign-in Home only ever offers that passkey (`allowCredentials`) and refuses an answer from another.
  3. **Wallets from the chain (D1028 q5a).** The API marks nothing `mine` for a passkey (no directory row). Home reads
     `get_identity(scope, "passkey", sub)` on both providers, five scopes at a time, for every listed scope (not only
     those whose apps take passkeys today: a scope can switch passkeys off, and the wallet is still reachable through
     the exit). An own, opened identity is the passkey's wallet; one whose removal is in force shows as not openable
     here. Any read that isn't the same on both providers fails the list ("Your wallets didn't load"), never "no
     wallets". No wallets: W32.
  4. **No name on Home (D1032 point 6).** The "Your name" row and the "What this app gets" card are hidden for a
     passkey; no name route is called.
  5. **Opening a wallet.** Through the exit route only: one prompt of the signed-in passkey, a proof for `hana-home`
     over the derive session's nonce, the session key signing the passkey CKD payload, the path
     `{scope}#passkey#{sub}#0` (the vault's own; not a derivation change). The API's `409 sign_in_removed` reads
     "This passkey no longer works here". Moving the wallet (export) uses the same step.
  6. **Keep this passkey.** On the passkey's own row in "Ways to sign in", while its removal waits, and only for a
     passkey sign-in: one prompt (an ordinary proof for `passkey:<scope>` over the `cancel-retire-root` nonce, root =
     actor = the passkey), one `POST /v1/home/link/retire/cancel`. The outcomes use the chosen lines C, E, G, J, L,
     O; a refusal that changed nothing uses Home's existing removal-cancel reasons (M, N, H). Never on the API's word
     alone (security review of PR 359): after every answer the passkey's identity is read again on both providers;
     E and J only with no removal there, L only with it in force, M/N/H only while the row's own removal still waits;
     anything else is O.
  7. **A removal in force** shows "Passkey removed on <date>" and the "move your money" warning (D1023) in "Ways to
     sign in", with no list.
  8. **Not built here.** The export window's passkey step (the partner `hana_export` window; not Home). Home needs no "Use another way": its other
     sign-in buttons stay on the page after a failed passkey sign-in.
  9. **Pointers.** The passkey as the viewer is not told to sign in to the app to remove or cancel a sign-in: the
     window offers a passkey sign-in neither, so those lines are left out (a waiting sign-in keeps its warning alone).
  10. **Reading again.** Every sign-in reads the wallets again (a renewal of the same passkey too); a failed read on
     "Show more" or a search shows the wallets' failed words with "Try again", and every later read includes the
     listed scopes still unread.
  11. **The Tech Lead's choices (2026-12-11).** The top bar signed in with a passkey says "Signed in with a passkey";
     before moving a wallet out, "Confirm with your passkey first."; the signed-out small print is "Sign in the way you
     do in those apps. You stay signed in for a short time, and not after you close or reload this page." for every
     way Home offers (Google alone included; it replaced "Sign in with the Google account you use in those apps." and
     its email forms). "passkey" in the two existing sentences ("… no wallet on record for this passkey …") stays.
- **Why.** Home is the one place a passkey user can see and open every wallet without the app; checking the proof on
  the page keeps a wrong passkey or a lying provider from becoming a sign-in the API would refuse anyway, and reading
  the wallets on both providers keeps one provider from hiding or inventing one.
- **Rejected.** A directory row or a server-side "mine" for a passkey (D972 choices 8 and 18 keep a passkey's `sub`
  out of the database). Reading only the scopes whose apps take passkeys today (a scope that switched passkeys off
  would hide a wallet still reachable). Inventing a line for a passkey that wasn't chosen (the three above are the Tech Lead's).
- Address impact: **none** (the passkey path is the vault's, `{scope}#passkey#{sub}#n`).
