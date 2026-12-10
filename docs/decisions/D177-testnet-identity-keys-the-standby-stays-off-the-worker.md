### D177. Testnet identity keys: the standby stays off the Worker; rotation and retirement commands
- Date 2026-10-30 · Status: in force on `feat/identity-token-2` (`scripts/lib/identity-key.ts`,
  `packages/playbooks` `identity-signing-key-compromised`) · Source: the identity token's security review (M2)
- Decision: `identity-key init` uploads only the active key and the sub key; the standby is published in the JWKS
  but never uploaded (operators move its file offline), so a leak of the Worker's secrets or the Cloudflare account
  doesn't reach it. New commands: `next` (generate and publish a rotation key, upload nothing), `switch --to
  next|standby` (upload it into the Worker slot the active key isn't in, make it the manifest's `activeKid`; the old
  active key becomes `previous`, still published), `retire --key previous|standby` (unpublish, delete its Worker
  secret if it has one, set its file aside). `.secrets/<env>/identity-slots.json` records which slot holds which kid.
  `gen --dev-vars` writes only the active key. The compromise playbook (operations.md, `docs/playbooks.md`): treat
  both keys as exposed unless the incident provably touches only the active one; then retire the standby too and
  rotate to a fresh key.
- Why: two keys side by side on one Worker and uploaded together made "switch to the standby" keep a compromised
  key. Amends D173 (the standby slot is now a rotation slot) and the spec's rotation playbook.

