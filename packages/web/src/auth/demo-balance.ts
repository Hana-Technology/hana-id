// The mainnet demo's balance line in the approval popup (D428, D429, D436): how much the wallet holds on the request's
// network, in USD at the prices in force (the book the popup validated, which the vault valued the request with),
// native asset plus the priced tokens. Read from the
// public endpoints Hana pins (core networks.ts MAINNET_DEMO_BALANCE_ENDPOINTS), never the partner's RPC; only public
// data goes out (the address), nothing comes back that the popup acts on except to show a number. Anything that fails,
// times out or doesn't parse is "unknown": the popup then says so rather than guessing. It never blocks a request.
//
// Solana and Sui mainnet (the staff demo's sends) are read from the build's pinned mainnet providers for the window
// (`solanaMainnetPreview`, `suiMainnetPreview`), never from anything the request or the page names. Each provider must
// first prove it is on mainnet (Solana's genesis hash, Sui's chain identifier), and every provider given must answer
// the same amounts, or the balance is unknown: one provider's word is never a number on its own when the build has two.
//   Solana  getGenesisHash, then one getMultipleAccounts([the user, the user's USDC token account]): SOL lamports, plus
//           the token account's amount when it exists, is a classic Token account of USDC's mint and is the user's
//           (anything else naming another owner or mint is unknown, never zero). The build may name one provider for
//           Solana mainnet in the staff demo only; then that one is read alone, as the window's test run does.
//   Sui     LedgerService/GetServiceInfo, then StateService/GetBalance for SUI and for USDC: each answer must name the
//           coin type asked, and its `balance` (address balance plus coins) is what is counted.
import { SOLANA_GENESIS_HASH_OF, SOLANA_TOKEN_PROGRAM, SUI_CHAIN_IDENTIFIER_OF, isSolanaAddress, isSuiAddress, solanaTokenAccount } from '@hana-id/core';
import { parseAccounts, parseTokenAccount, rpcResult } from '@hana-id/core/solana-preview';
import { SUI_SERVICE_INFO_METHOD, type SuiGrpcTransport, grpcWebTransport, lenField, one, parseServiceInfo, readCappedBytes, readMessage, serviceInfoRequest } from '@hana-id/core/sui-preview';
import { type DemoNetwork, MAINNET_DEMO, type MainnetDemoPriceBook, type UsdMicros, fixedMainnetDemoPrices, pricedDemoAsset, usdOf } from '@hana-id/core/mainnet-demo';

export type DemoBalance = { readonly kind: 'known'; readonly usdMicros: UsdMicros } | { readonly kind: 'unknown' };

/** Each read's limit: the popup shows "Balance unknown" after it. */
export const DEMO_BALANCE_TIMEOUT_MS = 4_000;

export type BalanceFetch = (url: string, init: RequestInit) => Promise<Response>;

const UNKNOWN: DemoBalance = Object.freeze({ kind: 'unknown' });
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const STELLAR_ACCOUNT = /^G[A-Z2-7]{55}$/u;
const QUANTITY = /^0x[0-9a-fA-F]{1,64}$/u;
/** `balanceOf(address)`'s selector. */
const BALANCE_OF = '0x70a08231';

/** `run(signal)` within `ms`: the signal aborts at the limit, and a read that ignores it still rejects then, so the line never stays on "Reading…". */
async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new Error('timeout'));
    }, ms);
  });
  try {
    return await Promise.race([run(ctrl.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function rpc(fetchFn: BalanceFetch, url: string, method: string, params: unknown[], signal: AbortSignal): Promise<bigint> {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal,
  });
  if (!res.ok) throw new Error('rpc');
  const body = (await res.json()) as { result?: unknown };
  if (typeof body.result !== 'string' || !QUANTITY.test(body.result)) throw new Error('rpc');
  return BigInt(body.result);
}

/** Stellar's decimal amount (`12.3456789`) in stroops; null when it isn't one. */
function stroops(amount: unknown): bigint | null {
  if (typeof amount !== 'string') return null;
  const m = /^(\d{1,15})(?:\.(\d{1,7}))?$/u.exec(amount);
  if (!m) return null;
  return BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? '').padEnd(7, '0'));
}

async function evmBalance(fetchFn: BalanceFetch, chainId: number, address: string, prices: MainnetDemoPriceBook, signal: AbortSignal): Promise<UsdMicros> {
  const chain = MAINNET_DEMO.evm[chainId];
  if (!chain) throw new Error('chain');
  const word = address.slice(2).toLowerCase().padStart(64, '0');
  const [native, ...tokens] = await Promise.all([
    rpc(fetchFn, chain.balanceRpc, 'eth_getBalance', [address, 'latest'], signal),
    ...Object.keys(chain.tokens).map((token) => rpc(fetchFn, chain.balanceRpc, 'eth_call', [{ to: token, data: `${BALANCE_OF}${word}` }, 'latest'], signal)),
  ]);
  return Object.values(chain.tokens).reduce((sum, t, i) => sum + usdOf(tokens[i]!, pricedDemoAsset(t, prices)), usdOf(native!, pricedDemoAsset(chain.native, prices)));
}

async function stellarBalance(fetchFn: BalanceFetch, account: string, prices: MainnetDemoPriceBook, signal: AbortSignal): Promise<UsdMicros> {
  const s = MAINNET_DEMO.stellar;
  const res = await fetchFn(`${s.horizon}/accounts/${account}`, { method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal });
  // An account that doesn't exist yet holds nothing.
  if (res.status === 404) return 0n;
  if (!res.ok) throw new Error('horizon');
  const body = (await res.json()) as { balances?: unknown };
  if (!Array.isArray(body.balances)) throw new Error('horizon');
  let sum = 0n;
  for (const b of body.balances as Record<string, unknown>[]) {
    const amount = stroops(b?.balance);
    if (amount === null) throw new Error('horizon');
    if (b.asset_type === 'native') sum += usdOf(amount, pricedDemoAsset(s.native, prices));
    else if (typeof b.asset_code === 'string' && typeof b.asset_issuer === 'string') {
      const priced = s.assets[`${b.asset_code}:${b.asset_issuer}`];
      // Assets Hana has no price for aren't counted (the line says "priced assets").
      if (priced) sum += usdOf(amount, pricedDemoAsset(priced, prices));
    }
  }
  return sum;
}

/** The build's mainnet providers for Solana and Sui (the window's pinned ones); a chain left out reads as unknown. */
export interface DemoBalanceProviders {
  /** Solana mainnet JSON-RPC endpoints: two (both must agree), or one in the staff demo's one-provider build. */
  readonly solana?: readonly string[];
  /** Sui mainnet gRPC-web endpoints: exactly two, both must agree. */
  readonly sui?: readonly string[];
}

/** Sui's coin type as a provider's GetBalance names it (the full 64-hex package address). */
export const SUI_BALANCE_COIN_TYPE = `0x${'0'.repeat(63)}2::sui::SUI`;
/** StateService/GetBalance (sui.rpc.v2): request { owner = 1, coin_type = 2 }, answer { balance = 1 { coin_type = 1, balance = 3 } }. */
export const SUI_GET_BALANCE_METHOD = 'sui.rpc.v2.StateService/GetBalance';

const SOLANA_USDC = Object.keys(MAINNET_DEMO.solana.tokens);
const SUI_TOKENS = Object.keys(MAINNET_DEMO.sui.tokens);

/** The largest Solana answer read (two accounts of at most 165 bytes of data are well under 2 KiB). */
export const SOLANA_BALANCE_MAX_BYTES = 16 * 1024;

async function solanaCall(fetchFn: BalanceFetch, url: string, method: string, params: unknown[], signal: AbortSignal): Promise<unknown> {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error('rpc');
  }
  // The shared capped reader: a body past the cap is refused before it is all read (the line is then unknown).
  return rpcResult(new TextDecoder('utf-8', { fatal: true }).decode(await readCappedBytes(res, SOLANA_BALANCE_MAX_BYTES)), 1);
}

/** One Solana provider's reading: [SOL lamports, then each listed token's amount]. Throws for anything off. */
async function solanaAmounts(fetchFn: BalanceFetch, url: string, user: string, signal: AbortSignal): Promise<bigint[]> {
  if ((await solanaCall(fetchFn, url, 'getGenesisHash', [], signal)) !== SOLANA_GENESIS_HASH_OF.mainnet) throw new Error('network');
  const tokenAccounts = SOLANA_USDC.map((mint) => {
    const a = solanaTokenAccount(user, mint);
    if (a === null) throw new Error('token account');
    return a;
  });
  const result = await solanaCall(fetchFn, url, 'getMultipleAccounts', [[user, ...tokenAccounts], { encoding: 'base64', commitment: 'confirmed' }], signal);
  const [me, ...tokens] = parseAccounts(result, 1 + tokenAccounts.length).accounts;
  const amounts = [me ? me.lamports : 0n];
  tokens.forEach((t, i) => {
    if (t === null) return void amounts.push(0n);
    if (t.owner !== SOLANA_TOKEN_PROGRAM) throw new Error('not a token account');
    const state = parseTokenAccount(Uint8Array.from(atob(t.data), (c) => c.charCodeAt(0)));
    if (state.mint !== SOLANA_USDC[i] || state.owner !== user || state.native !== null) throw new Error('another mint or owner');
    amounts.push(state.amount);
  });
  return amounts;
}

/** The same readings from every provider, or a throw. */
function agreed(readings: readonly bigint[][]): bigint[] {
  const [first, ...rest] = readings;
  if (!first || rest.some((r) => r.length !== first.length || r.some((x, i) => x !== first[i]))) throw new Error('disagree');
  return first;
}

async function solanaBalance(fetchFn: BalanceFetch, urls: readonly string[], user: string, prices: MainnetDemoPriceBook, signal: AbortSignal): Promise<UsdMicros> {
  if (urls.length < 1 || urls.length > 2 || new Set(urls).size !== urls.length) throw new Error('providers');
  const [lamports, ...tokens] = agreed(await Promise.all(urls.map((u) => solanaAmounts(fetchFn, u, user, signal))));
  const s = MAINNET_DEMO.solana;
  return SOLANA_USDC.reduce((sum, mint, i) => sum + usdOf(tokens[i]!, pricedDemoAsset(s.tokens[mint]!, prices)), usdOf(lamports!, pricedDemoAsset(s.native, prices)));
}

/** GetBalance's answer: the balance of `coinType` (the answer must name it). Throws for anything else. */
function parseSuiBalance(b: Uint8Array, coinType: string): bigint {
  const outer = readMessage(b, { 1: { kind: 'message' } });
  const inner = one<Uint8Array>(outer, 1);
  if (inner === undefined) throw new Error('no balance');
  const m = readMessage(inner, { 1: { kind: 'string' }, 3: { kind: 'varint' } });
  if (one<string>(m, 1) !== coinType) throw new Error('another coin type');
  const amount = one<bigint>(m, 3);
  if (amount === undefined) throw new Error('no balance');
  return amount;
}

/** One Sui provider's reading: [SUI MIST, then each listed token's amount]. Throws for anything off. */
async function suiAmounts(t: SuiGrpcTransport, owner: string, signal: AbortSignal): Promise<bigint[]> {
  if (parseServiceInfo(await t.unary(SUI_SERVICE_INFO_METHOD, serviceInfoRequest(), signal)).chainId !== SUI_CHAIN_IDENTIFIER_OF.mainnet) throw new Error('network');
  const out: bigint[] = [];
  for (const coinType of [SUI_BALANCE_COIN_TYPE, ...SUI_TOKENS]) {
    const req = new Uint8Array([...lenField(1, owner), ...lenField(2, coinType)]);
    out.push(parseSuiBalance(await t.unary(SUI_GET_BALANCE_METHOD, req, signal), coinType));
  }
  return out;
}

async function suiBalance(fetchFn: BalanceFetch, urls: readonly string[], owner: string, prices: MainnetDemoPriceBook, signal: AbortSignal): Promise<UsdMicros> {
  if (urls.length !== 2 || new Set(urls).size !== 2) throw new Error('providers');
  const f = ((input: RequestInfo | URL, init?: RequestInit) => fetchFn(String(input), init ?? {})) as typeof fetch;
  const [mist, ...tokens] = agreed(await Promise.all(urls.map((u) => suiAmounts(grpcWebTransport(u, f), owner, signal))));
  const s = MAINNET_DEMO.sui;
  return SUI_TOKENS.reduce((sum, type, i) => sum + usdOf(tokens[i]!, pricedDemoAsset(s.tokens[type]!, prices)), usdOf(mist!, pricedDemoAsset(s.native, prices)));
}

/** The wallet's priced balance on `network`, or unknown. Never throws. `providers`: Solana's and Sui's mainnet ones. */
export async function readDemoBalance(network: DemoNetwork, address: string, fetchFn: BalanceFetch, prices: MainnetDemoPriceBook = fixedMainnetDemoPrices(), timeoutMs = DEMO_BALANCE_TIMEOUT_MS, providers: DemoBalanceProviders = {}): Promise<DemoBalance> {
  try {
    if (network.chain === 'solana') {
      if (!isSolanaAddress(address) || !providers.solana) return UNKNOWN;
      const urls = providers.solana;
      return { kind: 'known', usdMicros: await withTimeout(timeoutMs, (signal) => solanaBalance(fetchFn, urls, address, prices, signal)) };
    }
    if (network.chain === 'sui') {
      if (!isSuiAddress(address) || !providers.sui) return UNKNOWN;
      const urls = providers.sui;
      return { kind: 'known', usdMicros: await withTimeout(timeoutMs, (signal) => suiBalance(fetchFn, urls, address, prices, signal)) };
    }
    if (network.chain === 'evm') {
      if (!EVM_ADDRESS.test(address)) return UNKNOWN;
      return { kind: 'known', usdMicros: await withTimeout(timeoutMs, (signal) => evmBalance(fetchFn, network.chainId, address, prices, signal)) };
    }
    if (!STELLAR_ACCOUNT.test(address)) return UNKNOWN;
    return { kind: 'known', usdMicros: await withTimeout(timeoutMs, (signal) => stellarBalance(fetchFn, address, prices, signal)) };
  } catch {
    return UNKNOWN;
  }
}
