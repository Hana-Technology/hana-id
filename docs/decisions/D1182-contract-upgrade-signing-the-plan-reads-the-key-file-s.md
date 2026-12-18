### D1182. Contract upgrade signing: the plan reads the key file's public key
- Date 2026-12-18 · Status: **decided by the Tech Lead (2026-12-18)** · Branch: `feat/contract-txplan-code`
- **Decision.** When the console builds a contract-upgrade transaction's frozen plan (propose, approve, execute), it may open the council member's key file **only to read its `public_key`**. It then checks on-chain that this key is a full-access key of the member account, names it in the plan the typed code is derived from, and refuses at send time if the key that would sign is a different one. The private key is used only after the code is typed. This amends D1180's "key files are read only inside a send" for the public key alone.
- **Why.** The plan then shows exactly which key will sign, and the code binds it, so a swapped or rotated key file is caught before anything is signed rather than after. Reading the public key exposes nothing secret, and the file is never sent to the browser.
- **Rejected.** Leaving the key out of the plan and opening the file only at send time (option B): slightly less file access, but the plan couldn't name the signing key, so the code wouldn't bind it.
- Address impact: **none**.

Amends: D1180
