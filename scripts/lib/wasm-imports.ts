// The host functions a contract wasm imports, read from its import section (no compiling, no validation: only the
// module header and the sections' lengths are trusted).
//
// Why deploy-contract reads them: from near-sdk 5.27.0 on, near-sdk calls NEAR's host functions for hashing and for panics only
// when built with `--cfg near`, which cargo-near sets. A plain `cargo build --target wasm32-unknown-unknown` of
// hana-signer still compiles, but with near-sdk's pure-Rust fallbacks, "not for on-chain use": no `sha256` or
// `panic_utf8` import, and a panic becomes an `unreachable` trap that loses its message. Such a wasm must never be
// deployed (D966).

/** The imports a hana-signer wasm built by cargo-near always has, and a plain cargo build of near-sdk 5.27.0 or later lacks. */
export const REQUIRED_SIGNER_IMPORTS = ['env.panic_utf8', 'env.sha256'] as const;

/** Reads an unsigned LEB128 at `at.i`, never past `end`. */
function leb(bytes: Uint8Array, at: { i: number }, end: number): number {
  let result = 0;
  let shift = 0;
  for (;;) {
    if (at.i >= end) throw new Error('truncated wasm');
    const b = bytes[at.i++]!;
    result += (b & 0x7f) * 2 ** shift;
    if (b < 0x80) return result;
    shift += 7;
    if (shift > 35) throw new Error('bad LEB128 in wasm');
  }
}

function name(bytes: Uint8Array, at: { i: number }, end: number): string {
  const n = leb(bytes, at, end);
  if (at.i + n > end) throw new Error('truncated wasm');
  const s = new TextDecoder().decode(bytes.subarray(at.i, at.i + n));
  at.i += n;
  return s;
}

function byte(bytes: Uint8Array, at: { i: number }, end: number): number {
  if (at.i >= end) throw new Error('truncated wasm');
  return bytes[at.i++]!;
}

/**
 * `module.field` of every function import, in order. Throws unless the header is wasm version 1 and the import section
 * (at most one) holds exactly the entries it declares, read within its own length.
 */
export function wasmFunctionImports(bytes: Uint8Array): string[] {
  if (bytes.length < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new Error('not a wasm module');
  if (bytes[4] !== 0x01 || bytes[5] !== 0x00 || bytes[6] !== 0x00 || bytes[7] !== 0x00) throw new Error('not wasm version 1');
  const at = { i: 8 };
  const imports: string[] = [];
  let seenImports = false;
  while (at.i < bytes.length) {
    const id = bytes[at.i++]!;
    const size = leb(bytes, at, bytes.length);
    const end = at.i + size;
    if (end > bytes.length) throw new Error('truncated wasm');
    if (id === 2) {
      if (seenImports) throw new Error('more than one import section');
      seenImports = true;
      const count = leb(bytes, at, end);
      for (let k = 0; k < count; k++) {
        const module = name(bytes, at, end);
        const field = name(bytes, at, end);
        const kind = byte(bytes, at, end);
        if (kind === 0) {
          leb(bytes, at, end);
          imports.push(`${module}.${field}`);
        } else if (kind === 2) {
          const flags = byte(bytes, at, end);
          leb(bytes, at, end);
          if (flags & 1) leb(bytes, at, end);
        } else {
          throw new Error(`unexpected import kind ${kind} in wasm`);
        }
      }
      if (at.i !== end) throw new Error('import section length does not match its entries');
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
  return `it does not import ${missing.join(' and ')}: it was not built by cargo-near (a plain cargo build of near-sdk 5.27.0 or later uses pure-Rust fallbacks that are not for on-chain use). Build it with cargo-near 0.22.0: cd contracts/hana-signer && cargo near build non-reproducible-wasm --no-abi`;
}
