// The Solana and Sui providers of SOLSUI_ENV (src/stack.ts), answered in a browser context's routes: never the real
// network. One small world per test: what mainnet holds (the user's lamports and Sui coins, the blockhashes mainnet
// knows), and every call each provider got, so a spec can say which network was asked.
//
//   Solana (JSON-RPC): getGenesisHash (each provider its own network's), isBlockhashValid, getSlot, getBlockTime,
//     getMultipleAccounts (the window's balance and test run) and simulateTransaction of a plain SOL send (the test run).
//   Sui mainnet (gRPC-web): GetServiceInfo (mainnet's chain identifier), BatchGetObjects (the coins the world holds,
//     owned by their owner), StateService/GetBalance (the window's balance); the test run's SimulateTransaction answers
//     UNAVAILABLE, so the window shows its test run as unavailable (it never gates signing).
//   Sui testnet (GraphQL): testnet's checkpoint digest, no object (a mainnet send never asks it).
import type { BrowserContext, Route } from '@playwright/test';
import { SOLANA_GENESIS_HASH_OF, SUI_CHAIN_IDENTIFIER_OF } from '@hana-id/core';
import { lenField, one, readMessage, varintField } from '@hana-id/core/sui-preview';
import { base58 } from '@scure/base';
import { askedOf, errorResult, grpcOk, grpcStatus, objectResult, serviceInfo } from '../../../packages/web/test/vault/sui-grpc-fake.ts';
import { SOLSUI_PROVIDERS } from './stack.ts';

const P = SOLSUI_PROVIDERS;
const SYSTEM_PROGRAM = '11111111111111111111111111111111';
/** A plain send's fee, lamports (one signature). */
const SOLANA_FEE = 5_000n;
const SLOT = 1_000;
const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'grpc-status, grpc-message' };
const PREFLIGHT = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': '*', 'access-control-max-age': '600' };

/** A Sui coin the world holds on mainnet, owned by `owner`. */
export interface SuiHeld {
  readonly objectId: string;
  readonly version: bigint;
  readonly digest: string;
  readonly owner: string;
}

export class SolSuiWorld {
  /** Lamports by Solana address (mainnet); an address not here has no account. */
  readonly lamports = new Map<string, bigint>();
  /** The blockhashes (base58) mainnet's provider calls valid. */
  readonly mainnetBlockhashes = new Set<string>();
  /** The coins mainnet's providers hold, and the SUI each owner holds in all (GetBalance), mist. */
  readonly suiCoins: SuiHeld[] = [];
  readonly suiBalance = new Map<string, bigint>();
  /** Every call: the provider's origin and its method. */
  readonly calls: { origin: string; method: string }[] = [];

  callsTo(...origins: string[]): string[] {
    const os = origins.map((o) => new URL(o).origin);
    return this.calls.filter((c) => os.includes(c.origin)).map((c) => c.method);
  }

  /** Routes every provider of SOLSUI_ENV in `context` to this world. */
  async install(context: BrowserContext): Promise<void> {
    const solana = new Map<string, string>([
      [P.solanaMainnet, SOLANA_GENESIS_HASH_OF.mainnet],
      [P.solanaDevnet, SOLANA_GENESIS_HASH_OF.devnet],
      [P.solanaDevnetFallback, SOLANA_GENESIS_HASH_OF.devnet],
    ]);
    const suiMainnet = new Set<string>([P.suiMainnet, P.suiMainnetFallback]);
    const suiTestnet = new Set([P.suiTestnet, P.suiTestnetFallback].map((u) => new URL(u).origin));
    await context.route(
      (url) => solana.has(url.origin) || suiMainnet.has(url.origin) || suiTestnet.has(url.origin),
      async (route) => {
        const r = route.request();
        if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: PREFLIGHT }).catch(() => undefined);
        const origin = new URL(r.url()).origin;
        const genesis = solana.get(origin);
        if (genesis !== undefined) return this.solana(route, origin, genesis, origin === P.solanaMainnet);
        if (suiMainnet.has(origin)) return this.suiGrpc(route, origin);
        this.calls.push({ origin, method: 'graphql' });
        return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ data: { checkpoint: { digest: SUI_CHAIN_IDENTIFIER_OF.testnet }, multiGetObjects: [] } }) }).catch(() => undefined);
      },
    );
  }

  private async solana(route: Route, origin: string, genesis: string, mainnet: boolean): Promise<void> {
    const b = JSON.parse(route.request().postData() ?? '{}') as { id: unknown; method: string; params: unknown[] };
    this.calls.push({ origin, method: b.method });
    const ok = (result: unknown) => route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: b.id, result }) }).catch(() => undefined);
    switch (b.method) {
      case 'getGenesisHash':
        return ok(genesis);
      case 'isBlockhashValid':
        return ok({ context: { slot: SLOT }, value: mainnet && this.mainnetBlockhashes.has(b.params[0] as string) });
      case 'getSlot':
        return ok(SLOT);
      case 'getBlockTime':
        return ok(Math.floor(Date.now() / 1000) - 13);
      case 'getMultipleAccounts':
        return ok({ context: { slot: SLOT }, value: (b.params[0] as string[]).map((a) => this.solanaAccount(mainnet ? this.lamports.get(a) : undefined)) });
      case 'simulateTransaction': {
        const asked = ((b.params[1] as { accounts?: { addresses?: string[] } }).accounts?.addresses ?? []) as string[];
        const after = mainnet ? this.afterPlainSend(b.params[0] as string) : null;
        if (!after) return ok({ context: { slot: SLOT }, value: { err: 'BlockhashNotFound', accounts: null, logs: [] } });
        return ok({ context: { slot: SLOT }, value: { err: null, accounts: asked.map((a) => this.solanaAccount(after.get(a) ?? this.lamports.get(a))), fee: Number(SOLANA_FEE), logs: [] } });
      }
      default:
        return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: b.id, error: { code: -32601, message: 'Method not found' } }) }).catch(() => undefined);
    }
  }

  private solanaAccount(lamports: bigint | undefined): unknown {
    return lamports === undefined ? null : { lamports: Number(lamports), owner: SYSTEM_PROGRAM, data: ['', 'base64'], executable: false, rentEpoch: 0, space: 0 };
  }

  /**
   * A plain SOL send's balances after it (legacy message: the sender, the recipient, the System program; one
   * transfer, its amount the last 8 bytes), or null when its blockhash isn't mainnet's.
   */
  private afterPlainSend(txBase64: string): Map<string, bigint> | null {
    const tx = Uint8Array.from(Buffer.from(txBase64, 'base64'));
    const msg = tx.subarray(1 + 64 * (tx[0] as number));
    const key = (i: number) => base58.encode(msg.subarray(4 + 32 * i, 4 + 32 * (i + 1)));
    const keys = msg[3] as number;
    const blockhash = base58.encode(msg.subarray(4 + 32 * keys, 4 + 32 * (keys + 1)));
    if (!this.mainnetBlockhashes.has(blockhash)) return null;
    const amount = new DataView(msg.buffer, msg.byteOffset + msg.length - 8, 8).getBigUint64(0, true);
    const [from, to] = [key(0), key(1)];
    return new Map([
      [from, (this.lamports.get(from) ?? 0n) - amount - SOLANA_FEE],
      [to, (this.lamports.get(to) ?? 0n) + amount],
    ]);
  }

  private async suiGrpc(route: Route, origin: string): Promise<void> {
    const r = route.request();
    const method = new URL(r.url()).pathname.slice(1);
    this.calls.push({ origin, method: method.split('/')[1] ?? method });
    const request = Uint8Array.from(r.postDataBuffer() ?? Buffer.alloc(5)).subarray(5);
    let answer: Response;
    if (method === 'sui.rpc.v2.LedgerService/GetServiceInfo') answer = grpcOk(serviceInfo(SUI_CHAIN_IDENTIFIER_OF.mainnet, 1_000_000n));
    else if (method === 'sui.rpc.v2.LedgerService/BatchGetObjects') {
      answer = grpcOk(
        Buffer.concat(
          askedOf(request).map((a) => {
            const h = this.suiCoins.find((c) => c.objectId === a.objectId && c.version === a.version);
            return h ? objectResult(a.objectId, a.version, h.digest, 1, h.owner) : errorResult(5);
          }),
        ),
      );
    } else if (method === 'sui.rpc.v2.StateService/GetBalance') {
      const m = readMessage(request, { 1: { kind: 'string' }, 2: { kind: 'string' } });
      const owner = one<string>(m, 1) ?? '';
      const coinType = one<string>(m, 2) ?? '';
      const amount = coinType.endsWith('::sui::SUI') ? (this.suiBalance.get(owner) ?? 0n) : 0n;
      answer = grpcOk(lenField(1, Buffer.concat([lenField(1, coinType), varintField(3, amount)])));
    } else answer = grpcStatus(14);
    const headers = { ...CORS, ...Object.fromEntries(answer.headers.entries()) };
    await route.fulfill({ status: answer.status, headers, body: Buffer.from(await answer.arrayBuffer()) }).catch(() => undefined);
  }
}
