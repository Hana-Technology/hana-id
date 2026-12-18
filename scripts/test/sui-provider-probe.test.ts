// The Sui provider probe (scripts/sui-provider-probe.ts), against a scripted gRPC-web fetch only: what it asks, the
// send it builds (core's own decoder and rule read it), what it reports, its refusals, and --record. Nothing here talks
// to a network.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SUI_MAINNET_CHAIN_IDENTIFIER, SUI_TESTNET_CHAIN_IDENTIFIER, decodeSuiTransactionData, suiPlainSend, suiTransactionDigest } from '@hana-id/core';
import { all, lenField, one, readMessage, varintField } from '@hana-id/core/sui-preview';
import { CliError } from '../lib/cli.ts';
import { PROBE_USER_AGENT } from '../lib/probe-fetch.ts';
import { PROBE_BUDGET, PROBE_MIST, PROBE_RECIPIENT, base58Decode, base58Encode, coinsRequest, epochRequest, parseCoins, parseEpoch, pickCoin, plainSendBytes, suiProviderProbe, suiProviderProbeCli } from '../lib/sui-provider-probe.ts';

const A = 'https://fullnode.testnet.sui.example';
const B = 'https://testnet.sui.rpcpool.example';
const ORIGIN = 'https://auth.example';
const VALIDATOR_POOR = `0x${'01'.repeat(32)}`;
const VALIDATOR = `0x${'02'.repeat(32)}`;
const COIN = { objectId: `0x${'11'.repeat(32)}`, version: 41n, digest: base58Encode(new Uint8Array(32).fill(9)), balance: 3_000_000_000n };
const FEE = { computation: 1_000_000n, storage: 1_976_000n, rebate: 978_120n };
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));

interface Opts {
  chainId?: string;
  cors?: 'ok' | 'no-x-grpc-web' | 'no-expose' | 'expose-star' | 'expose-status-only';
  /** The stale coin's refusal text. */
  staleText?: string;
  /** Answer the stale coin with a success instead of a refusal. */
  staleSucceeds?: boolean;
  /** The validators' coins: none funded. */
  poor?: boolean;
}

function frame(flag: number, payload: Uint8Array): Uint8Array {
  const head = new Uint8Array(5);
  head[0] = flag;
  new DataView(head.buffer).setUint32(1, payload.length, false);
  return cat(head, payload);
}
const okBody = (msg: Uint8Array) => cat(frame(0, msg), frame(0x80, new TextEncoder().encode('grpc-status: 0\r\n')));
const grpcHeaders = (o: Opts) => ({
  'content-type': 'application/grpc-web+proto',
  'access-control-allow-origin': '*',
  ...(o.cors === 'no-expose' ? {} : { 'access-control-expose-headers': o.cors === 'expose-star' ? '*' : o.cors === 'expose-status-only' ? 'grpc-status' : 'grpc-status,grpc-message,grpc-status-details-bin' }),
});
const staleText = (id: string) => `Transaction needs to be rebuilt because object ${id} version 41 (${COIN.digest}) is unavailable for consumption, current version: 42`;

const owner = (a: string) => cat(varintField(1, 1), lenField(2, a));
/** A SimulateTransaction answer for the send in `tx`: success exactly as the send, or the failure of `kind`. */
function simulate(tx: Uint8Array, fail?: number): Uint8Array {
  const t = decodeSuiTransactionData(tx);
  const r = suiPlainSend(t, t.sender, 'testnet');
  if (!r.ok) throw new Error('the probe sent something that is not a plain send');
  const s = r.send;
  const fee = FEE.computation + FEE.storage - FEE.rebate;
  const status = fail === undefined ? varintField(1, true) : cat(varintField(1, false), lenField(2, cat(varintField(2, 0), varintField(3, fail))));
  const gas = cat(varintField(1, FEE.computation), varintField(2, FEE.storage), varintField(3, FEE.rebate), varintField(4, 9_880n));
  const changed = [
    cat(lenField(1, s.gasCoins[0]!.objectId), varintField(2, 2), varintField(3, s.gasCoins[0]!.version), lenField(5, owner(s.from)), varintField(6, 2), varintField(7, 99n), lenField(9, owner(s.from)), varintField(10, 1)),
    cat(lenField(1, `0x${'cd'.repeat(32)}`), varintField(2, 1), varintField(6, 2), varintField(7, 99n), lenField(9, owner(s.to)), varintField(10, 2)),
  ];
  const effects = cat(lenField(4, status), varintField(5, 1315n), lenField(6, gas), ...changed.map((c) => lenField(12, c)));
  const changes = fail === undefined ? [cat(lenField(1, s.from), lenField(2, '0x2::sui::SUI'), lenField(3, String(-(s.mist + fee)))), cat(lenField(1, s.to), lenField(2, '0x2::sui::SUI'), lenField(3, String(s.mist)))] : [];
  return lenField(1, cat(lenField(1, suiTransactionDigest(tx)), lenField(4, effects), ...changes.map((c) => lenField(8, c))));
}

/** A fetch that plays two Sui testnet gRPC-web endpoints; records every request. */
function fakeFetch(per: Record<string, Opts> = {}) {
  const calls: { origin: string; method: string; kind: 'OPTIONS' | 'POST'; body: Uint8Array; headers: Record<string, string> }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const o = per[url.origin] ?? {};
    const method = url.pathname.slice(1);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (init?.method === 'OPTIONS') {
      calls.push({ origin: url.origin, method, kind: 'OPTIONS', body: new Uint8Array(0), headers });
      return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': o.cors === 'no-x-grpc-web' ? 'content-type' : 'content-type,x-grpc-web,grpc-timeout' } });
    }
    const raw = init?.body as Uint8Array;
    const msg = raw.subarray(5);
    calls.push({ origin: url.origin, method, kind: 'POST', body: msg, headers });
    const answer = (() => {
      switch (method) {
        case 'sui.rpc.v2.LedgerService/GetServiceInfo':
          return cat(lenField(1, o.chainId ?? SUI_TESTNET_CHAIN_IDENTIFIER), varintField(3, 1315n), varintField(4, 300_000_000n), lenField(8, 'sui-node/1.86.1'));
        case 'sui.rpc.v2.LedgerService/GetEpoch': {
          const validators = [VALIDATOR_POOR, VALIDATOR].map((a) => lenField(2, lenField(2, a)));
          return lenField(1, cat(varintField(1, 1315n), lenField(3, lenField(4, cat(...validators))), varintField(8, 1000n)));
        }
        case 'sui.rpc.v2.StateService/ListOwnedObjects': {
          const ownerOf = one<string>(readMessage(msg, { 1: { kind: 'string' } }), 1);
          const coins = ownerOf === VALIDATOR && !o.poor ? [COIN, { ...COIN, objectId: `0x${'12'.repeat(32)}`, balance: 10n }] : [{ ...COIN, objectId: `0x${'13'.repeat(32)}`, balance: 1_000n }];
          return cat(...coins.map((c) => lenField(1, cat(lenField(2, c.objectId), varintField(3, c.version), lenField(4, c.digest), varintField(101, c.balance)))));
        }
        case 'sui.rpc.v2.TransactionExecutionService/SimulateTransaction': {
          const tx = one<Uint8Array>(readMessage(one<Uint8Array>(readMessage(one<Uint8Array>(readMessage(msg, { 1: { kind: 'message' } }), 1)!, { 1: { kind: 'message' } }), 1)!, { 2: { kind: 'bytes' } }), 2)!;
          const send = decodeSuiTransactionData(tx);
          const ref = send.gas.payment[0]!;
          if (ref.digest !== COIN.digest && !o.staleSucceeds) return 'stale';
          const amount = suiPlainSend(send, send.sender, 'testnet');
          if (amount.ok && amount.send.mist >= COIN.balance) return simulate(tx, 8);
          return simulate(tx);
        }
        case 'sui.rpc.v2.LedgerService/BatchGetObjects': {
          // M2e: the vault's check (--vault-origin): COIN at its version is VALIDATOR's; anything else NOT_FOUND.
          const asked = all<Uint8Array>(readMessage(msg, { 1: { kind: 'message', repeated: true }, 2: { kind: 'message' } }), 1).map((r) => readMessage(r, { 1: { kind: 'string' }, 2: { kind: 'varint' } }));
          return cat(
            ...asked.map((a) =>
              one<string>(a, 1) === COIN.objectId && one<bigint>(a, 2) === COIN.version
                ? lenField(1, lenField(1, cat(lenField(2, COIN.objectId), varintField(3, COIN.version), lenField(4, COIN.digest), lenField(5, owner(VALIDATOR)))))
                : lenField(1, lenField(2, cat(varintField(1, 5n), lenField(2, 'not found')))),
            ),
          );
        }
        default:
          return 'unimplemented';
      }
    })();
    if (answer === 'stale') return new Response(null, { status: 200, headers: { ...grpcHeaders(o), 'grpc-status': '3', 'grpc-message': encodeURIComponent(o.staleText ?? staleText(COIN.objectId)) } });
    if (answer === 'unimplemented') return new Response(null, { status: 200, headers: { ...grpcHeaders(o), 'grpc-status': '12' } });
    return new Response(okBody(answer), { status: 200, headers: grpcHeaders(o) });
  }) as typeof fetch;
  return { fetchFn, calls };
}

const harness = (per: Record<string, Opts> = {}) => {
  const { fetchFn, calls } = fakeFetch(per);
  const lines: string[] = [];
  return { calls, lines, opts: { grpcs: [A, B] as [string, string], origin: ORIGIN, log: (l: string) => lines.push(l), fetchImpl: fetchFn, sleep: async () => undefined } };
};

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('the probe send', () => {
  it('is a plain send core’s own decoder and rule take: 1 MIST, the budget, the coin, nothing else', () => {
    const bytes = plainSendBytes({ from: VALIDATOR, to: PROBE_RECIPIENT, mist: PROBE_MIST, coin: COIN, price: 1000n, budget: PROBE_BUDGET });
    const r = suiPlainSend(decodeSuiTransactionData(bytes), VALIDATOR, 'testnet');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.send).toMatchObject({ from: VALIDATOR, to: PROBE_RECIPIENT, mist: 1n, gasBudget: PROBE_BUDGET, gasPrice: 1000n, gasCoins: [{ objectId: COIN.objectId, version: COIN.version, digest: COIN.digest }], reservation: null });
  });

  it('base58 round-trips, leading zeros kept', () => {
    for (const b of [new Uint8Array(32).fill(9), Uint8Array.from([0, 0, ...new Uint8Array(30).fill(255)]), new Uint8Array(32)]) expect([...base58Decode(base58Encode(b))]).toEqual([...b]);
    expect(() => base58Decode('0OIl')).toThrow(CliError);
  });

  it('reads the epoch and an address’s coins; picks the largest coin of at least 0.05 SUI', () => {
    // GetEpoch asks only for the gas price and the validators' addresses; ListOwnedObjects only for SUI coins.
    const mask = (b: Uint8Array, field: number) => ((readMessage(one<Uint8Array>(readMessage(b, { [field]: { kind: 'message' } }), field)!, { 1: { kind: 'string', repeated: true } }).get(1) ?? []) as string[]);
    expect(mask(epochRequest(), 2)).toEqual(['reference_gas_price', 'system_state.validators.active_validators.address']);
    const coinsReq = readMessage(coinsRequest(VALIDATOR), { 1: { kind: 'string' }, 2: { kind: 'varint' }, 4: { kind: 'message' }, 5: { kind: 'string' } });
    expect(one(coinsReq, 1)).toBe(VALIDATOR);
    expect(one(coinsReq, 5)).toBe('0x2::coin::Coin<0x2::sui::SUI>');
    const epoch = lenField(1, cat(lenField(3, lenField(4, cat(lenField(2, lenField(2, VALIDATOR)), lenField(2, lenField(2, VALIDATOR)), lenField(2, lenField(2, 'not an address'))))), varintField(8, 750n)));
    expect(parseEpoch(epoch)).toEqual({ gasPrice: 750n, validators: [VALIDATOR] });
    expect(() => parseEpoch(lenField(1, varintField(1, 5n)))).toThrow(/no reference gas price/u);
    expect(() => parseEpoch(new Uint8Array(0))).toThrow(/no epoch/u);
    const listed = cat(lenField(1, cat(lenField(2, COIN.objectId), varintField(3, COIN.version), lenField(4, COIN.digest), varintField(101, COIN.balance))), lenField(1, lenField(2, COIN.objectId)));
    expect(parseCoins(listed)).toEqual([COIN]);
    expect(parseCoins(new Uint8Array(0))).toEqual([]);
    const coins = [COIN, { ...COIN, objectId: `0x${'12'.repeat(32)}`, balance: 10n }, { ...COIN, objectId: `0x${'14'.repeat(32)}`, balance: 60_000_000n }];
    expect(pickCoin(coins)).toEqual(COIN);
    expect(pickCoin([{ ...COIN, balance: 49_999_999n }])).toBeNull();
  });
});

describe('two good endpoints', () => {
  it('every check passes: testnet, CORS, each alone, both together, the re-check, a stale coin, the whole coin', async () => {
    const h = harness();
    expect(await suiProviderProbe(h.opts)).toBe(0);
    const text = h.lines.join('\n');
    expect(text).toContain(`${A}: testnet (chain ${SUI_TESTNET_CHAIN_IDENTIFIER})`);
    expect(text).toContain(`${B}: CORS ok for ${ORIGIN}`);
    expect(text).toContain(`the send: 1 MIST from ${VALIDATOR} (an active testnet validator’s address) to ${PROBE_RECIPIENT}`);
    expect(text).toContain(`${A} alone: ok: exactly the send`);
    expect(text).toContain('both together: the run, agreed in epoch 1315, exactly the send and nothing else');
    expect(text).toContain('Approve’s re-check: ok');
    expect(text).toContain(`${A}, a stale coin: refused before running, gRPC status 3: ${staleText(COIN.objectId)} (a stale or missing object: the window counts it as "fails")`);
    expect(text).toContain('both together, a stale coin: would fail, as it should');
    expect(text).toContain('both together, a send of the whole coin: would fail, for want of funds, as it should');
    expect(h.lines.at(-1)).toBe('result: both endpoints support the Sui test run');
  });

  it('asks only the read-only methods, with the window’s two headers and a generic client name; the discovery reads go to the first endpoint only', async () => {
    const h = harness();
    await suiProviderProbe(h.opts);
    const methods = new Set(h.calls.filter((c) => c.kind === 'POST').map((c) => c.method));
    expect([...methods].sort()).toEqual(['sui.rpc.v2.LedgerService/GetEpoch', 'sui.rpc.v2.LedgerService/GetServiceInfo', 'sui.rpc.v2.StateService/ListOwnedObjects', 'sui.rpc.v2.TransactionExecutionService/SimulateTransaction']);
    expect(h.calls.filter((c) => c.origin === B && /GetEpoch|ListOwned/u.test(c.method))).toEqual([]);
    for (const c of h.calls.filter((x) => x.kind === 'POST' && !x.headers.origin)) expect(c.headers).toEqual({ 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1', 'user-agent': PROBE_USER_AGENT });
    // Every request, the CORS checks' included, names only the generic client: no user, account or machine.
    for (const c of h.calls) expect(c.headers['user-agent']).toBe(PROBE_USER_AGENT);
    for (const c of h.calls) expect(Object.keys(c.headers).every((k) => ['content-type', 'x-grpc-web', 'user-agent', 'origin', 'access-control-request-method', 'access-control-request-headers'].includes(k))).toBe(true);
    // The preflight asks for exactly the window's two headers.
    for (const c of h.calls.filter((x) => x.kind === 'OPTIONS')) expect(c.headers['access-control-request-headers']).toBe('content-type,x-grpc-web');
  });

  it('--from: that address’s coins, no validator list needed beyond the gas price', async () => {
    const h = harness();
    expect(await suiProviderProbe({ ...h.opts, from: VALIDATOR, to: `0x${'77'.repeat(32)}` })).toBe(0);
    expect(h.lines.join('\n')).toContain(`the send: 1 MIST from ${VALIDATOR} to 0x${'77'.repeat(32)}`);
    const owners = h.calls.filter((c) => c.method.endsWith('ListOwnedObjects')).map((c) => one<string>(readMessage(c.body, { 1: { kind: 'string' } }), 1));
    expect(owners).toEqual([VALIDATOR]);
  });

  it('--record writes every call and recordings.json (base64 messages, public data only)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sui-probe-'));
    dirs.push(dir);
    const h = harness();
    expect(await suiProviderProbe({ ...h.opts, record: dir })).toBe(0);
    const files = readdirSync(dir);
    expect(files).toContain('recordings.json');
    expect(files.some((f) => f.endsWith('-SimulateTransaction.json'))).toBe(true);
    const bundle = JSON.parse(readFileSync(join(dir, 'recordings.json'), 'utf8')) as { real: boolean; records: { method: string; answer?: string; error?: string }[] };
    expect(bundle.real).toBe(true);
    expect(bundle.records.some((r) => r.error === `gRPC 3: ${staleText(COIN.objectId)}`)).toBe(true);
    expect(bundle.records.every((r) => r.answer !== undefined || r.error !== undefined)).toBe(true);
  });
});

describe('what fails', () => {
  it('an endpoint on another network: stops at once, exit 1', async () => {
    const h = harness({ [B]: { chainId: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S' } });
    expect(await suiProviderProbe(h.opts)).toBe(1);
    expect(h.lines.join('\n')).toContain(`${B}: chain identifier 4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S, not testnet's`);
    expect(h.calls.some((c) => c.method.endsWith('SimulateTransaction'))).toBe(false);
  });

  it('CORS that doesn’t allow x-grpc-web', async () => {
    const h = harness({ [B]: { cors: 'no-x-grpc-web' } });
    expect(await suiProviderProbe(h.opts)).toBe(1);
    expect(h.lines.join('\n')).toContain("the preflight doesn't allow the x-grpc-web header");
  });

  it.each([
    ['no access-control-expose-headers', 'no-expose' as const, 'grpc-status'],
    ['grpc-status exposed but not grpc-message', 'expose-status-only' as const, 'grpc-message'],
  ])('CORS that hides the gRPC status from the page: %s', async (_, cors, header) => {
    const h = harness({ [B]: { cors } });
    expect(await suiProviderProbe(h.opts)).toBe(1);
    expect(h.lines.join('\n')).toContain(`${B}: CORS: the POST's answer doesn't expose the ${header} header to the page`);
    expect(h.lines.join('\n')).not.toContain(`${A}: CORS:`);
  });

  it('`access-control-expose-headers: *` is enough (no credentials are sent)', async () => {
    const h = harness({ [B]: { cors: 'expose-star' } });
    expect(await suiProviderProbe(h.opts)).toBe(0);
    expect(h.lines.join('\n')).toContain(`${B}: CORS ok for ${ORIGIN}`);
  });

  it('a stale coin refused in words the window doesn’t know: reported, and both together fail the check (unavailable)', async () => {
    const h = harness({ [A]: { staleText: 'invalid transaction' }, [B]: { staleText: 'invalid transaction' } });
    expect(await suiProviderProbe(h.opts)).toBe(1);
    const text = h.lines.join('\n');
    expect(text).toContain(`${A}, a stale coin: refused before running, gRPC status 3: invalid transaction (not a refusal the window knows: it counts it as unavailable)`);
    expect(text).toContain('both together, a stale coin: unavailable (refused), expected would fail');
  });

  it('an endpoint that runs a stale coin as if it were fine', async () => {
    const h = harness({ [B]: { staleSucceeds: true } });
    expect(await suiProviderProbe(h.opts)).toBe(1);
    expect(h.lines.join('\n')).toMatch(/both together, a stale coin: (disagree|would_fail)/u);
  });

  it('no funded validator: asks for --from', async () => {
    const h = harness({ [A]: { poor: true } });
    expect(await suiProviderProbe(h.opts)).toBe(1);
    expect(h.lines.join('\n')).toContain('give --from <a testnet address holding test SUI>');
  });
});

describe('its refusals', () => {
  it.each([
    [['--grpc', A, '--origin', ORIGIN], /exactly two --grpc/u],
    [['--grpc', A, '--grpc', `${A}/`, '--origin', ORIGIN], /different origins/u],
    [['--grpc', `${A}/v2`, '--grpc', B, '--origin', ORIGIN], /https origin with no path/u],
    [['--grpc', 'http://a.example', '--grpc', B, '--origin', ORIGIN], /https origin/u],
    [['--grpc', A, '--grpc', B, '--origin', `${ORIGIN}/approve`], /bare origin/u],
    [['--grpc', A, '--grpc', B, '--origin', ORIGIN, '--from', '0x2'], /canonical Sui address/u],
    [['--grpc', A, '--grpc', B, '--origin', ORIGIN, '--from', PROBE_RECIPIENT], /different addresses/u],
    [['--grpc', A, '--grpc', B], /--origin is required/u],
    [['--grpc', A, '--grpc', B, '--origin', ORIGIN, '--key', 'x'], CliError],
  ])('%j', async (argv, why) => {
    await expect(suiProviderProbeCli(argv as string[], () => undefined)).rejects.toThrow(why as RegExp);
  });
});

describe('with --token-from: the token run after the plain run (sui-token-probe.ts)', () => {
  it('its fee from --token-from’s own largest SUI coin, the epoch from GetServiceInfo; then the token run starts', async () => {
    const h = harness();
    // Runs 0: only the wiring is under test here (the token run itself: sui-token-probe.test.ts).
    await suiProviderProbe({ ...h.opts, tokenFrom: VALIDATOR, tokenRuns: 0, tokenFresh: `0x${'5f'.repeat(32)}` });
    const text = h.lines.join('\n');
    expect(text).toContain(`the token run's fee from --token-from's coin ${COIN.objectId} v${COIN.version} (${COIN.balance} MIST), epoch 1315`);
    expect(text).toContain('the token run: 1 unit of testnet USDC');
    const owned = h.calls.filter((c) => c.kind === 'POST' && c.method.endsWith('/ListOwnedObjects')).map((c) => one<string>(readMessage(c.body, { 1: { kind: 'string' } }), 1));
    expect(owned.filter((a) => a === VALIDATOR).length).toBeGreaterThanOrEqual(2);
  });

  it('no SUI coin for the fee: a failure, and no token run', async () => {
    const h = harness();
    expect(await suiProviderProbe({ ...h.opts, tokenFrom: VALIDATOR_POOR })).toBe(1);
    const text = h.lines.join('\n');
    expect(text).toContain('--token-from holds no SUI coin of at least 50000000 MIST for the fee');
    expect(text).not.toContain('the token run:');
  });
});

// M2e (D1166's Sui note): --vault-origin runs the vault's own network check (sui-vault-probe.ts) on the send's coin.
describe('with --vault-origin: the vault’s own check after the test run', () => {
  const VAULT = 'https://vault.example';
  it('refuses a vault origin that isn’t a bare origin', async () => {
    for (const bad of ['https://vault.example/', 'vault.example', 'http://vault.example', 'https://vault.example/x']) {
      await expect(suiProviderProbeCli(['--grpc', A, '--grpc', B, '--origin', ORIGIN, '--vault-origin', bad], () => undefined)).rejects.toThrow(/--vault-origin/u);
    }
  });

  it('without it, no vault check is asked or reported (today’s command, unchanged)', async () => {
    const h = harness();
    expect(await suiProviderProbe(h.opts)).toBe(0);
    expect(h.calls.some((c) => c.method.endsWith('BatchGetObjects'))).toBe(false);
    expect(h.lines.some((l) => l.includes("the vault's check"))).toBe(false);
    expect(h.lines.at(-1)).toBe('result: both endpoints support the Sui test run');
  });

  it('with it, the vault’s check runs on testnet from that origin on the send’s coin, and its failures count', async () => {
    const h = harness();
    expect(await suiProviderProbe({ ...h.opts, vaultOrigin: VAULT })).toBe(0);
    expect(h.lines).toContain(`the vault's check (testnet, from ${VAULT}):`);
    expect(h.lines.some((l) => l.includes(`the coin ${COIN.objectId} v41 of ${VALIDATOR}: valid`))).toBe(true);
    expect(h.lines.at(-1)).toBe('result: both endpoints support the Sui test run and the vault’s network check');
    const batches = h.calls.filter((c) => c.method.endsWith('BatchGetObjects'));
    expect(batches.length).toBeGreaterThan(0);
    for (const c of batches) expect(c.headers.origin).toBe(VAULT);
    // A node that doesn't hold the coin: the vault's check fails the probe.
    const poor = harness({ [B]: { chainId: SUI_TESTNET_CHAIN_IDENTIFIER, staleSucceeds: false } });
    const failing = { ...poor.opts, vaultOrigin: VAULT, fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('BatchGetObjects') && String(input).startsWith(B) ? new Response(null, { status: 200, headers: { 'content-type': 'application/grpc-web+proto', 'access-control-allow-origin': '*', 'grpc-status': '14' } }) : poor.opts.fetchImpl(input, init))) as typeof fetch };
    expect(await suiProviderProbe(failing)).toBe(1);
    expect(poor.lines.some((l) => l.includes('unavailable (Sui gRPC'))).toBe(true);
  });
});

describe('--network mainnet', () => {
  const mainnet = { [A]: { chainId: SUI_MAINNET_CHAIN_IDENTIFIER }, [B]: { chainId: SUI_MAINNET_CHAIN_IDENTIFIER } };

  it('two mainnet endpoints: the same checks, mainnet’s chain identifier, a mainnet validator’s coin, exit 0', async () => {
    const h = harness(mainnet);
    expect(await suiProviderProbe({ ...h.opts, network: 'mainnet' })).toBe(0);
    const text = h.lines.join('\n');
    expect(text).toContain(`${A}: mainnet (chain ${SUI_MAINNET_CHAIN_IDENTIFIER})`);
    expect(text).toContain(`${B}: mainnet (chain ${SUI_MAINNET_CHAIN_IDENTIFIER})`);
    expect(text).toContain(`(an active mainnet validator’s address)`);
    expect(text).toContain('both together: the run, agreed in epoch 1315, exactly the send and nothing else');
    expect(text).toContain('both together, a stale coin: would fail, as it should');
    expect(text).toContain('both together, a send of the whole coin: would fail, for want of funds, as it should');
    expect(h.lines.at(-1)).toBe('result: both endpoints support the Sui mainnet test run');
    // Still read-only: the same four methods, nothing that executes.
    expect([...new Set(h.calls.filter((c) => c.kind === 'POST').map((c) => c.method))].sort()).toEqual(['sui.rpc.v2.LedgerService/GetEpoch', 'sui.rpc.v2.LedgerService/GetServiceInfo', 'sui.rpc.v2.StateService/ListOwnedObjects', 'sui.rpc.v2.TransactionExecutionService/SimulateTransaction']);
  });

  it('a testnet endpoint (or any other chain) under --network mainnet: stops after the identity check, exit 1', async () => {
    const h = harness({ [A]: { chainId: SUI_MAINNET_CHAIN_IDENTIFIER } });
    expect(await suiProviderProbe({ ...h.opts, network: 'mainnet' })).toBe(1);
    expect(h.lines.join('\n')).toContain(`${B}: chain identifier ${SUI_TESTNET_CHAIN_IDENTIFIER}, not mainnet's ${SUI_MAINNET_CHAIN_IDENTIFIER}: stopping`);
    expect(h.calls.filter((c) => c.kind === 'POST').map((c) => c.method)).toEqual(['sui.rpc.v2.LedgerService/GetServiceInfo', 'sui.rpc.v2.LedgerService/GetServiceInfo']);
    expect(h.calls.some((c) => c.kind === 'OPTIONS')).toBe(false);
  });

  it('the default is testnet: a mainnet endpoint without --network is refused', async () => {
    const h = harness(mainnet);
    expect(await suiProviderProbe(h.opts)).toBe(1);
    expect(h.lines.join('\n')).toContain(`not testnet's ${SUI_TESTNET_CHAIN_IDENTIFIER}: stopping`);
  });

  it('the CLI: --network testnet or mainnet only; the token run stays testnet only', async () => {
    const log = () => undefined;
    for (const bad of ['devnet', 'Mainnet', 'mainnet-beta', '']) await expect(suiProviderProbeCli(['--network', bad, '--grpc', A, '--grpc', B, '--origin', ORIGIN], log)).rejects.toThrow(/--network .*testnet or mainnet/u);
    await expect(suiProviderProbeCli(['--network', 'mainnet', '--grpc', A, '--grpc', B, '--origin', ORIGIN, '--token-from', VALIDATOR], log)).rejects.toThrow(/--token-from is testnet only/u);
    await expect(suiProviderProbe({ ...harness().opts, network: 'devnet' as never })).rejects.toThrow(CliError);
  });

  it('the CLI passes --network on', async () => {
    const h = harness(mainnet);
    const lines: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = h.opts.fetchImpl;
    try {
      expect(await suiProviderProbeCli(['--network', 'mainnet', '--grpc', A, '--grpc', B, '--origin', ORIGIN], (l) => lines.push(l))).toBe(0);
    } finally {
      globalThis.fetch = real;
    }
    expect(lines.at(-1)).toBe('result: both endpoints support the Sui mainnet test run');
  });
});
