// @vitest-environment happy-dom
// The approval window's last pieces for Solana and Sui mainnet sends in the staff mainnet demo: the red banner's value
// for each of the four sends (from the window's own decode, at the fixed table), the Solana mainnet token check's hold
// on a setup fee above what the demo counts (SOLANA_TOKEN_SETUP_MAX_LAMPORTS), and the balance line read from the
// build's pinned mainnet providers (the reads themselves: demo-balance-solsui.test.ts). Scripted sources and a
// scripted fetch only: nothing leaves the test.
import { SOLANA_GENESIS_HASH_OF, SOLANA_TOKEN_SETUP_MAX_LAMPORTS, SUI_CHAIN_IDENTIFIER_OF, newRequestId } from '@hana-id/core';
import { MAINNET_DEMO } from '@hana-id/core/mainnet-demo';
import { type SolanaTestRunSource, type SolanaTokenCheck, freshTokenAccount } from '@hana-id/core/solana-preview';
import type { SuiTestRunSource } from '@hana-id/core/sui-preview';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { MAINNET_DEMO_BANNER, startApprovePage } from '../../src/auth/approve-page.ts';
import { SUI_BALANCE_COIN_TYPE, SUI_GET_BALANCE_METHOD } from '../../src/auth/demo-balance.ts';
import { PREVIEW_TEXT } from '../../src/auth/preview/render-preview.ts';
import { RECHECK_AFTER_MS } from '../../src/auth/preview/window-preview.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { coin, suiSend, suiTokenSend } from '../sui-bytes.ts';
import { DEVNET_USDC, tokenSendMessage } from '../vault/solana-token-message.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';

const SOL_ME = base58.encode(new Uint8Array(32).fill(5));
const SOL_TO = base58.encode(new Uint8Array(32).fill(6));
const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SUI_ME = `0x${'05'.repeat(32)}`;
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
/** A plain 0.01 SOL send (fee 5,000 lamports). */
const SOL_PLAIN = Uint8Array.from([1, 0, 1, 3, ...base58.decode(SOL_ME), ...base58.decode(SOL_TO), ...new Uint8Array(32), ...new Uint8Array(32).fill(7), 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...u64(10_000_000n)]);
/** 2.5 USDC on Solana mainnet. */
const SOL_TOKEN = tokenSendMessage(SOL_ME, SOL_TO, new Uint8Array(32).fill(7), { mint: SOL_USDC, amount: 2_500_000n });
/** The same send naming devnet USDC, on devnet. */
const SOL_TOKEN_DEVNET = tokenSendMessage(SOL_ME, SOL_TO, new Uint8Array(32).fill(7));
/** 0.25 SUI, budget 0.005 SUI. */
const SUI_PLAIN = suiSend(SUI_ME);
/** 2.5 USDC on Sui mainnet, the fee from one gas coin. */
const SUI_TOKEN = suiTokenSend(SUI_ME, { coinType: SUI_USDC, amount: 2_500_000n, gasCoins: [coin(0x31)] });

const SOLANA_MAINNET_PREVIEW = Object.freeze({ rpc: 'https://solana-main-a.example', rpcFallback: 'https://solana-main-b.example.net' });
const SUI_MAINNET_PREVIEW = Object.freeze({ grpc: 'https://sui-main-a.example', grpcFallback: 'https://sui-main-b.example.net' });
const ON: HanaEnv = Object.freeze({
  ...ENV,
  solana: Object.freeze({ network: 'devnet' as const, rpc: 'https://api.devnet.solana.com' }),
  solanaPreview: Object.freeze({ rpc: 'https://solana-a.example', rpcFallback: 'https://solana-b.example.net' }),
  solanaMainnetPreview: SOLANA_MAINNET_PREVIEW,
  sui: Object.freeze({ network: 'testnet' as const, graphql: 'https://graphql.testnet.sui.io/graphql' }),
  suiPreview: Object.freeze({ grpc: 'https://sui-a.example', grpcFallback: 'https://sui-b.example.net' }),
  suiMainnetPreview: SUI_MAINNET_PREVIEW,
});

type Req = Record<string, unknown> & { id: string; bytes: Uint8Array };
const solanaRequest = (bytes: Uint8Array, network: 'mainnet' | 'devnet' = 'mainnet'): Req => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'Staff demo',
  parentOrigin: PARTNER,
  kind: 'solana_tx',
  chain: 'solana',
  address: SOL_ME,
  bytes,
  context: { solanaNetwork: network },
  position: 1,
  queued: 1,
  testApp: true,
  ...(network === 'mainnet' ? { mainnetDemo: true } : {}),
});
const suiRequest = (bytes: Uint8Array): Req => ({
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'Staff demo',
  parentOrigin: PARTNER,
  kind: 'sui_tx',
  chain: 'sui',
  address: SUI_ME,
  bytes,
  context: { suiNetwork: 'mainnet' },
  position: 1,
  queued: 1,
  testApp: true,
  mainnetDemo: true,
});

/** A Solana source whose token check answers `check` (a plain send's run never answers: silent). */
const solanaSource = (...checks: SolanaTokenCheck[]): SolanaTestRunSource => {
  let n = 0;
  return {
    name: 'scripted',
    run: () => new Promise(() => undefined),
    recheck: () => Promise.resolve('ok'),
    // Each check answers the next result in turn (the last repeats): Approve's re-check asks again.
    tokenCheck: () => Promise.resolve(checks[Math.min(n++, checks.length - 1)] as SolanaTokenCheck),
  };
};
const SUI_SILENT: SuiTestRunSource = {
  name: 'scripted',
  run: () => new Promise(() => undefined),
  recheck: () => Promise.resolve('ok'),
  tokenCheck: () => Promise.resolve({ kind: 'exact', recipient: 'wallet' }),
} as unknown as SuiTestRunSource;

// ---- the providers' answers for the balance line ----

const json = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });
const str = (no: number, s: string) => {
  const b = new TextEncoder().encode(s);
  return [(no << 3) | 2, b.length, ...b];
};
const varint = (no: number, v: bigint) => {
  const out = [no << 3];
  let x = v;
  while (x >= 0x80n) {
    out.push(Number(x & 0x7fn) | 0x80);
    x >>= 7n;
  }
  out.push(Number(x));
  return out;
};
const grpc = (message: number[]) => {
  const trailer = new TextEncoder().encode('grpc-status:0\r\n');
  const frame = (flag: number, m: ArrayLike<number>) => [flag, 0, 0, (m.length >> 8) & 0xff, m.length & 0xff, ...Array.from(m)];
  return new Response(Uint8Array.from([...frame(0, message), ...frame(0x80, trailer)]), { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } });
};
const balanceAnswer = (coinType: string, amount: bigint) => {
  const inner = [...str(1, coinType), ...varint(3, amount)];
  return grpc([0x0a, inner.length, ...inner]);
};

/** Both providers' answers: `lamports` and `usdc` on Solana, `mist` and `suiUsdc` on Sui. */
function chainFetch(o: { lamports?: bigint; usdc?: bigint; mist?: bigint; suiUsdc?: bigint }) {
  const urls: string[] = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    urls.push(url);
    if (url.startsWith('https://solana-main-')) {
      const body = JSON.parse(init.body as string) as { method: string };
      if (body.method === 'getGenesisHash') return json(SOLANA_GENESIS_HASH_OF.mainnet);
      const token = o.usdc === undefined ? null : { lamports: 2_039_280, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: [freshTokenAccount(SOL_USDC, SOL_ME, o.usdc), 'base64'], executable: false };
      return json({ context: { slot: 9 }, value: [{ lamports: Number(o.lamports ?? 0n), owner: '11111111111111111111111111111111', data: ['', 'base64'], executable: false }, token] });
    }
    if (url.startsWith('https://sui-main-')) {
      if (url.endsWith('/GetServiceInfo')) return grpc([...str(1, SUI_CHAIN_IDENTIFIER_OF.mainnet), ...varint(4, 100n)]);
      if (url.endsWith(SUI_GET_BALANCE_METHOD.split('/')[1] as string)) {
        const body = new Uint8Array(init.body as ArrayBuffer);
        const text = new TextDecoder().decode(body);
        return text.includes('::usdc::USDC') ? balanceAnswer(SUI_USDC, o.suiUsdc ?? 0n) : balanceAnswer(SUI_BALANCE_COIN_TYPE, o.mist ?? 0n);
      }
    }
    return new Response('{}', { status: 500 });
  });
  return { urls, fetchFn };
}

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;
const primary = () => document.querySelector<HTMLButtonElement>('button.primary, .actions.decide button[data-action="approve"]');
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const answers = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-result');
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};

function start(o: { check?: SolanaTokenCheck | SolanaTokenCheck[]; fetch?: (url: string, init: RequestInit) => Promise<Response>; env?: HanaEnv } = {}): void {
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  const checks = o.check === undefined ? [{ kind: 'exact', setupFee: 0n, opened: false, recipient: 'wallet' } as const] : Array.isArray(o.check) ? o.check : [o.check];
  const source = solanaSource(...checks);
  page = startApprovePage({
    win,
    env: o.env ?? ON,
    isGesture: () => true,
    fetch: o.fetch ?? (async () => new Response('{}', { status: 500 })),
    solanaTestRun: source,
    solanaMainnetTestRun: source,
    suiTestRun: SUI_SILENT,
    suiMainnetTestRun: SUI_SILENT,
  });
  win.dispatch('focus');
}

beforeEach(() => {
  resetDom();
  vi.useFakeTimers();
  // A day before the fixed table's end, so the banner values each send at the table's prices.
  vi.setSystemTime(MAINNET_DEMO.validUntilMs - 86_400_000);
});
afterEach(() => {
  page?.stop();
  vi.useRealTimers();
});

describe('the banner’s value for each of the four sends (the window’s own decode, the fixed table)', () => {
  // SOL $300, SUI $3.00, USDC $1.05 (the table's ceilings). A Solana token send always counts the setup fee's
  // 2,039,280 lamports; a Sui send its whole gas budget.
  it.each([
    ['SOL: 0.01 SOL and the 5,000-lamport fee', () => solanaRequest(SOL_PLAIN), '$3.01'],
    ['USDC on Solana: 2.5 USDC, the fee and the setup fee', () => solanaRequest(SOL_TOKEN), '$3.24'],
    ['SUI: 0.25 SUI and the 0.005 SUI budget', () => suiRequest(SUI_PLAIN), '$0.77'],
    ['USDC on Sui: 2.5 USDC and the budget', () => suiRequest(SUI_TOKEN), '$2.64'],
  ])('%s', async (_name, request, usd) => {
    start();
    send(request());
    await vi.advanceTimersByTimeAsync(0);
    expect(pageText()).toContain(MAINNET_DEMO_BANNER);
    expect(pageText()).toContain(`This can move about ${usd} with fees. Journear’s limit is $9.99 each time.`);
  });
});

describe('the Solana mainnet token check: a setup fee above what the demo counts holds Approve', () => {
  const approvable = async (r: Req): Promise<boolean> => {
    send(r);
    await vi.advanceTimersByTimeAsync(0);
    arm();
    return primary()?.disabled === false;
  };

  it('2,039,281 lamports (one above): Approve off, the red "more leaving" line under the setup-fee row', async () => {
    start({ check: { kind: 'exact', setupFee: SOLANA_TOKEN_SETUP_MAX_LAMPORTS + 1n, opened: true, recipient: 'wallet' } });
    expect(await approvable(solanaRequest(SOL_TOKEN))).toBe(false);
    expect(pageText()).toContain('0.002039281 SOL');
    expect(document.querySelector('.token-setup-over')?.textContent).toContain(PREVIEW_TEXT.lines.more_leaving.lead);
  });

  it('exactly 2,039,280 lamports: Approve on, no red line', async () => {
    start({ check: { kind: 'exact', setupFee: SOLANA_TOKEN_SETUP_MAX_LAMPORTS, opened: true, recipient: 'wallet' } });
    expect(await approvable(solanaRequest(SOL_TOKEN))).toBe(true);
    expect(document.querySelector('.token-setup-over')).toBeNull();
  });

  it('754,475 lamports (today’s real fee): Approve on', async () => {
    start({ check: { kind: 'exact', setupFee: 754_475n, opened: true, recipient: 'wallet' } });
    expect(await approvable(solanaRequest(SOL_TOKEN))).toBe(true);
  });

  it('Approve’s re-check finds the fee now above the count: the press gives no answer, Approve off, the red line on show', async () => {
    start({ check: [{ kind: 'exact', setupFee: 754_475n, opened: true, recipient: 'wallet' }, { kind: 'exact', setupFee: SOLANA_TOKEN_SETUP_MAX_LAMPORTS + 1n, opened: true, recipient: 'wallet' }] });
    send(solanaRequest(SOL_TOKEN));
    await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS + 1);
    expect(document.querySelector('.token-setup-over')).toBeNull();
    arm();
    expect(primary()?.disabled).toBe(false);
    win.dispatch('pointerdown', { pointerType: 'mouse' });
    primary()?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(answers()).toEqual([]);
    expect(document.querySelector('.token-setup-over')?.textContent).toContain(PREVIEW_TEXT.lines.more_leaving.lead);
    arm();
    expect(primary()?.disabled).toBe(true);
  });

  it('a devnet token send keeps its rule: a fee above it is shown, not held (no demo value rests on it)', async () => {
    start({ check: { kind: 'exact', setupFee: SOLANA_TOKEN_SETUP_MAX_LAMPORTS + 1n, opened: true, recipient: 'wallet' } });
    expect(await approvable(solanaRequest(SOL_TOKEN_DEVNET, 'devnet'))).toBe(true);
    expect(document.querySelector('.token-setup-over')).toBeNull();
    expect(DEVNET_USDC).not.toBe(SOL_USDC);
  });
});

describe('the balance line on Solana and Sui mainnet', () => {
  it('Solana: SOL plus USDC from both pinned providers, nowhere else', async () => {
    // 0.01 SOL ($3.00) and 2 USDC ($2.10).
    const { urls, fetchFn } = chainFetch({ lamports: 10_000_000n, usdc: 2_000_000n });
    start({ fetch: fetchFn });
    send(solanaRequest(SOL_PLAIN));
    await vi.advanceTimersByTimeAsync(0);
    expect(pageText()).toContain('This account holds about $5.10.');
    expect(new Set(urls)).toEqual(new Set([SOLANA_MAINNET_PREVIEW.rpc, SOLANA_MAINNET_PREVIEW.rpcFallback]));
  });

  it('Sui: SUI plus USDC from both pinned providers; above $10 the warning', async () => {
    // 4 SUI ($12.00) and 2 USDC ($2.10).
    const { urls, fetchFn } = chainFetch({ mist: 4_000_000_000n, suiUsdc: 2_000_000n });
    start({ fetch: fetchFn });
    send(suiRequest(SUI_PLAIN));
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.demo-balance')?.textContent).toBe('This account holds about $14.10. Keep less than $10.00 here and move the rest out.');
    expect(new Set(urls.map((u) => new URL(u).origin))).toEqual(new Set([SUI_MAINNET_PREVIEW.grpc, SUI_MAINNET_PREVIEW.grpcFallback]));
  });

  it('both providers failing: "Couldn’t read the balance.", and Approve is not held by it', async () => {
    start({ fetch: async () => new Response('{}', { status: 500 }) });
    send(solanaRequest(SOL_PLAIN));
    await vi.advanceTimersByTimeAsync(0);
    expect(pageText()).toContain('Couldn’t read the balance.');
    arm();
    expect(primary()?.disabled).toBe(false);
  });

  it('a build without the mainnet providers reads nothing: "Couldn’t read the balance."', async () => {
    const { solanaMainnetPreview: _s, suiMainnetPreview: _u, ...rest } = ON;
    const { urls, fetchFn } = chainFetch({ lamports: 1n });
    // Without its mainnet providers the window has no mainnet source either; the balance is what is tested here.
    start({ fetch: fetchFn, env: Object.freeze({ ...rest }) as HanaEnv });
    send(suiRequest(SUI_PLAIN));
    await vi.advanceTimersByTimeAsync(0);
    expect(pageText()).toContain('Couldn’t read the balance.');
    expect(urls).toEqual([]);
  });
});
