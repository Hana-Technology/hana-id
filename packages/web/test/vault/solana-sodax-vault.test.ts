// The vault half of the Sodax deposit from Solana (piece M6g of the Solana and Sui mainnet plan, section 2.9), through
// the port: the rules (`sodaxSolana`, only in the staff demo with every switch on), gate 1 (Sodax's programs and config
// exactly as reviewed, before the popup and again just before the key), the details and the wide ownAddresses to a
// window that said it takes them (`own: 3`), and the demo's whole assessment again immediately before the signer.
//
// Two halves, as the plan asks:
// - production as merged: the build's own entries are unsigned, so no Solana deposit is ever signed or shown, and an
//   older window (one that says only `own: 2`) never gets one;
// - entries forced live in a test list and a window that says `own: 3`: only the exact, capped, own-wallet deposit
//   is signed; everything else is refused, and nothing reaches the key.
// Offline: the fake providers answer from core's recorded, read-only upgrade-check answer. Nothing is sent anywhere.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ErrorCode, SOLANA_MAINNET_OFF, sodaxSolanaUpgradeParams, SOLANA_REFUSALS, SOLANA_SDK_MIN, SOLANA_SODAX_NEEDS_DATA, SUI_TRANSACTION_REFUSALS, base64Encode, parseSolanaAddress, sha256, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import * as reviews from '../../../core/src/reviewed-programs.ts';
import * as ownAddresses from '../../../core/src/sodax-own-addresses.ts';
import { SOLANA_MIN_SLOT_REASK_MS, SolanaRpcUnavailable, SolanaView } from '../../src/vault/solana.ts';
import { NOW_MS, changed, encodeMessage, solSwapFor, withPrice } from '../../../core/test/solana-sodax-fixtures.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { Browser, ENV, type Google, SODAX_SOLANA_UPGRADE_RESULT, SOLANA_ANSWER_SLOT, SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK, SOLANA_RPC, SOLANA_RPC_FALLBACK, type Tab, answer, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';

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
/** `nowMs`: the API's (fixed) time the session runs at; the fixtures' own by default. */
async function session(o: { env?: HanaEnv; demo?: boolean; key?: string; nowMs?: number } = {}): Promise<S> {
  const now = o.nowMs ?? NOW_MS;
  const browser = new Browser();
  browser.backend.serverNow = () => now;
  if (o.demo !== false) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SOLANA_SDK_MIN, env: o.env ?? ON, config: makeConfig({ serverTimeMs: now, ...(o.key ? { publishableKey: o.key } : {}) }) });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600 });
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

describe('production as merged: the build’s own entries (unsigned)', () => {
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

  it('even with both ends forced live, an older window (own: 2, or no word at all) never shows it: solana_reload, nothing signed', async () => {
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

  it('H the swap’s deadline comes while the popup is up: refused after Approve, nothing signed', async () => {
    live();
    // 5 seconds before the fixture's deadline (10 minutes after NOW_MS).
    const s = await session({ nowMs: NOW_MS + 595_000 });
    const d = deposit(s);
    const reply = s.t.request('solana_signTransaction', params(d, hex(d.data)));
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t, { takes: 3 });
    const m = await popup.next('hana:approve-request');
    s.t.browser.timers.advance(11_000);
    answer(s.t, popup, m, true);
    const r = await reply;
    expect(r.result).toBeUndefined();
    expect(r.error).toMatchObject({ code: 4100, data: { reason: 'mainnet_demo_unknown_call', chain: 'solana' } });
    expect((r.error as { message: string }).message).toContain('a swap with no deadline, a past one, or one more than an hour away');
  });

  it('the window’s hello as M6h sends it ({own: 2}, then {own: 3}): the last one counts, so the details go to it and it is signed', async () => {
    live();
    const s = await session();
    const d = deposit(s);
    const reply = s.t.request('solana_signTransaction', params(d, hex(d.data)));
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t, { takes: [2, 3] });
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ kind: 'solana_tx', sodaxData: hex(d.data) });
    answer(s.t, popup, m, true);
    expect((await reply).result).toBeDefined();
  });

  it('the other order ({own: 3}, then {own: 2}) leaves `own: 2`: the deposit is never shown there (solana_reload), so the window must say 2 first', async () => {
    live();
    const s = await session();
    const d = deposit(s);
    const reply = s.t.request('solana_signTransaction', params(d, hex(d.data)));
    await waitLauncher(s.t, 'Review in Journear Passport');
    openApproval(s.t, { takes: [3, 2] });
    expect((await reply).error).toEqual({ code: 4100, message: RELOAD, data: { reason: 'solana_reload', chain: 'solana' } });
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

  it('each provider’s node a slot behind its own finalized slot at both asks (a balancer): re-asked once each time, signed', async () => {
    live();
    const s = await session();
    s.t.browser.backend.solanaFinalized.set(SOLANA_MAINNET_RPC, SOLANA_ANSWER_SLOT + 1);
    // Odd asks from the node behind (the harness answers -32016 to its minContextSlot), even ones from one caught up.
    s.t.browser.backend.solanaUpgrade.set(SOLANA_MAINNET_RPC, (n: number) => (n % 2 === 1 ? undefined : { ...(SODAX_SOLANA_UPGRADE_RESULT as object), context: { slot: SOLANA_ANSWER_SLOT + 2 } }));
    const d = deposit(s);
    const { reply } = await approve(s, params(d, hex(d.data)));
    expect(reply.result).toBeDefined();
    expect(gateAsked(s.t, SOLANA_MAINNET_RPC)).toBe(4);
    expect(gateAsked(s.t, SOLANA_MAINNET_RPC_FALLBACK)).toBe(2);
  });

  it('H the staff switch goes off while the blockhash is asked again after the popup: refused, gate 1 not asked again (it is the last wait before the key)', async () => {
    live();
    const s = await session();
    const d = deposit(s);
    const backend = s.t.browser.backend;
    let flipped = false;
    // The hook: each provider's second blockhash ask (the re-ask after the popup) switches the demo off and moves the
    // clock past the switch's 10 s freshness, so the next read of it goes to the API.
    for (const p of PROVIDERS) {
      backend.solanaBlockhashSlot.set(p, (n: number) => {
        if (n >= 2 && !flipped) {
          flipped = true;
          backend.app = { ...backend.app, mainnetDemo: false };
          s.t.browser.timers.advance(11_000);
        }
        return SOLANA_ANSWER_SLOT;
      });
    }
    const { reply } = await approve(s, params(d, hex(d.data)));
    expect(flipped).toBe(true);
    expect(reply.result).toBeUndefined();
    expect(reply.error).toMatchObject({ data: { reason: 'mainnet_not_allowed', chain: 'solana' } });
    for (const p of PROVIDERS) expect(gateAsked(s.t, p)).toBe(1);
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
    ['a provider whose accounts stay behind its own finalized slot (-32016 twice)', (s) => s.t.browser.backend.solanaFinalized.set(SOLANA_MAINNET_RPC, 482964387 + 2)],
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
  /** The recorded answer's context slot (mainnet, 2026-12-18): the fakes' slots sit around it, as real ones do. */
  const ANSWER_SLOT = (SODAX_SOLANA_UPGRADE_RESULT as { context: { slot: number } }).context.slot;
  /** The recorded answer at another context slot. */
  const at = (slot: number) => ({ ...(SODAX_SOLANA_UPGRADE_RESULT as object), context: { slot } });
  const BEHIND = { error: { code: -32016, message: 'Minimum context slot has not been reached' } };
  type Call = { origin: string; method: string; params: unknown };
  /**
   * A fetch answering each method from `answers` (by method; a function gets the provider's origin and how many times
   * that provider was asked that method, 1 first; `BEHIND` answers the node's JSON-RPC error), logging calls.
   */
  function fake(answers: Record<string, unknown>, calls: Call[] = []): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown };
      const origin = new URL(String(input)).origin;
      calls.push({ origin, method: b.method, params: b.params });
      const n = calls.filter((c) => c.origin === origin && c.method === b.method).length;
      const a = answers[b.method];
      const result = typeof a === 'function' ? (a as (o: string, n: number) => unknown)(origin, n) : a;
      if (result === BEHIND) return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, ...BEHIND }), { status: 200 });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result }), { status: 200 });
    }) as typeof fetch;
  }
  /** Realistic: the provider's finalized slot a few slots behind the confirmed one its accounts are read at. */
  const good = { getGenesisHash: GENESIS, getMultipleAccounts: SODAX_SOLANA_UPGRADE_RESULT, getSlot: ANSWER_SLOT - 3, getBlockTime: Math.floor(NOW_MS / 1000) - 13 };
  const view = (f: typeof fetch, endpoints = PROVIDERS, waits: number[] = []) =>
    new SolanaView(endpoints, f, undefined, { network: 'mainnet', demoBuild: true, now: () => NOW_MS, sleep: async (ms) => void waits.push(ms) });
  const of = (calls: Call[], p: string) => calls.filter((c) => c.origin === p);

  it('unchanged: each provider proves mainnet, then its finalized slot fresh, then reads the accounts at that slot or later', async () => {
    const calls: Call[] = [];
    const waits: number[] = [];
    expect(await view(fake(good, calls), PROVIDERS, waits).sodaxUpgradeCheck()).toBe('unchanged');
    for (const p of PROVIDERS) {
      expect(of(calls, p).map((c) => c.method)).toEqual(['getGenesisHash', 'getSlot', 'getBlockTime', 'getMultipleAccounts']);
      expect(of(calls, p)[1]!.params).toEqual([{ commitment: 'finalized' }]);
      expect(of(calls, p)[3]!.params).toEqual(sodaxSolanaUpgradeParams(ANSWER_SLOT - 3));
      expect((of(calls, p)[3]!.params as [unknown, { minContextSlot: number }])[1].minContextSlot).toBe(ANSWER_SLOT - 3);
    }
    expect(waits).toEqual([]);
  });

  it('the finalized slot ahead of the node that answers (a balancer, a slot or two): asked once more after a short wait', async () => {
    const calls: Call[] = [];
    const waits: number[] = [];
    // The first node refuses the minimum (-32016) on one provider, answers from an earlier slot on the other.
    const f = fake({ ...good, getSlot: ANSWER_SLOT + 2, getMultipleAccounts: (o: string, n: number) => (n === 1 ? (o === SOLANA_MAINNET_RPC ? BEHIND : at(ANSWER_SLOT + 1)) : at(ANSWER_SLOT + 3)) }, calls);
    expect(await view(f, PROVIDERS, waits).sodaxUpgradeCheck()).toBe('unchanged');
    for (const p of PROVIDERS) expect(of(calls, p).map((c) => c.method)).toEqual(['getGenesisHash', 'getSlot', 'getBlockTime', 'getMultipleAccounts', 'getMultipleAccounts']);
    expect(waits).toEqual([SOLANA_MIN_SLOT_REASK_MS, SOLANA_MIN_SLOT_REASK_MS]);
  });

  it.each<[string, unknown]>([
    ['H the node refuses the minimum twice', BEHIND],
    ['H the answer from an earlier slot twice (a node that ignores minContextSlot)', at(ANSWER_SLOT + 1)],
  ])('%s: unavailable, never a third ask', async (_, answer) => {
    const calls: Call[] = [];
    await expect(view(fake({ ...good, getSlot: ANSWER_SLOT + 2, getMultipleAccounts: answer }, calls)).sodaxUpgradeCheck()).rejects.toThrow('behind the provider’s own finalized slot');
    for (const p of PROVIDERS) expect(of(calls, p).filter((c) => c.method === 'getMultipleAccounts')).toHaveLength(2);
  });

  it('H any other failure of the read (the provider down, not a node behind): unavailable at once, never re-asked', async () => {
    const calls: Call[] = [];
    const waits: number[] = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { method: string };
      if (b.method === 'getMultipleAccounts' && new URL(String(input)).origin === SOLANA_MAINNET_RPC && !calls.some((c) => c.origin === SOLANA_MAINNET_RPC && c.method === 'getMultipleAccounts')) {
        calls.push({ origin: SOLANA_MAINNET_RPC, method: b.method, params: null });
        return new Response('{}', { status: 503 });
      }
      return fake(good, calls)(input, init);
    }) as typeof fetch;
    await expect(view(f, PROVIDERS, waits).sodaxUpgradeCheck()).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(of(calls, SOLANA_MAINNET_RPC).filter((c) => c.method === 'getMultipleAccounts')).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('any JSON-RPC error answer to the read counts as behind, not only -32016: asked once more after the short wait', async () => {
    const calls: Call[] = [];
    const waits: number[] = [];
    const OTHER = { error: { code: -32005, message: 'Node is unhealthy' } };
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { id: number; method: string };
      const origin = new URL(String(input)).origin;
      if (b.method === 'getMultipleAccounts' && origin === SOLANA_MAINNET_RPC && !calls.some((c) => c.origin === origin && c.method === b.method)) {
        calls.push({ origin, method: b.method, params: null });
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, ...OTHER }), { status: 200 });
      }
      return fake(good, calls)(input, init);
    }) as typeof fetch;
    expect(await view(f, PROVIDERS, waits).sodaxUpgradeCheck()).toBe('unchanged');
    expect(of(calls, SOLANA_MAINNET_RPC).filter((c) => c.method === 'getMultipleAccounts')).toHaveLength(2);
    expect(waits).toEqual([SOLANA_MIN_SLOT_REASK_MS]);
  });

  it('H a read answered out of shape (no context slot): unavailable at once, never re-asked', async () => {
    const calls: Call[] = [];
    const waits: number[] = [];
    const f = fake({ ...good, getMultipleAccounts: (o: string) => (o === SOLANA_MAINNET_RPC ? { value: [] } : SODAX_SOLANA_UPGRADE_RESULT) }, calls);
    await expect(view(f, PROVIDERS, waits).sodaxUpgradeCheck()).rejects.toThrow('getMultipleAccounts answered no slot');
    expect(of(calls, SOLANA_MAINNET_RPC).filter((c) => c.method === 'getMultipleAccounts')).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('H behind once, then a changed account: changed', async () => {
    const changedAnswer = { ...(upgradeWith(0, (data, v) => withData(v, Uint8Array.from(data, (b, i) => (i === 0 ? b ^ 1 : b)))) as object), context: { slot: ANSWER_SLOT + 4 } };
    const f = fake({ ...good, getSlot: ANSWER_SLOT + 2, getMultipleAccounts: (o: string, n: number) => (n === 1 ? BEHIND : o === SOLANA_MAINNET_RPC ? changedAnswer : at(ANSWER_SLOT + 4)) });
    expect(await view(f).sodaxUpgradeCheck()).toBe('changed');
  });

  it('H a provider whose finalized block is stale: unavailable, and its accounts are never read', async () => {
    const calls: Call[] = [];
    const f = fake({ ...good, getBlockTime: (o: string) => Math.floor(NOW_MS / 1000) - (o === SOLANA_MAINNET_RPC ? 120 : 13) }, calls);
    await expect(view(f).sodaxUpgradeCheck()).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(of(calls, SOLANA_MAINNET_RPC).map((c) => c.method)).not.toContain('getMultipleAccounts');
  });

  it('two providers far apart in slots (each fresh against its own finalized slot): unchanged', async () => {
    const f = fake({ ...good, getSlot: (o: string) => (o === SOLANA_MAINNET_RPC ? ANSWER_SLOT + 40 : ANSWER_SLOT - 3), getMultipleAccounts: (o: string) => (o === SOLANA_MAINNET_RPC ? at(ANSWER_SLOT + 43) : SODAX_SOLANA_UPGRADE_RESULT) });
    expect(await view(f).sodaxUpgradeCheck()).toBe('unchanged');
  });

  it('H a provider on another network: unavailable, and its accounts are never read', async () => {
    const calls: Call[] = [];
    const f = fake({ ...good, getGenesisHash: (o: string) => (o === SOLANA_MAINNET_RPC ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' : GENESIS) }, calls);
    await expect(view(f).sodaxUpgradeCheck()).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(of(calls, SOLANA_MAINNET_RPC).map((c) => c.method)).toEqual(['getGenesisHash']);
  });


  it('asked of a devnet view: a caller’s mistake, never an answer', async () => {
    const devnet = new SolanaView([SOLANA_RPC], fake(good));
    await expect(devnet.sodaxUpgradeCheck()).rejects.toThrow('asks a mainnet view');
    await expect(devnet.sodaxUpgradeCheck()).rejects.not.toBeInstanceOf(SolanaRpcUnavailable);
  });
});

// The signer values the deposit with the demo's time and prices read after the popup, not the ones read before it.
describe('the signer’s time and prices are read after the popup', () => {
  /** The API's price book: SOL at `sol` (USD micros), the rest live and in bounds. */
  const book = (atMs: number, sol: string) => ({
    atMs,
    assets: {
      ETH: { usdMicros: '2251798500', source: 'live' },
      XLM: { usdMicros: '155400', source: 'live' },
      USDC: { usdMicros: '1000000', source: 'live' },
      EURC: { usdMicros: '1165500', source: 'live' },
      SOL: { usdMicros: sol, source: 'live' },
      SUI: { usdMicros: '1617000', source: 'live' },
      S: { usdMicros: '25935', source: 'live' },
      USDT: { usdMicros: '1049790', source: 'live' },
    },
  });
  /**
   * 0.02 SOL plus a priority fee of about 0.04 SOL: about $3.50 with SOL at $56, over the $9.99 cap at $250 or at the
   * fixed table's $300.
   */
  const FEE_PRICE = 30_000_000n;
  async function priced(sol: string) {
    live();
    const browser = new Browser();
    browser.backend.serverNow = () => NOW_MS;
    browser.backend.app = { ...browser.backend.app, mainnetDemo: true, mainnetDemoPrices: book(NOW_MS, sol) };
    const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SOLANA_SDK_MIN, env: ON, config: makeConfig({ serverTimeMs: NOW_MS }) });
    tabs.push(t);
    const { reply } = await login(t, g, { iat: Math.floor(NOW_MS / 1000), exp: Math.floor(NOW_MS / 1000) + 3600 });
    if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
    const a = (reply.result as { addresses: { solana: string; evm: string } }).addresses;
    for (const p of PROVIDERS) browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(MAINNET_HASH)]));
    const s: S = { t, solana: a.solana, evm: a.evm };
    const d = deposit(s, { price: FEE_PRICE });
    const pending = t.request('solana_signTransaction', params(d, hex(d.data)));
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t, { takes: 3 });
    const m = await popup.next('hana:approve-request');
    return { s, d, m, popup, pending };
  }

  it('H SOL’s price rises past the cap while the popup is up: refused by the signer at the new price, nothing signed', async () => {
    const { s, m, popup, pending } = await priced('56112000');
    // Shown at $56 (under the cap). While the popup is up the API's book moves SOL to $250.
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemoPrices: book(NOW_MS + 11_000, '250000000') };
    s.t.browser.timers.advance(11_000);
    answer(s.t, popup, m, true);
    const reply = await pending;
    expect(reply.result).toBeUndefined();
    expect(reply.error).toMatchObject({ data: { reason: 'mainnet_demo_over_cap' } });
  });

  it('the same deposit with SOL still at $56 after the popup: signed (valued at the live book, not the fixed table)', async () => {
    const { s, d, m, popup, pending } = await priced('56112000');
    s.t.browser.backend.app = { ...s.t.browser.backend.app, mainnetDemoPrices: book(NOW_MS + 11_000, '56112000') };
    s.t.browser.timers.advance(11_000);
    answer(s.t, popup, m, true);
    const r = (await pending).result as { signature: string };
    expect(ed25519.verify(base58.decode(r.signature), d.bytes, parseSolanaAddress(s.solana))).toBe(true);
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
