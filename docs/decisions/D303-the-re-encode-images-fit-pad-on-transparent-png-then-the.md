### D303. The re-encode: Images `fit: 'pad'` on transparent, PNG, then the console strips the output to its image chunks
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); its check against the real binding still runs at milestone M5 ·
  Built: `apps/console/src/logo.ts` (`LOGO_TRANSFORM`, `LOGO_OUTPUT`, `reencode`), `src/logo-format.ts` `stripPng`
- Decision:
  - The spec's "fit contain, transparent padding" maps to `{width: 256, height: 256, fit: 'pad', background:
    'rgba(0,0,0,0)'}`. Cloudflare's `contain` doesn't pad, so it would give a non-square image. The output is
    `{format: 'image/png', anim: false}`.
  - The answer must be `image/png`, and the console's own parser must read it as one well-formed static PNG of
    exactly 256 × 256. Then it is cut to IHDR, PLTE, tRNS, IDAT and IEND: no text, EXIF, ICC, time or size
    chunks, whatever the encoder keeps.
  - The result must be ≤ 128 KiB (else `logo_too_large`) and decode again through `IMAGES.info` as a 256 × 256 PNG.
    An output that fails any check is `logo_type`.
  - The object key is the sha256 of these stored bytes.
- To confirm at M5: that `pad` with that background really pads with transparency on the real binding (the tests use
  a fake Images binding, as the spec says).
- Rejected: trusting the encoder to drop metadata (the binding's types have no metadata option); keeping `sRGB` /
  `gAMA` (colour hints, not personal data, but nothing needs them in a 32 px logo).

