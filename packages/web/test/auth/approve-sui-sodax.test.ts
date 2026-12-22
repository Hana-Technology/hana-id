// @vitest-environment happy-dom
// M5f (the Solana and Sui mainnet plan, section 2.7): a Sodax deposit from Sui in the real approval page.
// - Read only for a demo request (the staff switch's `mainnetDemo` on a test app) in a dev testnet build with Sui and
//   Sui mainnet's view, with the recipient shown, not bound; otherwise it is unreadable (no Approve), as before.
// - Shown with the demo's banner, as a Base deposit is; with the vault's wide ownAddresses and the entry live (this
//   test's list), the reviewed card: "Move USDC to Base" or "Swap on Sodax", on Sui.
// - The validator refuses a message whose `sui` isn't the request's address, whole.
import { newRequestId } from '@hana-id/core';
import { REVIEWED_PROGRAMS, type ReviewedProgramCall, reviewNotePath } from '@hana-id/core/decode';
import { base64Decode, decodeSuiTransactionData } from '@hana-id/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAINNET_DEMO_WHY, startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';
import BUILT from '../../../core/test/fixtures/sodax-sui-sdk-built.json' with { type: 'json' };

const list = vi.hoisted(() => ({ current: null as readonly unknown[] | null, notes: null as Readonly<Record<string, string>> | null }));
vi.mock('../../src/auth/reviewed-list.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/auth/reviewed-list.ts')>();
  return {
    get WINDOW_REVIEWED_PROGRAMS() {
      return list.current ?? real.WINDOW_REVIEWED_PROGRAMS;
    },
    get WINDOW_REVIEW_NOTES() {
      return list.notes ?? real.WINDOW_REVIEW_NOTES;
    },
  };
});

const DATE = '2026-12-18';
const HASH = 'ab'.repeat(32);
const SIGNED: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.map((e) => ({ ...e, waitsOn: [], review: { signer: 'Ting Tze Chuen', date: DATE, note: reviewNotePath(e, DATE), noteSha256: HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code } }));
const NOTES = Object.fromEntries(SIGNED.map((e) => [e.review!.note, HASH]));
const NOW = (Number(BUILT.deadline) - 600) * 1000;
const ID = newRequestId();
const PAIR = { grpc: 'https://sui-a.example', grpcFallback: 'https://sui-b.example' };
const ON: HanaEnv = Object.freeze({ ...ENV, reviewedPrograms: true as const, sui: { network: 'testnet' as const, graphql: 'https://g.example', graphqlFallback: 'https://h.example' }, suiMainnet: PAIR });
const OWN = { evm: BUILT.evmUser, stellar: BUILT.stellarUser, sui: BUILT.user };
const bytesOf = (name: string) => base64Decode(BUILT.transactions.find((t) => t.name === name)!.transactionData);
const BRIDGE = bytesOf('Sui USDC → Base USDC (split)');
const SWAP = bytesOf('Sui SUI → Base USDC');

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage>;

function show(env: HanaEnv, bytes: Uint8Array, over: Record<string, unknown> = {}, l: readonly ReviewedProgramCall[] | null = SIGNED): void {
  list.current = l;
  list.notes = l === null ? null : NOTES;
  page?.stop();
  resetDom();
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, now: () => NOW, fetch: async () => new Response('{}', { status: 503 }) });
  win.dispatch('focus');
  const m: Record<string, unknown> = {
    v: 1,
    t: 'hana:approve-request',
    id: ID,
    appName: 'Sodax Sample',
    parentOrigin: 'https://partner.example',
    kind: 'sui_tx',
    chain: 'sui',
    address: BUILT.user,
    bytes,
    context: { suiNetwork: 'mainnet' },
    position: 1,
    queued: 1,
    testApp: true,
    mainnetDemo: true,
    ownAddresses: OWN,
    ...over,
  };
  for (const [k, v] of Object.entries(m)) if (v === undefined) delete m[k];
  win.message(m, ENV.vaultOrigin, vault);
}
const approve = () => document.querySelector<HTMLButtonElement>('button.primary');
const title = () => document.querySelector('h2.summary-headline')?.textContent;

beforeEach(() => {
  resetDom();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  page?.stop();
  list.current = null;
  list.notes = null;
  vi.useRealTimers();
});

describe('a Sodax deposit from Sui in the window', () => {
  it('the bridge, its entry live and the wide ownAddresses: the card, "Move USDC to Base", the test-key note in the fold, and Approve', () => {
    show(ON, BRIDGE);
    expect(page.state).toBe('request');
    expect(title()).toBe('Move USDC to Base');
    const text = pageText();
    expect(document.querySelector('details p.test-app-details')?.textContent).toBe(MAINNET_DEMO_WHY);
    expect(text).not.toMatch(/Real money|\$\d/u);
    // The network the deposit is signed on, and where the USDC arrives, to the user's own EVM address whole.
    expect(text).toContain('NetworkSui mainnet');
    expect(text).toContain(`On BaseToYour account${BUILT.evmUser}`);
    expect(approve()).not.toBeNull();
  });

  it('the swap: "Swap on Sodax"', () => {
    show(ON, SWAP);
    expect(title()).toBe('Swap on Sodax');
  });

  it('no ownAddresses (an older vault): no card, still readable', () => {
    show(ON, BRIDGE, { ownAddresses: undefined });
    expect(page.state).toBe('request');
    expect(title()).not.toBe('Move USDC to Base');
    expect(document.querySelector('details p.test-app-details')?.textContent).toBe(MAINNET_DEMO_WHY);
    expect(approve()).not.toBeNull();
  });

  it('entries as the build has them (unsigned): no card', () => {
    show(ON, BRIDGE, {}, null);
    expect(page.state).toBe('request');
    expect(title()).not.toBe('Move USDC to Base');
  });

  it.each<[string, HanaEnv, Record<string, unknown>]>([
    ['without the staff switch', ON, { mainnetDemo: undefined }],
    ['in a build without Sui mainnet’s view', { ...ON, suiMainnet: undefined } as HanaEnv, {}],
    ['in a production build', { ...ON, devEnv: false } as HanaEnv, {}],
  ])('H %s: unreadable, no Approve', (_name, env, over) => {
    show(env, BRIDGE, over);
    expect(approve()).toBeNull();
    expect(title()).not.toBe('Move USDC to Base');
  });

  // M5g: a whole coin's amount, as the vault read it from both providers for exactly the deposit's coins.
  const WHOLE = bytesOf('Sui USDC → Base USDC (whole coin)');
  const wholeCoins = decodeSuiTransactionData(WHOLE).inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []));
  const field = (amount = '1000000', coins = wholeCoins) => ({ coins: coins.map((c) => ({ objectId: c.objectId, version: c.version.toString(), digest: c.digest })), amount });
  it('a whole coin with the vault’s suiWholeCoin: the card, its amount shown, Approve', () => {
    show(ON, WHOLE, { suiWholeCoin: field() });
    expect(page.state).toBe('request');
    expect(title()).toBe('Move USDC to Base');
    const text = pageText();
    // The amount the vault read (1 USDC), sent and received.
    expect(text).toContain('You sendUUSDCReal USDC, checked by Journear−1Program');
    expect(text).toContain('You getUUSDCReal USDC, checked by Journear+1On Base');
    expect(document.querySelector('details p.test-app-details')?.textContent).toBe(MAINNET_DEMO_WHY);
    expect(text).not.toMatch(/Real money|\$\d/u);
    expect(approve()).not.toBeNull();
  });
  it.each<[string, Record<string, unknown>]>([
    ['without suiWholeCoin (an older vault)', {}],
    ['with an amount for another coin', { suiWholeCoin: field('1000000', [{ ...wholeCoins[0]!, digest: '11111111111111111111111111111112' }]) }],
    ['with an amount the hub calls don’t carry', { suiWholeCoin: field('2000000') }],
  ])('H a whole coin %s: unreadable, no Approve', (_name, over) => {
    show(ON, WHOLE, over);
    expect(approve()).toBeNull();
    expect(title()).not.toBe('Move USDC to Base');
  });

  it('H an ownAddresses whose `sui` isn’t the request’s address: the whole message is refused', () => {
    show(ON, BRIDGE, { ownAddresses: { ...OWN, sui: `0x${'20'.repeat(32)}` } });
    expect(page.state).not.toBe('request');
  });
});
