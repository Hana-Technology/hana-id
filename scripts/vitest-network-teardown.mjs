// The workerd pools' network check (NETWORK_TEARDOWN in scripts/vitest-network.mjs, which says what and why): a
// vitest `globalSetup` entry, run in vitest's main process beside the outbound service. At the end of the run it fails
// the run (exit 1) when refuseOutbound refused anything, listing each URL (workerd can't name the test file).
import { refusals } from './vitest-network.mjs';

export default function setup() {
  refusals().length = 0;
  return () => {
    const list = refusals().splice(0);
    if (list.length === 0) return;
    const counts = new Map();
    for (const r of list) counts.set(r.what, (counts.get(r.what) ?? 0) + 1);
    console.error(`\nno live network in tests (scripts/vitest-network.mjs): the Workers made ${list.length} live call(s), each refused with a 502:`);
    for (const [what, n] of counts) console.error(`  ${n}× ${what}`);
    console.error('Answer each with a fake or a recording (a vi.spyOn(globalThis, "fetch") in the test, or a stub Worker). The run fails.\n');
    // A throw here is only logged by vitest ("error during close"); the exit code is what fails the run.
    process.exitCode = 1;
  };
}
