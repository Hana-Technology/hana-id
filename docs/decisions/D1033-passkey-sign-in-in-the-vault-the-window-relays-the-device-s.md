### D1033. Passkey sign-in in the vault: the window relays the device's raw answer and the vault builds and checks the proof
- Date 2026-12-11 · Status: **built in piece 6-1, for the Tech Lead's review on its PR** (not merged, not deployed) · Branch: `feat/passkey-6-1-vault` · Relates to D1028 (questions 3 and 4), D964, D966, D972
- **Decision.** (1) The sign-in window relays the device's answer as the browser gave it (form, credential id, the two
  statements, the signature; a registering answer adds the key read at creation), with no claim. The vault builds the
  proof from its own audience, the end time it sent in auth-params (`passkeyExpiresAtMs`) and the session nonce, then
  finds the key and checks it on both NEAR providers before anything is sent. (2) A refusal before anything is sent
  is a `passkey_check` notice on the follow-up channel, answered with another passkey answer, `keep` after a waiting
  removal, or `{error}`; at most three a sign-in, no new error code. (3) The manifest refuses the `passkey` block
  without `rpcFallback`. (4) A registering answer for a passkey that already has its wallet opens that wallet.
- **Why.** (1) An ordinary proof needs the key id, which a device without the saved key can't know until the vault
  has found it on chain; and the vault then takes nothing on trust from the relay. (2) The design's refusals need the
  window to show a screen and go on in the same sign-in; the follow-up channel already carries the window's answers.
  (3) One provider refuses every passkey (the design's "both providers"), so an env without a second can't use it.
  (4) The contract leaves an existing record alone and opens the same path; a sign-up retried after its first try
  landed must open its wallet.
- **Rejected.** The window building the proof (spec 6.3 A): it can't name the key id for a device with no saved key,
  and the vault would have to trust the claims it was handed. New relay error codes for each refusal: SDK 0.7.0 and
  earlier would not know them, and the window reports the code from the notice. Refusing a registering answer whose
  sub has a wallet: a retried sign-up would be stuck.
- Address impact: **none**. No path, key or derivation input changes for any existing user; passkey paths
  (`{scope}#passkey#{sub}#0`) are new and are the contract's own form.
