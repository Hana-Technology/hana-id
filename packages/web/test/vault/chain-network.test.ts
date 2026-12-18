// vault/chain-network.ts: the Solana and Sui network checks by the network asked (M2d, M2e, D1166), without the port.
// The test networks' words and data are as they were, byte for byte; a network the build has no view for is refused
// before any fetch; the mainnet branches name their network. Hostile cases are marked H.
import { ErrorCode, SOLANA_DEVNET_GENESIS_HASH, SOLANA_MAINNET_GENESIS_HASH, SUI_MAINNET_CHAIN_IDENTIFIER, SUI_REFUSALS, SUI_TESTNET_CHAIN_IDENTIFIER, sha256, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUI_MAINNET_COIN_UNKNOWN, checkSodaxSolanaUpgrade, checkSolanaNetwork, checkSuiNetwork, recheckSolanaMainnet, type SolanaNetworkName, type SuiNetworkName, withMainnetCheck } from '../../src/vault/chain-network.ts';
import { REQUEST_NOT_SIGNED, VaultError } from '../../src/vault/errors.ts';
import { SOLANA_MAINNET_CHECK_BUDGET_MS, SolanaRpcUnavailable, SolanaView } from '../../src/vault/solana.ts';
import { SUI_COIN_UNKNOWN, SuiRpcUnavailable, SuiView } from '../../src/vault/sui.ts';
import { SuiGrpcView } from '../../src/vault/sui-grpc.ts';
import { coin, reservation, suiSend, suiTokenSend } from '../sui-bytes.ts';
import { type GrpcProvider, MYSTEN, OWNER, SUISCAN, grpcFake, held } from './sui-grpc-fake.ts';

const DEV = 'https://devnet.example';
const MA = 'https://mainnet-a.example';
const MB = 'https://mainnet-b.example';
const BLOCKHASH = sha256(utf8('a recent blockhash'));
const HASH = base58.encode(BLOCKHASH);
/** A legacy message: one System Program transfer, under BLOCKHASH. */
const MESSAGE = Uint8Array.from([1, 0, 1, 3, ...new Uint8Array(32).fill(1), ...new Uint8Array(32).fill(2), ...new Uint8Array(32), ...BLOCKHASH, 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...new Uint8Array(8)]);

interface Provider {
  genesis: string;
  /** isBlockhashValid answers in turn (the last repeats); 'down' fails the call; 'hang' answers only its abort. */
  valid: (boolean | 'down' | 'hang')[];
  slot?: number;
  /** Held until this settles (each call), so a test can see what else started meanwhile. */
  gate?: Promise<void>;
  /** M2g freshness: getSlot('finalized') (default the answer's slot less 32; 'down' fails it) and its block time (unix s, default now less 13 s). */
  finalized?: number | 'down';
  blockTime?: number;
}

function providers(per: Record<string, Provider>) {
  const calls: { url: string; method: string }[] = [];
  const aborted: string[] = [];
  const seen = new Map<string, number>();
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const b = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    calls.push({ url, method: b.method });
    init?.signal?.addEventListener('abort', () => aborted.push(url), { once: true });
    const p = per[url];
    if (!p) throw new Error(`unexpected fetch to ${url}`);
    if (p.gate) await p.gate;
    if (b.method === 'getGenesisHash') return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: p.genesis }));
    if (b.method === 'getSlot') return p.finalized === 'down' ? new Response('{}', { status: 503 }) : new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: p.finalized ?? (p.slot ?? 300_000_000) - 32 }));
    if (b.method === 'getBlockTime') return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: p.blockTime ?? Math.floor(Date.now() / 1000) - 13 }));
    const n = seen.get(url) ?? 0;
    seen.set(url, n + 1);
    const v = p.valid[Math.min(n, p.valid.length - 1)];
    if (v === 'down') return new Response('{}', { status: 503 });
    if (v === 'hang') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: { context: { slot: p.slot ?? 300_000_000 }, value: v } }));
  }) as typeof fetch;
  return { fetchFn, calls, aborted };
}

const noWait = { sleep: async () => undefined };
/** The views: devnet's one provider and mainnet's pair, or (`oneMainnet`, the staff demo, D1173) mainnet's MA alone. */
function views(per: Record<string, Provider>, which: { devnet?: boolean; mainnet?: boolean; oneMainnet?: boolean } = { devnet: true, mainnet: true }) {
  const p = providers(per);
  const mainnet = which.oneMainnet
    ? new SolanaView([MA], p.fetchFn, undefined, { network: 'mainnet', demoBuild: true, ...noWait })
    : which.mainnet
      ? new SolanaView([MA, MB], p.fetchFn, undefined, { network: 'mainnet', ...noWait })
      : null;
  return {
    calls: p.calls,
    aborted: p.aborted,
    views: { devnet: which.devnet ? new SolanaView([DEV], p.fetchFn) : null, mainnet },
  };
}
const honest = { [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [true] }, [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] }, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] } };

async function refusal(p: Promise<unknown>): Promise<VaultError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(VaultError);
    return e as VaultError;
  }
  throw new Error('not refused');
}

const DEVNET_ONLY = { devnet: true } as const;

describe('checkSolanaNetwork: devnet without a mainnet view (phase 1’s words and data, as they were)', () => {
  it('passes a blockhash the devnet provider vouches for, asking no mainnet provider', async () => {
    const { views: v, calls } = views(honest, DEVNET_ONLY);
    await checkSolanaNetwork(v, MESSAGE, 'devnet');
    expect(calls.map((c) => c.url)).toEqual([DEV, DEV]);
  });

  it('no devnet view: unsupportedMethod, the old words, nothing fetched', async () => {
    const { views: v, calls } = views(honest, { mainnet: true, devnet: false });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect([e.code, e.message, e.data]).toEqual([ErrorCode.unsupportedMethod, 'Solana is off in this Journear Passport environment', undefined]);
    expect(calls).toEqual([]);
  });

  it('a provider down: api_unavailable, solana_rpc_unavailable, no network field', async () => {
    const { views: v } = views({ ...honest, [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: ['down'] } }, DEVNET_ONLY);
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect([e.code, e.message, e.data]).toEqual(['api_unavailable', 'Journear couldn’t check this transaction on Solana devnet, try again', { reason: 'solana_rpc_unavailable' }]);
  });

  it('a blockhash not vouched for: 4100 solana_blockhash_unknown, the old words and data', async () => {
    const { views: v } = views({ ...honest, [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [false] } }, DEVNET_ONLY);
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect([e.code, e.message, e.data]).toEqual([
      ErrorCode.unauthorized,
      'This transaction’s recent blockhash is not a current Solana devnet one: use a fresh one from a devnet RPC',
      { reason: 'solana_blockhash_unknown', chain: 'solana', blockhash: HASH },
    ]);
  });

  it('H a mainnet-valid transaction checked as devnet on an honest devnet provider: refused, as today (regression pin)', async () => {
    // Mainnet providers would vouch, but the build has no mainnet view; the devnet one doesn't know the hash.
    const { views: v, calls } = views({ ...honest, [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [false] } }, DEVNET_ONLY);
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect(e.data?.reason).toBe('solana_blockhash_unknown');
    expect(calls.every((c) => c.url === DEV)).toBe(true);
  });

  it('H a devnet provider that is really mainnet: unavailable (its genesis hash), never vouching', async () => {
    const { views: v } = views({ ...honest, [DEV]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] } }, DEVNET_ONLY);
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_rpc_unavailable' });
  });
});

// M2g, Solana's half: in a build with a mainnet view (a demo build), a devnet request is also asked of it, about the
// same blockhash, at the same time (withMainnetCheck): refused if any mainnet provider calls the blockhash current,
// or if the view can't answer. Hostile cases are marked H.
describe('checkSolanaNetwork: devnet with a mainnet view, the test-send check (M2g)', () => {
  /** What honest mainnet providers say of a real devnet blockhash: not current. */
  const devnetTx = { [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [true] }, [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false] }, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false] } };
  const mainnetCalls = (calls: { url: string; method: string }[]) => calls.filter((c) => c.url === MA || c.url === MB);
  const ONE = { devnet: true, oneMainnet: true } as const;
  afterEach(() => vi.restoreAllMocks());

  it('a devnet blockhash not on mainnet: passes; each mainnet provider asked its genesis hash, then the blockhash, once', async () => {
    const { views: v, calls } = views(devnetTx);
    await checkSolanaNetwork(v, MESSAGE, 'devnet');
    // A "no" is proved fresh: the provider's finalized slot and its block time.
    for (const url of [MA, MB]) expect(calls.filter((c) => c.url === url).map((c) => c.method)).toEqual(['getGenesisHash', 'isBlockhashValid', 'getSlot', 'getBlockTime']);
    expect(calls.filter((c) => c.url === DEV).map((c) => c.method)).toEqual(['getGenesisHash', 'isBlockhashValid']);
  });

  it('one mainnet provider (the staff demo): a devnet blockhash it calls not current passes', async () => {
    const { views: v, calls } = views(devnetTx, ONE);
    await checkSolanaNetwork(v, MESSAGE, 'devnet');
    expect(mainnetCalls(calls).map((c) => [c.url, c.method])).toEqual([
      [MA, 'getGenesisHash'],
      [MA, 'isBlockhashValid'],
      [MA, 'getSlot'],
      [MA, 'getBlockTime'],
    ]);
  });

  it('H a real mainnet blockhash submitted as devnet, the devnet provider lying: 4100 solana_is_mainnet, the generic line', async () => {
    const { views: v } = views(honest);
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, REQUEST_NOT_SIGNED, { reason: 'solana_is_mainnet', chain: 'solana' }]);
    expect(REQUEST_NOT_SIGNED).toBe('The request could not be signed');
  });

  it('H the same on one mainnet provider (the staff demo): refused', async () => {
    const { views: v } = views(honest, ONE);
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_is_mainnet', chain: 'solana' });
  });

  it.each<[string, Partial<Record<string, Provider>>]>([
    ['only A calls it current (B lying, or lagging and missing a fresh one)', { [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] } }],
    ['only B calls it current', { [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] } }],
    ['A current, B down (one word is enough)', { [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] }, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['down'] } }],
    ['A current, B far behind (the gap can’t soften it)', { [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] }, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false], slot: 300_000_000 - 500 } }],
  ])('H %s: solana_is_mainnet, never re-asked', async (_, over) => {
    const { views: v, calls } = views({ ...devnetTx, ...over } as Record<string, Provider>);
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_is_mainnet', chain: 'solana' });
    expect(mainnetCalls(calls).filter((c) => c.method === 'isBlockhashValid')).toHaveLength(2);
    expect(mainnetCalls(calls).filter((c) => c.method === 'getGenesisHash')).toHaveLength(2);
  });

  it.each<[string, Partial<Record<string, Provider>>, { oneMainnet?: true }]>([
    ['both mainnet providers down', { [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['down'] }, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['down'] } }, {}],
    ['one down, the other saying no (its no can’t stand alone)', { [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['down'] } }, {}],
    ['the one provider down (the staff demo)', { [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['down'] } }, { oneMainnet: true }],
    ['a mainnet provider that is really devnet (its genesis hash), the other saying no', { [MB]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [false] } }, {}],
    ['the one provider really devnet', { [MA]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [false] } }, { oneMainnet: true }],
    ['both no, 33 slots apart (the one behind may not have seen it)', { [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false], slot: 300_000_000 - 33 } }, {}],
  ])('H %s: api_unavailable solana_mainnet_check_unavailable, the generic line', async (_, over, which) => {
    const { views: v } = views({ ...devnetTx, ...over } as Record<string, Provider>, { devnet: true, mainnet: true, ...which });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect([e.code, e.message, e.data]).toEqual(['api_unavailable', REQUEST_NOT_SIGNED, { reason: 'solana_mainnet_check_unavailable', chain: 'solana' }]);
  });

  it('both no, 32 slots apart: within the gap, passes', async () => {
    const { views: v } = views({ ...devnetTx, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false], slot: 300_000_000 - 32 } });
    await checkSolanaNetwork(v, MESSAGE, 'devnet');
  });

  it('H the mainnet view out of time (the whole check’s budget spent): unavailable, nothing more sent', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { views: v, calls } = views(devnetTx);
    const p = checkSolanaNetwork(v, MESSAGE, 'devnet');
    now = SOLANA_MAINNET_CHECK_BUDGET_MS + 1;
    const e = await refusal(p);
    expect(e.data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
    // The genesis hashes went out at once; nothing was asked after the budget ran out.
    expect(mainnetCalls(calls).map((c) => c.method)).toEqual(['getGenesisHash', 'getGenesisHash']);
  });

  it('H a mainnet provider that never answers: unavailable after its own time limit', async () => {
    const p = providers({ ...devnetTx, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['hang'] } });
    const v = { devnet: new SolanaView([DEV], p.fetchFn), mainnet: new SolanaView([MA, MB], p.fetchFn, 30, { network: 'mainnet', ...noWait }) };
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
    expect(p.aborted).toContain(MB);
  });

  it('H one provider a slot or so behind (the staff demo): a very fresh mainnet blockhash it hasn’t seen passes here (the residual, pinned; the re-ask before signing narrows it)', async () => {
    // Its state is fresh (its finalized block 13 s old) and its answer is false: with one provider there is no second view.
    const { views: v } = views({ ...devnetTx, [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false], slot: 300_000_000 - 2 } }, ONE);
    await checkSolanaNetwork(v, MESSAGE, 'devnet');
  });

  it.each<[string, Partial<Provider>]>([
    ['its finalized block 2 minutes old', { blockTime: Math.floor(Date.now() / 1000) - 120 }],
    ['its answer read behind its own finalized slot', { finalized: 300_000_000 + 1 }],
    ['getSlot down', { finalized: 'down' }],
  ])('H a stale single provider (%s): its "no" doesn’t count, unavailable', async (_, over) => {
    const { views: v } = views({ ...devnetTx, [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false], ...over } }, ONE);
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
  });

  it('H one of the pair stale, both saying no: unavailable', async () => {
    const { views: v } = views({ ...devnetTx, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false], blockTime: Math.floor(Date.now() / 1000) - 120 } });
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
  });

  it('both checks start at once: mainnet is asked while devnet is still answering', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { views: v, calls } = views({ ...devnetTx, [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [true], gate } });
    const p = checkSolanaNetwork(v, MESSAGE, 'devnet');
    await vi.waitFor(() => expect(mainnetCalls(calls).filter((c) => c.method === 'isBlockhashValid')).toHaveLength(2));
    expect(calls.filter((c) => c.url === DEV)).toHaveLength(1);
    release();
    await p;
  });

  it.each<[string, Provider, { code: unknown; message: string; data: unknown }]>([
    ['not vouched for', { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [false] }, { code: ErrorCode.unauthorized, message: 'This transaction’s recent blockhash is not a current Solana devnet one: use a fresh one from a devnet RPC', data: { reason: 'solana_blockhash_unknown', chain: 'solana', blockhash: HASH } }],
    ['down', { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: ['down'] }, { code: 'api_unavailable', message: 'Journear couldn’t check this transaction on Solana devnet, try again', data: { reason: 'solana_rpc_unavailable' } }],
  ])('H devnet’s refusal (%s) wins unchanged, whatever mainnet says, and stops the mainnet check', async (_, dev, want) => {
    for (const mainnet of [{ genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] }, { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['down'] }, { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['hang'] }] as Provider[]) {
      const { views: v, aborted } = views({ [DEV]: dev, [MA]: mainnet, [MB]: mainnet });
      const without = await refusal(checkSolanaNetwork(views({ [DEV]: dev }, DEVNET_ONLY).views, MESSAGE, 'devnet'));
      const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
      expect({ code: e.code, message: e.message, data: e.data }).toEqual(want);
      expect({ code: e.code, message: e.message, data: e.data }).toEqual({ code: without.code, message: without.message, data: without.data });
      if (mainnet.valid[0] === 'hang') expect(new Set(aborted)).toEqual(new Set([MA, MB]));
    }
  });

  it('H an error that isn’t the view’s own failure is rethrown, never passed (a devnet view in the mainnet slot)', async () => {
    const p = providers(devnetTx);
    const v = { devnet: new SolanaView([DEV], p.fetchFn), mainnet: new SolanaView([DEV], p.fetchFn) };
    await expect(checkSolanaNetwork(v, MESSAGE, 'devnet')).rejects.toThrow('Solana: blockhashOnAny asks a mainnet view');
  });

  describe('a mainnet view refused at start-up (mainnetRefused): fail closed', () => {
    const refused = () => {
      const r = views(devnetTx, DEVNET_ONLY);
      return { calls: r.calls, views: { ...r.views, mainnetRefused: true } };
    };

    it('H a devnet request: api_unavailable solana_mainnet_check_unavailable, the generic line; no mainnet provider exists to ask', async () => {
      const { views: v } = refused();
      const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
      expect([e.code, e.message, e.data]).toEqual(['api_unavailable', REQUEST_NOT_SIGNED, { reason: 'solana_mainnet_check_unavailable', chain: 'solana' }]);
    });

    it('H the ask before signing too', async () => {
      const { views: v } = refused();
      expect((await refusal(recheckSolanaMainnet(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
    });

    it('devnet’s own refusal still wins, unchanged', async () => {
      const r = views({ [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [false] } }, DEVNET_ONLY);
      const e = await refusal(checkSolanaNetwork({ ...r.views, mainnetRefused: true }, MESSAGE, 'devnet'));
      expect(e.data).toEqual({ reason: 'solana_blockhash_unknown', chain: 'solana', blockhash: HASH });
    });

    it('M3d: a mainnet request fails closed too (api_unavailable, solana_mainnet_check_unavailable), nothing fetched', async () => {
      const { views: v, calls } = refused();
      const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'mainnet'));
      expect(e.code).toBe('api_unavailable');
      expect(e.data).toMatchObject({ reason: 'solana_mainnet_check_unavailable', chain: 'solana', network: 'mainnet' });
      expect(calls).toEqual([]);
    });
  });

  describe('recheckSolanaMainnet: asked again just before signing (M1)', () => {
    it('H the first check passes, then the blockhash is current on mainnet: refused, solana_is_mainnet', async () => {
      const per = { ...devnetTx, [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false, true] as Provider['valid'] } };
      const { views: v } = views(per, ONE);
      await checkSolanaNetwork(v, MESSAGE, 'devnet');
      const e = await refusal(recheckSolanaMainnet(v, MESSAGE, 'devnet'));
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, REQUEST_NOT_SIGNED, { reason: 'solana_is_mainnet', chain: 'solana' }]);
    });

    it('H the mainnet view down at the second ask: refused, unavailable', async () => {
      const { views: v } = views({ ...devnetTx, [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false, 'down'] } });
      await checkSolanaNetwork(v, MESSAGE, 'devnet');
      expect((await refusal(recheckSolanaMainnet(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
    });

    it('still not current: passes; only mainnet asked, the genesis hash first again; devnet not asked again', async () => {
      const { views: v, calls } = views(devnetTx);
      await recheckSolanaMainnet(v, MESSAGE, 'devnet');
      expect(calls.some((c) => c.url === DEV)).toBe(false);
      for (const url of [MA, MB]) expect(calls.filter((c) => c.url === url).map((c) => c.method)).toEqual(['getGenesisHash', 'isBlockhashValid', 'getSlot', 'getBlockTime']);
    });

    it('no mainnet view: nothing asked for a devnet request', async () => {
      const a = views(devnetTx, DEVNET_ONLY);
      await recheckSolanaMainnet(a.views, MESSAGE, 'devnet');
      expect(a.calls).toEqual([]);
    });

    it('M3d: a mainnet request is asked again of mainnet’s pair only (its blockhash still current), never devnet; no test-send check', async () => {
      const b = views(honest);
      await recheckSolanaMainnet(b.views, MESSAGE, 'mainnet');
      for (const url of [MA, MB]) expect(b.calls.filter((c) => c.url === url).map((c) => c.method)).toEqual(['getGenesisHash', 'isBlockhashValid']);
      expect(b.calls.filter((c) => c.url === DEV)).toEqual([]);
    });

    it('M3d: H a mainnet request whose blockhash a mainnet provider no longer vouches for: refused (solana_blockhash_unknown)', async () => {
      const per = { ...honest, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false] as Provider['valid'] } };
      const e = await refusal(recheckSolanaMainnet(views(per).views, MESSAGE, 'mainnet'));
      expect(e.data).toMatchObject({ reason: 'solana_blockhash_unknown', network: 'mainnet' });
    });
  });

  it('a mainnet request asks only mainnet, as before (no test-send check)', async () => {
    const { views: v, calls } = views(honest);
    await checkSolanaNetwork(v, MESSAGE, 'mainnet');
    expect(calls.some((c) => c.url === DEV)).toBe(false);
  });
});

describe('checkSolanaNetwork: mainnet (no caller in M2: the port takes only devnet)', () => {
  it('passes when both mainnet providers vouch, asking no devnet provider', async () => {
    const { views: v, calls } = views(honest);
    await checkSolanaNetwork(v, MESSAGE, 'mainnet');
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set([MA, MB]));
  });

  it('H no mainnet view: unsupportedMethod, nothing fetched', async () => {
    const { views: v, calls } = views(honest, { devnet: true });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'mainnet'));
    expect([e.code, e.message]).toEqual([ErrorCode.unsupportedMethod, 'Solana mainnet is off in this Journear Passport environment']);
    expect(calls).toEqual([]);
  });

  it('H providers disagree (A true, B false, again after the re-ask): 4100 solana_blockhash_unknown, network mainnet', async () => {
    const { views: v, calls } = views({ ...honest, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [false] } });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'mainnet'));
    expect([e.code, e.message, e.data]).toEqual([
      ErrorCode.unauthorized,
      'This transaction’s recent blockhash is not a current Solana mainnet one: use a fresh one from a mainnet RPC',
      { reason: 'solana_blockhash_unknown', chain: 'solana', blockhash: HASH, network: 'mainnet' },
    ]);
    expect(calls.filter((c) => c.method === 'isBlockhashValid')).toHaveLength(4);
  });

  it('H one silent: api_unavailable, solana_rpc_unavailable, network mainnet; A’s true never passes alone', async () => {
    const { views: v } = views({ ...honest, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: ['down'] } });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'mainnet'));
    expect([e.code, e.message, e.data]).toEqual(['api_unavailable', 'Journear couldn’t check this transaction on Solana mainnet, try again', { reason: 'solana_rpc_unavailable', network: 'mainnet' }]);
  });

  it('H a mainnet provider that is really devnet: unavailable', async () => {
    const { views: v } = views({ ...honest, [MB]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [true] } });
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'mainnet'))).data).toEqual({ reason: 'solana_rpc_unavailable', network: 'mainnet' });
  });

  it('H a lagging provider (33 slots behind): unavailable', async () => {
    const { views: v } = views({ ...honest, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true], slot: 300_000_000 - 33 } });
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'mainnet'))).data?.reason).toBe('solana_rpc_unavailable');
  });

  it.each(['mainnet-beta', 'Mainnet', 'testnet', ''])('H a network outside the two (%s): unsupportedMethod, nothing fetched', async (network) => {
    const { views: v, calls } = views(honest);
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, network as SolanaNetworkName));
    expect(e.code).toBe(ErrorCode.unsupportedMethod);
    expect(calls).toEqual([]);
  });

  it('bytes that don’t decode throw before any fetch', async () => {
    const { views: v, calls } = views(honest);
    await expect(checkSolanaNetwork(v, Uint8Array.from([1, 2, 3]), 'mainnet')).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

// Sui (M2e, D1166's Sui note): testnet asks the build's GraphQL providers (SuiView), as Sui phase 1 and 3 did, word for
// word; mainnet asks its two gRPC-web providers (SuiGrpcView). No caller reaches mainnet in M2: the port takes only testnet.
describe('checkSuiNetwork', () => {
  const GQL = 'https://sui-graphql.example/graphql';
  const OWNER_ADDR = OWNER;
  const GAS = coin(0x11);
  const TOKEN = coin(0x21);
  const plain = suiSend(OWNER_ADDR, { coins: [GAS] });
  const token = suiTokenSend(OWNER_ADDR, { gasCoins: [GAS], tokenCoins: [TOKEN] });
  /** The same send of Circle's mainnet USDC: a mainnet request's token send (M3c: the rule takes the network). */
  const mainnetToken = suiTokenSend(OWNER_ADDR, { gasCoins: [GAS], tokenCoins: [TOKEN], coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC' });

  /** A testnet GraphQL provider holding `holds` (as `${id}@${version}`), on `chain`. */
  function graphql(holds: Set<string>, chain = SUI_TESTNET_CHAIN_IDENTIFIER) {
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(input));
      const b = JSON.parse(String(init?.body)) as { variables?: { keys: { address: string; version: number }[] } };
      const objects = (b.variables?.keys ?? []).flatMap((k) => (holds.has(`${k.address}@${k.version}`) ? [{ address: k.address, version: k.version, digest: [GAS, TOKEN].find((c) => c.objectId === k.address)?.digest, owner: { __typename: 'AddressOwner', address: { address: OWNER_ADDR } } }] : []));
      return new Response(JSON.stringify({ data: { checkpoint: { digest: chain }, ...(b.variables ? { multiGetObjects: objects } : {}) } }));
    }) as typeof fetch;
    return { fetchFn, calls };
  }
  const both = new Set([`${GAS.objectId}@7`, `${TOKEN.objectId}@7`]);
  function suiViews(o: { testnet?: Set<string> | null; mainnet?: Record<string, GrpcProvider> | null } = {}) {
    const g = graphql(o.testnet === undefined ? both : (o.testnet ?? new Set()));
    const m = grpcFake(o.mainnet ?? { [MYSTEN]: { coins: held(GAS, TOKEN) }, [SUISCAN]: { coins: held(GAS, TOKEN) } });
    return {
      gqlCalls: g.calls,
      grpcCalls: m.calls,
      views: {
        testnet: o.testnet === null ? null : new SuiView([GQL], g.fetchFn),
        mainnet: o.mainnet === null ? null : new SuiGrpcView([MYSTEN, SUISCAN], m.fetchFn, undefined, { network: 'mainnet', sleep: async () => undefined }),
      },
    };
  }

  describe('a mainnet pair refused at start-up (mainnetRefused): fail closed', () => {
    it('H a testnet request with a coin: api_unavailable sui_mainnet_check_unavailable, the generic line', async () => {
      const s = suiViews({ mainnet: null });
      const e = await refusal(checkSuiNetwork({ ...s.views, mainnetRefused: true }, token, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual(['api_unavailable', REQUEST_NOT_SIGNED, { reason: 'sui_mainnet_check_unavailable', chain: 'sui' }]);
    });

    it('the testnet check’s own refusal still wins', async () => {
      const s = suiViews({ mainnet: null });
      const down = new SuiView([GQL], (async () => new Response('', { status: 503 })) as typeof fetch);
      const e = await refusal(checkSuiNetwork({ ...s.views, testnet: down, mainnetRefused: true }, plain, OWNER_ADDR, 'testnet'));
      expect(e.data).toEqual({ reason: 'sui_rpc_unavailable' });
    });

    it('a fee from the address balance alone (no coin to ask about): passes, as with the view', async () => {
      const s = suiViews({ mainnet: null });
      await checkSuiNetwork({ ...s.views, mainnetRefused: true }, suiSend(OWNER_ADDR, { coins: [reservation(OWNER_ADDR)] }), OWNER_ADDR, 'testnet');
    });
  });

  describe('testnet without a mainnet view (Sui phase 1’s and 3’s words and data, as they were)', () => {
    it('passes coins the testnet provider holds, asking no mainnet provider', async () => {
      const s = suiViews({ mainnet: null });
      await checkSuiNetwork(s.views, token, OWNER_ADDR, 'testnet');
      expect(s.gqlCalls).toEqual([GQL]);
      expect(s.grpcCalls).toEqual([]);
    });

    it('no testnet view: unsupportedMethod, the old words, nothing fetched', async () => {
      const s = suiViews({ testnet: null });
      const e = await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unsupportedMethod, 'Sui is off in this Journear Passport environment', undefined]);
      expect([...s.gqlCalls, ...s.grpcCalls]).toEqual([]);
    });

    it('a provider down: api_unavailable, sui_rpc_unavailable, no network field', async () => {
      const s = suiViews({ mainnet: null });
      const down = new SuiView([GQL], (async () => new Response('', { status: 503 })) as typeof fetch);
      const e = await refusal(checkSuiNetwork({ ...s.views, testnet: down }, plain, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual(['api_unavailable', 'Journear couldn’t check this transaction on Sui testnet, try again', { reason: 'sui_rpc_unavailable' }]);
    });

    it('a gas coin not held: 4100 sui_gas_unknown, the old words and data', async () => {
      const e = await refusal(checkSuiNetwork(suiViews({ testnet: new Set(), mainnet: null }).views, plain, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, 'This transaction’s gas coins aren’t on Sui testnet: build it again from a testnet RPC', { reason: 'sui_gas_unknown', chain: 'sui' }]);
    });

    it('a token coin not held: 4100 sui_coin_unknown, the approved words, the old data', async () => {
      const e = await refusal(checkSuiNetwork(suiViews({ testnet: new Set([`${GAS.objectId}@7`]), mainnet: null }).views, token, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, SUI_COIN_UNKNOWN, { reason: 'sui_coin_unknown', chain: 'sui' }]);
    });

    it('H a mainnet-valid transaction checked as testnet on an honest testnet provider: refused, as today (regression pin)', async () => {
      // The testnet provider doesn't hold the coins. With no mainnet view, testnet asks only testnet.
      const s = suiViews({ testnet: new Set(), mainnet: null });
      expect((await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'testnet'))).data?.reason).toBe('sui_gas_unknown');
      expect(s.grpcCalls).toEqual([]);
    });
  });

  // M2g: the test-send check. With mainnet's pair in the build (a demo build), a testnet request is also asked of it,
  // at the same time; only a definite "not on mainnet" from both lets it go on.
  describe('testnet with a mainnet view: the test-send check (M2g)', () => {
    /** Mainnet's pair holding nothing of the user's: what an honest pair says of a real testnet transaction. */
    const empty = { [MYSTEN]: {}, [SUISCAN]: {} };
    const batches = <T extends { method: string }>(calls: T[]) => calls.filter((c) => c.method.endsWith('BatchGetObjects'));

    it('a testnet transaction whose coins don’t exist on mainnet: passes; both mainnet providers asked about every coin, once', async () => {
      const s = suiViews({ mainnet: empty });
      await checkSuiNetwork(s.views, token, OWNER_ADDR, 'testnet');
      expect(s.gqlCalls).toEqual([GQL]);
      expect(new Set(batches(s.grpcCalls).map((c) => c.origin))).toEqual(new Set([MYSTEN, SUISCAN]));
      expect(batches(s.grpcCalls)).toHaveLength(2);
    });

    it('H a real mainnet coin set submitted as testnet, the testnet provider lying: 4100 sui_is_mainnet, the generic line', async () => {
      const s = suiViews();
      const e = await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, 'The request could not be signed', { reason: 'sui_is_mainnet', chain: 'sui' }]);
      expect(REQUEST_NOT_SIGNED).toBe('The request could not be signed');
    });

    it.each<[string, Record<string, GrpcProvider>]>([
      ['only one provider holds the gas coin (the other lying or behind)', { [MYSTEN]: {}, [SUISCAN]: { coins: held(GAS) } }],
      ['the gas coin isn’t there but a token coin is', { [MYSTEN]: { coins: held(TOKEN) }, [SUISCAN]: { coins: held(TOKEN) } }],
      ['only one provider holds only the token coin', { [MYSTEN]: { coins: held(TOKEN) }, [SUISCAN]: {} }],
    ])('H %s: sui_is_mainnet, never re-asked into a pass', async (_, mainnet) => {
      const s = suiViews({ mainnet });
      expect((await refusal(checkSuiNetwork(s.views, token, OWNER_ADDR, 'testnet'))).data).toEqual({ reason: 'sui_is_mainnet', chain: 'sui' });
      expect(batches(s.grpcCalls)).toHaveLength(2);
    });

    it.each<[string, Record<string, GrpcProvider>]>([
      ['one provider down', { [MYSTEN]: {}, [SUISCAN]: { answer: () => 'throw' } }],
      ['both down', { [MYSTEN]: { answer: () => 'throw' }, [SUISCAN]: { answer: () => 'throw' } }],
      ['one answering an error status', { [MYSTEN]: {}, [SUISCAN]: { missing: 14 } }],
      ['one on testnet, not mainnet', { [MYSTEN]: {}, [SUISCAN]: { chain: SUI_TESTNET_CHAIN_IDENTIFIER } }],
      ['one lagging 61 checkpoints behind', { [MYSTEN]: { checkpoint: 999_939n }, [SUISCAN]: {} }],
    ])('H the mainnet view can’t answer (%s): api_unavailable sui_mainnet_check_unavailable, the generic line', async (_, mainnet) => {
      const s = suiViews({ mainnet });
      const e = await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual(['api_unavailable', 'The request could not be signed', { reason: 'sui_mainnet_check_unavailable', chain: 'sui' }]);
    });

    it('H a mainnet provider lagging within the gap and missing a fresh mainnet coin the other holds: sui_is_mainnet', async () => {
      const s = suiViews({ mainnet: { [MYSTEN]: { checkpoint: 999_990n }, [SUISCAN]: { coins: held(GAS) } } });
      expect((await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'testnet'))).data?.reason).toBe('sui_is_mainnet');
    });

    it('H a mainnet provider out of time: sui_mainnet_check_unavailable', async () => {
      const g = graphql(both);
      const m = grpcFake({ [MYSTEN]: {}, [SUISCAN]: { answer: () => new Promise<Response>(() => undefined) } });
      const views = { testnet: new SuiView([GQL], g.fetchFn), mainnet: new SuiGrpcView([MYSTEN, SUISCAN], m.fetchFn, 20, { network: 'mainnet' }) };
      expect((await refusal(checkSuiNetwork(views, plain, OWNER_ADDR, 'testnet'))).data).toEqual({ reason: 'sui_mainnet_check_unavailable', chain: 'sui' });
    });

    it('both checks run at the same time: mainnet is asked before testnet answers', { retry: 0 }, async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => (release = r));
      const g = graphql(both);
      const slowTestnet = (async (input: RequestInfo | URL, init?: RequestInit) => {
        await gate;
        return g.fetchFn(input, init);
      }) as typeof fetch;
      const m = grpcFake({ [MYSTEN]: {}, [SUISCAN]: {} });
      const mFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        release();
        return m.fetchFn(input, init);
      }) as typeof fetch;
      const views = { testnet: new SuiView([GQL], slowTestnet), mainnet: new SuiGrpcView([MYSTEN, SUISCAN], mFetch, undefined, { network: 'mainnet' }) };
      await checkSuiNetwork(views, plain, OWNER_ADDR, 'testnet');
      expect(m.calls.length).toBeGreaterThan(0);
    });

    it.each<[string, Set<string>, string]>([
      ['a gas coin not on testnet', new Set(), 'sui_gas_unknown'],
      ['a token coin not on testnet', new Set([`${GAS.objectId}@7`]), 'sui_coin_unknown'],
    ])('H testnet refuses (%s) and mainnet holds the coins too: testnet’s refusal, its words and data unchanged', async (_, testnet, reason) => {
      const s = suiViews({ testnet });
      const e = await refusal(checkSuiNetwork(s.views, token, OWNER_ADDR, 'testnet'));
      const alone = await refusal(checkSuiNetwork(suiViews({ testnet, mainnet: null }).views, token, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual([alone.code, alone.message, alone.data]);
      expect(e.data?.reason).toBe(reason);
    });

    it('H testnet down and the mainnet view down: testnet’s unavailable, unchanged', async () => {
      const s = suiViews({ mainnet: { [MYSTEN]: { answer: () => 'throw' }, [SUISCAN]: {} } });
      const down = new SuiView([GQL], (async () => new Response('', { status: 503 })) as typeof fetch);
      const e = await refusal(checkSuiNetwork({ ...s.views, testnet: down }, plain, OWNER_ADDR, 'testnet'));
      expect([e.code, e.message, e.data]).toEqual(['api_unavailable', 'Journear couldn’t check this transaction on Sui testnet, try again', { reason: 'sui_rpc_unavailable' }]);
    });

    it('a fee from the address balance alone (no coin object): the rule bound it to testnet offline; mainnet not asked', async () => {
      const s = suiViews({ mainnet: { [MYSTEN]: { answer: () => 'throw' }, [SUISCAN]: {} } });
      await checkSuiNetwork(s.views, suiSend(OWNER_ADDR, { coins: [reservation(OWNER_ADDR)] }), OWNER_ADDR, 'testnet');
      expect(s.grpcCalls).toEqual([]);
    });

    it.each<[string, { kind?: number; owner?: string | null }]>([
      ['another address', { owner: `0x${'ee'.repeat(32)}` }],
      ['an object', { kind: 2 }],
      ['shared, no owner address', { kind: 3, owner: null }],
    ])('H a coin on mainnet at its id, version and digest, owned by %s: still sui_is_mainnet (the owner isn’t asked)', async (_, who) => {
      const s = suiViews({ mainnet: { [MYSTEN]: { coins: new Map([[`${GAS.objectId}@7`, { digest: GAS.digest, ...who }]]) }, [SUISCAN]: {} } });
      expect((await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'testnet'))).data?.reason).toBe('sui_is_mainnet');
    });

    it('a coin on mainnet at another digest, or another version: not the transaction’s object there: passes', async () => {
      const s = suiViews({ mainnet: { [MYSTEN]: { coins: new Map([[`${GAS.objectId}@7`, { digest: TOKEN.digest }]]) }, [SUISCAN]: { coins: new Map([[`${GAS.objectId}@8`, { digest: GAS.digest }]]) } } });
      await checkSuiNetwork(s.views, plain, OWNER_ADDR, 'testnet');
    });

    it('H the testnet check refuses while both mainnet providers hang: testnet’s refusal at once, the mainnet calls aborted', async () => {
      const hang = () => new Promise<Response>(() => undefined);
      const g = graphql(new Set());
      const m = grpcFake({ [MYSTEN]: { answer: hang }, [SUISCAN]: { answer: hang } });
      const views = { testnet: new SuiView([GQL], g.fetchFn), mainnet: new SuiGrpcView([MYSTEN, SUISCAN], m.fetchFn, undefined, { network: 'mainnet' }) };
      const t0 = performance.now();
      const e = await refusal(checkSuiNetwork(views, plain, OWNER_ADDR, 'testnet'));
      expect(performance.now() - t0).toBeLessThan(1_000);
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, 'This transaction’s gas coins aren’t on Sui testnet: build it again from a testnet RPC', { reason: 'sui_gas_unknown', chain: 'sui' }]);
      expect(m.calls.length).toBeGreaterThan(0);
      expect(m.calls.every((c) => (c.init?.signal as AbortSignal | undefined)?.aborted === true)).toBe(true);
    });

    it('a mainnet request is not asked the reverse question (one check, on mainnet)', async () => {
      const s = suiViews();
      await checkSuiNetwork(s.views, mainnetToken, OWNER_ADDR, 'mainnet');
      expect(batches(s.grpcCalls)).toHaveLength(2);
      expect(s.gqlCalls).toEqual([]);
    });
  });

  describe('mainnet (no caller in M2: the port takes only testnet)', () => {
    it('passes when both mainnet providers hold every coin, asking no testnet provider', async () => {
      const s = suiViews();
      await checkSuiNetwork(s.views, mainnetToken, OWNER_ADDR, 'mainnet');
      expect(new Set(s.grpcCalls.map((c) => c.origin))).toEqual(new Set([MYSTEN, SUISCAN]));
      expect(s.gqlCalls).toEqual([]);
    });

    it('H a mainnet request sending testnet USDC: refused by the rule (sui_other_network, network mainnet), nothing fetched', async () => {
      const s = suiViews();
      const e = await refusal(checkSuiNetwork(s.views, token, OWNER_ADDR, 'mainnet'));
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, 'This is for another Sui network', { reason: 'sui_other_network', chain: 'sui', network: 'mainnet' }]);
      expect([...s.gqlCalls, ...s.grpcCalls]).toEqual([]);
    });

    it('H no mainnet view: unsupportedMethod, nothing fetched', async () => {
      const s = suiViews({ mainnet: null });
      const e = await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'mainnet'));
      expect([e.code, e.message]).toEqual([ErrorCode.unsupportedMethod, 'Sui mainnet is off in this Journear Passport environment']);
      expect([...s.gqlCalls, ...s.grpcCalls]).toEqual([]);
    });

    it('H providers disagree on a gas coin (again after the re-ask): 4100 sui_gas_unknown, network mainnet', async () => {
      const s = suiViews({ mainnet: { [MYSTEN]: { coins: held(GAS, TOKEN) }, [SUISCAN]: { missing: 11 } } });
      const e = await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'mainnet'));
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, 'This transaction’s gas coins aren’t on Sui mainnet: build it again from a mainnet RPC', { reason: 'sui_gas_unknown', chain: 'sui', network: 'mainnet' }]);
      expect(s.grpcCalls.filter((c) => c.method.endsWith('BatchGetObjects'))).toHaveLength(4);
    });

    it('H providers disagree on a token coin: 4100 sui_coin_unknown in mainnet’s words, network mainnet', async () => {
      const s = suiViews({ mainnet: { [MYSTEN]: { coins: held(GAS, TOKEN) }, [SUISCAN]: { coins: held(GAS) } } });
      const e = await refusal(checkSuiNetwork(s.views, mainnetToken, OWNER_ADDR, 'mainnet'));
      expect([e.code, e.message, e.data]).toEqual([ErrorCode.unauthorized, SUI_MAINNET_COIN_UNKNOWN, { reason: 'sui_coin_unknown', chain: 'sui', network: 'mainnet' }]);
      expect(SUI_MAINNET_COIN_UNKNOWN).toBe('This transaction’s coins aren’t on Sui mainnet: build it again from a mainnet RPC');
    });

    it('H one silent: api_unavailable, sui_rpc_unavailable, network mainnet; the other’s answer never passes alone', async () => {
      const s = suiViews({ mainnet: { [MYSTEN]: { coins: held(GAS, TOKEN) }, [SUISCAN]: { answer: () => 'throw' } } });
      const e = await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, 'mainnet'));
      expect([e.code, e.message, e.data]).toEqual(['api_unavailable', 'Journear couldn’t check this transaction on Sui mainnet, try again', { reason: 'sui_rpc_unavailable', network: 'mainnet' }]);
    });

    it('H a mainnet provider that is really testnet, or one far behind: unavailable', async () => {
      const t = suiViews({ mainnet: { [MYSTEN]: { coins: held(GAS) }, [SUISCAN]: { coins: held(GAS), chain: SUI_TESTNET_CHAIN_IDENTIFIER } } });
      expect((await refusal(checkSuiNetwork(t.views, plain, OWNER_ADDR, 'mainnet'))).data).toEqual({ reason: 'sui_rpc_unavailable', network: 'mainnet' });
      const lag = suiViews({ mainnet: { [MYSTEN]: { coins: held(GAS), checkpoint: 1_000_061n }, [SUISCAN]: { coins: held(GAS) } } });
      expect((await refusal(checkSuiNetwork(lag.views, plain, OWNER_ADDR, 'mainnet'))).data?.reason).toBe('sui_rpc_unavailable');
    });

    it.each(['mainnet-beta', 'Mainnet', 'devnet', ''])('H a network outside the two (%s): unsupportedMethod, nothing fetched', async (network) => {
      const s = suiViews();
      expect((await refusal(checkSuiNetwork(s.views, plain, OWNER_ADDR, network as SuiNetworkName))).code).toBe(ErrorCode.unsupportedMethod);
      expect([...s.gqlCalls, ...s.grpcCalls]).toEqual([]);
    });

    it.each<['testnet' | 'mainnet']>([['testnet'], ['mainnet']])('H a transaction the rule refuses (a send to oneself), checked as %s: refused in the rule’s words before any provider is asked, never as one without token coins', async (network) => {
      const s = suiViews();
      const self = suiSend(OWNER_ADDR, { to: OWNER_ADDR, coins: [GAS] });
      const e = await refusal(checkSuiNetwork(s.views, self, OWNER_ADDR, network));
      expect(e.code).toBe(ErrorCode.unauthorized);
      expect(e.data).toEqual({ reason: 'sui_send_to_self', chain: 'sui', ...(network === 'mainnet' ? { network: 'mainnet' } : {}) });
      expect(e.message).toBe(SUI_REFUSALS.sui_send_to_self);
      expect([...s.gqlCalls, ...s.grpcCalls]).toEqual([]);
    });

    it('H a testnet request’s token send with an expiry naming mainnet: refused by testnet’s rule, not checked without its token coins; nothing fetched, the mainnet pair present', async () => {
      const s = suiViews();
      const e = await refusal(checkSuiNetwork(s.views, suiTokenSend(OWNER_ADDR, { gasCoins: [GAS], tokenCoins: [TOKEN], validDuring: SUI_MAINNET_CHAIN_IDENTIFIER }), OWNER_ADDR, 'testnet'));
      expect(e.data).toEqual({ reason: 'sui_other_network', chain: 'sui' });
      expect([...s.gqlCalls, ...s.grpcCalls]).toEqual([]);
    });

    it('H a testnet request sending mainnet USDC: refused by testnet’s rule (sui_other_network), nothing fetched, the mainnet pair present', async () => {
      const s = suiViews();
      const e = await refusal(checkSuiNetwork(s.views, mainnetToken, OWNER_ADDR, 'testnet'));
      expect([e.code, e.data]).toEqual([ErrorCode.unauthorized, { reason: 'sui_other_network', chain: 'sui' }]);
      expect([...s.gqlCalls, ...s.grpcCalls]).toEqual([]);
    });

    it('bytes that don’t decode throw before any fetch', async () => {
      const s = suiViews();
      await expect(checkSuiNetwork(s.views, Uint8Array.from([1, 2, 3]), OWNER_ADDR, 'mainnet')).rejects.toThrow();
      expect([...s.gqlCalls, ...s.grpcCalls]).toEqual([]);
    });
  });
});

describe('withMainnetCheck (shared by the Sui and Solana halves)', () => {
  class Unavailable extends Error {}
  const check = (ask: (signal: AbortSignal) => Promise<'on_mainnet' | 'not_on_mainnet'>) => ({ chain: 'solana' as const, unavailable: Unavailable, ask });

  it('no mainnet check: exactly the test-network check', async () => {
    await withMainnetCheck(async () => undefined, null);
    const own = new VaultError(ErrorCode.unauthorized, 'testnet’s own');
    await expect(withMainnetCheck(async () => Promise.reject(own), null)).rejects.toBe(own);
  });

  it('names the chain in the reasons', async () => {
    expect((await refusal(withMainnetCheck(async () => undefined, check(async () => 'on_mainnet')))).data).toEqual({ reason: 'solana_is_mainnet', chain: 'solana' });
    expect((await refusal(withMainnetCheck(async () => undefined, check(async () => Promise.reject(new Unavailable()))))).data).toEqual({ reason: 'solana_mainnet_check_unavailable', chain: 'solana' });
  });

  it('H anything but a definite not_on_mainnet refuses', async () => {
    expect((await refusal(withMainnetCheck(async () => undefined, check(async () => 'maybe' as 'on_mainnet')))).data?.reason).toBe('solana_is_mainnet');
  });

  it('H an error that isn’t the view’s own failure is rethrown, never passed', async () => {
    const bug = new TypeError('bug');
    await expect(withMainnetCheck(async () => undefined, check(async () => Promise.reject(bug)))).rejects.toBe(bug);
  });

  it('the test-network check’s refusal wins, whichever settles first', async () => {
    const own = new VaultError(ErrorCode.unauthorized, 'testnet’s own');
    const late = () => new Promise<never>((_, reject) => setTimeout(() => reject(own), 5));
    await expect(withMainnetCheck(late, check(async () => 'on_mainnet'))).rejects.toBe(own);
    await expect(withMainnetCheck(late, check(async () => Promise.reject(new Unavailable())))).rejects.toBe(own);
  });

  it('a test-network refusal aborts the mainnet check’s signal; a pass leaves it alone', async () => {
    const own = new VaultError(ErrorCode.unauthorized, 'testnet’s own');
    let seen: AbortSignal | undefined;
    const waits = check((signal) => {
      seen = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Unavailable())));
    });
    await expect(withMainnetCheck(async () => Promise.reject(own), waits)).rejects.toBe(own);
    expect(seen?.aborted).toBe(true);
    await withMainnetCheck(async () => undefined, check(async (signal) => (signal.aborted ? 'on_mainnet' : 'not_on_mainnet')));
  });

  it('the SuiRpcUnavailable class is the Sui half’s "can’t answer"', async () => {
    const sui = { chain: 'sui' as const, unavailable: SuiRpcUnavailable, ask: async () => Promise.reject(new SuiRpcUnavailable('down')) };
    expect((await refusal(withMainnetCheck(async () => undefined, sui))).data).toEqual({ reason: 'sui_mainnet_check_unavailable', chain: 'sui' });
  });
});

describe('checkSodaxSolanaUpgrade (gate 1’s answers as the vault’s errors)', () => {
  /** A mainnet view whose sodaxUpgradeCheck does `answer` (counted). */
  function viewDoing(answer: () => Promise<'unchanged' | 'changed'>) {
    const v = new SolanaView(['https://mainnet.invalid'], undefined, undefined, { network: 'mainnet', demoBuild: true });
    const asked = vi.spyOn(v, 'sodaxUpgradeCheck').mockImplementation(answer);
    return { v, asked };
  }
  const errorOf = async (p: Promise<void>) => {
    const e = await p.then(() => null, (x: unknown) => x);
    if (!(e instanceof VaultError)) throw new Error(`not a VaultError: ${String(e)}`);
    return { code: e.code, message: e.message, data: e.data };
  };

  it('H no mainnet view in a build whose view was refused at start-up: unavailable, nothing asked', async () => {
    const { v, asked } = viewDoing(async () => 'unchanged');
    expect(await errorOf(checkSodaxSolanaUpgrade({ devnet: v, mainnet: null, mainnetRefused: true }))).toEqual({
      code: 'api_unavailable',
      message: REQUEST_NOT_SIGNED,
      data: { reason: 'solana_mainnet_check_unavailable', chain: 'solana', network: 'mainnet' },
    });
    expect(asked).not.toHaveBeenCalled();
  });

  it('H no mainnet view at all (not refused): mainnet is off here, nothing asked', async () => {
    const { v, asked } = viewDoing(async () => 'unchanged');
    expect(await errorOf(checkSodaxSolanaUpgrade({ devnet: v, mainnet: null, mainnetRefused: false }))).toEqual({
      code: ErrorCode.unsupportedMethod,
      message: 'Solana mainnet is off in this Journear Passport environment',
      data: undefined,
    });
    expect(asked).not.toHaveBeenCalled();
  });

  it('a refused flag beside a mainnet view is ignored: the view is asked', async () => {
    const { v, asked } = viewDoing(async () => 'unchanged');
    await expect(checkSodaxSolanaUpgrade({ devnet: null, mainnet: v, mainnetRefused: true })).resolves.toBeUndefined();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('H changed: 4100 solana_sodax_changed; unavailable: the mainnet check’s words; any other failure thrown as it is', async () => {
    expect((await errorOf(checkSodaxSolanaUpgrade({ devnet: null, mainnet: viewDoing(async () => 'changed').v, mainnetRefused: false }))).data).toEqual({ reason: 'solana_sodax_changed', chain: 'solana', network: 'mainnet' });
    expect((await errorOf(checkSodaxSolanaUpgrade({ devnet: null, mainnet: viewDoing(async () => { throw new SolanaRpcUnavailable('x'); }).v, mainnetRefused: false }))).data).toEqual({ reason: 'solana_rpc_unavailable', network: 'mainnet' });
    const bug = new TypeError('a bug');
    await expect(checkSodaxSolanaUpgrade({ devnet: null, mainnet: viewDoing(async () => { throw bug; }).v, mainnetRefused: false })).rejects.toBe(bug);
  });
});
