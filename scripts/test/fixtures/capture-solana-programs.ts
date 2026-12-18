// Records the upgrade watch's Solana fixture (piece M6c), by hand and once: `pnpm exec tsx test/fixtures/capture-solana-programs.ts`
// from scripts/. Read-only: getGenesisHash, getSlot, getBlockTime and getMultipleAccounts (finalized) on Solana
// mainnet's two recorded providers (PublicNode and the Solana Foundation), for every account the record watches. Public
// chain data only: no key, no account of ours. Writes solana-programs.json beside this file: per provider, its head and
// each account (owner, executable, data as base64), except that a program-data account keeps only its 45-byte head, its
// size and its code's sha256 (the code is over a megabyte; the tests write stand-in code of the same size, and their
// record copy names its hash). The tests replay it; they never ask the network.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEWED_PROGRAM_RECORD } from '../../lib/reviewed-programs-record.ts';
import { realPause } from '../../lib/program-rpc.ts';
import { SOLANA_PROGRAM_DATA_HEAD_BYTES, programDataOf, readSolanaAccounts, readSolanaHead } from '../../lib/solana-program-read.ts';

const io = { fetch, pause: realPause };
const programs = REVIEWED_PROGRAM_RECORD.programs;
const addresses = [...new Set(programs.flatMap((p) => (p.kind === 'solana-program' ? [p.program, p.programData] : p.kind === 'solana-account' ? [p.address] : p.kind === 'solana-squads' ? [p.multisig] : [])))];
const programData = new Set(programs.flatMap((p) => (p.kind === 'solana-program' ? [p.programData] : [])));
const providers: Record<string, unknown> = {};
for (const p of REVIEWED_PROGRAM_RECORD.networks.solana.providers) {
  const origin = new URL(p.url).origin;
  const head = await readSolanaHead(io, p.url);
  const r = await readSolanaAccounts(io, p.url, addresses, head.slot);
  const accounts: Record<string, unknown> = {};
  addresses.forEach((a, i) => {
    const acc = r.accounts[i];
    if (!acc) throw new Error(`${origin}: no account ${a}`);
    if (programData.has(a)) {
      const d = programDataOf(acc, a);
      accounts[a] = { owner: acc.owner, executable: acc.executable, head: Buffer.from(acc.data.subarray(0, SOLANA_PROGRAM_DATA_HEAD_BYTES)).toString('base64'), size: d.size, codeSha256: d.codeSha256 };
    } else accounts[a] = { owner: acc.owner, executable: acc.executable, data: Buffer.from(acc.data).toString('base64') };
  });
  providers[origin] = { genesisHash: head.genesisHash, slot: r.slot, blockTime: head.blockTime, accounts };
  console.log(`${origin}: slot ${r.slot}, ${addresses.length} accounts`);
}
writeFileSync(join(import.meta.dirname, 'solana-programs.json'), `${JSON.stringify({ recordedAt: new Date().toISOString(), providers }, null, 1)}\n`);
