// solana-provider-probe.ts's body: checks, once and by hand, that two public Solana endpoints answer what the
// approval window's test run needs (D1104), within their rate limits with calls spaced. A person runs it before a
// provider goes into a manifest's `solana.preview` (devnet, the default) or its `mainnet.preview` (`--network
// mainnet`, M2 of the Solana and Sui mainnet work, D1163); nothing schedules it.
//
// Read-only on either network: no key, nothing signed, nothing sent to the network (a simulation executes nothing).
// Every request carries one generic client name (probe-fetch.ts) and no user data. What it calls, per endpoint, each
// call at least --spacing-ms after the previous one to that endpoint started (OnFinality's keyless endpoint answers a
// second call at once with 429):
//   - getGenesisHash: must be the network's (core's SOLANA_GENESIS_HASH_OF); on a mismatch it stops there;
//   - the browser's CORS preflight and a POST (getGenesisHash) with `Origin: --origin` (the window calls from there);
//   - then the two again back to back, as a browser sends them (reported, not a failure: a provider limited to one
//     request a second refuses the POST, and the window tries it once more after the spacing);
//   - getMultipleAccounts of the two addresses, and simulateTransaction of an unsigned plain SOL send between them,
//     built here (one all-zero signature, `sigVerify: false`, `replaceRecentBlockhash: false`), with those two
//     accounts back.
// Then the window's own engine on both together (core solana-preview: the run, then Approve's re-check). The send's
// two addresses are --from and --to, or else two quiet public accounts: delinquent devnet validators' identities
// (System accounts holding at least 0.01 SOL that pay no vote fees; getVoteAccounts and getMultipleAccounts on the
// first endpoint; on mainnet, mainnet validators' the same way). Busy accounts make two honest providers a few slots apart read different balances, and the pair
// then rightly says "disagree". Its blockhash is the first endpoint's latest (getLatestBlockhash). Amount: 1 lamport. `--record <dir>` writes every request and raw answer there, and
// `recordings.json` with them all (only public addresses and chain data).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOLANA_GENESIS_HASH_OF, type SolanaCheckNetwork, decodeSolanaMessage, isSolanaCheckNetwork, isSolanaAddress, parseSolanaAddress, solanaPlainTransfer, type SolanaPlainTransfer } from '@hana-id/core';
import { type PreviewTransport, type SolanaProviderRead, SOLANA_PROVIDER_SPACING_MS, SolanaReadError, fetchTransport, isEndpointUrl, notAsShown, parseAccounts, parseSimulation, rpcResult, solanaTestRunSource } from '@hana-id/core/solana-preview';
import { CliError, parseCli } from './cli.ts';
import { corsCheck } from './evm-preview-probe.ts';
import { probeFetch } from './probe-fetch.ts';
import { solanaTokenProbe } from './solana-token-probe.ts';
import { solanaVaultProbe } from './solana-vault-probe.ts';

export const SOLANA_PROVIDER_PROBE_USAGE = `Usage: solana-provider-probe.ts [--network devnet|mainnet] --rpc <url> --rpc <url> --origin <authOrigin> [--from <address> --to <address>] [--token-from <address> [--token-to <address>] [--token-handed <address>]] [--vault-origin <vaultOrigin>] [--record <dir>] [--spacing-ms <n>] [--timeout-ms <n>]
  Checks two Solana endpoints for the approval window's test run on --network (devnet by default; mainnet is
  mainnet-beta): the network's genesis hash (it stops on any other), CORS for --origin, getMultipleAccounts and
  simulateTransaction of an unsigned 1-lamport send (nothing signed or sent, on either network), each call to one
  endpoint --spacing-ms apart (default ${SOLANA_PROVIDER_SPACING_MS}); then the window's engine on both together.
  With --token-from (devnet only: an address holding devnet USDC and a little SOL): the token-send check's run too
  (phase 3b): a 1-unit USDC send to a fresh address and to --token-to, through the window's engine, and the
  programs' refusals. With --vault-origin (the env's vaultOrigin): the vault's own network check too, through its
  reader: CORS from that origin, a fresh blockhash (valid), the other network's genesis hash (not valid), and 10
  checks in a row, each with any 429 and the two endpoints' slot gap.
  With --network mainnet, --rpc may be given once: the staff mainnet demo's one-provider mode (D1173), which the
  output says on its first and last lines; live apps need a second independent provider (mainnet-readiness row 7.31).
  Exits 1 when an endpoint or the pair can't give the test run.`;

/** The line the probe prints first and last in the one-provider mode (D1173). */
export const ONE_PROVIDER_NOTE = "one provider: the staff mainnet demo's one-provider mode (D1173). Its accepted risk: this provider alone vouches for mainnet and the test run, with no second company to agree; live apps need a second independent provider before they sign on Solana mainnet (docs/mainnet-readiness.md row 7.31)";

/** How many --rpc endpoints: two, or one with --network mainnet only (D1173). */
const ENDPOINTS_RULE = "give exactly two --rpc endpoints, from different companies (one only with --network mainnet: the staff demo's one-provider mode, D1173)";

/** The probe send's amount, in lamports. */
export const PROBE_LAMPORTS = 1n;
/** The least a chosen sender holds (0.01 SOL): the amount, the fee and its rent minimum, with room. */
export const QUIET_MIN_LAMPORTS = 10_000_000n;
const SYSTEM_PROGRAM = '11111111111111111111111111111111';
/**
 * The most addresses one getMultipleAccounts names: PublicNode's keyless mainnet endpoint refuses more than 10 (HTTP
 * 403, "A maximum of 10 accounts is allowed", seen 2026-12-17); the window's own run names at most 6.
 */
export const MAX_ACCOUNTS_PER_CALL = 10;

/** The legacy message of a plain SOL send `from` → `to` of `lamports` under `blockhash`: what every library compiles. */
export function plainSendMessage(from: string, to: string, lamports: bigint, blockhash: string): Uint8Array {
  const key = (a: string) => {
    try {
      return parseSolanaAddress(a);
    } catch {
      throw new CliError(`${a} is not a Solana address`);
    }
  };
  const amount = new Uint8Array(8);
  new DataView(amount.buffer).setBigUint64(0, lamports, true);
  return Uint8Array.from([1, 0, 1, 3, ...key(from), ...key(to), ...new Uint8Array(32), ...key(blockhash), 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...amount]);
}

export interface SolanaProbeOptions {
  /** The network both endpoints must be on; default `devnet`. */
  network?: SolanaCheckNetwork;
  /** Two endpoints; one only with `network: 'mainnet'` (the staff demo's one-provider mode, D1173). */
  rpcs: readonly [string, string] | readonly [string];
  origin: string;
  from?: string;
  to?: string;
  /** Phase 3b's token run: the sender (holds devnet USDC), an existing account's owner, one handed to another owner. */
  tokenFrom?: string;
  tokenTo?: string;
  tokenHanded?: string;
  /** Tests only: the token run's fresh recipient. */
  tokenFresh?: string;
  /** M2d: the env's vaultOrigin; when set, the vault's own network check runs too (solana-vault-probe.ts). */
  vaultOrigin?: string;
  record?: string;
  spacingMs?: number;
  timeoutMs?: number;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  /** Tests only: the clock and the wait between calls. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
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

/** One line for an endpoint's own reading of the probe send: the run must succeed and move exactly the amount and the fee. */
export function describeRead(read: SolanaProviderRead, t: SolanaPlainTransfer): { ok: boolean; line: string } {
  if (read.kind === 'unavailable') return { ok: false, line: `unavailable (${read.why})` };
  if (!read.simulation.ok) return { ok: false, line: `the simulation failed: ${read.simulation.err} (slot ${read.slot})` };
  const [fb, tb] = read.before;
  const [fa, ta] = read.simulation.after;
  if (!fb || !fa) return { ok: false, line: 'the sender has no account before or after' };
  const fell = fb.lamports - fa.lamports;
  const rose = (ta?.lamports ?? 0n) - (tb?.lamports ?? 0n);
  if (fell !== t.lamports + t.feeLamports || rose !== t.lamports) return { ok: false, line: `the sender fell by ${fell} and the recipient rose by ${rose} lamports, expected ${t.lamports + t.feeLamports} and ${t.lamports}` };
  return { ok: true, line: `ok: slots ${read.beforeSlot} → ${read.slot}, the sender −${fell} (the amount and the ${t.feeLamports}-lamport fee), the recipient +${rose}` };
}

/** Runs the probe; returns the exit code. */
export async function solanaProviderProbe(o: SolanaProbeOptions): Promise<number> {
  const network = o.network ?? 'devnet';
  if (!isSolanaCheckNetwork(network)) throw new CliError(`--network ${String(network)}: must be devnet or mainnet`);
  // The token run's mints, frozen account and token list are devnet's; mainnet's come with the mainnet token list (M3).
  if (network !== 'devnet' && o.tokenFrom !== undefined) throw new CliError('--token-from is devnet only for now: the mainnet token run comes with the mainnet token list (M3)');
  const genesisHash = SOLANA_GENESIS_HASH_OF[network];
  const count: number = o.rpcs.length;
  const single = count === 1;
  if (count !== 1 && count !== 2) throw new CliError(ENDPOINTS_RULE);
  if (single && network !== 'mainnet') throw new CliError(ENDPOINTS_RULE);
  for (const u of o.rpcs) if (!isEndpointUrl(u)) throw new CliError(`--rpc ${u}: must be https with no credentials (http only on the loopback)`);
  if (!single && new URL(o.rpcs[0]).origin === new URL(o.rpcs[1] as string).origin) throw new CliError('the two --rpc endpoints must be different origins');
  if (!isBareOrigin(o.origin)) throw new CliError(`--origin ${o.origin}: must be a bare origin (the env's authOrigin, such as https://auth.example)`);
  if (o.vaultOrigin !== undefined && !isBareOrigin(o.vaultOrigin)) throw new CliError(`--vault-origin ${o.vaultOrigin}: must be a bare origin (the env's vaultOrigin, such as https://vault.example)`);
  if ((o.from === undefined) !== (o.to === undefined)) throw new CliError('give both --from and --to, or neither');
  for (const a of [o.from, o.to]) if (a !== undefined && !isSolanaAddress(a)) throw new CliError(`${a} is not a Solana address`);
  if (o.from !== undefined && o.from === o.to) throw new CliError('--from and --to must be different addresses');
  if (o.tokenFrom === undefined && (o.tokenTo !== undefined || o.tokenHanded !== undefined)) throw new CliError('--token-to and --token-handed need --token-from');
  for (const a of [o.tokenFrom, o.tokenTo, o.tokenHanded]) if (a !== undefined && !isSolanaAddress(a)) throw new CliError(`${a} is not a Solana address`);
  if (o.tokenFrom !== undefined && (o.tokenFrom === o.tokenTo || o.tokenFrom === o.tokenHanded)) throw new CliError('--token-from must differ from --token-to and --token-handed');
  const spacing = o.spacingMs ?? SOLANA_PROVIDER_SPACING_MS;
  const timeoutMs = o.timeoutMs ?? 15_000;
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const fetchImpl = probeFetch(o.fetchImpl ?? ((...a: Parameters<typeof fetch>) => globalThis.fetch(...a)), (line) => o.log(line));
  const signal = () => AbortSignal.timeout(timeoutMs);
  if (o.record) mkdirSync(o.record, { recursive: true });
  const all: { url: string; request: unknown; answer: string }[] = [];
  let n = 0;
  /** When the last call to each origin started. */
  const last = new Map<string, number>();
  const pace = async (url: string) => {
    const at = last.get(new URL(url).origin);
    if (at !== undefined && at + spacing > now()) await sleep(at + spacing - now());
    last.set(new URL(url).origin, now());
  };
  /** A transport that keeps the spacing and records every call. */
  const transport = (url: string): PreviewTransport => {
    const t = fetchTransport(url, fetchImpl);
    return {
      name: t.name,
      async send(body, s) {
        await pace(url);
        const answer = await t.send(body, s);
        const request = JSON.parse(body) as { method: string };
        all.push({ url: t.name, request, answer });
        if (o.record) writeFileSync(join(o.record, `${String(++n).padStart(2, '0')}-${new URL(url).hostname}-${request.method}.json`), `${JSON.stringify({ url: t.name, request, answer }, null, 2)}\n`);
        return answer;
      },
    };
  };
  const transports = o.rpcs.map(transport) as [PreviewTransport, PreviewTransport] | [PreviewTransport];
  if (single) o.log(ONE_PROVIDER_NOTE);
  let id = 0;
  const ask = async (t: PreviewTransport, method: string, params: unknown[]): Promise<unknown> => {
    const call = ++id;
    return rpcResult(await t.send(JSON.stringify({ jsonrpc: '2.0', id: call, method, params }), signal()), call);
  };
  let failures = 0;
  const fail = (line: string) => {
    o.log(line);
    failures++;
  };

  for (const t of transports) {
    try {
      const g = await ask(t, 'getGenesisHash', []);
      if (g === genesisHash) o.log(`${t.name}: ${network} (genesis ${g})`);
      else fail(`${t.name}: genesis hash ${JSON.stringify(g)}, not ${network}'s ${genesisHash}: stopping`);
    } catch (e) {
      fail(`${t.name}: getGenesisHash failed (${(e as Error).message})`);
    }
  }
  if (failures > 0) {
    o.log(`result: ${failures} check(s) failed: see above`);
    return 1;
  }
  for (const url of o.rpcs) {
    const origin = new URL(url).origin;
    try {
      // The preflight and the POST are two requests to the provider's limit: each spaced, as the others.
      const paced = (async (u: string, init?: RequestInit) => {
        await pace(url);
        return fetchImpl(u, init);
      }) as typeof fetch;
      const c = await corsCheck(url, o.origin, paced, signal(), JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash', params: [] }));
      if (c.ok) o.log(`${origin}: ${c.line}`);
      else fail(`${origin}: ${c.line}`);
    } catch (e) {
      fail(`${origin}: CORS check failed (${(e as Error).message})`);
    }
  }
  // As a browser does it: the preflight and the POST back to back (the window's first call to a provider, and again
  // once the preflight's cache runs out). Reported, not a failure: the window tries a refused call once more after
  // the spacing.
  for (const url of o.rpcs) {
    const origin = new URL(url).origin;
    try {
      await pace(url);
      const c = await corsCheck(url, o.origin, fetchImpl, signal(), JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash', params: [] }));
      last.set(origin, now());
      const { preflight, post } = c.record;
      const age = preflight.headers['access-control-max-age'];
      const refused = preflight.status < 200 || preflight.status > 299 || post.status === 429;
      o.log(
        `${origin}: back to back, as a browser: preflight ${preflight.status}, POST ${post.status}${age ? ` (preflight cached ${age} s)` : ''}${
          refused ? ": the window's first call there is refused and tried once more after the spacing" : ''
        }`,
      );
    } catch (e) {
      o.log(`${origin}: back to back, as a browser: ${(e as Error).message}: the window's first call there fails and is tried once more after the spacing`);
    }
  }

  // The send: its two addresses and a current blockhash, from the first endpoint.
  let from = o.from;
  let to = o.to;
  let blockhash: string;
  try {
    if (from === undefined || to === undefined) {
      // Quiet accounts: a validator that votes pays a fee from its identity every slot, so two providers a few slots
      // apart read different balances and rightly disagree. A delinquent validator's identity doesn't vote.
      const votes = (await ask(transports[0], 'getVoteAccounts', [{ commitment: 'confirmed' }])) as { delinquent?: { nodePubkey?: unknown }[] };
      const ids = [...new Set((votes.delinquent ?? []).map((v) => v.nodePubkey).filter(isSolanaAddress))].sort();
      // Every delinquent identity may be read (no cap, as when they were read in one call), stopping once two are found.
      const funded: string[] = [];
      for (let i = 0; i < ids.length && funded.length < 2; i += MAX_ACCOUNTS_PER_CALL) {
        const chunk = ids.slice(i, i + MAX_ACCOUNTS_PER_CALL);
        const found = parseAccounts(await ask(transports[0], 'getMultipleAccounts', [chunk, { commitment: 'confirmed', encoding: 'base64' }]), chunk.length).accounts;
        funded.push(
          ...chunk.filter((_, j) => {
            const a = found[j];
            return a !== null && a !== undefined && a.owner === SYSTEM_PROGRAM && a.data === '' && a.lamports >= QUIET_MIN_LAMPORTS;
          }),
        );
      }
      if (funded.length < 2) throw new Error('fewer than two quiet funded accounts found: give --from and --to');
      [from, to] = funded.slice(0, 2) as [string, string];
      o.log(`the send: 1 lamport from ${from} to ${to} (two delinquent ${network} validators' identities: quiet System accounts holding SOL)`);
    } else o.log(`the send: 1 lamport from ${from} to ${to}`);
    const latest = (await ask(transports[0], 'getLatestBlockhash', [{ commitment: 'confirmed' }])) as { value?: { blockhash?: unknown } };
    if (!isSolanaAddress(latest.value?.blockhash)) throw new Error('no blockhash');
    blockhash = latest.value.blockhash;
  } catch (e) {
    fail(`${transports[0].name}: reading the send's addresses or blockhash failed (${(e as Error).message})`);
    o.log(`result: ${failures} check(s) failed: see above`);
    return 1;
  }
  const messageBytes = plainSendMessage(from, to, PROBE_LAMPORTS, blockhash);
  const checked = solanaPlainTransfer(decodeSolanaMessage(messageBytes), from);
  if (!checked.ok) throw new Error(`the probe's own send is not a plain send: ${checked.reason}`);
  const transfer = checked.transfer;
  const wire = Buffer.from(Uint8Array.from([1, ...new Uint8Array(64), ...messageBytes])).toString('base64');
  const watched = [from, to];

  // Each endpoint alone, as the engine asks it.
  for (const t of transports) {
    const started = now();
    let read: SolanaProviderRead;
    try {
      const before = parseAccounts(await ask(t, 'getMultipleAccounts', [watched, { commitment: 'confirmed', encoding: 'base64' }]), 2);
      const sim = parseSimulation(await ask(t, 'simulateTransaction', [wire, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed', minContextSlot: before.slot, accounts: { encoding: 'base64', addresses: watched } }]), 2, 3);
      read = { kind: 'read', beforeSlot: before.slot, slot: sim.slot, before: before.accounts, simulation: sim.simulation };
    } catch (e) {
      read = { kind: 'unavailable', why: e instanceof SolanaReadError ? e.why : (e as Error).message === 'HTTP 429' ? 'refused' : 'network' };
      o.log(`${t.name} alone: ${(e as Error).message}`);
    }
    const r = describeRead(read, transfer);
    if (r.ok) o.log(`${t.name} alone: ${r.line} (${now() - started} ms)`);
    else fail(`${t.name} alone: ${r.line} (${now() - started} ms)`);
  }

  // Both together, through the window's own engine (a fresh source: its genesis check, its spacing, its retry); in the
  // one-provider mode (D1173) the engine on that one, as a demo build's window runs it.
  const source = single
    ? solanaTestRunSource({ network, endpoints: [transports[0]], oneProvider: true, spacingMs: spacing, now, sleep: (ms) => sleep(ms) })
    : solanaTestRunSource({ network, endpoints: transports as [PreviewTransport, PreviewTransport], spacingMs: spacing, now, sleep: (ms) => sleep(ms) });
  const together = single ? 'the window’s engine on the one provider' : 'both together';
  const started = now();
  const run = await source.run({ transfer, messageBytes }, signal());
  if (run.kind === 'run' && !notAsShown(transfer, run)) o.log(`${together}: the run, ${single ? 'read' : 'agreed'} at slot ${run.slot}, exactly the send and nothing else (${now() - started} ms)`);
  else fail(`${together}: ${run.kind}${'why' in run ? ` (${run.why})` : ''}${run.kind === 'run' ? ', but it shows something other than exactly the send' : ''} (${now() - started} ms)`);
  const recheck = await source.recheck({ transfer, messageBytes }, signal());
  if (recheck === 'ok') o.log(single ? 'Approve’s re-check: ok (the one provider ran it again; it doesn’t say it fails)' : 'Approve’s re-check: ok (both ran it again; neither says it fails)');
  else fail(`Approve’s re-check: ${recheck}`);

  if (o.tokenFrom !== undefined) {
    await solanaTokenProbe({
      // Devnet only (refused on mainnet above), so always two here.
      transports: transports as [PreviewTransport, PreviewTransport],
      ask,
      log: o.log,
      fail,
      now,
      sleep,
      spacing,
      signal,
      blockhash,
      from: o.tokenFrom,
      ...(o.tokenTo !== undefined ? { to: o.tokenTo } : {}),
      ...(o.tokenHanded !== undefined ? { handed: o.tokenHanded } : {}),
      ...(o.tokenFresh !== undefined ? { fresh: o.tokenFresh } : {}),
    });
  }

  if (o.vaultOrigin !== undefined) {
    // The vault's reader asks as the vault does (its own order and re-ask, not this probe's spacing).
    await solanaVaultProbe({
      rpcs: o.rpcs,
      vaultOrigin: o.vaultOrigin,
      network,
      fetchImpl,
      signal,
      log: o.log,
      fail,
      sleep,
      onAnswer: (url, request, answer) => {
        all.push({ url, request, answer });
        if (o.record) writeFileSync(join(o.record, `${String(++n).padStart(2, '0')}-${new URL(url).hostname}-vault-${(request as { method?: string }).method ?? 'call'}.json`), `${JSON.stringify({ url, request, answer }, null, 2)}\n`);
      },
    });
  }

  if (o.record) {
    const bundle = { _about: `REAL answers recorded by scripts/solana-provider-probe.ts --record on ${new Date().toISOString().slice(0, 10)} (Solana ${network}; only public addresses and chain data)`, real: true, network, origin: o.origin, records: all };
    writeFileSync(join(o.record, 'recordings.json'), `${JSON.stringify(bundle, null, 2)}\n`);
  }
  o.log(
    failures === 0
      ? `result: ${single ? 'the one endpoint supports' : 'both endpoints support'} the Solana ${network === 'devnet' ? '' : `${network} `}test run${o.tokenFrom !== undefined ? ' and the token-send check' : ''}${o.vaultOrigin !== undefined ? ' and the vault’s network check' : ''}${single ? ' in the one-provider mode (D1173: the staff demo only)' : ''}`
      : `result: ${failures} check(s) failed: see above`,
  );
  if (single) o.log(ONE_PROVIDER_NOTE);
  return failures === 0 ? 0 : 1;
}

/** The CLI: parses argv and runs the probe. */
export async function solanaProviderProbeCli(argv: readonly string[], log: (line: string) => void): Promise<number> {
  const args = parseCli(argv, { strings: ['network', 'origin', 'from', 'to', 'token-from', 'token-to', 'token-handed', 'vault-origin', 'record', 'spacing-ms', 'timeout-ms'], multiple: ['rpc'] });
  const network = args.str('network') ?? 'devnet';
  if (!isSolanaCheckNetwork(network)) throw new CliError(`--network ${network}: must be devnet or mainnet`);
  const rpcs = args.list('rpc');
  if (!(rpcs.length === 2 || (rpcs.length === 1 && network === 'mainnet'))) throw new CliError(ENDPOINTS_RULE);
  const origin = args.required('origin');
  const from = args.str('from');
  const to = args.str('to');
  const record = args.str('record');
  const tokenFrom = args.str('token-from');
  const tokenTo = args.str('token-to');
  const tokenHanded = args.str('token-handed');
  const vaultOrigin = args.str('vault-origin');
  return solanaProviderProbe({
    network,
    ...(vaultOrigin ? { vaultOrigin } : {}),
    ...(tokenFrom ? { tokenFrom } : {}),
    ...(tokenTo ? { tokenTo } : {}),
    ...(tokenHanded ? { tokenHanded } : {}),
    rpcs: rpcs.length === 1 ? [rpcs[0] as string] : [rpcs[0] as string, rpcs[1] as string],
    origin,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(record ? { record } : {}),
    spacingMs: args.int('spacing-ms', SOLANA_PROVIDER_SPACING_MS, { min: 0, max: 10_000 }),
    timeoutMs: args.int('timeout-ms', 15_000, { min: 1000, max: 120_000 }),
    log,
  });
}
