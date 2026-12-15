# Verified on 2026-12-15: `chore/permit2-code-hash-pins`

- `docs/operations.md`: the probe's Permit2 paragraph and the new "Permit2 code hash pins" section checked against `PERMIT2_CODE_HASHES` and `describePermit2` in `scripts/lib/evm-preview-probe.ts`; the reproduction commands run as written, printing each pin from three providers per chain and from Blockscout (not merged, not deployed)
- `docs/security.md`: the preview's Permit2 residual checked against the probe (pins per chain) and the engine (`packages/core/src/evm-preview` reads no code) (not merged, not deployed)
- `docs/roadmap.md`: the preview row's Permit2 pin step checked against this branch (not merged, not deployed)
