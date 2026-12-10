### D197. A challenge lives 10 minutes from its creation; a refused send is taken back
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (built) · Source: build of the spec's "Codes, attempts, expiry, replay" and
  "Privacy and what is stored" (the address in the challenge object "until it ends (≤ 10 min)")
- Decision: a resend doesn't extend the challenge: every code of it dies 10 minutes after the challenge was created,
  so the address is never held longer. A send the provider refused is taken back from the limits and from the
  challenge's resend count. A suppressed address's challenge stores neither the address nor a code (every code is
  wrong, nothing is ever sent), so `start` still answers alike.
- Why: the stricter reading of the privacy table.
- Rejected: a fresh 10 minutes per code (up to 30 minutes of storage).
- **Amended (independent review L3):** a challenge id is 32 random bytes, a public half (the object is named by its
  sha256) and a secret half that only the client holds: the address in the record is AES-256-GCM-encrypted under a
  key derived from the secret half (the public half as AAD), so the object's storage, and any point-in-time copy of it,
  holds no readable address. The worker decrypts it only during a `resend` or `verify` that carries the full id.

