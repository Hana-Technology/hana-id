// The provider probe's token run (Sui phase 3b): with --token-from, after the plain send's checks, a person checks on
// testnet that both providers give the token-send check what it needs, and that the chain behaves as the design
// assumed (each was "from memory" until this runs; the Sui phase 3 plan's probe items 1 to 7). Read-only, simulation
// only: no key, nothing signed, nothing sent; the only addresses sent are --token-from, a fresh random one, one object
// id of --token-from's own, and public types.
//
//   1. --token-from's testnet USDC (Circle's type, Journear's list) arrives as coin objects (ListOwnedObjects), and how
//      much of it sits in the address balance instead (GetBalance); the list's decimals against the chain's
//      (GetCoinInfo, a cross-check only: the issuer's page is the source);
//   2. a send of 1 unit to a fresh address from one coin, and with a merge when there are 2 or more: through the
//      window's own engine (core sui-preview tokenCheck) it must be exact; each provider's own run printed (the three
//      balance changes, object_type on every changed object, the created coin's owner and type, the fee's parts);
//      Approve's re-check (the whole check again) the same;
//   3. the same send naming SUI as its type (raw: our rule refuses SUI), and through the engine a type that doesn't
//      exist: neither may succeed (the claim the plan rests on: the chain refuses a coin that isn't `Coin<T>`);
//   4. the fee from the SUI address balance (no gas coin, a testnet ValidDuring expiration): exact, or "would fail"
//      when --token-from holds no SUI in its address balance (then the form is not proven: said so);
//   5. too little of the token, and a stale coin: would fail; a recipient that is an object id (another of
//      --token-from's coins): lost; what each provider's GetObject answers for the fresh address;
//   6. the token in the address balance: its amount only (what `tx.build` makes then is 3a's offline test's);
//   7. the good send through the engine --token-runs times (20 by default), one after another: each result and the
//      time from the first call to the result (the "about 1 s"); any limit answer shows as unavailable.
//
// --token-from must hold some testnet USDC as coins (Circle's faucet, "Sui Testnet") and a SUI coin for the fee.
import { randomBytes } from 'node:crypto';
import { KNOWN_TOKENS, SUI_TESTNET_CHAIN_IDENTIFIER, decodeSuiTransactionData, suiTransaction, type SuiTokenSend } from '@hana-id/core';
import {
  GrpcStatusError,
  SUI_GET_OBJECT_METHOD,
  SUI_SIMULATE_METHOD,
  type SuiGrpcTransport,
  type SuiSimulation,
  type SuiTokenCheck,
  canonicalSuiAddress,
  getObjectRequest,
  lenField,
  varintField,
  one,
  parseSimulation,
  readMessage,
  simulateRequest,
  suiObjectRefusal,
  suiTestRunSource,
} from '@hana-id/core/sui-preview';
import { CliError } from './cli.ts';
import { addr, base58Decode, base58Encode, u64, uleb } from './sui-bcs.ts';

/** Circle's Sui testnet USDC (Circle's USDC addresses page, row "Sui Testnet"): core's list has it (a test pins that). */
export const TESTNET_USDC_TYPE = '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';
/** The probe's amount: one unit (0.000001 USDC). */
export const PROBE_TOKEN_UNITS = 1n;
/** The token sends' gas budget (0.01 SUI, as the window's "Up to 0.01 SUI"). */
export const PROBE_TOKEN_BUDGET = 10_000_000n;
/** The type that doesn't exist (the USDC package, another name). */
export const PROBE_MISSING_TYPE = TESTNET_USDC_TYPE.replace(/::USDC$/u, '::NOT_A_TOKEN');
const FRAMEWORK = `0x${'0'.repeat(63)}2`;
const SUI_TYPE = `${FRAMEWORK}::sui::SUI`;
const LIST_OWNED = 'sui.rpc.v2.StateService/ListOwnedObjects';
const GET_BALANCE = 'sui.rpc.v2.StateService/GetBalance';
const GET_COIN_INFO = 'sui.rpc.v2.StateService/GetCoinInfo';

export interface SuiCoinRef {
  objectId: string;
  version: bigint;
  /** base58 of 32 bytes. */
  digest: string;
  balance: bigint;
}

// --- A token send's bytes (BCS TransactionData V1), written out here; checked by core's own decoder and rule. ---

const u16 = (n: number): number[] => [n & 0xff, n >> 8];
const str = (s: string): number[] => [...uleb(s.length), ...[...s].map((c) => c.charCodeAt(0))];
const digest32 = (d: string): number[] => {
  const b = base58Decode(d);
  if (b.length !== 32) throw new CliError('a digest is not 32 bytes');
  return [...uleb(32), ...b];
};
const objectRef = (c: Pick<SuiCoinRef, 'objectId' | 'version' | 'digest'>): number[] => [...addr(c.objectId), ...u64(c.version), ...digest32(c.digest)];
/** A struct type with no parameters, `0x…::module::Name`, as a BCS TypeTag. */
function typeTag(t: string): number[] {
  const m = /^(0x[0-9a-fA-F]{1,64})::([A-Za-z_][A-Za-z0-9_]*)::([A-Za-z_][A-Za-z0-9_]*)$/u.exec(t);
  if (!m) throw new CliError(`${t} is not a struct type with no parameters`);
  return [7, ...addr(m[1] as string), ...str(m[2] as string), ...str(m[3] as string), ...uleb(0)];
}

export interface TokenSendBytesOptions {
  from: string;
  to: string;
  coinType: string;
  amount: bigint;
  /** The token's coins: merged into the first when 2 or more. */
  coins: readonly Pick<SuiCoinRef, 'objectId' | 'version' | 'digest'>[];
  /** The gas payment; empty: the fee from the SUI address balance (then `validDuring` is needed). */
  gas: readonly Pick<SuiCoinRef, 'objectId' | 'version' | 'digest'>[];
  price: bigint;
  budget: bigint;
  /** A ValidDuring expiration (epoch, epoch + 1, testnet's chain, `nonce`). */
  validDuring?: { epoch: bigint; nonce: number };
}

/**
 * A token send in the one shape the vault signs (core sui/token.ts): MergeCoins(Input 0, [Input 1 …]) when 2 or more
 * coins, then MoveCall 0x2::pay::split_and_transfer<T>(Input 0, Input amount, Input recipient).
 */
export function tokenSendBytes(o: TokenSendBytesOptions): Uint8Array {
  const n = o.coins.length;
  const inputs = [...uleb(n + 2), ...o.coins.flatMap((c) => [1, 0, ...objectRef(c)]), 0, ...uleb(8), ...u64(o.amount), 0, ...uleb(32), ...addr(o.to)];
  const merge = n > 1 ? [3, 1, ...u16(0), ...uleb(n - 1), ...o.coins.slice(1).flatMap((_, i) => [1, ...u16(i + 1)])] : [];
  const call = [0, ...addr(FRAMEWORK), ...str('pay'), ...str('split_and_transfer'), ...uleb(1), ...typeTag(o.coinType), ...uleb(3), 1, ...u16(0), 1, ...u16(n), 1, ...u16(n + 1)];
  const commands = [...uleb(n > 1 ? 2 : 1), ...merge, ...call];
  const gas = [...uleb(o.gas.length), ...o.gas.flatMap(objectRef), ...addr(o.from), ...u64(o.price), ...u64(o.budget)];
  const v = o.validDuring;
  const expiration = v ? [2, 1, ...u64(v.epoch), 1, ...u64(v.epoch + 1n), 0, 0, ...digest32(SUI_TESTNET_CHAIN_IDENTIFIER), ...u64(BigInt(v.nonce)).slice(0, 4)] : [0];
  return Uint8Array.from([0, 0, ...inputs, ...commands, ...addr(o.from), ...gas, ...expiration]);
}

/** The token send as core's own rule reads it (the probe's bytes must be exactly what the vault would take). */
export function checkedTokenSend(bytes: Uint8Array, from: string): SuiTokenSend {
  const r = suiTransaction(decodeSuiTransactionData(bytes), from, 'testnet');
  if (!r.ok) throw new Error(`the probe's own token send is refused: ${r.reason}`);
  if (r.send !== 'token') throw new Error('the probe’s own token send reads as a plain send');
  return r.tokenSend;
}

// --- The reads the token run makes (public data). ---

const fieldMask = (paths: readonly string[]) => paths.map((p) => lenField(1, p)).reduce((a, b) => Uint8Array.from([...a, ...b]), new Uint8Array(0));

/** ListOwnedObjects of `owner`'s coins of `coinType`: id, version, digest and balance. */
export function ownedCoinsRequest(owner: string, coinType: string): Uint8Array {
  return Uint8Array.from([...lenField(1, owner), ...varintField(2, 50), ...lenField(4, fieldMask(['object_id', 'version', 'digest', 'balance'])), ...lenField(5, `${FRAMEWORK}::coin::Coin<${coinType}>`)]);
}

export function parseOwnedCoins(b: Uint8Array): SuiCoinRef[] {
  const out: SuiCoinRef[] = [];
  for (const o of (readMessage(b, { 1: { kind: 'message', repeated: true } }).get(1) ?? []) as Uint8Array[]) {
    const m = readMessage(o, { 2: { kind: 'string' }, 3: { kind: 'varint' }, 4: { kind: 'string' }, 101: { kind: 'varint' } });
    const objectId = canonicalSuiAddress(one<string>(m, 2) ?? '');
    const version = one<bigint>(m, 3);
    const digest = one<string>(m, 4);
    const balance = one<bigint>(m, 101);
    if (objectId && version !== undefined && digest && balance !== undefined) out.push({ objectId, version, digest, balance });
  }
  return out;
}

/** GetBalance of `owner`'s `coinType`: the total, in coins, and in the address balance. */
export const balanceRequest = (owner: string, coinType: string): Uint8Array => Uint8Array.from([...lenField(1, owner), ...lenField(2, coinType)]);
export function parseBalance(b: Uint8Array): { total: bigint | null; coins: bigint | null; addressBalance: bigint | null } {
  const bal = one<Uint8Array>(readMessage(b, { 1: { kind: 'message' } }), 1);
  if (!bal) throw new Error('GetBalance: no balance');
  const m = readMessage(bal, { 3: { kind: 'varint' }, 4: { kind: 'varint' }, 5: { kind: 'varint' } });
  return { total: one<bigint>(m, 3) ?? null, addressBalance: one<bigint>(m, 4) ?? null, coins: one<bigint>(m, 5) ?? null };
}

/** GetCoinInfo of `coinType`: its decimals and symbol as the chain's metadata says. */
export const coinInfoRequest = (coinType: string): Uint8Array => lenField(1, coinType);
export function parseCoinInfo(b: Uint8Array): { decimals: number | null; symbol: string | null } {
  const md = one<Uint8Array>(readMessage(b, { 2: { kind: 'message' } }), 2);
  if (!md) throw new Error('GetCoinInfo: no metadata');
  const m = readMessage(md, { 2: { kind: 'varint' }, 4: { kind: 'string' } });
  const d = one<bigint>(m, 2);
  return { decimals: d === undefined ? null : Number(d), symbol: one<string>(m, 4) ?? null };
}

const describeCheck = (c: SuiTokenCheck): string => (c.kind === 'unavailable' ? `unavailable (${c.why})` : c.kind === 'would_fail' ? `would fail${c.err ? ` (${c.err})` : ''}` : c.kind);

/** One provider's own run, in a line: what the check compares, and the facts the plan wanted measured. */
export function describeTokenRun(sim: SuiSimulation, send: SuiTokenSend): string {
  if (!sim.ok) return `fails (${sim.err})`;
  const who = (a: string) => (a === send.from ? 'the sender' : a === send.to ? 'the recipient' : a);
  const changes = sim.balanceChanges.map((c) => `${who(c.address)} ${c.amount > 0n ? '+' : ''}${c.amount} ${c.coinType}`).join(', ');
  const created = sim.changed.filter((o) => o.idOperation === 2).map((o) => `${o.objectType ?? 'no type'} owned by ${o.outputOwner?.address ? who(o.outputOwner.address) : `kind ${o.outputOwner?.kind ?? '?'}`}`);
  const typed = sim.changed.filter((o) => o.objectType !== null).length;
  return `${changes}; object_type on ${typed} of ${sim.changed.length} changed objects; created: ${created.join(', ') || 'none'}; fee computation ${sim.gas.computation} + storage ${sim.gas.storage} − rebate ${sim.gas.rebate} MIST`;
}

export interface SuiTokenProbeContext {
  readonly transports: readonly [SuiGrpcTransport, SuiGrpcTransport];
  readonly log: (line: string) => void;
  readonly fail: (line: string) => void;
  readonly signal: () => AbortSignal;
  readonly now: () => number;
  /** The agreement's retry wait (tests: none). */
  readonly sleep?: (ms: number) => Promise<void>;
  /** The fee's coin (a SUI coin of --token-from's, from the plain run's lookup), the gas price, the epoch. */
  readonly gasCoin: SuiCoinRef;
  readonly price: bigint;
  readonly epoch: bigint;
  readonly from: string;
  /** How many times the good send goes through the engine (item 7). */
  readonly runs: number;
  /** Tests only: the fresh recipient (else 32 random bytes) and the ValidDuring nonce. */
  readonly fresh?: string;
  readonly nonce?: number;
}

/** The token run; reports through `log` and `fail`. */
export async function suiTokenProbe(o: SuiTokenProbeContext): Promise<void> {
  const [first] = o.transports;
  const fresh = o.fresh ?? `0x${randomBytes(32).toString('hex')}`;
  const source = suiTestRunSource({ endpoints: o.transports as [SuiGrpcTransport, SuiGrpcTransport], ...(o.sleep ? { sleep: (ms: number) => (o.sleep as (ms: number) => Promise<void>)(ms) } : {}), network: 'testnet' });
  const bytesOf = (x: Partial<TokenSendBytesOptions> = {}) => tokenSendBytes({ from: o.from, to: fresh, coinType: TESTNET_USDC_TYPE, amount: PROBE_TOKEN_UNITS, coins: [], gas: [o.gasCoin], price: o.price, budget: PROBE_TOKEN_BUDGET, ...x });
  const check = async (label: string, bytes: Uint8Array, want: (c: SuiTokenCheck) => string | null): Promise<SuiTokenCheck | null> => {
    let send: SuiTokenSend;
    try {
      send = checkedTokenSend(bytes, o.from);
    } catch (e) {
      o.fail(`token check, ${label}: ${(e as Error).message}`);
      return null;
    }
    const started = o.now();
    const c = await source.tokenCheck({ send, txBytes: bytes }, o.signal());
    const ms = o.now() - started;
    const problem = want(c);
    if (problem === null) o.log(`token check, ${label}: ${describeCheck(c)} (${ms} ms from the first call to the result)`);
    else o.fail(`token check, ${label}: ${describeCheck(c)}: ${problem} (${ms} ms)`);
    return c;
  };
  /** Each provider's own simulation of `bytes`, in a line. */
  const eachRun = async (label: string, bytes: Uint8Array, send: SuiTokenSend | null) => {
    for (const t of o.transports) {
      try {
        const sim = parseSimulation(await t.unary(SUI_SIMULATE_METHOD, simulateRequest(bytes), o.signal()));
        o.log(`${t.name}, ${label}: ${send ? describeTokenRun(sim, send) : sim.ok ? 'it succeeds' : `it fails in execution (${sim.err})`}`);
        if (!send && sim.ok) o.fail(`${t.name}, ${label}: it succeeds; the design assumed the chain refuses it`);
      } catch (e) {
        const refused = e instanceof GrpcStatusError;
        o.log(`${t.name}, ${label}: ${refused ? `refused before running, gRPC status ${e.code}: ${e.detail}${suiObjectRefusal(e) ? ' (a stale or missing object)' : ''}` : (e as Error).message}`);
        if (!refused && send === null) o.fail(`${t.name}, ${label}: no answer`);
      }
    }
  };

  o.log(`the token run: ${PROBE_TOKEN_UNITS} unit of testnet USDC (${TESTNET_USDC_TYPE}) from ${o.from} to a fresh address ${fresh}`);
  // 1. The list against the chain (a cross-check only).
  const listed = KNOWN_TOKENS.sui.testnet[TESTNET_USDC_TYPE];
  if (!listed) o.fail(`testnet USDC ${TESTNET_USDC_TYPE} is not on Journear's Sui testnet list`);
  for (const t of o.transports) {
    try {
      const info = parseCoinInfo(await t.unary(GET_COIN_INFO, coinInfoRequest(TESTNET_USDC_TYPE), o.signal()));
      if (listed && info.decimals !== listed.decimals) o.fail(`${t.name}: USDC has ${info.decimals} decimals on chain, the list says ${listed.decimals}`);
      else o.log(`${t.name}: USDC's metadata: ${info.decimals} decimals, symbol ${JSON.stringify(info.symbol)}`);
    } catch (e) {
      o.fail(`${t.name}: GetCoinInfo failed (${(e as Error).message})`);
    }
  }
  let coins: SuiCoinRef[] = [];
  try {
    coins = parseOwnedCoins(await first.unary(LIST_OWNED, ownedCoinsRequest(o.from, TESTNET_USDC_TYPE), o.signal())).sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : a.objectId.localeCompare(b.objectId)));
    o.log(`${first.name}: --token-from holds ${coins.length} USDC coin object(s), ${coins.reduce((s, c) => s + c.balance, 0n)} units in all`);
  } catch (e) {
    o.fail(`${first.name}: listing --token-from's USDC coins failed (${(e as Error).message})`);
  }
  try {
    const b = parseBalance(await first.unary(GET_BALANCE, balanceRequest(o.from, TESTNET_USDC_TYPE), o.signal()));
    o.log(`${first.name}: --token-from's USDC: ${b.total ?? '?'} in all, ${b.coins ?? '?'} in coins, ${b.addressBalance ?? '?'} in the address balance (a later phase's shape)`);
    const s = parseBalance(await first.unary(GET_BALANCE, balanceRequest(o.from, SUI_TYPE), o.signal()));
    o.log(`${first.name}: --token-from's SUI: ${s.coins ?? '?'} MIST in coins, ${s.addressBalance ?? '?'} in the address balance`);
  } catch (e) {
    o.log(`${first.name}: GetBalance failed (${(e as Error).message}); not needed by the check`);
  }
  const top = coins[0];
  if (!top || top.balance < PROBE_TOKEN_UNITS) {
    o.fail('--token-from holds no USDC coin: get some from Circle’s faucet (Sui Testnet) and run again');
    return;
  }

  // 2. The good send: one coin; then with a merge.
  const good = bytesOf({ coins: [top] });
  let goodSend: SuiTokenSend;
  try {
    goodSend = checkedTokenSend(good, o.from);
  } catch (e) {
    o.fail(`token check, from one coin: ${(e as Error).message}`);
    return;
  }
  await eachRun('the send from one coin, alone', good, goodSend);
  const exact = (c: SuiTokenCheck) => (c.kind === 'exact' ? null : 'expected exact');
  await check('from one coin', good, exact);
  const again = await source.tokenCheck({ send: goodSend, txBytes: good }, o.signal());
  if (again.kind === 'exact') o.log('token check, Approve’s re-check (the whole check again): exact again');
  else o.fail(`token check, Approve’s re-check: ${describeCheck(again)}`);
  if (coins.length >= 2) {
    const merged = bytesOf({ coins: coins.slice(0, Math.min(coins.length, 3)) });
    if ((await check(`with a merge of ${Math.min(coins.length, 3)} coins`, merged, exact)) !== null) await eachRun('the send with a merge, alone', merged, checkedTokenSend(merged, o.from));
  } else o.log('token check with a merge: not tried (--token-from holds one USDC coin; the faucet twice makes two)');

  // 3. The chain refuses a coin that isn't Coin<T>: SUI as T (raw: our rule refuses SUI), and a type that doesn't exist.
  await eachRun('the same send naming SUI as its type (raw)', bytesOf({ coins: [top], coinType: SUI_TYPE }), null);
  await check(`naming a type that doesn't exist (${PROBE_MISSING_TYPE})`, bytesOf({ coins: [top], coinType: PROBE_MISSING_TYPE }), (c) => (c.kind === 'exact' || c.kind === 'not_exact' || c.kind === 'lost' ? 'expected it to fail or be unavailable' : null));

  // 4. The fee from the SUI address balance.
  const balanceForm = bytesOf({ coins: [top], gas: [], validDuring: { epoch: o.epoch, nonce: o.nonce ?? randomBytes(4).readUInt32LE(0) } });
  const bf = await check('the fee from the SUI address balance (no gas coin, ValidDuring)', balanceForm, (c) => (c.kind === 'exact' || c.kind === 'would_fail' ? null : 'expected exact (or would fail with no SUI in the address balance)'));
  if (bf?.kind === 'would_fail') o.log('  the fee from the address balance is not proven: it would fail (does --token-from hold SUI in its address balance?)');
  if (bf?.kind === 'exact') await eachRun('the fee from the SUI address balance, alone', balanceForm, checkedTokenSend(balanceForm, o.from));

  // 5. Too little, a stale coin, a recipient that is an object.
  const fails = (c: SuiTokenCheck) => (c.kind === 'would_fail' ? null : 'expected would fail');
  await check(`too little (${top.balance + 1n} units from a coin of ${top.balance})`, bytesOf({ coins: [top], amount: top.balance + 1n }), fails);
  const stale = base58Decode(top.digest);
  stale[0] = (stale[0] as number) ^ 0xff;
  const staleDigest = base58Encode(stale);
  await check('a stale coin', bytesOf({ coins: [{ ...top, digest: staleDigest }] }), fails);
  for (const t of o.transports) {
    try {
      await t.unary(SUI_GET_OBJECT_METHOD, getObjectRequest(fresh), o.signal());
      o.fail(`${t.name}: GetObject of the fresh address found an object; the check reads that as "lost"`);
    } catch (e) {
      o.log(`${t.name}: GetObject of the fresh address: ${e instanceof GrpcStatusError ? `gRPC status ${e.code}: ${e.detail}${e.code === 5 ? ' (NOT_FOUND: no object, as the check reads it)' : ' (not NOT_FOUND: the check reads it as unavailable)'}` : (e as Error).message}`);
      if (!(e instanceof GrpcStatusError && e.code === 5)) o.fail(`${t.name}: GetObject of a plain address isn't NOT_FOUND`);
    }
  }
  const objectTo = coins[1];
  if (objectTo) await check(`to an object id (another of --token-from's USDC coins, ${objectTo.objectId})`, bytesOf({ coins: [top], to: objectTo.objectId }), (c) => (c.kind === 'lost' ? null : 'expected lost (red)'));
  else o.log('token check to an object id: not tried (--token-from holds one USDC coin)');

  // 7. The good send, again and again, one after another.
  const kinds = new Map<string, number>();
  const times: number[] = [];
  for (let i = 0; i < o.runs; i++) {
    const started = o.now();
    const c = await source.tokenCheck({ send: goodSend, txBytes: good }, o.signal());
    times.push(o.now() - started);
    kinds.set(describeCheck(c), (kinds.get(describeCheck(c)) ?? 0) + 1);
  }
  if (o.runs > 0) {
    const sorted = [...times].sort((a, b) => a - b);
    const summary = [...kinds].map(([k, n]) => `${n} ${k}`).join(', ');
    const line = `token check ${o.runs} times in a row: ${summary}; ${sorted[0]} ms fastest, ${sorted[Math.floor(sorted.length / 2)]} ms median, ${sorted.at(-1)} ms slowest`;
    if (kinds.size === 1 && kinds.has('exact')) o.log(line);
    else o.fail(`${line} (any unavailable here is a limit or an outage: the window would hold the send)`);
  }
}
