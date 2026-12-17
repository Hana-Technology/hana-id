// sui-provider-probe.ts's body: checks, once and by hand, that two public Sui gRPC-web endpoints answer what the
// approval window's test run needs (Sui phase 2, D1112 point 6: Mysten and Triton One, "after a person's probe";
// Suiscan is the spare). A person runs it before a provider goes into a manifest's `sui.preview` (testnet, the
// default) or its `mainnet.preview` (`--network mainnet`, M2 of the Solana and Sui mainnet work, D1163); nothing
// schedules it.
//
// Read-only on either network: no key, no account, nothing signed, nothing sent to the network (a simulation executes
// nothing). Every request carries one generic client name (probe-fetch.ts) and no user data. What it calls, per
// endpoint, through the window's own transport (core sui-preview: no credentials, referrer or cache):
//   - GetServiceInfo: the chain identifier must be the network's (core's SUI_CHAIN_IDENTIFIER_OF); on a mismatch it
//     stops there;
//   - the browser's CORS preflight (`content-type, x-grpc-web`) and a POST with `Origin: --origin` (the window calls
//     from there);
//   - SimulateTransaction of an unsigned plain send of 1 MIST, built here, alone on each endpoint and then through the
//     window's engine on both together (the run, then Approve's re-check): it must succeed and be exactly the send;
//   - the same send with its gas coin's digest changed (a coin reference that no longer holds: what a coin spent
//     elsewhere looks like): both must say it fails;
//   - the same send of the whole coin (more than is left once the fee is set aside): both must say it fails, for want
//     of funds.
// The send's sender is --from, or else the first active validator's address (of the network) holding a SUI coin of at least
// PROBE_MIN_COIN (LedgerService/GetEpoch and StateService/ListOwnedObjects on the first endpoint: public data). Its
// recipient is --to, or else PROBE_RECIPIENT (an address nobody uses; nothing is sent to it). Its gas price is the
// epoch's reference gas price, its budget PROBE_BUDGET. `--record <dir>` writes every request and raw answer there,
// and `recordings.json` with them all (only public addresses and chain data), for the tests' fixtures.
//
// With --token-from (testnet only: an address holding testnet USDC as coins and a SUI coin for the fee): the token-send check's run
// too (Sui phase 3b, sui-token-probe.ts), its fee paid from --token-from's largest SUI coin.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUI_CHAIN_IDENTIFIER_OF, type SuiCheckNetwork, decodeSuiTransactionData, isSuiAddress, isSuiCheckNetwork, suiPlainSend, type SuiPlainSend } from '@hana-id/core';
import {
  GrpcStatusError,
  SUI_SERVICE_INFO_METHOD,
  SUI_SIMULATE_METHOD,
  type SuiGrpcTransport,
  type SuiSimulation,
  agreeSuiRuns,
  canonicalSuiAddress,
  grpcWebTransport,
  lenField,
  notAsShown,
  one,
  parseServiceInfo,
  parseSimulation,
  readMessage,
  serviceInfoRequest,
  simulateRequest,
  suiFailWhy,
  suiObjectRefusal,
  suiRunFee,
  suiTestRunSource,
  varintField,
} from '@hana-id/core/sui-preview';
import { CliError, parseCli } from './cli.ts';
import { probeFetch } from './probe-fetch.ts';
import { addr, base58Decode, base58Encode, u64, uleb } from './sui-bcs.ts';
import { suiTokenProbe } from './sui-token-probe.ts';
import { suiVaultProbe } from './sui-vault-probe.ts';

export { base58Decode, base58Encode };

export const SUI_PROVIDER_PROBE_USAGE = `Usage: sui-provider-probe.ts [--network testnet|mainnet] --grpc <url> --grpc <url> --origin <authOrigin> [--from <address>] [--to <address>] [--token-from <address> [--token-runs <n>]] [--vault-origin <vaultOrigin>] [--record <dir>] [--timeout-ms <n>]
  Checks two Sui gRPC-web endpoints for the approval window's test run on --network (testnet by default): the
  network's chain identifier (it stops on any other), CORS for --origin, SimulateTransaction of an unsigned 1-MIST
  send (nothing signed or sent, on either network) alone and through the window's engine, and that both say a stale
  coin and a send of the whole coin fail. Exits 1 when an endpoint or the pair can't give the test run.
  With --vault-origin (the env's vaultOrigin): the vault's own network check too, through its reader: CORS from
  that origin, the send's coin (valid), the coin with its digest changed, at its version - 1 and as another
  address's (not valid), and 10 checks in a row, each with any 429 and the two endpoints' checkpoint gap.
  With --token-from (testnet only: an address holding testnet USDC coins from Circle's faucet and a SUI coin): the token-send
  check's run too (phase 3b): 1-unit USDC sends through the window's engine, the chain's refusals, the fee from the
  address balance, a recipient that is an object, and --token-runs checks in a row (20 by default).`;

/** The probe send's amount, in MIST. */
export const PROBE_MIST = 1n;
/** Its gas budget (0.01 SUI): a plain send uses about a fifth of it. */
export const PROBE_BUDGET = 10_000_000n;
/** The least a chosen gas coin holds (0.05 SUI): the budget and the amount, with room. */
export const PROBE_MIN_COIN = 50_000_000n;
/** The default recipient: an address nobody holds a key to (all 0x5e); nothing is ever sent to it. */
export const PROBE_RECIPIENT = `0x${'5e'.repeat(32)}`;
const SUI_COIN_TYPE = '0x2::coin::Coin<0x2::sui::SUI>';
const GET_EPOCH = 'sui.rpc.v2.LedgerService/GetEpoch';
const LIST_OWNED = 'sui.rpc.v2.StateService/ListOwnedObjects';

export interface SuiCoinRef {
  objectId: string;
  version: bigint;
  /** base58 of 32 bytes. */
  digest: string;
  balance: bigint;
}

// --- The plain send's bytes (BCS TransactionData V1), written out here; checked by core's own decoder and rule. ---

/** A plain send `from` → `to` of `mist`, its fee paid from `coin`: SplitCoins(GasCoin, [amount]), TransferObjects. */
export function plainSendBytes(o: { from: string; to: string; mist: bigint; coin: Pick<SuiCoinRef, 'objectId' | 'version' | 'digest'>; price: bigint; budget: bigint }): Uint8Array {
  const digest = base58Decode(o.coin.digest);
  if (digest.length !== 32) throw new CliError('a coin digest is not 32 bytes');
  const inputs = [0, ...uleb(8), ...u64(o.mist), 0, ...uleb(32), ...addr(o.to)];
  const commands = [2, /* SplitCoins */ 2, 0, /* GasCoin */ ...uleb(1), 1, 0, 0, /* Input 0 */ 1, /* TransferObjects */ ...uleb(1), 3, 0, 0, 0, 0, /* NestedResult(0, 0) */ 1, 1, 0 /* Input 1 */];
  const gas = [...uleb(1), ...addr(o.coin.objectId), ...u64(o.coin.version), ...uleb(32), ...digest, ...addr(o.from), ...u64(o.price), ...u64(o.budget)];
  return Uint8Array.from([0, /* V1 */ 0, /* ProgrammableTransaction */ ...uleb(2), ...inputs, ...commands, ...addr(o.from), ...gas, 0 /* no expiration */]);
}

/** The send as core's own rule reads it on `network` (the probe's bytes must be exactly what the vault would take). */
export function checkedSend(bytes: Uint8Array, from: string, network: SuiCheckNetwork = 'testnet'): SuiPlainSend {
  const r = suiPlainSend(decodeSuiTransactionData(bytes), from, network);
  if (!r.ok) throw new Error(`the probe's own send is not a plain send: ${r.reason}`);
  return r.send;
}

// --- The two reads the probe needs to build its send: the epoch (gas price, validators) and an address's coins. ---

const fieldMask = (paths: readonly string[]) => paths.map((p) => lenField(1, p)).reduce((a, b) => Uint8Array.from([...a, ...b]), new Uint8Array(0));

/** GetEpoch (the current one): the reference gas price and the active validators' addresses. */
export function epochRequest(): Uint8Array {
  return lenField(2, fieldMask(['reference_gas_price', 'system_state.validators.active_validators.address']));
}

export function parseEpoch(b: Uint8Array): { gasPrice: bigint; validators: string[] } {
  const top = readMessage(b, { 1: { kind: 'message' } });
  const ep = one<Uint8Array>(top, 1);
  if (!ep) throw new Error('GetEpoch: no epoch');
  const e = readMessage(ep, { 3: { kind: 'message' }, 8: { kind: 'varint' } });
  const gasPrice = one<bigint>(e, 8);
  if (gasPrice === undefined || gasPrice === 0n) throw new Error('GetEpoch: no reference gas price');
  const validators: string[] = [];
  const ss = one<Uint8Array>(e, 3);
  const vs = ss ? one<Uint8Array>(readMessage(ss, { 4: { kind: 'message' } }), 4) : undefined;
  if (vs) {
    for (const v of (readMessage(vs, { 2: { kind: 'message', repeated: true } }).get(2) ?? []) as Uint8Array[]) {
      const a = one<string>(readMessage(v, { 2: { kind: 'string' } }), 2);
      const c = a === undefined ? null : canonicalSuiAddress(a);
      if (c) validators.push(c);
    }
  }
  return { gasPrice, validators: [...new Set(validators)] };
}

/** ListOwnedObjects of `owner`'s SUI coins: id, version, digest and balance. */
export function coinsRequest(owner: string): Uint8Array {
  return Uint8Array.from([...lenField(1, owner), ...varintField(2, 50), ...lenField(4, fieldMask(['object_id', 'version', 'digest', 'balance'])), ...lenField(5, SUI_COIN_TYPE)]);
}

export function parseCoins(b: Uint8Array): SuiCoinRef[] {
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

/** The coin a probe send pays from: the largest of at least PROBE_MIN_COIN, or null. */
export const pickCoin = (coins: readonly SuiCoinRef[]): SuiCoinRef | null => [...coins].filter((c) => c.balance >= PROBE_MIN_COIN).sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : a.objectId.localeCompare(b.objectId)))[0] ?? null;

// --- CORS, as the browser checks it for the window's gRPC-web POST. ---

const corsHeaders = (h: Headers): Record<string, string> => {
  const out: Record<string, string> = {};
  h.forEach((v, k) => {
    if (k.startsWith('access-control-') || k === 'vary') out[k] = v;
  });
  return out;
};
const listHas = (v: string | null, item: string) => v !== null && v.split(',').map((x) => x.trim().toLowerCase()).some((x) => x === '*' || x === item);

/**
 * The preflight the window's POST needs (2xx; `Access-Control-Allow-Origin` `*` or exactly `origin`; `content-type`
 * and `x-grpc-web` among the allowed headers; POST allowed or no methods header), then a POST of GetServiceInfo whose
 * answer allows the origin too and exposes `grpc-status` and `grpc-message` (`Access-Control-Expose-Headers` naming
 * both, or `*`). A refusal (a stale coin) arrives in those headers with an empty body: hidden from the page, the window
 * would read every refusal as broken and go silent. No credentials are sent (the window sends none), so `*` is enough.
 */
export async function grpcCorsCheck(url: string, origin: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<{ ok: boolean; line: string; record: unknown }> {
  const target = `${new URL(url).origin}/${SUI_SERVICE_INFO_METHOD}`;
  const pre = await fetchImpl(target, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-grpc-web' }, redirect: 'error', signal });
  const post = await fetchImpl(target, { method: 'POST', headers: { origin, 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' }, body: Uint8Array.of(0, 0, 0, 0, 0), redirect: 'error', signal });
  await pre.arrayBuffer().catch(() => undefined);
  await post.arrayBuffer().catch(() => undefined);
  const record = { preflight: { status: pre.status, headers: corsHeaders(pre.headers) }, post: { status: post.status, headers: corsHeaders(post.headers) } };
  const allows = (h: Headers) => {
    const v = h.get('access-control-allow-origin');
    return v === '*' || v === origin;
  };
  const problems: string[] = [];
  if (pre.status < 200 || pre.status > 299) problems.push(`the preflight answered ${pre.status}`);
  if (!allows(pre.headers)) problems.push(`the preflight doesn't allow ${origin} (access-control-allow-origin: ${JSON.stringify(pre.headers.get('access-control-allow-origin'))})`);
  for (const h of ['content-type', 'x-grpc-web']) if (!listHas(pre.headers.get('access-control-allow-headers'), h)) problems.push(`the preflight doesn't allow the ${h} header`);
  const methods = pre.headers.get('access-control-allow-methods');
  if (methods !== null && !listHas(methods, 'post')) problems.push(`the preflight doesn't allow POST (access-control-allow-methods: ${JSON.stringify(methods)})`);
  if (!allows(post.headers)) problems.push(`the POST's answer doesn't allow ${origin} (access-control-allow-origin: ${JSON.stringify(post.headers.get('access-control-allow-origin'))})`);
  const exposed = post.headers.get('access-control-expose-headers');
  for (const h of ['grpc-status', 'grpc-message']) if (!listHas(exposed, h)) problems.push(`the POST's answer doesn't expose the ${h} header to the page (access-control-expose-headers: ${JSON.stringify(exposed)}), so a refusal would read as a broken answer`);
  return problems.length === 0 ? { ok: true, line: `CORS ok for ${origin}`, record } : { ok: false, line: `CORS: ${problems.join('; ')}: the window can't call it`, record };
}

/** `https://host[:port]` or `http://` on the loopback, nothing after it. */
function isBareOrigin(v: string): boolean {
  try {
    const u = new URL(v);
    return u.origin === v && (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)));
  } catch {
    return false;
  }
}

/** One line for an endpoint's own simulation of the probe send: it must succeed and be exactly the send. */
export function describeSimulation(sim: SuiSimulation, send: SuiPlainSend): { ok: boolean; line: string } {
  if (!sim.ok) return { ok: false, line: `the simulation failed: ${sim.err}` };
  const run = agreeSuiRuns({ kind: 'read', checkpoint: 0n, simulation: sim }, { kind: 'read', checkpoint: 0n, simulation: sim }, true);
  if (run.kind !== 'run') return { ok: false, line: `unexpected: ${run.kind}` };
  const changes = sim.balanceChanges.map((c) => `${c.address === send.from ? 'the sender' : c.address === send.to ? 'the recipient' : c.address} ${c.amount > 0n ? '+' : ''}${c.amount} (${c.coinType})`).join(', ');
  const facts = `epoch ${sim.epoch}, fee ${suiRunFee(run)} MIST, ${changes}, ${sim.changed.length} changed objects, digest ${sim.digest === null ? 'not given' : 'given'}`;
  if (notAsShown(send, run)) return { ok: false, line: `the run is not exactly the send: ${facts}` };
  return { ok: true, line: `ok: exactly the send (${facts})` };
}

export interface SuiProbeOptions {
  /** The network both endpoints must be on; default `testnet`. */
  network?: SuiCheckNetwork;
  grpcs: [string, string];
  origin: string;
  from?: string;
  to?: string;
  record?: string;
  timeoutMs?: number;
  /** Phase 3b's token run: the sender (holds testnet USDC coins and a SUI coin), and how many checks in a row. */
  tokenFrom?: string;
  tokenRuns?: number;
  /** M2e: the env's vaultOrigin; when set, the vault's own network check runs too (sui-vault-probe.ts). */
  vaultOrigin?: string;
  /** Tests only: the token run's fresh recipient and ValidDuring nonce. */
  tokenFresh?: string;
  tokenNonce?: number;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  /** Tests only: the agreement's retry wait. */
  sleep?: (ms: number) => Promise<void>;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

/** Runs the probe; returns the exit code. */
export async function suiProviderProbe(o: SuiProbeOptions): Promise<number> {
  const network = o.network ?? 'testnet';
  if (!isSuiCheckNetwork(network)) throw new CliError(`--network ${String(network)}: must be testnet or mainnet`);
  // The token run's coin type, faucet and expiry are testnet's; mainnet's come with the mainnet token list (M3).
  if (network !== 'testnet' && o.tokenFrom !== undefined) throw new CliError('--token-from is testnet only for now: the mainnet token run comes with the mainnet token list (M3)');
  const chainIdentifier = SUI_CHAIN_IDENTIFIER_OF[network];
  for (const u of o.grpcs) {
    try {
      grpcWebTransport(u);
    } catch {
      throw new CliError(`--grpc ${u}: must be an https origin with no path or credentials (http only on the loopback)`);
    }
  }
  if (new URL(o.grpcs[0]).origin === new URL(o.grpcs[1]).origin) throw new CliError('the two --grpc endpoints must be different origins');
  if (!isBareOrigin(o.origin)) throw new CliError(`--origin ${o.origin}: must be a bare origin (the env's authOrigin, such as https://auth.example)`);
  if (o.vaultOrigin !== undefined && !isBareOrigin(o.vaultOrigin)) throw new CliError(`--vault-origin ${o.vaultOrigin}: must be a bare origin (the env's vaultOrigin, such as https://vault.example)`);
  for (const a of [o.from, o.to, o.tokenFrom]) if (a !== undefined && !isSuiAddress(a)) throw new CliError(`${a} is not a canonical Sui address (0x and 64 lowercase hex characters)`);
  if (o.from !== undefined && o.from === (o.to ?? PROBE_RECIPIENT)) throw new CliError('--from and --to must be different addresses');
  const timeoutMs = o.timeoutMs ?? 15_000;
  const fetchImpl = probeFetch(o.fetchImpl ?? ((...a: Parameters<typeof fetch>) => globalThis.fetch(...a)), (line) => o.log(line));
  const signal = () => AbortSignal.timeout(timeoutMs);
  if (o.record) mkdirSync(o.record, { recursive: true });
  const all: { url: string; method: string; request: string; answer?: string; error?: string }[] = [];
  let n = 0;
  /** A transport that records every call (base64 of the request and of the answer message, or the error). */
  const transport = (url: string): SuiGrpcTransport => {
    const t = grpcWebTransport(url, fetchImpl, 1024 * 1024);
    return {
      name: t.name,
      async unary(method, body, s) {
        const rec: (typeof all)[number] = { url: t.name, method, request: b64(body) };
        all.push(rec);
        const save = () => {
          if (o.record) writeFileSync(join(o.record, `${String(++n).padStart(2, '0')}-${new URL(url).hostname}-${method.split('/')[1]}.json`), `${JSON.stringify(rec, null, 2)}\n`);
        };
        try {
          const answer = await t.unary(method, body, s);
          rec.answer = b64(answer);
          return answer;
        } catch (e) {
          rec.error = e instanceof GrpcStatusError ? `gRPC ${e.code}: ${e.detail}` : (e as Error).message;
          throw e;
        } finally {
          save();
        }
      },
    };
  };
  const transports = o.grpcs.map(transport) as [SuiGrpcTransport, SuiGrpcTransport];
  let failures = 0;
  const fail = (line: string) => {
    o.log(line);
    failures++;
  };
  const done = () => {
    if (o.record) {
      const bundle = { _about: `REAL answers recorded by scripts/sui-provider-probe.ts --record on ${new Date().toISOString().slice(0, 10)} (Sui ${network}; only public addresses and chain data; base64 of each gRPC message)`, real: true, network, origin: o.origin, records: all };
      writeFileSync(join(o.record, 'recordings.json'), `${JSON.stringify(bundle, null, 2)}\n`);
    }
    o.log(
      failures === 0
        ? `result: both endpoints support the Sui ${network === 'testnet' ? '' : `${network} `}test run${o.tokenFrom !== undefined ? ' and the token-send check' : ''}${o.vaultOrigin !== undefined ? ' and the vault’s network check' : ''}`
        : `result: ${failures} check(s) failed: see above`,
    );
    return failures === 0 ? 0 : 1;
  };

  let epochNow: bigint | null = null;
  for (const t of transports) {
    try {
      const info = parseServiceInfo(await t.unary(SUI_SERVICE_INFO_METHOD, serviceInfoRequest(), signal()));
      epochNow ??= info.epoch;
      if (info.chainId === chainIdentifier) o.log(`${t.name}: ${network} (chain ${info.chainId}), checkpoint ${info.checkpoint}, epoch ${info.epoch ?? '?'}, ${info.server ?? 'server not named'}`);
      else fail(`${t.name}: chain identifier ${info.chainId}, not ${network}'s ${chainIdentifier}: stopping`);
    } catch (e) {
      fail(`${t.name}: GetServiceInfo failed (${(e as Error).message})`);
    }
  }
  if (failures > 0) return done();
  for (const url of o.grpcs) {
    const origin = new URL(url).origin;
    try {
      const c = await grpcCorsCheck(url, o.origin, fetchImpl, signal());
      if (c.ok) o.log(`${origin}: ${c.line}`);
      else fail(`${origin}: ${c.line}`);
    } catch (e) {
      fail(`${origin}: CORS check failed (${(e as Error).message})`);
    }
  }

  // The send: a sender with a SUI coin, the gas price, from the first endpoint (public data).
  const first = transports[0];
  let from = o.from;
  let coin: SuiCoinRef | null = null;
  let price: bigint;
  try {
    const epoch = parseEpoch(await first.unary(GET_EPOCH, epochRequest(), signal()));
    price = epoch.gasPrice;
    const candidates = from !== undefined ? [from] : epoch.validators.slice(0, 20);
    for (const a of candidates) {
      coin = pickCoin(parseCoins(await first.unary(LIST_OWNED, coinsRequest(a), signal())));
      if (coin) {
        from = a;
        break;
      }
    }
    if (!coin || from === undefined) throw new Error(o.from !== undefined ? `--from holds no SUI coin of at least ${PROBE_MIN_COIN} MIST` : `no active validator holds a SUI coin of at least 0.05 SUI: give --from <a ${network} address holding ${network === 'testnet' ? 'test SUI' : 'SUI'}>`);
    o.log(`the send: ${PROBE_MIST} MIST from ${from}${o.from === undefined ? ` (an active ${network} validator’s address)` : ''} to ${o.to ?? PROBE_RECIPIENT}, fee from coin ${coin.objectId} v${coin.version} (${coin.balance} MIST), gas price ${price}, budget ${PROBE_BUDGET}`);
  } catch (e) {
    fail(`${first.name}: finding the send's sender and coin failed (${(e as Error).message})`);
    return done();
  }
  const to = o.to ?? PROBE_RECIPIENT;
  const bytesOf = (c: Pick<SuiCoinRef, 'objectId' | 'version' | 'digest'>, mist: bigint) => plainSendBytes({ from: from as string, to, mist, coin: c, price, budget: PROBE_BUDGET });
  const txBytes = bytesOf(coin, PROBE_MIST);
  const send = checkedSend(txBytes, from, network);

  // Each endpoint alone.
  for (const t of transports) {
    const started = Date.now();
    try {
      const r = describeSimulation(parseSimulation(await t.unary(SUI_SIMULATE_METHOD, simulateRequest(txBytes), signal())), send);
      if (r.ok) o.log(`${t.name} alone: ${r.line} (${Date.now() - started} ms)`);
      else fail(`${t.name} alone: ${r.line} (${Date.now() - started} ms)`);
    } catch (e) {
      fail(`${t.name} alone: ${e instanceof GrpcStatusError ? `gRPC status ${e.code}: ${e.detail}` : (e as Error).message} (${Date.now() - started} ms)`);
    }
  }

  // Both together, through the window's own engine.
  const source = suiTestRunSource({ network, endpoints: transports, ...(o.sleep ? { sleep: (ms: number) => (o.sleep as (ms: number) => Promise<void>)(ms) } : {}) });
  const req = { send, txBytes };
  const started = Date.now();
  const run = await source.run(req, signal());
  if (run.kind === 'run' && !notAsShown(send, run)) o.log(`both together: the run, agreed in epoch ${run.epoch}, exactly the send and nothing else (${Date.now() - started} ms)`);
  else fail(`both together: ${run.kind}${'why' in run ? ` (${run.why})` : ''}${run.kind === 'run' ? ', but it shows something other than exactly the send' : ''} (${Date.now() - started} ms)`);
  const recheck = await source.recheck(req, signal());
  if (recheck === 'ok') o.log('Approve’s re-check: ok (both ran it again; neither says it fails)');
  else fail(`Approve’s re-check: ${recheck}`);

  // A stale coin reference (the coin's digest changed: what a coin spent elsewhere looks like): both must say it fails.
  const digest = base58Decode(coin.digest);
  digest[0] = (digest[0] as number) ^ 0xff;
  await expectFails('a stale coin', bytesOf({ ...coin, digest: base58Encode(digest) }, PROBE_MIST), 'other');
  // The whole coin: less is left once the budget is set aside, so the split fails for want of funds.
  await expectFails('a send of the whole coin', bytesOf(coin, coin.balance), 'funds');

  if (o.vaultOrigin !== undefined) {
    // The vault's reader asks as the vault does (its own order and re-ask), on the send's coin.
    await suiVaultProbe({
      grpcs: o.grpcs,
      vaultOrigin: o.vaultOrigin,
      network,
      owner: from as string,
      coin: { objectId: coin.objectId, version: coin.version, digest: coin.digest },
      fetchImpl,
      signal,
      log: o.log,
      fail,
      corsCheck: grpcCorsCheck,
      ...(o.sleep ? { sleep: o.sleep } : {}),
      onRead: (r) => {
        const rec = { url: r.provider, method: 'vault-read', request: '', answer: JSON.stringify(r, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)) };
        all.push(rec);
        if (o.record) writeFileSync(join(o.record, `${String(++n).padStart(2, '0')}-${new URL(r.provider).hostname}-vault-read.json`), `${JSON.stringify(rec, null, 2)}\n`);
      },
    });
  }

  if (o.tokenFrom !== undefined) {
    // The token run's fee: --token-from's own largest SUI coin (public data, from the first endpoint).
    let gasCoin: SuiCoinRef | null = null;
    try {
      gasCoin = pickCoin(parseCoins(await first.unary(LIST_OWNED, coinsRequest(o.tokenFrom), signal())));
    } catch (e) {
      fail(`${first.name}: listing --token-from's SUI coins failed (${(e as Error).message})`);
    }
    if (!gasCoin) fail(`--token-from holds no SUI coin of at least ${PROBE_MIN_COIN} MIST for the fee: get test SUI and run again`);
    else if (epochNow === null) fail('no epoch from GetServiceInfo: the token run’s ValidDuring needs one');
    else {
      o.log(`the token run's fee from --token-from's coin ${gasCoin.objectId} v${gasCoin.version} (${gasCoin.balance} MIST), epoch ${epochNow}`);
      await suiTokenProbe({
        transports,
        log: o.log,
        fail,
        signal,
        now: () => Date.now(),
        ...(o.sleep ? { sleep: o.sleep } : {}),
        gasCoin,
        price,
        epoch: epochNow,
        from: o.tokenFrom,
        runs: o.tokenRuns ?? 20,
        ...(o.tokenFresh !== undefined ? { fresh: o.tokenFresh } : {}),
        ...(o.tokenNonce !== undefined ? { nonce: o.tokenNonce } : {}),
      });
    }
  }
  return done();

  async function expectFails(what: string, bytes: Uint8Array, why: 'funds' | 'other') {
    const s = checkedSend(bytes, from as string, network);
    for (const t of transports) {
      try {
        const sim = parseSimulation(await t.unary(SUI_SIMULATE_METHOD, simulateRequest(bytes), signal()));
        o.log(`${t.name}, ${what}: ${sim.ok ? 'it succeeds (unexpected)' : `it fails in execution (${sim.err}${suiFailWhy(sim.err) === 'funds' ? ', funds' : ''})`}`);
      } catch (e) {
        o.log(`${t.name}, ${what}: ${e instanceof GrpcStatusError ? `refused before running, gRPC status ${e.code}: ${e.detail} (${suiObjectRefusal(e) ? 'a stale or missing object: the window counts it as "fails"' : 'not a refusal the window knows: it counts it as unavailable'})` : (e as Error).message}`);
      }
    }
    const r = await suiTestRunSource({ network, endpoints: transports, ...(o.sleep ? { sleep: (ms: number) => (o.sleep as (ms: number) => Promise<void>)(ms) } : {}) }).run({ send: s, txBytes: bytes }, signal());
    if (r.kind === 'would_fail' && (why === 'other' || r.why === 'funds')) o.log(`both together, ${what}: would fail${r.why === 'funds' ? ', for want of funds' : ''}, as it should`);
    else fail(`both together, ${what}: ${r.kind}${'why' in r ? ` (${r.why})` : ''}, expected would fail${why === 'funds' ? ' for want of funds' : ''}`);
  }
}

/** The CLI: parses argv and runs the probe. */
export async function suiProviderProbeCli(argv: readonly string[], log: (line: string) => void): Promise<number> {
  const args = parseCli(argv, { strings: ['network', 'origin', 'from', 'to', 'token-from', 'token-runs', 'vault-origin', 'record', 'timeout-ms'], multiple: ['grpc'] });
  const network = args.str('network') ?? 'testnet';
  if (!isSuiCheckNetwork(network)) throw new CliError(`--network ${network}: must be testnet or mainnet`);
  const grpcs = args.list('grpc');
  if (grpcs.length !== 2) throw new CliError('give exactly two --grpc endpoints, from different companies');
  const origin = args.required('origin');
  const from = args.str('from');
  const to = args.str('to');
  const record = args.str('record');
  const tokenFrom = args.str('token-from');
  if (tokenFrom === undefined && args.str('token-runs') !== undefined) throw new CliError('--token-runs needs --token-from');
  const vaultOrigin = args.str('vault-origin');
  return suiProviderProbe({
    network,
    ...(vaultOrigin ? { vaultOrigin } : {}),
    grpcs: [grpcs[0] as string, grpcs[1] as string],
    origin,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(record ? { record } : {}),
    ...(tokenFrom ? { tokenFrom, tokenRuns: args.int('token-runs', 20, { min: 0, max: 50 }) } : {}),
    timeoutMs: args.int('timeout-ms', 15_000, { min: 1000, max: 120_000 }),
    log,
  });
}
