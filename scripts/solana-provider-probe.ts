// solana-provider-probe.ts [--network devnet|mainnet] --rpc <url> --rpc <url> --origin <authOrigin> [--from <address> --to <address>] [--record <dir>]
//
// A person's one-off check that two public Solana endpoints (devnet, or mainnet with --network mainnet) answer the approval window's test run (D1104).
// Read-only: no key, nothing signed or sent. See lib/solana-provider-probe.ts and docs/operations.md "Solana test run:
// the provider probe".
import { run } from './lib/cli.ts';
import { SOLANA_PROVIDER_PROBE_USAGE, solanaProviderProbeCli } from './lib/solana-provider-probe.ts';

run(async () => {
  process.exitCode = await solanaProviderProbeCli(process.argv.slice(2), (line) => console.log(line));
}, SOLANA_PROVIDER_PROBE_USAGE);
