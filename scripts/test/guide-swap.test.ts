// The partner guide's swap page (docs/integration.md section 11, `src/main.ts`), run as written with a fake swap: a user
// must never be able to pay twice. The pack check compiles it; this checks what it does.
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guideAppFiles } from '../lib/pack-check.ts';

const guide = readFileSync(new URL('../../docs/integration.md', import.meta.url), 'utf8');
const source = guideAppFiles(guide).find((f) => f.path === 'sodax/src/main.ts')!.text;
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const HASH = `0x${'ab'.repeat(32)}`;

function page(fakes: { sendSwap?: () => Promise<string>; submitToSodax?: () => Promise<void>; swapStatus?: () => Promise<string> }) {
  const clicks: Record<string, () => unknown> = {};
  const note = { textContent: '' };
  const element = (id: string) => (id === '#note' ? note : { addEventListener: (_: string, f: () => unknown) => (clicks[id] = f) });
  const swap = {
    buildSwap: vi.fn(async () => ({})),
    sendSwap: vi.fn(fakes.sendSwap ?? (async () => HASH)),
    submitToSodax: vi.fn(fakes.submitToSodax ?? (async () => {})),
    swapStatus: vi.fn(fakes.swapStatus ?? (async () => 'solved')),
  };
  const modules: Record<string, unknown> = { './swap': swap, './journear': { hana: { addresses: { evm: '0x1' }, login: async () => ({}) } } };
  new Function('require', 'exports', 'document', 'console', js)((name: string) => modules[name], {}, { querySelector: element }, { error: () => {} });
  /** Prepare, then Swap: how many sends there have been. */
  const tryAgain = async () => {
    await clicks['#prepare']!();
    void clicks['#swap']!();
    await vi.advanceTimersByTimeAsync(0);
    return swap.sendSwap.mock.calls.length;
  };
  return { note, swap, clicks, tryAgain };
}
const rejects = (code: number, message = 'x', data?: unknown) => () => Promise.reject(Object.assign(new Error(message), { code, data }));

describe("the guide's swap page", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([
    ['rejected', rejects(4001)],
    ['not allowed', rejects(4100)],
    ['signed out', rejects(4900)],
    ['wrong network', rejects(4902)],
    ['no ETH for the fee', rejects(-32000, 'insufficient funds for gas * price + value')],
    ['the RPC check before signing', rejects(-32603, "Could not check rpcUrl's chain", { reason: 'receipt_rpc_unreachable' })],
  ])('refused before sending (%s): not sent, and the user can try again', async (_, sendSwap) => {
    const p = page({ sendSwap });
    expect(await p.tryAgain()).toBe(1);
    expect(p.note.textContent).toBe('Not sent. Prepare the swap again.');
    expect(await p.tryAgain()).toBe(2);
  });

  it.each([
    ['timeout', rejects(-32603, 'EVM RPC request failed: The operation timed out')],
    ['no JSON', rejects(-32603, 'EVM RPC returned HTTP 502 without JSON')],
    ['already known', rejects(-32000, 'already known')],
    ['an unknown error', () => Promise.reject(new Error('x'))],
  ])('failed when it may have been sent (%s): locked', async (_, sendSwap) => {
    const p = page({ sendSwap });
    expect(await p.tryAgain()).toBe(1);
    expect(p.note.textContent).toBe('This may have been sent. Check your address on basescan.org before you swap again.');
    expect(await p.tryAgain()).toBe(1);
    expect(p.swap.buildSwap).toHaveBeenCalledTimes(1); // Prepare is locked too
  });

  it('Sodax reports a problem: locked, with the hash', async () => {
    const p = page({ swapStatus: async () => 'failed' });
    expect(await p.tryAgain()).toBe(1);
    expect(p.note.textContent).toBe(`Sodax reports a problem. Don't swap again yet. Send Sodax this transaction: ${HASH}`);
    expect(await p.tryAgain()).toBe(1);
  });

  it('Sodax never gets the hash: locked, with the hash', async () => {
    const p = page({ submitToSodax: rejects(500) });
    expect(await p.tryAgain()).toBe(1);
    expect(p.note.textContent).toBe(`Not finished yet. Don't swap again. Transaction: ${HASH}`);
    expect(await p.tryAgain()).toBe(1);
  });

  it('solved: unlocked, one send per build', async () => {
    const p = page({});
    expect(await p.tryAgain()).toBe(1);
    expect(p.note.textContent).toBe('Swap done');
    void p.clicks['#swap']!();
    expect(p.swap.sendSwap).toHaveBeenCalledTimes(1);
    expect(await p.tryAgain()).toBe(2);
  });

  it('no answer for 10 minutes: stops asking, shows the hash, stays locked', async () => {
    const p = page({ swapStatus: async () => 'pending' });
    expect(await p.tryAgain()).toBe(1);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(p.note.textContent).toContain('Keep this page open.');
    expect(await p.tryAgain()).toBe(1);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(p.note.textContent).toBe(`Not finished yet. Don't swap again. Transaction: ${HASH}`);
    const asked = p.swap.swapStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(p.swap.swapStatus).toHaveBeenCalledTimes(asked);
    expect(await p.tryAgain()).toBe(1);
  });

  it('a build that ends after sending is dropped: its text never hides the hash', async () => {
    const p = page({ swapStatus: async () => 'pending' });
    await p.clicks['#prepare']!();
    let finish = (_: object) => {};
    p.swap.buildSwap.mockImplementationOnce(() => new Promise((done) => (finish = done)));
    void p.clicks['#prepare']!();
    void p.clicks['#swap']!();
    await vi.advanceTimersByTimeAsync(0);
    finish({});
    await vi.advanceTimersByTimeAsync(0);
    expect(p.note.textContent).toBe(`Sent: ${HASH}. Keep this page open.`);
  });

  it('a build that fails after sending says nothing: "Try again" never hides the hash', async () => {
    const p = page({ swapStatus: async () => 'pending' });
    await p.clicks['#prepare']!();
    let fail = (_: Error) => {};
    p.swap.buildSwap.mockImplementationOnce(() => new Promise((_, no) => (fail = no)));
    void p.clicks['#prepare']!();
    void p.clicks['#swap']!();
    await vi.advanceTimersByTimeAsync(0);
    fail(new Error('Sodax is away'));
    await vi.advanceTimersByTimeAsync(0);
    expect(p.note.textContent).toBe(`Sent: ${HASH}. Keep this page open.`);
  });
});
