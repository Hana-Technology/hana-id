// A minimal wasm module for the deploy tests: a type section, an import section naming `imports` (each a function of
// type () -> ()), and a custom section holding `tag` so two fixtures get different code hashes. It parses as wasm; it
// does nothing.
import { REQUIRED_SIGNER_IMPORTS } from '../lib/wasm-imports.ts';

export function leb(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

export const str = (s: string): number[] => {
  const b = [...new TextEncoder().encode(s)];
  return [...leb(b.length), ...b];
};
export const section = (id: number, body: number[]): number[] => [id, ...leb(body.length), ...body];

export function fakeWasm(tag: string, imports: readonly string[] = REQUIRED_SIGNER_IMPORTS, padTo = 0): Buffer {
  const types = section(1, [1, 0x60, 0, 0]);
  const entries = imports.flatMap((i) => {
    const [module, field] = i.split('.') as [string, string];
    return [...str(module), ...str(field), 0, 0];
  });
  const importSection = section(2, [...leb(imports.length), ...entries]);
  const custom = section(0, [...str('hana-test'), ...new TextEncoder().encode(tag)]);
  const bytes = [0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...types, ...importSection, ...custom];
  if (bytes.length < padTo) bytes.push(...section(0, [...str('pad'), ...new Array(Math.max(0, padTo - bytes.length - 8)).fill(0)]));
  return Buffer.from(bytes);
}

/** A wasm with the imports a cargo-near build of hana-signer has. */
export const fakeSignerWasm = (tag: string, padTo = 0): Buffer => fakeWasm(tag, [...REQUIRED_SIGNER_IMPORTS, 'env.log_utf8'], padTo);

/** One function import entry (`module.field`, type 0). */
export const importEntry = (i: string): number[] => {
  const [module, field] = i.split('.') as [string, string];
  return [...str(module), ...str(field), 0, 0];
};

/** The wasm header (version 1), then `sections` as given. */
export const wasmOf = (...sections: number[][]): Buffer => Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()]);
