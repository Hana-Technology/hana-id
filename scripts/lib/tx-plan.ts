// A transaction as a plan (deploy console phase 3, P2): who signs, with which public key, to whom, and each action
// (method, args, gas, deposit). The signing steps show it, work out a code from it, and build the transaction's actions
// from it, so what is shown is what is sent. Only public values: an account, a public key, a receiver, the args as JSON
// text, and for an action whose input is the contract code (execute_upgrade) the code's hash, not its bytes. Never a
// secret key, a key file's contents or a signature.
import { createHash } from 'node:crypto';
import { actionCreators, type Action } from '@near-js/transactions';
import type { LoadedKey } from './keys.ts';
import { codeHashOf } from './near.ts';

/** A function call whose args are JSON text, sent as exactly those bytes. */
export interface TxPlanCall {
  method: string;
  /** The args as JSON text: the bytes sent. */
  args: string;
  /** Gas in gas units, decimal. */
  gas: string;
  /** Deposit in yoctoNEAR, decimal. */
  deposit: string;
}

/** A function call whose input is raw bytes named by their NEAR code hash (execute_upgrade: the wasm). */
export interface TxPlanCodeCall {
  method: string;
  /** The base58 SHA-256 of the input bytes (codeHashOf). */
  argsCodeHash: string;
  gas: string;
  deposit: string;
}

export type TxPlanAction = TxPlanCall | TxPlanCodeCall;

export interface TxPlan {
  /** The account that signs. */
  signer: string;
  /** The public key of the key file the send loads (never the key itself). */
  publicKey: string;
  receiver: string;
  actions: TxPlanAction[];
}

/** The format of the canonical text a code is worked out from (a change of the fields is a new format). */
export const TX_CODE_FORMAT = 'hana-id/tx-plan/v1';
/** Hex characters in the code (as deploy:all's code, `codeInQuestion`). */
export const TX_CODE_HEX = 6;

/** Thrown before any transaction is built or sent: the step stopped and nothing was sent. */
export class NothingSent extends Error {}

/** Thrown before any transaction is sent, when what would be sent is no longer the plan (nothing was sent). */
export class PlanChanged extends NothingSent {}

/** A deep copy of `plan` that nothing can change (what hooks and sends are given). */
export function frozenPlan(plan: TxPlan): TxPlan {
  const deepFreeze = <T>(v: T): T => {
    if (v && typeof v === 'object') {
      for (const x of Object.values(v)) deepFreeze(x);
      Object.freeze(v);
    }
    return v;
  };
  return deepFreeze(structuredClone(plan));
}

const isCodeCall = (a: TxPlanAction): a is TxPlanCodeCall => 'argsCodeHash' in a;

/**
 * The plan's fields in one fixed order, and nothing else (no plan line, no balance: those move between reads and would
 * change the code for nothing). Each action is tagged by its kind, so JSON args can never read as a code hash.
 */
export function canonicalTx(env: string, network: string, plan: TxPlan): string {
  return JSON.stringify([
    TX_CODE_FORMAT,
    env,
    network,
    plan.signer,
    plan.publicKey,
    plan.receiver,
    plan.actions.map((a) => (isCodeCall(a) ? ['code', a.method, a.argsCodeHash, a.gas, a.deposit] : ['json', a.method, a.args, a.gas, a.deposit])),
  ]);
}

/**
 * `<env>-<6 hex>` of SHA-256 of the transaction's fields: the code a person types to send exactly this transaction.
 * `runNonce`, a random value of one run of a step, goes into the code only (never into the transaction), so a code
 * typed for an earlier run of the same step is refused in a later one.
 */
export function txCode(env: string, network: string, plan: TxPlan, runNonce?: string): string {
  const h = createHash('sha256').update(canonicalTx(env, network, plan));
  if (runNonce !== undefined) h.update(`\n${runNonce}`);
  return `${env}-${h.digest('hex').slice(0, TX_CODE_HEX)}`;
}

/** A plan action for a JSON call: `args` stringified once, here, and sent as those bytes. */
export const jsonCall = (method: string, args: unknown, gas: bigint, deposit: bigint): TxPlanCall => ({ method, args: JSON.stringify(args), gas: gas.toString(), deposit: deposit.toString() });

/** A plan action whose input is `code`, named by its hash. */
export const codeCall = (method: string, code: Uint8Array, gas: bigint, deposit: bigint): TxPlanCodeCall => ({ method, argsCodeHash: codeHashOf(code), gas: gas.toString(), deposit: deposit.toString() });

const DECIMAL = /^(0|[1-9]\d*)$/u;

/**
 * The transaction's actions, built from the plan alone. `input` gives the bytes of a code call; they must hash to the
 * plan's code hash, else it throws PlanChanged before anything is built.
 */
export function txActions(plan: TxPlan, input?: (a: TxPlanCodeCall) => Uint8Array): Action[] {
  return plan.actions.map((a) => {
    if (!DECIMAL.test(a.gas) || !DECIMAL.test(a.deposit)) throw new Error(`the plan's ${a.method} has gas or a deposit that is not a whole number`);
    if (isCodeCall(a)) {
      const bytes = input?.(a);
      if (!bytes) throw new Error(`the plan's ${a.method} takes the code ${a.argsCodeHash}, and none was given`);
      if (codeHashOf(bytes) !== a.argsCodeHash) throw new PlanChanged(`the code for ${a.method} is ${codeHashOf(bytes)}, not the plan's ${a.argsCodeHash}`);
      return actionCreators.functionCall(a.method, new Uint8Array(bytes), BigInt(a.gas), BigInt(a.deposit));
    }
    return actionCreators.functionCall(a.method, Buffer.from(a.args, 'utf8'), BigInt(a.gas), BigInt(a.deposit));
  });
}

/**
 * The key the send signs with: `load()` (the existing loaders), then assertPlanKey. A key that can't be loaded throws
 * NothingSent, one that isn't the plan's PlanChanged: both before anything is built or sent.
 */
export function loadPlanKey<K extends Pick<LoadedKey, 'accountId' | 'publicKey'>>(plan: TxPlan, load: () => K): K {
  let key: K;
  try {
    key = load();
  } catch (e) {
    throw new NothingSent(`could not load the key for ${plan.signer}: ${(e as Error).message.slice(0, 300)}`);
  }
  assertPlanKey(plan, key);
  return key;
}

/** Throws PlanChanged unless the loaded key is the plan's signer and public key (the key file changed after the plan). */
export function assertPlanKey(plan: TxPlan, key: Pick<LoadedKey, 'accountId' | 'publicKey'>): void {
  if (key.accountId !== plan.signer || key.publicKey !== plan.publicKey) {
    throw new PlanChanged(`the key loaded for ${plan.signer} (${key.publicKey}) is not the one the plan named (${plan.publicKey})`);
  }
}
