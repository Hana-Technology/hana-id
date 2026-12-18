// sui-package-diff (piece M5c), against the recorded mainnet answers (fixtures/sui-programs.json, replayed): Sodax's
// Sui package version 9 against the reviewed version 11. Both providers must agree; any failed or malformed read
// fails the run (exit 1) and compares nothing.
import { describe, expect, it } from 'vitest';
import { REVIEWED_PROGRAM_RECORD } from '../lib/reviewed-programs-record.ts';
import { SUI_CONNECTION_ORIGINAL, suiPackageDiffMain } from '../lib/sui-package-diff.ts';
import { SUI_GET_OBJECT } from '../lib/sui-program-read.ts';
import { type SuiTweak, askedOf, encodeObject, recordedHead, recordedObject, suiReplay } from './sui-programs-fixture.ts';

/** Sodax's Sui asset manager package version 9 (core's sodax-sui-deposits.json `packages.v9`) and the reviewed 11. */
const V9 = '0xe5f0bfc0dcb121b5130e05f6739b4d82431580ae8b0302640a022be0de771845';
const V11 = '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72';
const [MYSTEN, SUISCAN] = REVIEWED_PROGRAM_RECORD.networks.sui.providers.map((p) => new URL(p.url).origin) as [string, string];
const NOW_S = recordedHead(MYSTEN).timestampS;

async function diff(argv: string[], tweak?: SuiTweak) {
  const lines: string[] = [];
  const written: string[] = [];
  const code = await suiPackageDiffMain(argv, { transportOf: suiReplay(NOW_S, tweak).transportOf, log: (l) => lines.push(l), write: (p) => written.push(p) });
  return { code, lines, written };
}

describe('sui-package-diff', () => {
  it('version 9 against 11: per module, the linkage side by side, the deposit path, the commands to read both', async () => {
    const { code, lines, written } = await diff([V9, V11]);
    expect(code).toBe(0);
    const text = lines.join('\n');
    const v9 = recordedObject(MYSTEN, V9);
    const v11 = recordedObject(MYSTEN, V11);
    expect(text).toContain(`old ${V9}: version 9, digest ${v9.digest}`);
    expect(text).toContain(`new ${V11}: version 11, digest ${v11.digest}`);
    expect(text).toMatch(/ {2}asset_manager: changed {2}old adf08bb9\w+ \(\d+ bytes\) {2}new 1169a3d4\w+ \(3380 bytes\)/u);
    expect(text).toMatch(/ {2}transfer_msg: identical/u);
    expect(text).toContain('  asset_manager: DIFFERS: read the disassembly');
    expect(text).toContain('  transfer_msg: byte-identical');
    const connection = v11.linkage!.find((l) => l.original === SUI_CONNECTION_ORIGINAL)!;
    const was = v9.linkage!.find((l) => l.original === SUI_CONNECTION_ORIGINAL);
    expect(text).toContain(was?.upgraded === connection.upgraded ? `the connection package it sends through: the same (${connection.upgraded}, version ${connection.version})` : 'the connection package it sends through: DIFFERS');
    for (const l of v11.linkage!) expect(lines.some((x) => x.startsWith(`  ${l.original}: `) && x.includes(`-> ${l.upgraded} v${l.version}`))).toBe(true);
    expect(lines.filter((l) => l.startsWith('  sui move disassemble <dir>/'))).toHaveLength(4);
    expect(written).toEqual([]);
  });

  it('--out writes each module’s bytecode and prints the commands that read it', async () => {
    const { code, lines, written } = await diff([V9, V11, '--out', '/tmp/sui-diff']);
    expect(code).toBe(0);
    expect(written).toEqual([`/tmp/sui-diff/${V9}/asset_manager.mv`, `/tmp/sui-diff/${V9}/transfer_msg.mv`, `/tmp/sui-diff/${V11}/asset_manager.mv`, `/tmp/sui-diff/${V11}/transfer_msg.mv`]);
    for (const w of written) expect(lines).toContain(`  sui move disassemble ${w}`);
  });

  it('the providers disagreeing on a package, a malformed answer, or one not answering: exit 1, nothing compared', async () => {
    const changed: SuiTweak = (o, m, r) => {
      if (m !== SUI_GET_OBJECT || o !== SUISCAN || askedOf(r).id !== V11) return undefined;
      const p = recordedObject(o, V11);
      return encodeObject({ ...p, modules: p.modules!.map((x) => (x.name === 'asset_manager' ? { ...x, bytes: Uint8Array.from([...x.bytes, 0]) } : x)) });
    };
    const d = await diff([V9, V11], changed);
    expect(d.code).toBe(1);
    expect(d.lines.some((l) => l.startsWith(`FAIL ${V11}: the two providers disagree`))).toBe(true);
    expect(d.lines.some((l) => l.includes('identical'))).toBe(false);
    const bad = await diff([V9, V11], (o, m, r) => (m === SUI_GET_OBJECT && o === MYSTEN && askedOf(r).id === V9 ? new Uint8Array([1, 2, 3]) : undefined));
    expect(bad.code).toBe(1);
    expect(bad.lines.at(-1)).toMatch(/^FAILED: .*a missing answer is never "unchanged"/u);
    const down = await diff([V9, V11], (o) => (o === MYSTEN ? new Error('UNAVAILABLE') : undefined));
    expect(down.code).toBe(1);
  });

  it('needs two canonical package ids', async () => {
    await expect(diff([V9])).rejects.toThrow(/Name the old and the new package id/u);
    await expect(diff([V9, V11.toUpperCase()])).rejects.toThrow(/The new id must be a package id/u);
  });
});
