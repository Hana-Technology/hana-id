// The host functions a contract wasm imports, read from its import section (no compiling, no validation: only the
// module header and the sections' lengths are trusted).
//
// Why deploy-contract reads them: near-sdk 5.30 and later calls NEAR's host functions for hashing and for panics only
// when built with `--cfg near`, which cargo-near sets. A plain `cargo build --target wasm32-unknown-unknown` of
// hana-signer still compiles, but with near-sdk's pure-Rust fallbacks, "not for on-chain use": no `sha256` or
// `panic_utf8` import, and a panic becomes an `unreachable` trap that loses its message. Such a wasm must never be
// deployed (D966).

/** The imports a hana-signer wasm built by cargo-near always has, and a plain cargo build of near-sdk ≥ 5.30 lacks. */
export const REQUIRED_SIGNER_IMPORTS = ['env.panic_utf8', 'env.sha256'] as const;

function leb(bytes: Uint8Array, at: { i: number }): number {
  let result = 0;
  let shift = 0;
  for (;;) {
    if (at.i >= bytes.length) throw new Error('truncated wasm');
    const b = bytes[at.i++]!;
    result += (b & 0x7f) * 2 ** shift;
    if (b < 0x80) return result;
    shift += 7;
    if (shift > 35) throw new Error('bad LEB128 in wasm');
  }
}

function name(bytes: Uint8Array, at: { i: number }): string {
  const n = leb(bytes, at);
  if (at.i + n > bytes.length) throw new Error('truncated wasm');
  const s = new TextDecoder().decode(bytes.subarray(at.i, at.i + n));
  at.i += n;
  return s;
}

/** `module.field` of every function import, in order. Throws on anything that is not a well-formed wasm header and import section. */
export function wasmFunctionImports(bytes: Uint8Array): string[] {
  if (bytes.length < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new Error('not a wasm module');
  const at = { i: 8 };
  const imports: string[] = [];
  while (at.i < bytes.length) {
    const id = bytes[at.i++]!;
    const size = leb(bytes, at);
    const end = at.i + size;
    if (end > bytes.length) throw new Error('truncated wasm');
    if (id === 2) {
      const count = leb(bytes, at);
      for (let k = 0; k < count; k++) {
        const module = name(bytes, at);
        const field = name(bytes, at);
        const kind = bytes[at.i++];
        if (kind === 0) {
          leb(bytes, at);
          imports.push(`${module}.${field}`);
        } else if (kind === 2) {
          const flags = bytes[at.i++]!;
          leb(bytes, at);
          if (flags & 1) leb(bytes, at);
        } else {
          throw new Error(`unexpected import kind ${kind} in wasm`);
        }
      }
    }
    at.i = end;
  }
  return imports;
}

/**
 * Null when `bytes` is a hana-signer wasm fit to deploy as far as its imports show; otherwise why not (not a wasm, or
 * missing the host imports only a cargo-near build has).
 */
export function signerWasmProblem(bytes: Uint8Array): string | null {
  let imports: string[];
  try {
    imports = wasmFunctionImports(bytes);
  } catch (err) {
    return `it is not a readable wasm module (${(err as Error).message})`;
  }
  const missing = REQUIRED_SIGNER_IMPORTS.filter((i) => !imports.includes(i));
  if (missing.length === 0) return null;
  return `it does not import ${missing.join(' and ')}: it was not built by cargo-near (a plain cargo build of near-sdk ≥ 5.30 uses pure-Rust fallbacks that are not for on-chain use). Build it with cargo-near 0.22.0: cd contracts/hana-signer && cargo near build non-reproducible-wasm --no-abi`;
}
