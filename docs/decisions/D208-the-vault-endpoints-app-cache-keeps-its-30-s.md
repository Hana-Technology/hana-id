### D208. The vault endpoints' app cache keeps its 30 s
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/app-cache.ts` unchanged, `getAppByKey` filters) · Source:
  spec §Hot DB "Login-path reads" ("any future app-config cache … TTL ≤ 10 s"); D78
- Decision: D78's cache stays at 30 s. It caches what `getAppByKey` returns, the origins in force at the read, so it
  never serves a pending origin early; one that comes into force is served from the next read (≤ 30 s late), and a
  removal, suspension or key revocation reaches the vault endpoints within 30 s, as since D78. `GET /v1/app`, the
  relay endpoints and the vault page don't use it.
- Why: the spec's 10 s is for a future cache; this one predates it and its bound only delays what is already safe (an
  activation) or what D78 accepted (a removal on the vault endpoints). Lowering it costs a D1 read per reload unlock
  per 10 s per isolate; a one-line change if wanted.

