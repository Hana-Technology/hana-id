// @mysten/sui, the optional peer of @hana-id/sodax/sui, loaded on first use. Only the Sui entry's own modules may
// import this file (test/entries.test.ts): the main and Solana entries never reach @mysten/sui, and the Sui entry
// imports where it isn't installed. It is the app's own copy (Sodax's Sui apps already have one), never bundled by
// this package. Nothing here may appear in an entry's public types, so a partner's TypeScript never needs
// @mysten/sui's declarations to use the other entries.
//
// A failed load isn't cached, so a chunk that failed to download (a bundler's lazy chunk) is fetched again on the
// next call; a successful one is.
import { HanaError, RpcCode } from '@hana-id/web';

/** The two @mysten/sui pieces the Sui entry uses: building a transaction's bytes, and the node's gRPC client. */
export interface MystenSui {
  readonly Transaction: typeof import('@mysten/sui/transactions').Transaction;
  readonly SuiGrpcClient: typeof import('@mysten/sui/grpc').SuiGrpcClient;
}

/** The developer's error when @mysten/sui can't be loaded or isn't the expected major version. */
export const MYSTEN_SUI_MISSING = '@hana-id/sodax/sui needs @mysten/sui installed';

export type MystenSuiImporter = () => Promise<readonly [unknown, unknown]>;

const importMystenSui: MystenSuiImporter = () => Promise.all([import('@mysten/sui/transactions'), import('@mysten/sui/grpc')]);

const isFn = (v: unknown): v is (...args: never[]) => unknown => typeof v === 'function';

function pick(transactions: unknown, grpc: unknown): MystenSui | null {
  const Transaction = (transactions as { Transaction?: unknown } | null)?.Transaction;
  const SuiGrpcClient = (grpc as { SuiGrpcClient?: unknown } | null)?.SuiGrpcClient;
  if (!isFn(Transaction) || !isFn((Transaction as { from?: unknown }).from) || !isFn(SuiGrpcClient)) return null;
  return Object.freeze({ Transaction, SuiGrpcClient } as unknown as MystenSui);
}

function missing(cause?: unknown): HanaError {
  const error = new HanaError(RpcCode.internal, MYSTEN_SUI_MISSING);
  if (cause !== undefined) Object.defineProperty(error, 'cause', { value: cause, configurable: true, writable: true });
  return error;
}

/** A loader over `importer` (the tests' seam): it loads once, and again after a failure. */
export function mystenSuiLoader(importer: MystenSuiImporter): () => Promise<MystenSui> {
  let loaded: Promise<MystenSui> | null = null;
  return () => {
    loaded ??= (async () => {
      let modules: readonly [unknown, unknown];
      try {
        modules = await importer();
      } catch (e) {
        throw missing(e);
      }
      const sui = pick(modules[0], modules[1]);
      if (!sui) throw missing();
      return sui;
    })();
    const attempt = loaded;
    attempt.catch(() => {
      if (loaded === attempt) loaded = null;
    });
    return attempt;
  };
}

/** The app's @mysten/sui, loaded on first call. Rejects with -32603 and {@link MYSTEN_SUI_MISSING} when it can't be. */
export const loadMystenSui: () => Promise<MystenSui> = mystenSuiLoader(importMystenSui);
