// vault/chain-network.ts: the Solana network check by the network asked (M2d, D1166), without the port. Devnet's
// words and data are phase 1's, byte for byte; a network the build has no view for is refused before any fetch; the
// mainnet branch names its network. Hostile cases are marked H.
import { ErrorCode, SOLANA_DEVNET_GENESIS_HASH, SOLANA_MAINNET_GENESIS_HASH, sha256, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { checkSolanaNetwork, type SolanaNetworkName } from '../../src/vault/chain-network.ts';
import { VaultError } from '../../src/vault/errors.ts';
import { SolanaView } from '../../src/vault/solana.ts';

const DEV = 'https://devnet.example';
const MA = 'https://mainnet-a.example';
const MB = 'https://mainnet-b.example';
const BLOCKHASH = sha256(utf8('a recent blockhash'));
const HASH = base58.encode(BLOCKHASH);
/** A legacy message: one System Program transfer, under BLOCKHASH. */
const MESSAGE = Uint8Array.from([1, 0, 1, 3, ...new Uint8Array(32).fill(1), ...new Uint8Array(32).fill(2), ...new Uint8Array(32), ...BLOCKHASH, 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...new Uint8Array(8)]);

interface Provider {
  genesis: string;
  /** isBlockhashValid answers in turn (the last repeats); 'down' fails the call. */
  valid: (boolean | 'down')[];
  slot?: number;
}

function providers(per: Record<string, Provider>) {
  const calls: { url: string; method: string }[] = [];
  const seen = new Map<string, number>();
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const b = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    calls.push({ url, method: b.method });
    const p = per[url];
    if (!p) throw new Error(`unexpected fetch to ${url}`);
    if (b.method === 'getGenesisHash') return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: p.genesis }));
    const n = seen.get(url) ?? 0;
    seen.set(url, n + 1);
    const v = p.valid[Math.min(n, p.valid.length - 1)];
    if (v === 'down') return new Response('{}', { status: 503 });
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: { context: { slot: p.slot ?? 300_000_000 }, value: v } }));
  }) as typeof fetch;
  return { fetchFn, calls };
}

const noWait = { sleep: async () => undefined };
function views(per: Record<string, Provider>, which: { devnet?: boolean; mainnet?: boolean } = { devnet: true, mainnet: true }) {
  const p = providers(per);
  return {
    calls: p.calls,
    views: {
      devnet: which.devnet ? new SolanaView([DEV], p.fetchFn) : null,
      mainnet: which.mainnet ? new SolanaView([MA, MB], p.fetchFn, undefined, { network: 'mainnet', ...noWait }) : null,
    },
  };
}
const honest = { [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [true] }, [MA]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] }, [MB]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] } };

async function refusal(p: Promise<void>): Promise<VaultError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(VaultError);
    return e as VaultError;
  }
  throw new Error('not refused');
}

describe('checkSolanaNetwork: devnet (phase 1’s words and data, as they were)', () => {
  it('passes a blockhash the devnet provider vouches for, asking no mainnet provider', async () => {
    const { views: v, calls } = views(honest);
    await checkSolanaNetwork(v, MESSAGE, 'devnet');
    expect(calls.map((c) => c.url)).toEqual([DEV, DEV]);
  });

  it('no devnet view: unsupportedMethod, the old words, nothing fetched', async () => {
    const { views: v, calls } = views(honest, { mainnet: true });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect([e.code, e.message, e.data]).toEqual([ErrorCode.unsupportedMethod, 'Solana is off in this Journear Passport environment', undefined]);
    expect(calls).toEqual([]);
  });

  it('a provider down: api_unavailable, solana_rpc_unavailable, no network field', async () => {
    const { views: v } = views({ ...honest, [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: ['down'] } });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect([e.code, e.message, e.data]).toEqual(['api_unavailable', 'Journear couldn’t check this transaction on Solana devnet, try again', { reason: 'solana_rpc_unavailable' }]);
  });

  it('a blockhash not vouched for: 4100 solana_blockhash_unknown, the old words and data', async () => {
    const { views: v } = views({ ...honest, [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [false] } });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect([e.code, e.message, e.data]).toEqual([
      ErrorCode.unauthorized,
      'This transaction’s recent blockhash is not a current Solana devnet one: use a fresh one from a devnet RPC',
      { reason: 'solana_blockhash_unknown', chain: 'solana', blockhash: HASH },
    ]);
  });

  it('H a mainnet-valid transaction checked as devnet on an honest devnet provider: refused, as today (regression pin)', async () => {
    // Both mainnet providers would vouch; the devnet one doesn't know the hash. Devnet asks only devnet.
    const { views: v, calls } = views({ ...honest, [DEV]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: [false] } });
    const e = await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'));
    expect(e.data?.reason).toBe('solana_blockhash_unknown');
    expect(calls.every((c) => c.url === DEV)).toBe(true);
  });

  it('H a devnet provider that is really mainnet: unavailable (its genesis hash), never vouching', async () => {
    const { views: v } = views({ ...honest, [DEV]: { genesis: SOLANA_MAINNET_GENESIS_HASH, valid: [true] } });
    expect((await refusal(checkSolanaNetwork(v, MESSAGE, 'devnet'))).data).toEqual({ reason: 'solana_rpc_unavailable' });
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
