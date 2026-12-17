// contract-test-only.ts's sourcesRead, run in a process of its own for contract-test-only.test.ts's real cargo checks:
// argv[2] is sourcesRead's options as JSON ({ crateDir, root, targetDir }); stdout is its answer as JSON (the files
// rustc read, or why they can't be known). The code path is the one deploy:all runs (realCargo's spawnSync and all);
// only the process differs. Why: those checks take a minute or more of synchronous cargo runs, and inside a vitest 3
// worker that long a block lets vitest's 60 s worker-to-main RPC time out ("[vitest-worker]: Timeout calling
// onTaskUpdate", an unhandled error that fails the run with every test passed). The test awaits this process instead,
// so its worker stays free to read the main process's replies.
import { sourcesRead } from '../lib/contract-test-only.ts';

const raw = process.argv[2];
if (raw === undefined) throw new Error('usage: sources-read-child.ts <sourcesRead options as JSON>');
const o = JSON.parse(raw) as { crateDir?: string; root?: string; targetDir?: string };
process.stdout.write(JSON.stringify(sourcesRead({ crateDir: o.crateDir, root: o.root, targetDir: o.targetDir })));
