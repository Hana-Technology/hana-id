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
import { homedir } from 'node:os';
import { type Manifest, repoRoot } from '@hana-id/env';
import { type ShownTx, type UpgradeDeps, type UpgradeRpc, contractApprove, contractExecute, contractPrepare, contractPropose, contractVerify, openUpgradeProposals, readChain } from '@hana-id/scripts/lib/contract-upgrade.ts';
import { CONTRACT_DIR, cargoBuildWasmAsync } from '@hana-id/scripts/lib/deploy-run.ts';
import { NearRpc, codeHashOf, formatNear } from '@hana-id/scripts/lib/near.ts';
import { type OnEvent, redact } from '@hana-id/scripts/lib/run-record.ts';
import { NothingSent, type TxPlan } from '@hana-id/scripts/lib/tx-plan.ts';
import { CONTRACT_KIND_COMMAND, type ContractKind, SIGN_KIND_STEP, type SignKind } from './contract-kinds.ts';
import { BASE58_HASH, type Look, type PendingCheck, type SendState } from './pending-check.ts';
import { SANDBOX_ONLY, chainGate, committedProblem, isTestnetAccount, signGate, txGate } from './sign-gate.ts';

export { CONTRACT_KIND_COMMAND, CONTRACT_KINDS, type ContractKind, isContractKind, SIGN_KINDS, type SignKind, isSignKind } from './contract-kinds.ts';
export { type Look, type PendingCheck, type SendState, parsePendingCheck, SETTLE_LOOKS, SETTLE_NOT_SENT_MS, settleLook } from './pending-check.ts';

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

// ---- Propose, Approve and Execute: the steps that sign (on only in a console started with --sign) ----
//
// They run contract:propose, contract:approve and contract:execute in this process, through the library's own steps
// (contractPropose, contractApprove, contractExecute), asked for the transaction's code (`confirmWith: 'code'`): no
// second signing path. Around them, the console adds:
//
//   - its own sandbox gate (./sign-gate.ts) before the step starts: no key path is touched for an env it refuses;
//   - the plan on the page: the library's frozen plan, its code and the key file's path (never a key), next to the
//     code box; the person types the code, and the step sends once;
//   - one send per run: the RPC given to the step passes one sendTx, only for the plan shown (each action's method,
//     argument bytes or the wasm's hash, gas and deposit), only after the gate passes again and both providers say
//     testnet again; a second is refused before it is built;
//   - how the send ended: "Sent." (the RPC answered with the transaction), "Not sent." (no transaction was signed, or
//     it was checked and is nowhere), or "Not sure yet" (signed, no clear answer). Then the transaction is looked up
//     by its hash, its effect read and the key's nonce compared, on both providers (`rpc` and `rpcFallback`), until
//     it is settled (./deploy.ts keeps the check, and saves it, until then).
//
// The step reads the key file's public key for its plan, and the key itself inside the send: only on a person's press.

/** What the page is shown of the transaction before the code box ("What is signed"): public values only. */
export interface SignView {
  /** The code to type. */
  code: string;
  signedBy: string;
  /** The public key (never the key) and the key file's path. */
  key: string;
  keyFile: string;
  to: string;
  call: string;
  /** The arguments as JSON text, or the code's hash for Execute's wasm. */
  args: string;
  deposit: string;
  gas: string;
}

export interface SignRunResult {
  exit: number;
  send: SendState;
  /** Set when `send` is 'unsure'. */
  check: PendingCheck | null;
}

/** What the page gives a signing step: the member (Propose, Approve) and the proposal (Approve), checked by the step. */
export interface SignInput {
  member?: string;
  proposal?: number;
}

export interface SignRunContext {
  log: (line: string) => void;
  onEvent: OnEvent;
  /** Asks the page: resolves with what was typed ('' for none). `code` is the plan's. */
  ask: (question: string, code: string) => Promise<string>;
  /** The plan the page shows, before the question. */
  onPlan: (v: SignView) => void;
}

/** A provider the unclear-send check reads: the step's reads, an access key's nonce, and a transaction by hash. */
export type CheckRpc = Pick<UpgradeRpc, 'chainId' | 'account' | 'accessKeys' | 'view' | 'codeSize' | 'blockTimeMs'> & {
  accessKey: (account: string, publicKey: string) => Promise<{ nonce: number | string } | null>;
  /** true: the provider knows the transaction; false: it answered that it doesn't; throws when it gave no answer. */
  txKnown: (hash: string, sender: string) => Promise<boolean>;
};

export interface SignRunDeps {
  propose?: typeof contractPropose;
  approve?: typeof contractApprove;
  execute?: typeof contractExecute;
  /** Stand-ins for tests, merged into the step's deps (its rpc is still wrapped: one send, the gate). */
  extra?: UpgradeDeps;
  /** envs/<env>.json's text for the gate (default: the file). */
  readManifestText?: (env: string) => string | null;
  /** HEAD's envs/<env>.json (default: git show): the manifest must be the committed one. */
  committedManifest?: (env: string) => string | null;
  /** The providers the unclear-send check reads (default: consoleRpc with a status read by hash). */
  checkRpc?: (url: string) => CheckRpc;
  now?: () => number;
}

/** The transaction hash in a send's error: a 32-byte base58 hash after "transaction" (NearRpc names it after signing). */
export function hashInError(message: string): string | null {
  const m = /\b[Tt]ransaction ([1-9A-HJ-NP-Za-km-z]{43,44})(?=[:\s.]|$)/u.exec(message);
  return m ? m[1]! : null;
}

const shownPath = (p: string): string => (p.startsWith(`${repoRoot}/`) ? p.slice(repoRoot.length + 1) : p.startsWith(`${homedir()}/`) ? `~${p.slice(homedir().length)}` : p);
const tgas = (gas: string): string => {
  const g = BigInt(gas);
  return g % 1_000_000_000_000n === 0n ? `${g / 1_000_000_000_000n} Tgas` : `${gas} gas`;
};

/**
 * A public key as the page may show it: an ed25519 public key is 32 bytes (43 or 44 base58 characters), a secp256k1
 * one 64 bytes (87 or 88). Anything else (a secret key's length, another shape) is blanked, as in every other line.
 */
export function shownPublicKey(k: string): string {
  return /^(?:ed25519:[1-9A-HJ-NP-Za-km-z]{43,44}|secp256k1:[1-9A-HJ-NP-Za-km-z]{87,88})$/u.test(k) ? k : redact(k).slice(0, 120);
}

/** The page's "What is signed" of a frozen plan. */
export function signView(p: ShownTx): SignView {
  const a = p.tx.actions[0]!;
  return {
    code: p.code,
    signedBy: p.tx.signer,
    key: shownPublicKey(p.tx.publicKey),
    keyFile: redact(shownPath(p.keyFile)).slice(0, 300),
    to: p.tx.receiver,
    call: a.method,
    args: redact('args' in a ? a.args : `the wasm, code hash ${a.argsCodeHash}`).slice(0, 2_000),
    deposit: formatNear(BigInt(a.deposit)),
    gas: tgas(a.gas),
  };
}

/** The status read by hash on a NearRpc (`tx`, retried as a read; UNKNOWN_TRANSACTION is a "no"). */
function nearCheckRpc(url: string): CheckRpc {
  const rpc = consoleRpc(url);
  return {
    chainId: () => rpc.chainId(),
    account: (a) => rpc.account(a),
    accessKeys: (a) => rpc.accessKeys(a),
    accessKey: (a, k) => rpc.accessKey(a, k),
    view: (a, m, args) => rpc.view(a, m, args),
    codeSize: (a) => rpc.codeSize(a),
    blockTimeMs: () => rpc.blockTimeMs(),
    txKnown: async (hash, sender) => {
      try {
        await rpc.call('tx', { tx_hash: hash, sender_account_id: sender, wait_until: 'NONE' });
        return true;
      } catch (e) {
        if (/UNKNOWN_TRANSACTION/u.test((e as Error).message)) return false;
        throw e;
      }
    },
  } as CheckRpc;
}

type SendActions = Parameters<UpgradeRpc['sendTx']>[2];

/** Why the actions about to be signed are not exactly the plan's, or null: method, argument bytes (or the wasm's hash), gas, deposit. */
export function actionsProblem(plan: TxPlan, actions: SendActions): string | null {
  if (actions.length !== plan.actions.length) return `${actions.length} actions, not the plan's ${plan.actions.length}`;
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i] as unknown as Record<string, unknown>;
    const kinds = Object.entries(a).filter(([k, v]) => k !== 'enum' && v !== undefined).map(([k]) => k);
    const fc = a.functionCall as { methodName?: unknown; args?: unknown; gas?: unknown; deposit?: unknown } | undefined;
    if (kinds.length !== 1 || kinds[0] !== 'functionCall' || !fc) return `action ${i + 1} is not a function call`;
    const p = plan.actions[i]!;
    if (fc.methodName !== p.method) return `action ${i + 1} calls ${String(fc.methodName).slice(0, 60)}, not the plan's ${p.method}`;
    let gas: bigint;
    let deposit: bigint;
    try {
      gas = BigInt(fc.gas as bigint);
      deposit = BigInt(fc.deposit as bigint);
    } catch {
      return `action ${i + 1} has no whole gas or deposit`;
    }
    if (gas !== BigInt(p.gas) || deposit !== BigInt(p.deposit)) return `action ${i + 1}'s gas or deposit is not the plan's`;
    if (!(fc.args instanceof Uint8Array)) return `action ${i + 1} has no argument bytes`;
    const bytes = Buffer.from(fc.args);
    if ('args' in p ? bytes.toString('utf8') !== p.args || !Buffer.from(p.args, 'utf8').equals(bytes) : codeHashOf(bytes) !== p.argsCodeHash) return `action ${i + 1}'s arguments are not the plan's`;
  }
  return null;
}

interface Seen {
  calls: number;
  signer: string | null;
  hash: string | null;
  nonce: string | null;
  publicKey: string | null;
  answered: boolean;
  /** The RPC that sent reports signing (NearRpc's onSigned): an error before onSigned means nothing was signed. */
  reportsSigning: boolean;
  sentAtMs: number;
}

/**
 * The RPC a signing step gets: its reads as they are; one sendTx per run, only for the plan the page showed (signer,
 * receiver and every action), after the gate passes again and both providers say testnet. Anything refused here
 * throws NothingSent: the step says nothing was sent. What the send did is noted in `seen`.
 */
function sendOnceRpc(rpc: UpgradeRpc, o: { m: Manifest; step: 'propose' | 'approve' | 'execute'; shown: () => ShownTx | null; seen: Seen; providers: { url: string; chainId: () => Promise<string> }[]; now: () => number }): UpgradeRpc {
  return {
    chainId: () => rpc.chainId(),
    account: (a) => rpc.account(a),
    accessKeys: (a) => rpc.accessKeys(a),
    view: (a, m, args) => rpc.view(a, m, args),
    codeSize: (a) => rpc.codeSize(a),
    blockTimeMs: () => rpc.blockTimeMs(),
    sendTx: async (signer, receiver, actions, timeoutMs) => {
      if (o.seen.calls > 0) throw new NothingSent('one transaction per code: this step has sent already');
      const p = o.shown();
      if (!p) throw new NothingSent('no plan was shown');
      if (signer.accountId !== p.tx.signer || receiver !== p.tx.receiver) throw new NothingSent('the transaction is not the plan shown (its signer or receiver)');
      const differs = actionsProblem(p.tx, actions);
      if (differs) throw new NothingSent(`the transaction is not the plan shown: ${differs}`);
      const why = txGate(o.step, o.m, p.tx) ?? (await chainGate(o.providers));
      if (why) throw new NothingSent(`${SANDBOX_ONLY} ${why}`);
      o.seen.calls++;
      o.seen.signer = signer.accountId;
      o.seen.reportsSigning = rpc instanceof NearRpc;
      o.seen.sentAtMs = o.now();
      const onSigned = (t: { hash: string; nonce: string; publicKey: string }) => {
        o.seen.hash = BASE58_HASH.test(t.hash) ? t.hash : null;
        o.seen.nonce = /^\d{1,20}$/u.test(t.nonce) ? t.nonce : null;
        o.seen.publicKey = shownPublicKey(t.publicKey) === t.publicKey ? t.publicKey : null;
        // Signed, though the RPC's hash is unreadable: never "Not sent." from here on.
        o.seen.reportsSigning = false;
      };
      try {
        const r = await (rpc.sendTx as NearRpc['sendTx'])(signer, receiver, actions, timeoutMs, { onSigned });
        o.seen.hash = BASE58_HASH.test(r.hash) ? r.hash : o.seen.hash;
        o.seen.answered = true;
        return r;
      } catch (e) {
        o.seen.hash ??= hashInError((e as Error)?.message ?? '');
        throw e;
      }
    },
  } as UpgradeRpc;
}

/**
 * Runs Propose, Approve or Execute on `env` for the console. The gate first (nothing read but envs/<env>.json and
 * HEAD's copy, then the providers' chain ids); then the library's step, given that same manifest text and asked for
 * the code through the page.
 */
export async function runSigningStep(kind: SignKind, env: string, input: SignInput, ctx: SignRunContext, deps: SignRunDeps = {}): Promise<SignRunResult> {
  const step = SIGN_KIND_STEP[kind];
  const now = deps.now ?? Date.now;
  const notSent = (why: string): SignRunResult => {
    ctx.log(`REFUSED: ${why}`);
    ctx.log('Nothing was sent.');
    return { exit: 1, send: 'not-sent', check: null };
  };
  const gate = signGate(env, deps.readManifestText);
  if ('why' in gate) return notSent(`${SANDBOX_ONLY} ${gate.why}`);
  const { m, text } = gate;
  const dirty = committedProblem(env, text, deps.committedManifest);
  if (dirty) return notSent(dirty);
  const extra = deps.extra ?? {};
  const rpcOf = extra.rpc ?? consoleRpc;
  const providers = [m.rpc, m.rpcFallback!].map((url) => ({ url, chainId: () => rpcOf(url).chainId() }));
  const chainWhy = await chainGate(providers);
  if (chainWhy) return notSent(`${SANDBOX_ONLY} ${chainWhy}`);

  let shown: ShownTx | null = null;
  let asked = false;
  const seen: Seen = { calls: 0, signer: null, hash: null, nonce: null, publicKey: null, answered: false, reportsSigning: false, sentAtMs: 0 };
  let codeHash: string | null = null;
  const onEvent: OnEvent = (e) => {
    if (e.type === 'upgrade') codeHash = e.codeHash;
    ctx.onEvent(e);
  };
  const upgradeDeps: UpgradeDeps = {
    ...extra,
    // The library reads the manifest the gate passed, not the file again.
    readManifestText: () => text,
    log: ctx.log,
    onEvent,
    confirmWith: 'code',
    interactive: () => true,
    onPlan: (p) => {
      // A plan the gate refuses stops the step before the question (the library's hook rule): nothing is sent.
      const why = txGate(step, m, p.tx);
      if (why) throw new Error(`${SANDBOX_ONLY} ${why}`);
      if (shown) throw new Error('a second plan in one run');
      shown = p;
      ctx.onPlan(signView(p));
    },
    ask: async (question) => {
      // One question per run, for the plan shown, naming its code.
      const p = shown as ShownTx | null;
      if (asked || !p || !question.includes(p.code)) return '';
      asked = true;
      return ctx.ask(question, p.code);
    },
    rpc: (url) => sendOnceRpc(rpcOf(url), { m, step, shown: () => shown, seen, providers, now }),
  };
  const argv = step === 'execute' ? [env] : step === 'approve' ? [env, '--proposal', String(input.proposal), '--member', String(input.member)] : [env, '--member', String(input.member)];
  const f = step === 'propose' ? (deps.propose ?? contractPropose) : step === 'approve' ? (deps.approve ?? contractApprove) : (deps.execute ?? contractExecute);
  let exit: number;
  try {
    exit = await f(argv, upgradeDeps);
  } catch (e) {
    ctx.log(`The step stopped: ${redact((e as Error).message).slice(0, 300)}`);
    exit = 1;
  }
  if (seen.calls === 0) return { exit, send: 'not-sent', check: null };
  if (seen.answered) return { exit, send: 'sent', check: null };
  // The send was called and gave no clear answer. "Not sent." only when the RPC reports signing and never did
  // (NearRpc's onSigned comes before the network): any other case is "Not sure yet", with or without a hash.
  if (seen.hash === null && seen.reportsSigning) return { exit, send: 'not-sent', check: null };
  return {
    exit,
    send: 'unsure',
    check: { kind, env, hash: seen.hash, signer: seen.signer!, publicKey: seen.publicKey, nonce: seen.nonce, sentAtMs: seen.sentAtMs, codeHash, proposal: step === 'approve' ? (input.proposal ?? null) : null, member: step === 'execute' ? null : (input.member ?? null) },
  };
}

/** One provider's look: whether it knows the transaction or shows its effect, and whether the key's nonce moved. */
async function lookOn(m: Manifest, c: PendingCheck, rpc: CheckRpc): Promise<Look> {
  try {
    if ((await rpc.chainId()) !== 'testnet') return 'unsure';
  } catch {
    return 'unsure';
  }
  let known: boolean | null = null;
  if (c.hash !== null) {
    try {
      known = await rpc.txKnown(c.hash, c.signer);
    } catch {
      known = null;
    }
  }
  if (known) return 'sent';
  let effect: boolean | null = null;
  try {
    if (c.kind === 'contract-execute') effect = c.codeHash !== null && (await rpc.account(m.signer))?.code_hash === c.codeHash;
    else if (c.kind === 'contract-approve') {
      const p = await rpc.view<{ votes?: Record<string, unknown> }>(m.council!.dao, 'get_proposal', { id: c.proposal });
      effect = c.member !== null && p?.votes?.[c.member] !== undefined;
    } else {
      const s = await readChain(m, { ...rpc, sendTx: () => Promise.reject(new Error(NO_SEND)) } as UpgradeRpc);
      effect = c.codeHash !== null && openUpgradeProposals(m, s, c.codeHash).ours.some((p) => p.proposer === c.member);
    }
  } catch {
    effect = null;
  }
  if (effect) return 'sent';
  // The key's nonce: still below the one the send used, so nothing with it landed. Unknown or moved: not settled.
  let nonceUnused: boolean | null = null;
  if (c.publicKey !== null && c.nonce !== null) {
    try {
      const k = await rpc.accessKey(c.signer, c.publicKey);
      nonceUnused = k ? BigInt(k.nonce) < BigInt(c.nonce) : null;
    } catch {
      nonceUnused = null;
    }
  }
  return known === false && effect === false && nonceUnused === true ? 'absent' : 'unsure';
}

/**
 * One look at an unclear send, on both providers: 'sent' when either knows the transaction or shows its effect;
 * 'absent' only when both answer that they know no such transaction, show no effect, and the key's nonce is still
 * below the one the send used; else 'unsure'. An env the gate refuses now is never looked at ('unsure').
 * ./deploy.ts settles "Not sent." only after several absent looks (settleLook).
 */
export async function checkSend(c: PendingCheck, deps: SignRunDeps = {}): Promise<Look> {
  const gate = signGate(c.env, deps.readManifestText);
  if ('why' in gate) return 'unsure';
  const m = gate.m;
  if (!isTestnetAccount(c.signer)) return 'unsure';
  const rpcOf = deps.checkRpc ?? nearCheckRpc;
  const looks = await Promise.all([m.rpc, m.rpcFallback!].map((u) => lookOn(m, c, rpcOf(u))));
  if (looks.includes('sent')) return 'sent';
  return looks.every((l) => l === 'absent') ? 'absent' : 'unsure';
}

