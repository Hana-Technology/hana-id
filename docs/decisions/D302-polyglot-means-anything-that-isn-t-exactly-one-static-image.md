### D302. "Polyglot" means anything that isn't exactly one static image of the type its magic bytes name
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/console/src/logo-format.ts`
- Decision: an upload is refused `logo_type` when:
  - there are bytes after the format's own end (PNG's IEND, JPEG's EOI, the WebP RIFF size);
  - a PNG chunk's CRC is wrong, the first chunk isn't IHDR, there is no IDAT, a JPEG has no scan or no EOI or has
    two frames, or a WebP's first chunk isn't VP8/VP8L/VP8X;
  - it is animated (APNG `acTL`/`fcTL`/`fdAT`, WebP's animation flag or `ANIM`/`ANMF`);
  - the decoder (`IMAGES.info`) reports another type, or another size than the header, except that a JPEG's sides
    may be swapped (EXIF orientation).
  This adds to the spec's magic-bytes rule (SVG, GIF, AVIF and anything else refused) and its size bounds. JPEGs
  with trailing data (some phone pictures append a second image) are refused too.
- Why: the stored file is re-encoded anyway, but the spec asks for polyglots to be refused. "The file ends where its
  format says" is a rule that can be checked without decoding pixels. An animated logo would otherwise be silently
  flattened to its first frame.
- Rejected: scanning for markup (`<script`, `<svg`) inside the file (easy to evade, and it refuses benign text
  chunks); passing animated files with `anim: false`.

