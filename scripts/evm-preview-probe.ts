// evm-preview-probe.ts --chain <id> --rpc <url> --rpc <url> [--record <dir>]
//
// A person's one-off check that two public endpoints support the EVM preview's simulation (D976). Simulates only: calls
// from the burn address, at most 1 wei moved in the simulation, nothing signed or sent. See lib/evm-preview-probe.ts and
// docs/operations.md "EVM transaction preview: the provider probe".
import { run } from './lib/cli.ts';
import { EVM_PREVIEW_PROBE_USAGE, evmPreviewProbeCli } from './lib/evm-preview-probe.ts';

run(async () => {
  process.exitCode = await evmPreviewProbeCli(process.argv.slice(2), (line) => console.log(line));
}, EVM_PREVIEW_PROBE_USAGE);
