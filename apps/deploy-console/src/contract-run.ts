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
import { NearRpc, formatNear } from '@hana-id/scripts/lib/near.ts';
import { type OnEvent, redact } from '@hana-id/scripts/lib/run-record.ts';
import { NothingSent } from '@hana-id/scripts/lib/tx-plan.ts';
import { CONTRACT_KIND_COMMAND, type ContractKind, SIGN_KIND_STEP, type SignKind } from './contract-kinds.ts';
import { SANDBOX_ONLY, chainGate, signGate, txGate } from './sign-gate.ts';

export { CONTRACT_KIND_COMMAND, CONTRACT_KINDS, type ContractKind, isContractKind, SIGN_KINDS, type SignKind, isSignKind } from './contract-kinds.ts';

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
//   - one send per run: the RPC given to the step passes one sendTx, only for the plan shown, only after both
//     providers say testnet again; a second is refused before it is built;
//   - how the send ended: "Sent." (the RPC answered with the transaction), "Not sent." (no transaction was signed, or
//     it was checked and is nowhere), or "Not sure yet" (signed and sent, no clear answer). Then the transaction is
//     looked up by its hash, and its effect read, on both providers (`rpc` and `rpcFallback`), until it is settled.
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

/** How a signing step's send ended. */
export type SendState = 'not-sent' | 'sent' | 'unsure';

/** An unclear send, to settle by its hash and its effect on chain. */
export interface PendingCheck {
  kind: SignKind;
  env: string;
  hash: string;
  signer: string;
  /** The build's code hash (Execute's effect: the live code; Propose's: a proposal of it). */
  codeHash: string | null;
  proposal: number | null;
  member: string | null;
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

/** A provider the unclear-send check reads: the step's reads, and a transaction's status by hash. */
export type CheckRpc = Pick<UpgradeRpc, 'chainId' | 'account' | 'accessKeys' | 'view' | 'codeSize' | 'blockTimeMs'> & {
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
  /** The providers the unclear-send check reads (default: consoleRpc with a status read by hash). */
  checkRpc?: (url: string) => CheckRpc;
}

/** The transaction hash in a send's error (NearRpc names it in every error after signing; none before). */
export function hashInError(message: string): string | null {
  const m = /\b[Tt]ransaction ([1-9A-HJ-NP-Za-km-z]{1,64})(?=[:\s.]|$)/u.exec(message);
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

/**
 * The RPC a signing step gets: its reads as they are; one sendTx per run, only for the plan the page showed, after the
 * gate passes again and this provider says testnet. Anything refused here throws NothingSent: the step says nothing
 * was sent. What the send did is noted in `seen`.
 */
function sendOnceRpc(rpc: UpgradeRpc, url: string, o: { m: Manifest; step: 'propose' | 'approve' | 'execute'; shown: () => ShownTx | null; seen: { calls: number; signer: string | null; hash: string | null; answered: boolean } }): UpgradeRpc {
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
      if (signer.accountId !== p.tx.signer || receiver !== p.tx.receiver || actions.length !== p.tx.actions.length) throw new NothingSent('the transaction is not the plan shown');
      const why = txGate(o.step, o.m, p.tx) ?? (await chainGate([{ url, chainId: () => rpc.chainId() }]));
      if (why) throw new NothingSent(`${SANDBOX_ONLY} ${why}`);
      o.seen.calls++;
      o.seen.signer = signer.accountId;
      try {
        const r = await rpc.sendTx(signer, receiver, actions, timeoutMs);
        o.seen.hash = r.hash;
        o.seen.answered = true;
        return r;
      } catch (e) {
        o.seen.hash = hashInError((e as Error).message ?? '');
        throw e;
      }
    },
  } as UpgradeRpc;
}

/**
 * Runs Propose, Approve or Execute on `env` for the console. The gate first (nothing read but envs/<env>.json, then the
 * providers' chain ids); then the library's step, asked for the code through the page.
 */
export async function runSigningStep(kind: SignKind, env: string, input: SignInput, ctx: SignRunContext, deps: SignRunDeps = {}): Promise<SignRunResult> {
  const step = SIGN_KIND_STEP[kind];
  const notSent = (why: string): SignRunResult => {
    ctx.log(`REFUSED: ${why}`);
    ctx.log('Nothing was sent.');
    return { exit: 1, send: 'not-sent', check: null };
  };
  const gate = signGate(env, deps.readManifestText);
  if ('why' in gate) return notSent(`${SANDBOX_ONLY} ${gate.why}`);
  const m = gate.m;
  const extra = deps.extra ?? {};
  const rpcOf = extra.rpc ?? consoleRpc;
  const chainWhy = await chainGate([m.rpc, m.rpcFallback!].map((url) => ({ url, chainId: () => rpcOf(url).chainId() })));
  if (chainWhy) return notSent(`${SANDBOX_ONLY} ${chainWhy}`);

  let shown: ShownTx | null = null;
  let asked = false;
  const seen = { calls: 0, signer: null as string | null, hash: null as string | null, answered: false };
  let codeHash: string | null = null;
  const onEvent: OnEvent = (e) => {
    if (e.type === 'upgrade') codeHash = e.codeHash;
    ctx.onEvent(e);
  };
  const upgradeDeps: UpgradeDeps = {
    ...extra,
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
    rpc: (url) => sendOnceRpc(rpcOf(url), url, { m, step, shown: () => shown, seen }),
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
  // NearRpc names the transaction in every error after it signed it; an error naming none came before (nothing sent).
  if (seen.hash === null) return { exit, send: 'not-sent', check: null };
  return {
    exit,
    send: 'unsure',
    check: { kind, env, hash: seen.hash, signer: seen.signer!, codeHash, proposal: step === 'approve' ? (input.proposal ?? null) : null, member: step === 'execute' ? null : (input.member ?? null) },
  };
}

/** One provider's look at an unclear send: whether it knows the transaction, and whether its effect is on chain. */
async function lookOn(m: Manifest, c: PendingCheck, rpc: CheckRpc): Promise<'seen' | 'absent' | 'unread'> {
  try {
    if ((await rpc.chainId()) !== 'testnet') return 'unread';
  } catch {
    return 'unread';
  }
  let known: boolean | null;
  try {
    known = await rpc.txKnown(c.hash, c.signer);
  } catch {
    known = null;
  }
  if (known) return 'seen';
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
  if (effect) return 'seen';
  return known === false && effect === false ? 'absent' : 'unread';
}

/**
 * Settles an unclear send: 'sent' when either provider knows the transaction or shows its effect; 'not-sent' only
 * when both answer that they know no such transaction and show no effect; else still 'unsure'. A transaction still
 * in flight and a new one from Try again would share the key's next nonce, so only one can land.
 */
export async function checkSend(c: PendingCheck, deps: SignRunDeps = {}): Promise<SendState> {
  const gate = signGate(c.env, deps.readManifestText);
  if ('why' in gate) return 'unsure';
  const m = gate.m;
  const rpcOf = deps.checkRpc ?? nearCheckRpc;
  const looks = await Promise.all([m.rpc, m.rpcFallback!].map((u) => lookOn(m, c, rpcOf(u))));
  if (looks.includes('seen')) return 'sent';
  return looks.every((l) => l === 'absent') ? 'not-sent' : 'unsure';
}
