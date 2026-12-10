### D300. The logo upload takes a raw `application/octet-stream` body: the one exception to the console's JSON-only CSRF rule
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/console/src/csrf.ts` (`bodyTypeFor`,
  `LOGO_UPLOAD_PATH_RE`), `src/logo.ts` `logoUploadRoute`
- Decision: the spec has the upload as a raw body, but also says that every non-GET request needs `content-type:
  application/json`. So `POST /api/orgs/:org/apps/:app/logo` needs exactly `application/octet-stream`, and every
  other path keeps JSON. The other three CSRF checks apply unchanged. The image's type comes from its magic bytes,
  never from the header. The request also needs:
  - a `Content-Length` (a chunked body is refused: `bad_request`);
  - `?expectedVersion=<settingsVersion>`, the CAS of the screen the owner saw (the spec gives the raw body no place
    for it);
  - and it answers `{logoUrl, version}`: the spec's `{logoUrl}` plus the new version for the next write.
- Why: `octet-stream` isn't a CORS-safelisted type, so a cross-site page still can't send it without a preflight
  (which the console never answers). The check keeps its purpose; only the type differs.
- Rejected:
  - the image as base64 inside JSON: +33% on a 512 KiB cap, and the spec says raw;
  - `image/*` types: they are just as non-simple, but they invite trusting the header;
  - reading the version inside the request (getApp only): that turns the CAS into "last writer wins" for the owner.

