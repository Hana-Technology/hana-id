// solana-program-keep.ts <program> --out <file>
//
// Read-only (piece M6c): downloads one Solana program's code from both of the record's Solana mainnet providers, prints
// its sha256 and writes it to <file>, so the reviewed code can be compared after an upgrade replaces it on chain
// (docs/operations.md "When Sodax upgrades a Solana program"). See lib/solana-program-keep.ts.
import { existsSync, writeFileSync } from 'node:fs';
import { run } from './lib/cli.ts';
import { SOLANA_PROGRAM_KEEP_USAGE, solanaProgramKeepMain } from './lib/solana-program-keep.ts';

run(async () => {
  process.exitCode = await solanaProgramKeepMain(process.argv.slice(2), { exists: existsSync, write: (path, bytes) => writeFileSync(path, bytes, { flag: 'wx' }) });
}, SOLANA_PROGRAM_KEEP_USAGE);
