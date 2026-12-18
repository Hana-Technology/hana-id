// The console's Build and Check buttons (deploy console phase 3, piece P1; the Tech Lead's 2026-12-18 choice): they run
// contract:prepare and contract:verify in this process, through the same functions the terminal runs
// (scripts/lib/contract-upgrade.ts contractPrepare, contractVerify), with the console's log, onEvent, ask and
// interactive. The console has no contract logic of its own:
//
//   - Neither step uses a key or sends a transaction. The RPC they get has the reads they use only (READ_METHODS: no
//     send, no raw call), each with a 30 s limit, and refuses every read once Stop was pressed.
//   - Neither asks a question; the ask given answers none (a step that asked would stop), and `interactive` is false,
//     so a step that needs a terminal refuses as it does without one.
//   - Build runs cargo-near as the terminal does (the same checks before and after: cargoBuildWasmAsync), in a child of
//     its own process group with stdin closed and its output on the console's terminal. The page gets a progress line
//     now and then. Stop (or the console stopping) ends the build and any read still to come; a step past its last
//     read finishes.
//   - Check writes contract-verified.json through the lib's own code, as the terminal does.
// They run in the console's one run slot (./deploy.ts), with the deploy's lock and run record rules.
import { spawn } from 'node:child_process';
import { type UpgradeDeps, type UpgradeRpc, contractPrepare, contractVerify } from '@hana-id/scripts/lib/contract-upgrade.ts';
import { CONTRACT_DIR, cargoBuildWasmAsync } from '@hana-id/scripts/lib/deploy-run.ts';
import { NearRpc } from '@hana-id/scripts/lib/near.ts';
import type { OnEvent } from '@hana-id/scripts/lib/run-record.ts';
import { CONTRACT_KIND_COMMAND, type ContractKind } from './contract-kinds.ts';

export { CONTRACT_KIND_COMMAND, CONTRACT_KINDS, type ContractKind, isContractKind } from './contract-kinds.ts';

/** Why a read or the build ends after Stop. */
export const STOPPED = 'stopped from the deploy console';
/** What a send through the console's contract RPC says: Build and Check send nothing. */
export const NO_SEND = 'the deploy console\'s Build and Check send nothing';
/** How often the page gets a line while cargo builds. */
export const PROGRESS_MS = 15_000;
/** How long cargo's group has after SIGTERM before SIGKILL. */
export const KILL_GRACE_MS = 5_000;

/** The reads contract:prepare and contract:verify make (readChain, the passkey reads): the only RPC methods given. */
export const READ_METHODS = ['chainId', 'account', 'accessKeys', 'view', 'codeSize', 'blockTimeMs'] as const;
/** Each NEAR RPC request's limit in the console, so Stop never waits long on a read. */
export const RPC_TIMEOUT_MS = 30_000;

/** The NEAR RPC the console's steps read from: each request aborted after RPC_TIMEOUT_MS. */
export const consoleRpc = (url: string): NearRpc => new NearRpc(url, RPC_TIMEOUT_MS);

/**
 * The RPC the steps read through: an allow-list (READ_METHODS). Anything else (a send, a raw `call`, a property) is
 * refused, and every read is refused once `stopped`.
 */
export function stoppableRpc(rpc: UpgradeRpc, stopped: () => boolean): UpgradeRpc {
  return new Proxy(rpc, {
    get(target, key) {
      // Not a thenable, and nothing for inspection: only the reads are functions.
      if (key === 'then' || typeof key === 'symbol') return undefined;
      if (!(READ_METHODS as readonly (string | symbol)[]).includes(key)) return () => Promise.reject(new Error(key === 'sendTx' ? NO_SEND : `${NO_SEND}: ${String(key)} is not a read they use`));
      const v = Reflect.get(target, key) as unknown;
      if (typeof v !== 'function') return () => Promise.reject(new Error(`${String(key)} is not a read here`));
      return (...args: unknown[]) => {
        if (stopped()) return Promise.reject(new Error(STOPPED));
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/** Stops a child's whole process group (never this console's own, nor every process: pid 0 or 1). */
function killGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // already gone
  }
}

const minutes = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

export interface SpawnCargoOptions {
  /** The run's line for the page (a progress line now and then). */
  log: (line: string) => void;
  /** Given a function that stops the build now while it runs, and null once it ended. */
  onAbort: (abort: (() => void) | null) => void;
  progressMs?: number;
  graceMs?: number;
  now?: () => number;
  /** Where cargo's output goes (default: the console's terminal). */
  out?: NodeJS.WritableStream;
  err?: NodeJS.WritableStream;
  /** The program (default cargo; tests run node). */
  program?: string;
  cwd?: string;
}

/**
 * Runs `cargo <args>` for the console: stdin closed, in a process group of its own (Stop ends cargo and every rustc it
 * started), its output on the console's terminal (as in a terminal run; never on the page). Resolves with its exit
 * status, or null when a signal ended it.
 */
export function spawnCargo(args: readonly string[], env: NodeJS.ProcessEnv, o: SpawnCargoOptions): Promise<number | null> {
  const now = o.now ?? Date.now;
  return new Promise((resolve) => {
    const started = now();
    const child = spawn(o.program ?? 'cargo', [...args], { cwd: o.cwd ?? CONTRACT_DIR, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const pid = child.pid;
    let compiled = 0;
    let carry = '';
    const count = (b: Buffer) => {
      const text = carry + b.toString('utf8');
      const lines = text.split('\n');
      carry = lines.pop() ?? '';
      for (const l of lines) if (/^\s*Compiling /u.test(l)) compiled++;
    };
    child.stdout!.on('data', (b: Buffer) => {
      (o.out ?? process.stdout).write(b);
      count(b);
    });
    child.stderr!.on('data', (b: Buffer) => {
      (o.err ?? process.stderr).write(b);
      count(b);
    });
    const timer = setInterval(() => o.log(`  building: ${minutes(now() - started)} so far, ${compiled} crate${compiled === 1 ? '' : 's'} compiled`), o.progressMs ?? PROGRESS_MS);
    let hard: NodeJS.Timeout | undefined;
    const killNow = () => killGroup(pid, 'SIGKILL');
    // The console exiting (a second Ctrl-C) takes the build with it.
    process.on('exit', killNow);
    o.onAbort(() => {
      killGroup(pid, 'SIGTERM');
      hard ??= setTimeout(killNow, o.graceMs ?? KILL_GRACE_MS);
      hard.unref();
    });
    let settled = false;
    const end = (status: number | null) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      process.off('exit', killNow);
      o.onAbort(null);
      // cargo is gone; anything it left in its group goes with it.
      killGroup(pid, 'SIGKILL');
      if (hard) clearTimeout(hard);
      resolve(status);
    };
    child.on('error', (e) => {
      o.log(`  could not start ${o.program ?? 'cargo'}: ${e.message}`);
      end(127);
    });
    // On exit, not close: a process cargo started that still holds the pipes can't keep this waiting. The group is
    // killed in end().
    child.on('exit', (code) => end(code));
  });
}

export interface ContractRunContext {
  log: (line: string) => void;
  onEvent: OnEvent;
  /** Stop was pressed, or the console is stopping. */
  stopped: () => boolean;
  /** Given a function that stops the build now while it runs, and null once it ended. */
  onAbort: (abort: (() => void) | null) => void;
}

export interface ContractRunDeps {
  prepare?: typeof contractPrepare;
  verify?: typeof contractVerify;
  /** Stand-ins for tests, merged into the step's deps (its rpc is still wrapped by stoppableRpc). */
  extra?: UpgradeDeps;
  /** Runs cargo (default spawnCargo). */
  spawnCargo?: typeof spawnCargo;
  /** `cargo near --version`'s output (default: run it). */
  cargoVersion?: () => string | null;
  /** Where cargo-near writes the wasm (default deploy-run's BUILT_WASM). */
  wasm?: string;
  progressMs?: number;
}

/** Runs contract:prepare (Build) or contract:verify (Check) on `env` for the console; resolves with its exit code. */
export async function runContractStep(kind: ContractKind, env: string, ctx: ContractRunContext, deps: ContractRunDeps = {}): Promise<number> {
  const extra = deps.extra ?? {};
  const rpcOf = extra.rpc ?? consoleRpc;
  const build = async (log: (line: string) => void): Promise<string> => {
    if (ctx.stopped()) throw new Error(STOPPED);
    const run = (args: readonly string[], e: NodeJS.ProcessEnv) => (deps.spawnCargo ?? spawnCargo)(args, e, { log, onAbort: ctx.onAbort, ...(deps.progressMs ? { progressMs: deps.progressMs } : {}) });
    let wasm: string;
    try {
      wasm = await cargoBuildWasmAsync(log, { run, ...(deps.wasm ? { wasm: deps.wasm } : {}) }, ...(deps.cargoVersion ? [deps.cargoVersion] : []));
    } catch (e) {
      // A build Stop ended says so, not "exit null".
      throw ctx.stopped() ? new Error(STOPPED) : e;
    }
    if (ctx.stopped()) throw new Error(STOPPED);
    return wasm;
  };
  const upgradeDeps: UpgradeDeps = {
    build,
    ...extra,
    log: ctx.log,
    onEvent: ctx.onEvent,
    // Neither step asks; were one to, no answer comes from the page, and the step stops.
    interactive: () => false,
    ask: async () => {
      ctx.log(`deploy console: ${CONTRACT_KIND_COMMAND[kind]} asked a question; the console answers none here, so the step stops.`);
      return '';
    },
    rpc: (url) => stoppableRpc(rpcOf(url), ctx.stopped),
  };
  const argv = [env];
  return kind === 'contract-prepare' ? (deps.prepare ?? contractPrepare)(argv, upgradeDeps) : (deps.verify ?? contractVerify)(argv, upgradeDeps);
}
