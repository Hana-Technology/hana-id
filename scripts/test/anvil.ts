// A local anvil for the EVM deploy tests (D849): `anvil --hardfork prague` on a port of 127.0.0.1 it picks itself, started inside
// the test and stopped after it. Nothing here talks to a public network. Foundry is optional, as for verify's `evm`
// step: without `anvil` and `cast` on the PATH the tests that need them skip and say why.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runs = (tool: string) => spawnSync(tool, ['--version'], { stdio: 'ignore' }).status === 0;

/** Why the anvil tests can't run here, or null. */
export const FOUNDRY_MISSING: string | null = runs('anvil') && runs('cast') ? null : 'Foundry not installed (no `anvil`/`cast` on PATH; contracts/evm-delegate/README.md): the anvil tests are skipped';

export interface Anvil {
  url: string;
  /** The anvil process (for a synchronous kill when the test runner exits early). */
  pid: number | undefined;
  rpc: <T = unknown>(method: string, params?: unknown[]) => Promise<T>;
  stop: () => Promise<void>;
}

/**
 * Starts anvil (Prague) on a port it picks itself (`--port 0`), learns the port from anvil's own "Listening on" line,
 * and waits until that port answers eth_chainId with our chain. `args`: further anvil flags (e.g. `--base-fee`,
 * `--slots-in-an-epoch`).
 *
 * The first version chose a free port first and started anvil on it: between the two another anvil could take the
 * port, ours then failed to bind, and the readiness check got its answer from the other one (same chain id) and handed
 * it back as ours (the re-review of PR 230: two lanes or two tests at once). A port anvil reports after binding it can't
 * be someone else's.
 */
export async function startAnvil(opts: { chainId?: number; noCreate2Deployer?: boolean; args?: readonly string[] } = {}): Promise<Anvil> {
  // Not --silent: the "Listening on" line is what tells the port. Every other line is drained and dropped (anvil also
  // prints its published development accounts: public test keys, never funded anywhere real).
  const args = ['--hardfork', 'prague', '--host', '127.0.0.1', '--port', '0', ...(opts.chainId ? ['--chain-id', String(opts.chainId)] : []), ...(opts.noCreate2Deployer ? ['--disable-default-create2-deployer'] : []), ...(opts.args ?? [])];
  const child: ChildProcess = spawn('anvil', args, { stdio: ['ignore', 'pipe', 'ignore'] });
  const port = await new Promise<number>((resolve, reject) => {
    let seen = '';
    let done = false;
    const finish = (e: Error | null, p = 0) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off('exit', exited);
      child.off('error', finish);
      if (e) {
        child.kill('SIGKILL');
        reject(e);
      } else resolve(p);
    };
    const exited = (code: number | null) => finish(new Error(`anvil exited (${code}) before listening`));
    const timer = setTimeout(() => finish(new Error('anvil did not say which port it listens on')), 15_000);
    child.once('exit', exited);
    child.once('error', finish);
    // Read until the line, then keep draining (a full pipe would stall anvil).
    child.stdout?.on('data', (chunk: Buffer) => {
      if (done) return;
      seen += chunk.toString('utf8');
      const m = /Listening on 127\.0\.0\.1:(\d+)/u.exec(seen);
      if (m) finish(null, Number(m[1]));
      else if (seen.length > 1_000_000) finish(new Error('anvil said too much before listening'));
    });
  });
  const url = `http://127.0.0.1:${port}`;
  let id = 0;
  const rpc = async <T,>(method: string, params: unknown[] = []): Promise<T> => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const body = (await res.json()) as { result?: T; error?: { message: string } };
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result as T;
  };
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`anvil exited (${child.exitCode}) on port ${port}`);
    try {
      const chain = await rpc<string>('eth_chainId');
      if (Number(chain) !== (opts.chainId ?? 31337)) throw new Error('not our anvil');
      break;
    } catch {
      if (Date.now() > deadline || child.exitCode !== null) {
        child.kill('SIGKILL');
        throw new Error(`anvil did not start on port ${port}`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      child.kill('SIGTERM');
    });
  return { url, pid: child.pid, rpc, stop };
}

/** anvil's published development mnemonic (its default accounts: public test keys, never funded anywhere real). */
export const ANVIL_TEST_MNEMONIC = 'test test test test test test test test test test test junk';
/** Its first account, funded with 10 000 test ETH on every anvil. */
export const ANVIL_DEV_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

/**
 * A temporary Foundry keystore (in `root`, the test file's own temp directory) holding anvil's first development
 * account, as `cast wallet import` makes one. Returns
 * the keystore's directory, its name and its (throwaway) password.
 */
export function devKeystore(root: string): { dir: string; name: string; password: string } {
  const dir = mkdtempSync(join(root, 'keystore-'));
  const name = 'hana-test-deployer';
  const password = `test-only-${Math.random().toString(36).slice(2)}`;
  const r = spawnSync('cast', ['wallet', 'import', name, '--mnemonic', ANVIL_TEST_MNEMONIC, '--mnemonic-index', '0', '--keystore-dir', dir, '--unsafe-password', password], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`cast wallet import failed: ${r.stderr}`);
  return { dir, name, password };
}
