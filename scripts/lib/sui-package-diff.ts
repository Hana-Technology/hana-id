// sui-package-diff.ts's body (piece M5c): when Sodax upgrades its Sui package, what changed between the reviewed
// version and the new one. Read-only, on both of the record's Sui mainnet providers (lib/reviewed-programs-record.ts
// `networks.sui`), which must agree on each package: per module, the old and the new bytecode's sha256; the linkage
// tables side by side; and whether the deposit path's modules (`asset_manager`, `transfer_msg`) and the connection
// package it links to are byte-identical. It prints the commands that disassemble both versions with the `sui` CLI
// for a person to read (with `--out <dir>` it writes each module's bytecode there first).
//
// An aid for the re-review (docs/operations.md "When Sodax upgrades its Sui package"), never a verdict: a module's
// hash changes when any of its functions does, so equal hashes are rare and the disassembly is what is compared. Any
// read that fails, an answer out of shape, a chain other than the record's, or the two providers disagreeing is a
// failure (exit 1): a missing answer never reads as "unchanged".
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type SuiGrpcTransport, canonicalSuiAddress, grpcWebTransport } from '@hana-id/core/sui-preview';
import { CliError, parseCli } from './cli.ts';
import { PROGRAM_CHECK_BODY_LIMIT, PROGRAM_CHECK_TIMEOUT_MS, type SuiTransportOf, providerLabel } from './reviewed-programs-check.ts';
import { REVIEWED_PROGRAM_RECORD, type SuiNetworkRecord } from './reviewed-programs-record.ts';
import { type SuiObjectRead, readSuiHead, readSuiObject } from './sui-program-read.ts';

/** The deposit path's modules: what the short re-review reads (docs/operations.md). */
export const SUI_DEPOSIT_MODULES: readonly string[] = Object.freeze(['asset_manager', 'transfer_msg']);
/** The connection package's first id (Sodax's message layer on Sui): the linkage row the deposit sends through. */
export const SUI_CONNECTION_ORIGINAL = '0xf3b1e696a66d02cb776dc15aae73c68bc8f03adcb6ba0ec7f6332d9d90a6a3d2';

export const SUI_PACKAGE_DIFF_USAGE = `Usage: sui-package-diff.ts <old package id> <new package id> [--out <dir>]
  Read-only. Reads both Sui packages from both of the record's Sui mainnet providers (they must agree) and prints,
  per module, the old and new sha256; the linkage tables side by side; and whether asset_manager, transfer_msg and
  the linked connection package are byte-identical. With --out, writes each module's bytecode to
  <dir>/<package id>/<module>.mv and prints the \`sui move disassemble\` commands to read them. Exit 1 if a read
  fails or the providers disagree. An aid for the re-review: the note still cites the chain.`;

export interface SuiPackageDiff {
  lines: string[];
  failures: string[];
  /** Each module's bytecode, per package id, as both providers gave it (for --out). */
  modules: Record<string, { name: string; bytes: Uint8Array }[]>;
}

const same = (a: SuiObjectRead, b: SuiObjectRead): boolean =>
  a.digest === b.digest && a.version === b.version && JSON.stringify(a.modules?.map((m) => [m.name, m.sha256])) === JSON.stringify(b.modules?.map((m) => [m.name, m.sha256])) && JSON.stringify(a.linkage) === JSON.stringify(b.linkage);

/** Reads one package from both providers; null (with failures) unless both answered the same. */
async function bothAgree(out: SuiPackageDiff, live: readonly { t: SuiGrpcTransport; label: string }[], id: string): Promise<SuiObjectRead | null> {
  const reads: SuiObjectRead[] = [];
  for (const l of live) {
    try {
      const r = await readSuiObject(l.t, id, 'package', PROGRAM_CHECK_TIMEOUT_MS);
      if (r.owner.kind !== 'immutable') throw new Error(`owner ${r.owner.kind}, not a package`);
      reads.push(r);
    } catch (e) {
      out.failures.push(`${id} on ${l.label}: ${(e as Error).message}`);
    }
  }
  if (reads.length < 2) {
    if (out.failures.every((f) => !f.startsWith(id))) out.failures.push(`${id}: only ${reads.length} of the 2 providers answered`);
    return null;
  }
  if (!same(reads[0]!, reads[1]!)) {
    out.failures.push(`${id}: the two providers disagree (digest ${reads[0]!.digest} on ${live[0]!.label}, ${reads[1]!.digest} on ${live[1]!.label})`);
    return null;
  }
  return reads[0]!;
}

/** The diff of `oldId` and `newId` on the record's Sui network (or `net`). Never throws for what a provider answers. */
export async function suiPackageDiff(opts: { oldId: string; newId: string; transportOf: SuiTransportOf; net?: SuiNetworkRecord }): Promise<SuiPackageDiff> {
  const net = opts.net ?? REVIEWED_PROGRAM_RECORD.networks.sui;
  const out: SuiPackageDiff = { lines: [], failures: [], modules: {} };
  const live: { t: SuiGrpcTransport; label: string }[] = [];
  for (const p of net.providers) {
    const label = providerLabel(p.url);
    try {
      const t = opts.transportOf(p.url);
      const h = await readSuiHead(t, PROGRAM_CHECK_TIMEOUT_MS);
      if (h.chainId !== net.chainIdentifier) throw new Error(`on chain ${JSON.stringify(h.chainId)}, not ${net.name}`);
      live.push({ t, label });
    } catch (e) {
      out.failures.push(`${label}: ${(e as Error).message}`);
    }
  }
  if (live.length < 2) return out;
  const a = await bothAgree(out, live, opts.oldId);
  const b = await bothAgree(out, live, opts.newId);
  if (!a || !b) return out;
  out.modules[a.objectId] = a.modules!.map((m) => ({ name: m.name, bytes: m.bytes }));
  out.modules[b.objectId] = b.modules!.map((m) => ({ name: m.name, bytes: m.bytes }));
  out.lines.push(`old ${a.objectId}: version ${a.version}, digest ${a.digest}, published in ${a.previousTransaction}`);
  out.lines.push(`new ${b.objectId}: version ${b.version}, digest ${b.digest}, published in ${b.previousTransaction}`);
  out.lines.push('', 'Modules (sha256 of the bytecode):');
  const names = [...new Set([...a.modules!, ...b.modules!].map((m) => m.name))].sort();
  for (const n of names) {
    const o = a.modules!.find((m) => m.name === n);
    const w = b.modules!.find((m) => m.name === n);
    const state = !o ? 'added' : !w ? 'removed' : o.sha256 === w.sha256 ? 'identical' : 'changed';
    out.lines.push(`  ${n}: ${state}  old ${o?.sha256 ?? '-'} (${o?.bytes.length ?? 0} bytes)  new ${w?.sha256 ?? '-'} (${w?.bytes.length ?? 0} bytes)`);
  }
  out.lines.push('', 'Linkage (dependency: old -> new):');
  const deps = [...new Set([...a.linkage!, ...b.linkage!].map((l) => l.original))].sort();
  for (const d of deps) {
    const o = a.linkage!.find((l) => l.original === d);
    const w = b.linkage!.find((l) => l.original === d);
    const state = o && w && o.upgraded === w.upgraded && o.version === w.version ? 'unchanged' : 'CHANGED';
    out.lines.push(`  ${d}: ${o ? `${o.upgraded} v${o.version}` : '-'} -> ${w ? `${w.upgraded} v${w.version}` : '-'}  ${state}`);
  }
  out.lines.push('', 'The deposit path:');
  for (const n of SUI_DEPOSIT_MODULES) {
    const o = a.modules!.find((m) => m.name === n);
    const w = b.modules!.find((m) => m.name === n);
    out.lines.push(`  ${n}: ${o && w && o.sha256 === w.sha256 ? 'byte-identical' : 'DIFFERS: read the disassembly'}`);
  }
  const co = a.linkage!.find((l) => l.original === SUI_CONNECTION_ORIGINAL);
  const cw = b.linkage!.find((l) => l.original === SUI_CONNECTION_ORIGINAL);
  out.lines.push(`  the connection package it sends through: ${co && cw && co.upgraded === cw.upgraded ? `the same (${cw.upgraded}, version ${cw.version})` : `DIFFERS (${co?.upgraded ?? 'none'} -> ${cw?.upgraded ?? 'none'}): the full review`}`);
  return out;
}

const idArg = (v: string | undefined, what: string): string => {
  const id = v === undefined ? null : canonicalSuiAddress(v);
  if (id === null || id !== v) throw new CliError(`${what} must be a package id: 0x and 64 lowercase hex characters`);
  return id;
};

/** sui-package-diff.ts's body: 0 when both packages were read and agreed on, 1 otherwise. */
export async function suiPackageDiffMain(argv: readonly string[], deps: { fetch?: typeof fetch; log?: (line: string) => void; transportOf?: SuiTransportOf; write?: (path: string, bytes: Uint8Array) => void } = {}): Promise<number> {
  const args = parseCli(argv, { strings: ['out'] });
  if (args.positionals.length !== 2) throw new CliError('Name the old and the new package id');
  const oldId = idArg(args.positionals[0], 'The old id');
  const newId = idArg(args.positionals[1], 'The new id');
  const log = deps.log ?? ((l: string) => console.log(l));
  const fetchFn = deps.fetch ?? fetch;
  const r = await suiPackageDiff({ oldId, newId, transportOf: deps.transportOf ?? ((url) => grpcWebTransport(url, fetchFn, PROGRAM_CHECK_BODY_LIMIT)) });
  for (const l of r.lines) log(l);
  for (const f of r.failures) log(`FAIL ${f}`);
  if (r.failures.length > 0) {
    log(`FAILED: ${r.failures.length} problem${r.failures.length === 1 ? '' : 's'}: nothing compared (a missing answer is never "unchanged")`);
    return 1;
  }
  const dir = args.str('out');
  log('');
  log('To read the code (the sui CLI; nothing is sent):');
  for (const [id, mods] of Object.entries(r.modules)) {
    for (const m of mods) {
      const path = join(dir === undefined ? '<dir>' : resolve(dir), id, `${m.name}.mv`);
      if (dir !== undefined) {
        const write =
          deps.write ??
          ((p: string, b: Uint8Array) => {
            mkdirSync(join(p, '..'), { recursive: true });
            writeFileSync(p, b);
          });
        write(path, m.bytes);
      }
      log(`  sui move disassemble ${path}`);
    }
  }
  if (dir === undefined) log('  (run again with --out <dir> to write the bytecode first)');
  return 0;
}
