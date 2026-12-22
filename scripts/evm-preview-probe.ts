// evm-preview-probe.ts --chain <id> --rpc <url> --rpc <url> [--record <dir>]
//
// A person's one-off check that two public endpoints support the EVM preview's simulation (D976). Simulates only,
// nothing is signed or sent: calls from the burn address (at most 1 wei moved), and up to 4 recent real transfers again,
// each from its own sender at its own value. See lib/evm-preview-probe.ts and docs/operations.md "EVM transaction
// preview: the provider probe".
import { run } from './lib/cli.ts';
import { EVM_PREVIEW_PROBE_USAGE, evmPreviewProbeCli } from './lib/evm-preview-probe.ts';

run(async () => {
  process.exitCode = await evmPreviewProbeCli(process.argv.slice(2), (line) => console.log(line));
}, EVM_PREVIEW_PROBE_USAGE);
