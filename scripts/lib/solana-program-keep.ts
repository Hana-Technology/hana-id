// solana-program-keep.ts <program> --out <file> (piece M6c). Read-only: downloads one upgradeable Solana program's code
// from both of the record's Solana mainnet providers, prints its program-data address, last-deploy slot, upgrade
// authority, size and the sha256 of its code (every byte after the loader's 45-byte head, as the record's `codeSha256`),
// says whether that is the record's, and writes the code to <file>.
//
// Why keep it: after an upgrade the old code is gone from the chain's state, so a re-review can only compare the new
// code with the reviewed one if the reviewed bytes were kept. The Tech Lead keeps the file with the review evidence,
// outside the repository (public bytes; the review note cites the hash). docs/operations.md "When Sodax upgrades a
// Solana program". Nothing signs, nothing is sent; the file is never overwritten.
import { CliError, parseCli } from './cli.ts';
import { ProgramReadError, type ProgramIo, ProviderDownError, providerLabel, realPause } from './program-rpc.ts';
import { REVIEWED_PROGRAM_RECORD, type ReviewedProgramRecord, type SolanaProgramRecord } from './reviewed-programs-record.ts';
import { programAccountData, programDataOf, readSolanaAccount, readSolanaHead, solanaKey, solanaProgramDataOf } from './solana-program-read.ts';

export const SOLANA_PROGRAM_KEEP_USAGE = `Usage: solana-program-keep.ts <program> --out <file>
  Read-only. Downloads the program's code (its program-data account after the 45-byte head) from both of the record's
  Solana mainnet providers, which must agree; prints the program-data address, the last-deploy slot, the upgrade
  authority, the size and the code's sha256, and whether that is what the record (scripts/lib/reviewed-programs-record.ts)
  holds; writes the code to <file> (never over an existing file). Keep the file with the review evidence, outside
  the repository. Exit 0 when written, 1 when the providers disagree or the answer is out of shape, 2 when a provider
  didn't answer.`;

export interface SolanaProgramKeepDeps {
  fetch?: typeof fetch;
  log?: (line: string) => void;
  pause?: (ms: number) => Promise<void>;
  record?: ReviewedProgramRecord;
  exists: (path: string) => boolean;
  write: (path: string, bytes: Uint8Array) => void;
}

/** The keep tool's body: 0 written, 1 disagreement or a bad answer, 2 a provider down (ProviderDownError). */
export async function solanaProgramKeepMain(argv: readonly string[], deps: SolanaProgramKeepDeps): Promise<number> {
  const log = deps.log ?? ((l: string) => console.log(l));
  try {
    return await keep(argv, deps, log);
  } catch (e) {
    if (e instanceof ProviderDownError) {
      log(`UNAVAILABLE ${e.message}: nothing written; run it again later`);
      return 2;
    }
    if (e instanceof ProgramReadError) {
      log(`FAIL ${e.message}: nothing written`);
      return 1;
    }
    throw e;
  }
}

async function keep(argv: readonly string[], deps: SolanaProgramKeepDeps, log: (line: string) => void): Promise<number> {
  const args = parseCli(argv, { strings: ['out'] });
  if (args.positionals.length !== 1) throw new CliError('Name one program');
  const program = args.positionals[0]!;
  const out = args.required('out');
  try {
    solanaKey(program);
  } catch {
    throw new CliError(`${program} is not a Solana address`);
  }
  if (deps.exists(out)) throw new CliError(`${out} exists: the keep tool never overwrites a kept copy`);
  const record = deps.record ?? REVIEWED_PROGRAM_RECORD;
  const net = Object.values(record.networks).find((n) => n.kind === 'solana');
  if (net?.kind !== 'solana') throw new CliError('the record has no Solana network');
  const io: ProgramIo = { fetch: deps.fetch ?? fetch, pause: deps.pause ?? realPause };
  const programData = solanaProgramDataOf(program);
  const reads = [];
  for (const p of net.providers) {
    const label = providerLabel(p.url);
    const head = await readSolanaHead(io, p.url);
    if (head.genesisHash !== net.genesisHash) {
      log(`FAIL ${label} is on the chain of genesis ${head.genesisHash}, not ${net.name}`);
      return 1;
    }
    const pa = await readSolanaAccount(io, p.url, program);
    const named = programAccountData(pa.account, program);
    if (named !== programData) {
      log(`FAIL ${program} names its code at ${named} on ${label}, but its program data derives to ${programData}`);
      return 1;
    }
    const pd = await readSolanaAccount(io, p.url, programData);
    const d = programDataOf(pd.account, programData);
    log(`  ${label} at slot ${pd.slot}: program data ${programData}, last deployed in slot ${d.lastDeploySlot}, upgrade authority ${d.upgradeAuthority ?? 'none (frozen)'}, ${d.size} bytes (code ${d.code.length}), code sha256 ${d.codeSha256}`);
    reads.push({ label, d });
  }
  const [a, b] = reads as [(typeof reads)[number], (typeof reads)[number]];
  if (a.d.codeSha256 !== b.d.codeSha256 || a.d.head !== b.d.head || a.d.size !== b.d.size) {
    log(`FAIL the two providers disagree (${a.label}: slot ${a.d.lastDeploySlot}, ${a.d.codeSha256}; ${b.label}: slot ${b.d.lastDeploySlot}, ${b.d.codeSha256}): nothing written; run it again`);
    return 1;
  }
  const recorded = record.programs.find((p): p is SolanaProgramRecord => p.kind === 'solana-program' && p.program === program);
  log(
    recorded === undefined
      ? `  not in the record: no reviewed hash to compare with`
      : recorded.codeSha256 === a.d.codeSha256 && recorded.lastDeploySlot === a.d.lastDeploySlot
        ? `  the record's ${recorded.id}: the same code (last deployed in slot ${recorded.lastDeploySlot})`
        : `  the record's ${recorded.id} holds other code (last deployed in slot ${recorded.lastDeploySlot}, sha256 ${recorded.codeSha256}): this is new code, not the reviewed copy`,
  );
  deps.write(out, a.d.code);
  log(`sha256 ${a.d.codeSha256}  ${out} (${a.d.code.length} bytes written)`);
  return 0;
}
