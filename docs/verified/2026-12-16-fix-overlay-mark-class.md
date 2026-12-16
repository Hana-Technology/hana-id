# Verified on 2026-12-16: `fix/overlay-mark-class`

- `docs/security.md`: Solana's and Sui's readable-text rule (solana/message.ts readableText) now refuses every overlay mark, all of canonical combining class 1, at any count, from SOLANA_OVERLAY_MARKS generated from Unicode 17.0 (the hand-made list missed U+1CD4, U+1CE2–U+1CE8, U+10A39, U+16AF0–U+16AF4, U+1BC9E and U+1D167–U+1D169); a test derives class 1 from the runtime's normalization data and pins the Unicode version; this tightens D1110's rule (no new decision); checked against solana-message.test.ts and sui-message.test.ts (not merged, not deployed)
- `docs/architecture.md`: the readable-text rule's overlay marks named as combining class 1 (SOLANA_OVERLAY_MARKS), checked against solana/message.ts (not merged, not deployed)
