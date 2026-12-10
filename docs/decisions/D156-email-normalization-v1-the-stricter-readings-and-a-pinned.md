### D156. Email normalization v1: the stricter readings, and a pinned UTS #46 library
- Date 2026-11-02 · Status: confirmed by the user (2026-11-02); merged · Source: build of
  `docs/email-login-spec.md` "Email normalization"
- Decision (`packages/email/src/normalize.ts`, frozen by `vectors/email-v1.json`):
  - "ASCII whitespace" is the WHATWG set (TAB, LF, FF, CR, SPACE), trimmed at the ends only; anything else (VT, NBSP,
    ideographic space) stays and fails the syntax checks. An input with an unpaired UTF-16 surrogate is refused.
  - The 254-byte limit applies to the trimmed input (UTF-8 bytes) **and** to the normalized address, since punycode
    can lengthen the domain; the local part must be 1 to 64 bytes.
  - "ASCII only" local parts must also be an RFC 5322 dot-atom: no quoted strings, comments, backslashes, spaces,
    leading, trailing or doubled dots (also for Gmail, before its dots are dropped). Lowercasing is ASCII-only.
  - UTS #46 runs non-transitional with every check on: CheckHyphens (so `ab--cd.com` is refused unless it is a valid
    `xn--` label), CheckBidi, CheckJoiners, UseSTD3ASCIIRules; then the domain must be an LDH host name of at least
    two labels, each 1 to 63 bytes, at most 253 bytes, whose top-level label has a letter (no IPv4 or IP literals).
  - The Gmail canonical form is applied to the normalized domain (`GMAIL.COM.` and fullwidth forms count); a local
    part left empty by it (`+tag@gmail.com`) is refused.
  - IDNA comes from `tr46` 7.0.0 (UTS #46 revision 36, Unicode 18.0.0), pinned exactly; a guard test checks the
    installed `tr46` and `punycode` versions. Emoji labels that UTS #46 allows (`💩.la`) are accepted.
  - **Unicode 15.0 cutoff** (review M1, 2026-11-02): any code point assigned after Unicode 15.0 is refused
    (`domain_unicode_version`), in the raw input, in its mapped form with `xn--` labels decoded, and in the result.
    The ages come from a vendored table generated from Unicode's `DerivedAge-18.0.0.txt`
    (`packages/email/src/unicode-age.ts`, hash-pinned), never from the engine's `\p{…}` data. Why: `tr46` calls the
    runtime's `String.prototype.normalize('NFC')`; a runtime whose Unicode predates a character doesn't reorder it,
    so `alice@x\u1AD0\u0316.com` (U+1AD0, Unicode 17) gave a different `sub` on Node 22.12 and Node 24. Why 15.0:
    it is the newest version every target runtime knows: Safari 16.4 and later (16.4 shipped the Unicode 15.0
    emoji), Chrome, Edge and Firefox of the last two years (ICU 74+, Unicode 15.1), Node 22 (ICU 74+) and workerd
    (newer). Unicode's normalization stability policy keeps NFC identical across them for 15.0 characters. Cost:
    domains using characters added since September 2022 (CJK extension I, new scripts, new emoji) can't sign in;
    raising the cutoff later would only accept addresses that are refused today, so it moves no existing address.
- Why: every refusal here only turns away addresses that are invalid or that no large provider issues; every
  acceptance is frozen forever, so the narrow set is the safe one. The runtime's own `URL` parser is also
  non-transitional UTS #46 but with looser flags and an unpinned Unicode version (workerd's or each browser's ICU), so
  a runtime upgrade could move an address.
- Residual: `tr46` still calls the platform's NFC, now only on characters of Unicode 15.0 or older, which every target
  runtime has. The frozen vectors run in Node, in a bare V8 context (the browser bundle) and in workerd. CI's Node is
  `22` (floating), so no claim rests on a pinned Node version. Browsers older than Safari 16.4 may predate Unicode
  15.0, so only the email issuer (workerd) computes a normalized address for a `sub`; the popup uses the package for
  display and pre-checks only (batches 4 and 8; review of batch 3).
- Rejected: platform `URL`/`domainToASCII`; quoted local parts; measuring length on the input only; Unicode `trim()`.

