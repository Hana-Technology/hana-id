// @mysten/sui, the Sui entry's optional peer: loaded on first use, once; a clear error where it isn't installed; the
// Sui entry itself imports without it.
import { HanaError, RpcCode } from '@hana-id/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MYSTEN_SUI_MISSING, loadMystenSui, mystenSuiLoader } from '../src/sui-peer.ts';

afterEach(() => {
  vi.doUnmock('@mysten/sui/transactions');
  vi.doUnmock('@mysten/sui/grpc');
  vi.resetModules();
});

const fakeModules = (): readonly [unknown, unknown] => {
  class Transaction {
    static from(): Transaction {
      return new Transaction();
    }
  }
  class SuiGrpcClient {}
  return [{ Transaction }, { SuiGrpcClient }];
};

describe('loadMystenSui', { retry: 0 }, () => {
  it('loads the installed @mysten/sui (the dev pin, 2.23.2): Transaction and SuiGrpcClient', async () => {
    const [transactions, grpc] = await Promise.all([import('@mysten/sui/transactions'), import('@mysten/sui/grpc')]);
    const sui = await loadMystenSui();
    expect(sui.Transaction).toBe(transactions.Transaction);
    expect(sui.SuiGrpcClient).toBe(grpc.SuiGrpcClient);
    expect(Object.isFrozen(sui)).toBe(true);
    expect(loadMystenSui()).toBe(loadMystenSui());
  });

  it('loads once', async () => {
    const importer = vi.fn(async () => fakeModules());
    const load = mystenSuiLoader(importer);
    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toBe(b);
    expect(await load()).toBe(a);
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('rejects with -32603 and the developer message when the import fails, keeping the cause', async () => {
    const cause = new Error("Cannot find package '@mysten/sui'");
    const load = mystenSuiLoader(() => Promise.reject(cause));
    const error = await load().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HanaError);
    expect(error).toMatchObject({ code: RpcCode.internal, message: MYSTEN_SUI_MISSING });
    expect((error as { cause?: unknown }).cause).toBe(cause);
    expect(MYSTEN_SUI_MISSING).toBe('@hana-id/sodax/sui needs @mysten/sui installed');
  });

  it('rejects the same way on a synchronous throw and on modules without the expected exports', async () => {
    const sync = mystenSuiLoader(() => {
      throw new Error('boom');
    });
    await expect(sync()).rejects.toMatchObject({ code: RpcCode.internal, message: MYSTEN_SUI_MISSING });
    for (const modules of [[{}, {}], [null, null], [{ Transaction: class {} }, { SuiGrpcClient: class {} }], [{ Transaction: { from: () => 0 } }, { SuiGrpcClient: class {} }]] as const) {
      const load = mystenSuiLoader(async () => modules);
      const error = await load().catch((e: unknown) => e);
      expect(error).toMatchObject({ code: RpcCode.internal, message: MYSTEN_SUI_MISSING });
      expect((error as { cause?: unknown }).cause).toBeUndefined();
    }
  });

  it('tries again after a failure (a lazy chunk that failed to download), and stops once loaded', async () => {
    const importer = vi
      .fn<() => Promise<readonly [unknown, unknown]>>()
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValue(fakeModules());
    const load = mystenSuiLoader(importer);
    await expect(load()).rejects.toMatchObject({ message: MYSTEN_SUI_MISSING });
    const sui = await load();
    expect(await load()).toBe(sui);
    expect(importer).toHaveBeenCalledTimes(2);
  });
});

describe('without @mysten/sui installed', () => {
  it('the Sui entry still imports, and the loader names the missing package', async () => {
    vi.resetModules();
    vi.doMock('@mysten/sui/transactions', () => {
      throw new Error("Cannot find package '@mysten/sui'");
    });
    vi.doMock('@mysten/sui/grpc', () => {
      throw new Error("Cannot find package '@mysten/sui'");
    });
    const entry = await import('../src/sui.ts');
    expect(entry.SODAX_SUI_CHAINS.testnet).toBe('sui:testnet');
    const peer = await import('../src/sui-peer.ts');
    await expect(peer.loadMystenSui()).rejects.toMatchObject({ code: RpcCode.internal, message: MYSTEN_SUI_MISSING });
  });
});
