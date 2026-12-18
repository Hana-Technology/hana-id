// @mysten/sui, the optional peer of @hana-id/sodax/sui, loaded on first use. Only the Sui entry's own modules may
// import this file (test/entries.test.ts): the main and Solana entries never reach @mysten/sui, and the Sui entry
// imports where it isn't installed. It is the app's own copy (Sodax's Sui apps already have one), never bundled by
// this package. Nothing here may appear in an entry's public types, so a partner's TypeScript never needs
// @mysten/sui's declarations to use the other entries.
//
// A failed load isn't cached, so a chunk that failed to download (a bundler's lazy chunk) is fetched again on the
// next call; a successful one is.
//
// Building without it: the import() calls sit inside a `try` block, which webpack 5 needs to report a missing module
// as a warning rather than a build error; Vite turns a missing optional peer into a chunk that throws when loaded.
// Both are checked by `pnpm run pack:check` (scripts/pack-smoke/bundle-sui), in a project without @mysten/sui.
//
// The major version: @mysten/sui keeps no version an app can read, so 2.x is told by its exports: `isSuiGrpcClient`
// (from 2.0) and `normalizedTypeToMoveTypeSignature` (gone in 3.0). Another major is refused before anything is built
// with it (test/sui-peer.test.ts loads 1.45.2, 2.23.2, 2.39.1 and 3.1.2).
import { HanaError, RpcCode } from '@hana-id/web';

/** The two @mysten/sui pieces the Sui entry uses: building a transaction's bytes, and the node's gRPC client. */
export interface MystenSui {
  readonly Transaction: typeof import('@mysten/sui/transactions').Transaction;
  readonly SuiGrpcClient: typeof import('@mysten/sui/grpc').SuiGrpcClient;
}

/** The developer's error when @mysten/sui can't be loaded. */
export const MYSTEN_SUI_MISSING = '@hana-id/sodax/sui needs @mysten/sui installed';

/** The developer's error when the @mysten/sui loaded isn't major version 2 (the peer range, ^2.23.2). */
export const MYSTEN_SUI_WRONG_MAJOR = '@hana-id/sodax/sui needs @mysten/sui 2.x (^2.23.2)';

export type MystenSuiImporter = () => Promise<readonly [unknown, unknown]>;

const importMystenSui: MystenSuiImporter = async () => {
  // In a try block on purpose (see the header): webpack then builds an app without @mysten/sui.
  try {
    return await Promise.all([import('@mysten/sui/transactions'), import('@mysten/sui/grpc')]);
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
};

const isFn = (v: unknown): v is (...args: never[]) => unknown => typeof v === 'function';

/** The two pieces, or 'shape' when they aren't there, or 'major' when they are another major version's. */
function pick(transactions: unknown, grpc: unknown): MystenSui | 'shape' | 'major' {
  const t = (transactions ?? null) as Record<string, unknown> | null;
  const g = (grpc ?? null) as Record<string, unknown> | null;
  const Transaction = t?.Transaction;
  const SuiGrpcClient = g?.SuiGrpcClient;
  if (!isFn(Transaction) || !isFn((Transaction as { from?: unknown }).from) || !isFn(SuiGrpcClient)) return 'shape';
  if (!isFn(g?.isSuiGrpcClient) || !isFn(t?.normalizedTypeToMoveTypeSignature)) return 'major';
  return Object.freeze({ Transaction, SuiGrpcClient } as unknown as MystenSui);
}

function missing(cause?: unknown, message = MYSTEN_SUI_MISSING): HanaError {
  const error = new HanaError(RpcCode.internal, message);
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
      if (sui === 'shape') throw missing();
      if (sui === 'major') throw missing(undefined, MYSTEN_SUI_WRONG_MAJOR);
      return sui;
    })();
    const attempt = loaded;
    attempt.catch(() => {
      if (loaded === attempt) loaded = null;
    });
    return attempt;
  };
}

/**
 * The app's @mysten/sui, loaded on first call. Rejects with -32603 and {@link MYSTEN_SUI_MISSING} when it can't be,
 * or {@link MYSTEN_SUI_WRONG_MAJOR} when it isn't 2.x.
 */
export const loadMystenSui: () => Promise<MystenSui> = mystenSuiLoader(importMystenSui);
