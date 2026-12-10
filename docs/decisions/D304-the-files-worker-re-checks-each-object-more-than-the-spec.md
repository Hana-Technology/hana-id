### D304. The files Worker re-checks each object more than the spec asks, and answers errors uncached
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/files/src/index.ts`, `src/rules.ts`
- Decision:
  - The spec checks that the object exists, has `contentType` `image/png` and starts with the PNG signature. The
    files Worker also requires the object to be ≤ 128 KiB and its sha256 to equal the hash in its key: a key is
    content-addressed, so any other bytes are a write the console never made.
  - It reads only `LOGOS.get`, a source test enforces that, and it never writes.
  - A logo answers exactly the spec's seven headers plus `content-length`. HSTS isn't one of them, so it isn't sent.
  - Everything else answers plain text with `nosniff`, `default-src 'none'; sandbox`, `no-referrer` and
    `cache-control: no-store`, because a 404 must not be cached: the logo may appear later. That covers a 404 (any
    other host, path or object), a 405 with `allow: GET, HEAD`, a 503 when R2 fails, and a 500.
  - A query string is ignored. Refusals log a code, never a key.
- Why: "logos are re-checked by the files Worker" (threat table, compromised console). The hash check costs one
  sha256 of at most 128 KiB.
- Rejected: streaming the body unchecked; sending HSTS (the spec lists the headers exactly).

