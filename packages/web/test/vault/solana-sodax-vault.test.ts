// The vault half of the Sodax deposit from Solana (piece M6g of the Solana and Sui mainnet plan, section 2.9), through
// the port: the rules (`sodaxSolana`, only in the staff demo with every switch on), gate 1 (Sodax's programs and config
// exactly as reviewed, before the popup and again just before the key), the details and the wide ownAddresses to a
// window that said it takes them (`own: 3`), and the demo's whole assessment again immediately before the signer.
//
// Two halves, as the plan asks:
// - production as merged: the build's own entries are unsigned and wait on M6h, so no Solana deposit is ever signed,
//   and none is ever shown (today's window says `own: 2`);
// - entries forced live in a test list and a window that says `own: 3`: only the exact, capped, own-wallet deposit
//   is signed; everything else is refused, and nothing reaches the key.
// Offline: the fake providers answer from core's recorded, read-only upgrade-check answer. Nothing is sent anywhere.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ErrorCode, SOLANA_MAINNET_OFF, SOLANA_REFUSALS, SOLANA_SDK_MIN, SOLANA_SODAX_NEEDS_DATA, SUI_TRANSACTION_REFUSALS, base64Encode, parseSolanaAddress, sha256, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import * as reviews from '../../../core/src/reviewed-programs.ts';
import * as ownAddresses from '../../../core/src/sodax-own-addresses.ts';
import { SolanaRpcUnavailable, SolanaView } from '../../src/vault/solana.ts';
import { NOW_MS, changed, encodeMessage, solSwapFor, withPrice } from '../../../core/test/solana-sodax-fixtures.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Browser, ENV, type Google, SODAX_SOLANA_UPGRADE_RESULT, SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK, SOLANA_RPC, SOLANA_RPC_FALLBACK, type Tab, answer, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
  vi.restoreAllMocks();
});

const LIVE_KEY = 'pk_live_1111111111111111111111';
const MAINNET_HASH = sha256(utf8('a mainnet blockhash'));
const OTHER_EVM = '0x00000000000000000000000000000000000000aa';
const PAIR = { rpc: SOLANA_MAINNET_RPC, rpcFallback: SOLANA_MAINNET_RPC_FALLBACK };
const DEVNET = { network: 'devnet' as const, rpc: SOLANA_RPC, rpcFallback: SOLANA_RPC_FALLBACK };
/** Every switch the Sodax option needs: Solana, its mainnet pair, the demo's sends, the window's mainnet check. */
const ON: HanaEnv = Object.freeze({ ...ENV, solana: DEVNET, solanaMainnet: PAIR, solanaMainnetSends: true as const, solanaMainnetPreview: PAIR });
const PROVIDERS = [SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK];
const CHANGED = SUI_TRANSACTION_REFUSALS.sui_sodax_changed;
const RELOAD = SUI_TRANSACTION_REFUSALS.sui_reload;
const BOTH_ENDS = ['sodax-solana-swap', 'sodax-base-swap'];

/** Forces `ids` live (signed, waiting on nothing) in a test list; the build's own entries stay unsigned. */
function live(ids: readonly string[] = BOTH_ENDS): void {
  const date = '2026-12-18';
  const sha = 'ab'.repeat(32);
  const list = reviews.REVIEWED_PROGRAMS.map((e) =>
    ids.includes(e.id) ? { ...e, waitsOn: [], review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256: sha, decision: 'D1', entry: e.id, program: e.program, code: e.code } } : e,
  );
  const notes = Object.fromEntries(list.map((e) => [reviews.reviewNotePath(e, date), sha]));
  const real = reviews.liveReviewedCalls;
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => real(chain, program, list, notes));
}

interface S {
  t: Tab;
  solana: string;
  evm: string;
}
async function session(o: { env?: HanaEnv; demo?: boolean; key?: string } = {}): Promise<S> {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW_MS;
  if (o.demo !== false) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SOLANA_SDK_MIN, env: o.env ?? ON, config: makeConfig({ serverTimeMs: NOW_MS, ...(o.key ? { publishableKey: o.key } : {}) }) });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW_MS / 1000), exp: Math.floor(NOW_MS / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const a = (reply.result as { addresses: { solana: string; evm: string } }).addresses;
  for (const p of PROVIDERS) browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(MAINNET_HASH)]));
  return { t, solana: a.solana, evm: a.evm };
}

const hex = (b: Uint8Array): `0x${string}` => `0x${Buffer.from(b).toString('hex')}`;
/** The session's own SOL → Base USDC swap (core's fixture re-made for it) on a mainnet blockhash, and its details. */
function deposit(s: S, o: { evm?: string; price?: bigint } = {}): { bytes: Uint8Array; data: Uint8Array } {
  const d = solSwapFor(s.solana, o.evm ?? s.evm);
  let m = changed(d.message, (t) => (t.recentBlockhash = MAINNET_HASH));
  if (o.price !== undefined) m = withPrice(m, o.price);
  return { bytes: encodeMessage(m), data: d.data };
}
const wire = (msg: Uint8Array): string => base64Encode(Uint8Array.from([1, ...new Uint8Array(64), ...msg]));
const params = (d: { bytes: Uint8Array }, data?: string) => ({ network: 'mainnet', transaction: wire(d.bytes), ...(data !== undefined ? { sodaxData: data } : {}) });
const popups = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));
const gateAsked = (t: Tab, p?: string) => t.browser.backend.solanaCalls.filter((c) => c.method === 'getMultipleAccounts' && (p === undefined || c.endpoint === p)).length;

/** The recorded answer with one account's base64 data changed by `f` (its bytes), or the account replaced. */
function upgradeWith(i: number, f: (data: Uint8Array, v: Record<string, unknown>) => Record<string, unknown> | null): unknown {
  const r = structuredClone(SODAX_SOLANA_UPGRADE_RESULT) as { context: unknown; value: (Record<string, unknown> | null)[] };
  r.value = r.value.map((v, j) => {
    if (j !== i || v === null) return v;
    const data = Uint8Array.from(Buffer.from((v.data as [string, string])[0], 'base64'));
    return f(data, v);
  });
  return r;
}
const withData = (v: Record<string, unknown>, data: Uint8Array) => ({ ...v, data: [Buffer.from(data).toString('base64'), 'base64'] });

/** Asks for a signature, opens the approval window (saying `takes`), and approves what it shows. */
async function approve(s: S, p: unknown, takes: boolean | 2 | 3 = 3) {
  const reply = s.t.request('solana_signTransaction', p);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t, { takes });
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, true);
  return { m, reply: await reply };
}

describe('production as merged: the build’s own entries (unsigned, waiting on M6h)', () => {
  it('the session’s own deposit with its own details is refused before any popup; gate 1 is never asked; nothing signed', async () => {
    const s = await session();
    const d = deposit(s);
    const reply = await s.t.request('solana_signTransaction', params(d, hex(d.data)));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call', chain: 'solana', network: 'mainnet', detail: 'no live review for this Solana deposit' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(gateAsked(s.t)).toBe(0);
  });

  it('only the Solana end live (the Base end unsigned): still refused before any popup', async () => {
    live(['sodax-solana-swap']);
    const s = await session();
    const d = deposit(s);
    const reply = await s.t.request('solana_signTransaction', params(d, hex(d.data)));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call', detail: 'no live review for this Solana deposit' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('even with both ends forced live, today’s window (own: 2, or no word at all) never shows it: solana_reload, nothing signed', async () => {
    live();
    for (const takes of [2, false] as const) {
      const s = await session();
      const d = deposit(s);
      const reply = s.t.request('solana_signTransaction', params(d, hex(d.data)));
      await waitLauncher(s.t, 'Review in Journear Passport');
      openApproval(s.t, { takes });
      const r = await reply;
      expect(r.error, String(takes)).toEqual({ code: 4100, message: RELOAD, data: { reason: 'solana_reload', chain: 'solana' } });
      // Asked before the popup only: the request was never shown, so never asked again before a key.
      for (const p of PROVIDERS) expect(gateAsked(s.t, p)).toBe(1);
    }
  });
});

describe('both ends forced live, and a window that takes the details (own: 3)', () => {
  it('the exact, capped, own-wallet deposit: gate 1 before the popup and before the key, the details beside the wide form, signed', async () => {
    live();
    const s = await session();
    const d = deposit(s);
    const reply = s.t.request('solana_signTransaction', params(d, hex(d.data)));
    await waitLauncher(s.t, 'Review in Journear Passport');
    for (const p of PROVIDERS) expect(gateAsked(s.t, p)).toBe(1);
    const popup = openApproval(s.t, { takes: 3 });
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ kind: 'solana_tx', chain: 'solana', address: s.solana, context: { solanaNetwork: 'mainnet' }, testApp: true, mainnetDemo: true, sodaxData: hex(d.data) });
    expect(m.ownAddresses).toEqual({ evm: s.evm, stellar: expect.any(String), solana: s.solana });
    answer(s.t, popup, m, true);
    const r = (await reply).result as { signature: string; signedTransaction: string };
    expect(ed25519.verify(base58.decode(r.signature), d.bytes, parseSolanaAddress(s.solana))).toBe(true);
    for (const p of PROVIDERS) expect(gateAsked(s.t, p)).toBe(2);
  });

  it('one provider (the staff demo’s PublicNode, D1173): asked alone, twice', async () => {
    live();
    const s = await session({ env: { ...ON, solanaMainnet: { rpc: SOLANA_MAINNET_RPC }, solanaMainnetPreview: { rpc: SOLANA_MAINNET_RPC } } });
    const d = deposit(s);
    const { reply } = await approve(s, params(d, hex(d.data)));
    expect(reply.result).toBeDefined();
    expect(gateAsked(s.t, SOLANA_MAINNET_RPC)).toBe(2);
    expect(gateAsked(s.t, SOLANA_MAINNET_RPC_FALLBACK)).toBe(0);
  });

  it('H no details: the Tech Lead’s line, before any popup and before gate 1', async () => {
    live();
    const s = await session();
    const reply = await s.t.request('solana_signTransaction', params(deposit(s)));
    expect(reply.error).toEqual({ code: 4100, message: SOLANA_SODAX_NEEDS_DATA, data: { reason: 'solana_sodax_needs_data', chain: 'solana' } });
    expect(popups(s.t)).toHaveLength(0);
    expect(gateAsked(s.t)).toBe(0);
  });

  it('H details one byte off, one short, one longer, another deposit’s, or empty: refused before any popup', async () => {
    live();
    const s = await session();
    const d = deposit(s);
    const other = deposit(s, { evm: OTHER_EVM });
    const flipped = Uint8Array.from(d.data, (b, i) => (i === 40 ? b ^ 1 : b));
    for (const data of [flipped, d.data.subarray(0, -1), Uint8Array.from([...d.data, 0]), other.data, new Uint8Array(0)]) {
      const reply = await s.t.request('solana_signTransaction', params(d, hex(data)));
      expect(reply.error?.code, String(data.length)).toBe(4100);
      expect((reply.error?.data as { reason: string }).reason).toMatch(/^(mainnet_demo_unknown_call|solana_other_program)$/u);
    }
    expect(popups(s.t)).toHaveLength(0);
    expect(gateAsked(s.t)).toBe(0);
  });

  it('H a payout to a wallet that isn’t the session’s: mainnet_demo_wrong_destination, before any popup', async () => {
    live();
    const s = await session();
    const d = deposit(s, { evm: OTHER_EVM });
    const reply = await s.t.request('solana_signTransaction', params(d, hex(d.data)));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_wrong_destination', chain: 'solana', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('H over the cap by the priority fee alone: mainnet_demo_over_cap, before any popup', async () => {
    live();
    const s = await session();
    const d = deposit(s, { price: 100_000_000n });
    const reply = await s.t.request('solana_signTransaction', params(d, hex(d.data)));
    expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_over_cap', chain: 'solana', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  it('H details in another spelling (uppercase hex, no 0x, over 8 KiB) never reach the vault’s rule: the port refuses them', async () => {
    live();
    const s = await session();
    const d = deposit(s);
    for (const bad of [`0x${hex(d.data).slice(2).toUpperCase()}`, hex(d.data).slice(2), `0x${'ab'.repeat(8 * 1024 + 1)}`, `${hex(d.data)}0`]) {
      // The port drops a request it can't parse: no reply at all, no window, no provider asked.
      const reply = Promise.race([s.t.request('solana_signTransaction', params(d, bad)), sleepReal(80).then(() => 'none')]);
      expect(await reply, bad.slice(0, 8)).toBe('none');
    }
    expect(popups(s.t)).toHaveLength(0);
    expect(gateAsked(s.t)).toBe(0);
  });

  it.each<[string, { env?: HanaEnv; demo?: boolean; key?: string }, string]>([
    ['a non-demo (live) app', { key: LIVE_KEY }, 'mainnet_not_allowed'],
    ['the staff switch off', { demo: false }, 'mainnet_not_allowed'],
    ['no demo sends', { env: { ...ON, solanaMainnetSends: undefined } as HanaEnv }, 'mainnet_not_allowed'],
    ['no mainnet view', { env: { ...ON, solanaMainnet: undefined } as HanaEnv }, 'mainnet_not_allowed'],
  ])('H %s: refused before any popup, gate 1 never asked', async (_name, o, reason) => {
    live();
    const s = await session(o);
    const d = deposit(s);
    const reply = await s.t.request('solana_signTransaction', params(d, hex(d.data)));
    expect(reply.error).toMatchObject({ code: ErrorCode.unauthorized, data: { reason } });
    if (reason === 'mainnet_not_allowed') expect(reply.error?.message).toBe(SOLANA_MAINNET_OFF);
    expect(popups(s.t)).toHaveLength(0);
    expect(gateAsked(s.t)).toBe(0);
  });

  it('H no window mainnet check (solanaMainnetPreview off): no Sodax option, the deposit is another program’s as before', async () => {
    live();
    const s = await session({ env: { ...ON, solanaMainnetPreview: undefined } as HanaEnv });
    const d = deposit(s);
    for (const data of [hex(d.data), undefined]) {
      const reply = await s.t.request('solana_signTransaction', params(d, data));
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: 'solana_not_one_instruction', chain: 'solana' } });
    }
    expect(popups(s.t)).toHaveLength(0);
    expect(gateAsked(s.t)).toBe(0);
  });
});

describe('gate 1 (the Sodax upgrade check)', () => {
  /** program-data head: [0..4) kind, [4..12) last-deploy slot, 12 option tag, [13..45) authority. */
  const changes: [string, unknown][] = [
    ['the asset manager’s last-deploy slot up by one', upgradeWith(1, (b, v) => withData(v, Uint8Array.from(b, (x, i) => (i === 4 ? (x + 1) & 0xff : x))))],
    ['the connection’s last-deploy slot up by one', upgradeWith(3, (b, v) => withData(v, Uint8Array.from(b, (x, i) => (i === 4 ? (x + 1) & 0xff : x))))],
    ['another upgrade authority', upgradeWith(1, (b, v) => withData(v, Uint8Array.from(b, (x, i) => (i === 20 ? x ^ 0xff : x))))],
    ['no authority (frozen: still a change)', upgradeWith(1, (b, v) => withData(v, Uint8Array.from(b, (x, i) => (i === 12 ? 0 : i > 12 && i < 45 ? 0 : x))))],
    ['the program data’s size', upgradeWith(1, (_b, v) => ({ ...v, space: (v.space as number) + 1 }))],
    ['the program owned by another program', upgradeWith(0, (_b, v) => ({ ...v, owner: '11111111111111111111111111111111' }))],
    ['the program pointing at other program data', upgradeWith(0, (b, v) => withData(v, Uint8Array.from(b, (x, i) => (i === 10 ? x ^ 1 : x))))],
    ['the config’s first byte', upgradeWith(4, (b, v) => withData(v, Uint8Array.from(b, (x, i) => (i === 0 ? x ^ 1 : x))))],
    ['the config’s last byte', upgradeWith(4, (b, v) => withData(v, Uint8Array.from(b, (x, i) => (i === b.length - 1 ? x ^ 1 : x))))],
    ['a missing config', upgradeWith(4, () => null)],
    ['the answers in another order', (() => { const r = structuredClone(SODAX_SOLANA_UPGRADE_RESULT) as { value: unknown[] }; r.value = [r.value[2], r.value[3], r.value[0], r.value[1], r.value[4]]; return r; })()],
  ];
  it.each(changes)('H %s, on one provider: solana_sodax_changed, before any popup', async (_name, changedAnswer) => {
    live();
    const s = await session();
    s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC_FALLBACK, changedAnswer);
    const d = deposit(s);
    const reply = await s.t.request('solana_signTransaction', params(d, hex(d.data)));
    expect(reply.error).toEqual({ code: 4100, message: CHANGED, data: { reason: 'solana_sodax_changed', chain: 'solana', network: 'mainnet' } });
    expect(popups(s.t)).toHaveLength(0);
  });

  const unavailable: [string, (s: S) => void][] = [
    ['a provider error', (s) => s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC, 'error')],
    ['a provider down', (s) => s.t.browser.backend.solanaDown.add(SOLANA_MAINNET_RPC_FALLBACK)],
    ['an answer out of shape (four accounts)', (s) => s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC, { ...(SODAX_SOLANA_UPGRADE_RESULT as object), value: (SODAX_SOLANA_UPGRADE_RESULT as { value: unknown[] }).value.slice(0, 4) })],
    ['an answer without its slot', (s) => s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC, { value: (SODAX_SOLANA_UPGRADE_RESULT as { value: unknown[] }).value })],
    ['an answer over the size limit', (s) => s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC, { ...(SODAX_SOLANA_UPGRADE_RESULT as object), pad: 'x'.repeat(17 * 1024) })],
    ['a provider whose state isn’t fresh', (s) => s.t.browser.backend.solanaBlockTime.set(SOLANA_MAINNET_RPC, Math.floor(NOW_MS / 1000) - 600)],
    ['the two providers too many slots apart', (s) => s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC, { ...(SODAX_SOLANA_UPGRADE_RESULT as object), context: { slot: 482964387 + 33 } })],
  ];
  it.each(unavailable)('H %s: the mainnet check’s unavailable answer, nothing shown or signed', async (_name, arrange) => {
    live();
    const s = await session();
    const d = deposit(s);
    // The blockhash check (before gate 1) passes; only gate 1's answers are broken.
    arrange(s);
    const reply = await s.t.request('solana_signTransaction', params(d, hex(d.data)));
    expect(reply.error?.code).toBe('api_unavailable');
    expect(reply.result).toBeUndefined();
    expect(popups(s.t)).toHaveLength(0);
  });

  it('H changed between the popup and the key: refused at the second ask, nothing signed', async () => {
    live();
    const s = await session();
    const changedAnswer = changes[0]![1];
    s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC, (n: number) => (n <= 1 ? undefined : changedAnswer));
    const d = deposit(s);
    const { m, reply } = await approve(s, params(d, hex(d.data)));
    expect(m.sodaxData).toBe(hex(d.data));
    expect(reply.error).toEqual({ code: 4100, message: CHANGED, data: { reason: 'solana_sodax_changed', chain: 'solana', network: 'mainnet' } });
    expect(reply.result).toBeUndefined();
  });

  it('H unavailable between the popup and the key: refused, nothing signed', async () => {
    live();
    const s = await session();
    s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC_FALLBACK, (n: number) => (n <= 1 ? undefined : 'error'));
    const d = deposit(s);
    const { reply } = await approve(s, params(d, hex(d.data)));
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'solana_rpc_unavailable', network: 'mainnet' } });
  });

  it('a plain SOL send on mainnet never asks gate 1, and carries no details or wide form', async () => {
    live();
    const s = await session();
    const from = parseSolanaAddress(s.solana);
    const lamports = new Uint8Array(8);
    new DataView(lamports.buffer).setBigUint64(0, 10_000_000n, true);
    const msg = Uint8Array.from([1, 0, 1, 3, ...from, ...sha256(utf8('to')), ...new Uint8Array(32), ...MAINNET_HASH, 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...lamports]);
    const { m, reply } = await approve(s, { network: 'mainnet', transaction: wire(msg) });
    expect(reply.result).toBeDefined();
    expect('sodaxData' in m).toBe(false);
    expect('ownAddresses' in m).toBe(false);
    expect(gateAsked(s.t)).toBe(0);
  });

  it('the plain rule still refuses a deposit’s details beside a plain send', async () => {
    const s = await session();
    const from = parseSolanaAddress(s.solana);
    const lamports = new Uint8Array(8);
    new DataView(lamports.buffer).setBigUint64(0, 10_000_000n, true);
    const msg = Uint8Array.from([1, 0, 1, 3, ...from, ...sha256(utf8('to')), ...new Uint8Array(32), ...MAINNET_HASH, 1, 2, 2, 0, 1, 12, 2, 0, 0, 0, ...lamports]);
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(msg), sodaxData: '0x00' });
    expect(reply.error).toEqual({ code: 4100, message: SOLANA_REFUSALS.solana_other_program, data: { reason: 'solana_other_program', chain: 'solana' } });
  });
});

describe('gate 1 on the view itself (SolanaView.sodaxUpgradeCheck)', () => {
  const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
  /** A fetch answering each method from `answers` (by method; a function gets the provider's origin), logging calls. */
  function fake(answers: Record<string, unknown>, calls: string[] = []): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { id: number; method: string };
      const origin = new URL(String(input)).origin;
      calls.push(`${origin} ${b.method}`);
      const a = answers[b.method];
      const result = typeof a === 'function' ? (a as (o: string) => unknown)(origin) : a;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result }), { status: 200 });
    }) as typeof fetch;
  }
  const good = { getGenesisHash: GENESIS, getMultipleAccounts: SODAX_SOLANA_UPGRADE_RESULT, getSlot: 68, getBlockTime: Math.floor(NOW_MS / 1000) - 13 };
  const view = (f: typeof fetch, endpoints = PROVIDERS) => new SolanaView(endpoints, f, undefined, { network: 'mainnet', demoBuild: true, now: () => NOW_MS });

  it('unchanged: each provider proves mainnet first, then reads the accounts, then proves its state fresh', async () => {
    const calls: string[] = [];
    expect(await view(fake(good, calls)).sodaxUpgradeCheck()).toBe('unchanged');
    for (const p of PROVIDERS) expect(calls.filter((c) => c.startsWith(p)).map((c) => c.split(' ')[1])).toEqual(['getGenesisHash', 'getMultipleAccounts', 'getSlot', 'getBlockTime']);
  });

  it('H a provider on another network: unavailable, and its accounts are never read', async () => {
    const calls: string[] = [];
    const f = fake({ ...good, getGenesisHash: (o: string) => (o === SOLANA_MAINNET_RPC ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' : GENESIS) }, calls);
    await expect(view(f).sodaxUpgradeCheck()).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(calls).not.toContain(`${SOLANA_MAINNET_RPC} getMultipleAccounts`);
  });

  it('H a provider whose finalized slot is after its answer’s slot (a lagging node behind a balancer): unavailable', async () => {
    await expect(view(fake({ ...good, getSlot: 482964387 + 1 })).sodaxUpgradeCheck()).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('asked of a devnet view: a caller’s mistake, never an answer', async () => {
    const devnet = new SolanaView([SOLANA_RPC], fake(good));
    await expect(devnet.sodaxUpgradeCheck()).rejects.toThrow('asks a mainnet view');
    await expect(devnet.sodaxUpgradeCheck()).rejects.not.toBeInstanceOf(SolanaRpcUnavailable);
  });
});

describe('the window’s wide form is required', () => {
  it('H the vault’s own window reading has no wide form for the deposit: solana_reload before any popup', async () => {
    live();
    vi.spyOn(ownAddresses, 'sodaxOwnAddresses').mockImplementation(() => null);
    const s = await session();
    const d = deposit(s);
    const reply = await s.t.request('solana_signTransaction', params(d, hex(d.data)));
    expect(reply.error).toEqual({ code: 4100, message: RELOAD, data: { reason: 'solana_reload', chain: 'solana' } });
    expect(popups(s.t)).toHaveLength(0);
  });
});
