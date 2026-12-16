// @mysten/sui, the Sui entry's optional peer: loaded on first use, once; a clear error where it isn't installed; the
// Sui entry itself imports without it.
import { HanaError, RpcCode } from '@hana-id/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MYSTEN_SUI_MISSING, MYSTEN_SUI_WRONG_MAJOR, loadMystenSui, mystenSuiLoader } from '../src/sui-peer.ts';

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
  // 2.x's markers (sui-peer.ts): isSuiGrpcClient from 2.0, normalizedTypeToMoveTypeSignature until 3.0.
  return [
    { Transaction, normalizedTypeToMoveTypeSignature: () => null },
    { SuiGrpcClient, isSuiGrpcClient: () => true },
  ];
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

describe('the major version (the peer range, ^2.23.2)', { retry: 0 }, () => {
  // Each copy is a dev-only alias of the published package at that version (package.json).
  const real = (v: 'sui' | 'sui-1' | 'sui-2-latest' | 'sui-3') => async (): Promise<readonly [unknown, unknown]> => {
    switch (v) {
      case 'sui':
        return Promise.all([import('@mysten/sui/transactions'), import('@mysten/sui/grpc')]);
      case 'sui-1':
        return Promise.all([import('@mysten/sui-1/transactions'), import('@mysten/sui-1/grpc')]);
      case 'sui-2-latest':
        return Promise.all([import('@mysten/sui-2-latest/transactions'), import('@mysten/sui-2-latest/grpc')]);
      case 'sui-3':
        return Promise.all([import('@mysten/sui-3/transactions'), import('@mysten/sui-3/grpc')]);
    }
  };

  it.each([
    ['2.23.2 (the range’s low end, Sodax’s kit’s)', 'sui'],
    ['2.39.1 (the last 2.x)', 'sui-2-latest'],
  ] as const)('takes %s', async (_label, v) => {
    const [t] = await real(v)();
    const sui = await mystenSuiLoader(real(v))();
    expect(sui.Transaction).toBe((t as { Transaction: unknown }).Transaction);
  });

  it.each([
    ['1.45.2 (the last 1.x)', 'sui-1'],
    ['3.1.2', 'sui-3'],
  ] as const)('refuses %s with -32603 and the major-version message, before anything is built with it', async (_label, v) => {
    const error = await mystenSuiLoader(real(v))().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HanaError);
    expect(error).toMatchObject({ code: RpcCode.internal, message: MYSTEN_SUI_WRONG_MAJOR });
    expect(MYSTEN_SUI_WRONG_MAJOR).toBe('@hana-id/sodax/sui needs @mysten/sui 2.x (^2.23.2)');
  });

  it('refuses a copy with one marker of 2.x but not the other', async () => {
    const [t, g] = fakeModules() as [Record<string, unknown>, Record<string, unknown>];
    for (const modules of [
      [{ ...t, normalizedTypeToMoveTypeSignature: undefined }, g],
      [t, { ...g, isSuiGrpcClient: 'yes' }],
    ]) {
      await expect(mystenSuiLoader(async () => modules as [unknown, unknown])()).rejects.toMatchObject({ message: MYSTEN_SUI_WRONG_MAJOR });
    }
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
