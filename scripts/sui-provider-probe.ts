// sui-provider-probe.ts [--network testnet|mainnet] --grpc <url> --grpc <url> --origin <authOrigin> [--from <address>] [--to <address>] [--record <dir>]
//
// A person's one-off check that two public Sui gRPC-web endpoints (testnet, or mainnet with --network mainnet) answer the approval window's test run (Sui
// phase 2, D1112). Read-only: no key, no account, nothing signed or sent. See lib/sui-provider-probe.ts and
// docs/operations.md "Sui test run: the provider probe".
import { run } from './lib/cli.ts';
import { SUI_PROVIDER_PROBE_USAGE, suiProviderProbeCli } from './lib/sui-provider-probe.ts';

run(async () => {
  process.exitCode = await suiProviderProbeCli(process.argv.slice(2), (line) => console.log(line));
}, SUI_PROVIDER_PROBE_USAGE);
