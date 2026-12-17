// @vitest-environment happy-dom
// The approval window for a message that is a blind hash (32 bytes, or text that is only a 32-byte hash in hex): it
// is shown exactly as raw signing is, in raw signing's approved words (its title, red box and note), with "Reject" as
// the main button and "Approve anyway" under the build's reject-first switch. The window classes the message from
// the bytes it is given, never from anything else the vault says, and never shows such a message as text. Solana and
// Sui messages too (their text: a Solana off-chain message's body, else the whole message), and a Stellar message that
// is a 32-byte hash in canonical base64 (D1147).
import { type ApprovalDigestInput, approvalDigest, base64Encode, encodeSolanaOffchainMessageV1, toHex, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { RAW_NO_NETWORK_NOTE, RAW_NO_NETWORK_TEST_APP_NOTE, UNREADABLE_NO_NETWORK_NOTE } from '../../src/auth/render-approval.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';
import { type Req, evmRequest } from './reject-first-fixtures.ts';

const T0 = 1_800_000_000_000;
// The Solana and Sui switches on (the window reads their messages only then); nothing else differs from ENV.
const WIN: HanaEnv = Object.freeze({ ...ENV, solana: { network: 'devnet' as const, rpc: 'https://api.devnet.solana.com' }, sui: { network: 'testnet' as const, graphql: 'https://graphql.testnet.sui.io/graphql' } });
const ON: HanaEnv = Object.freeze({ ...WIN, rejectMainOnRed: true as const });
const SOLANA_ME = new Uint8Array(32).fill(5);
const SUI_ME = `0x${'05'.repeat(32)}`;
const STELLAR = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const HASH = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
const HASH_HEX = toHex(HASH);
const READABLE_32 = 'Sign in to Partner App, please.!';
const HASH_B64 = base64Encode(HASH);

const RAW_TITLE = 'Sign something Journear can’t read';
const RAW_RED = 'Signing this could hand over your whole account and everything in it. Reject it unless you know exactly why you’re signing.';

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage> | null = null;

function start(env: HanaEnv): void {
  page?.stop();
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true });
  win.dispatch('focus');
}
function show(r: Req, env: HanaEnv = WIN): Req {
  resetDom();
  start(env);
  win.message(r, ENV.vaultOrigin, vault);
  return r;
}

const personal = (bytes: Uint8Array, over: Record<string, unknown> = {}): Req => evmRequest({ kind: 'personal_sign', context: {}, bytes, ...over });
const stellar = (bytes: Uint8Array, over: Record<string, unknown> = {}): Req => evmRequest({ kind: 'stellar_message', chain: 'stellar', address: STELLAR, context: {}, bytes, ...over });
const raw = (bytes: Uint8Array, over: Record<string, unknown> = {}): Req => evmRequest({ kind: 'raw', context: {}, bytes, ...over });
const solana = (bytes: Uint8Array, over: Record<string, unknown> = {}): Req => evmRequest({ kind: 'solana_message', chain: 'solana', address: base58.encode(SOLANA_ME), context: {}, bytes, ...over });
const sui = (bytes: Uint8Array, over: Record<string, unknown> = {}): Req => evmRequest({ kind: 'sui_message', chain: 'sui', address: SUI_ME, context: {}, bytes, ...over });
const offchain = (text: string): Uint8Array => encodeSolanaOffchainMessageV1([SOLANA_ME], text);

const request = () => document.querySelector<HTMLElement>('.request');
const row = () => document.querySelector<HTMLElement>('.actions.decide');
const buttons = () => [...(row()?.children ?? [])] as HTMLButtonElement[];
const redBox = () => document.querySelector<HTMLElement>('.request > .risk-box.danger-box');
const inView = (sel: string) => [...document.querySelectorAll<HTMLElement>(`.request ${sel}`)].filter((e) => !e.closest('details'));
const details = () => document.querySelector<HTMLElement>('.request details');
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:approve-result');

beforeEach(() => {
  resetDom();
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  page?.stop();
  page = null;
  vi.useRealTimers();
});

const HASHES: [string, () => Req, Uint8Array][] = [
  ['personal_sign, 32 bytes', () => personal(HASH), HASH],
  ['personal_sign, 32 readable characters', () => personal(utf8(READABLE_32)), utf8(READABLE_32)],
  ['personal_sign, the hash’s hex as text', () => personal(utf8(`0x${HASH_HEX}`)), utf8(`0x${HASH_HEX}`)],
  ['personal_sign, the hash’s hex in upper case without 0x, with a newline', () => personal(utf8(`${HASH_HEX.toUpperCase()}\n`)), utf8(`${HASH_HEX.toUpperCase()}\n`)],
  ['a Stellar message, 32 bytes', () => stellar(HASH), HASH],
  ['a Stellar message, the hash’s hex as text', () => stellar(utf8(HASH_HEX)), utf8(HASH_HEX)],
  ['a Stellar message, the hash in canonical base64', () => stellar(utf8(HASH_B64)), utf8(HASH_B64)],
  ['a Solana message, 32 readable characters', () => solana(utf8(READABLE_32)), utf8(READABLE_32)],
  ['a Solana message, the hash’s hex as text', () => solana(utf8(`0x${HASH_HEX}`)), utf8(`0x${HASH_HEX}`)],
  ['a Solana off-chain message whose body is the hash’s hex', () => solana(offchain(HASH_HEX)), offchain(HASH_HEX)],
  ['a Solana off-chain message whose body is 32 readable characters', () => solana(offchain(READABLE_32)), offchain(READABLE_32)],
  ['a Sui message, 32 readable characters', () => sui(utf8(READABLE_32)), utf8(READABLE_32)],
  ['a Solana message, the hash in base58', () => solana(utf8(base58.encode(HASH))), utf8(base58.encode(HASH))],
  ['a Solana off-chain message whose body is a bare address', () => solana(offchain(base58.encode(SOLANA_ME))), offchain(base58.encode(SOLANA_ME))],
  ['a Sui message, the hash in base58', () => sui(utf8(base58.encode(HASH))), utf8(base58.encode(HASH))],
  ['a Sui message, the hash’s hex in upper case, with a newline', () => sui(utf8(`${HASH_HEX.toUpperCase()}\n`)), utf8(`${HASH_HEX.toUpperCase()}\n`)],
];

describe('a blind hash message is shown as raw signing is', () => {
  it.each(HASHES)('%s: raw signing’s title, red box and note; the bytes only in the details; not explainable', (_, make, bytes) => {
    show(make());
    expect(document.querySelector('.summary-headline')?.textContent).toBe(RAW_TITLE);
    expect(redBox()?.textContent).toBe(RAW_RED);
    expect(redBox()?.querySelector('p.summary-warning.raw-signing')).not.toBeNull();
    expect(request()?.getAttribute('data-explainable')).toBe('false');
    // No amber "can't read" box on top of the red, no amber note, no "Read all of this" note, no message label.
    expect(document.querySelectorAll('.request .jp-alert-warning')).toHaveLength(0);
    expect(pageText()).not.toContain('Journear can’t read this message');
    expect(pageText()).not.toContain('Read all of this');
    expect(pageText()).not.toContain(UNREADABLE_NO_NETWORK_NOTE);
    expect(document.querySelector('.request p.message-label')).toBeNull();
    expect(document.querySelector('.request pre.message')).toBeNull();
    // Raw signing's note, in view, once.
    const notes = inView('.no-network');
    expect(notes.map((n) => n.textContent)).toEqual([RAW_NO_NETWORK_NOTE]);
    // The bytes, whole, only in the fold.
    const hex = `0x${toHex(bytes)}`;
    expect(inView('code.mono').filter((c) => c.textContent === hex)).toHaveLength(0);
    expect([...(details()?.querySelectorAll('code.mono') ?? [])].map((c) => c.textContent)).toContain(hex);
    expect(details()?.textContent).toContain(`${bytes.length} bytes`);
  });

  it('a test app’s: raw signing’s test-app note, in view, once', () => {
    for (const [name, make] of HASHES) {
      show({ ...make(), testApp: true });
      expect(inView('.no-network').map((n) => n.textContent), name).toEqual([RAW_NO_NETWORK_TEST_APP_NOTE]);
    }
  });

  it('the same red box, title and note, element for element, as raw signing over the same bytes', () => {
    show(raw(HASH));
    const rawBox = redBox()?.outerHTML;
    const rawTitle = document.querySelector('.summary-headline')?.outerHTML;
    const rawNote = inView('.no-network')[0]?.outerHTML;
    for (const make of [() => personal(HASH), () => stellar(HASH)]) {
      show(make());
      expect(redBox()?.outerHTML).toBe(rawBox);
      expect(document.querySelector('.summary-headline')?.outerHTML).toBe(rawTitle);
      expect(inView('.no-network')[0]?.outerHTML).toBe(rawNote);
    }
  });

  it('32 readable characters are never shown as text, anywhere (nobody “reads” a hash)', () => {
    for (const make of [personal, solana, sui]) {
      show(make(utf8(READABLE_32)));
      expect(pageText()).not.toContain(READABLE_32);
      expect(details()?.textContent).toContain(`0x${toHex(utf8(READABLE_32))}`);
    }
    show(solana(offchain(READABLE_32)));
    expect(pageText()).not.toContain(READABLE_32);
  });

  it('Solana and Sui: the same red box, title and note, element for element, as raw signing', () => {
    show(raw(HASH));
    const rawBox = redBox()?.outerHTML;
    const rawTitle = document.querySelector('.summary-headline')?.outerHTML;
    const rawNote = inView('.no-network')[0]?.outerHTML;
    for (const make of [() => solana(utf8(`0x${HASH_HEX}`)), () => sui(utf8(`0x${HASH_HEX}`)), () => stellar(utf8(HASH_B64))]) {
      show(make());
      expect(redBox()?.outerHTML).toBe(rawBox);
      expect(document.querySelector('.summary-headline')?.outerHTML).toBe(rawTitle);
      expect(inView('.no-network')[0]?.outerHTML).toBe(rawNote);
    }
  });

  it('with the reject-first switch on: "Reject" is the main button and the other reads "Approve anyway"', () => {
    for (const [name, make] of HASHES) {
      show(make(), ON);
      expect(row()?.getAttribute('data-form'), name).toBe('red');
      const [reject, ok] = buttons();
      expect(reject?.textContent, name).toBe('Reject');
      expect(reject?.classList.contains('jp-btn-primary'), name).toBe(true);
      expect(ok?.textContent, name).toBe('Approve anyway');
      expect(ok?.classList.contains('jp-btn-secondary'), name).toBe(true);
    }
  });

  it('"Approve anyway" approves exactly the bytes (the approval digest is unchanged)', () => {
    const r = show(personal(HASH), ON);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    win.dispatch('pointerdown', { pointerType: 'mouse' });
    buttons()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    const input: ApprovalDigestInput = { id: r.id, kind: 'personal_sign', chain: 'evm', address: r.address as string, parentOrigin: r.parentOrigin as string, context: {}, bytes: HASH };
    expect(results()[0]).toMatchObject({ id: r.id, approved: true, digest: approvalDigest(input) });
  });
});

describe('the window classes the message from its own bytes', () => {
  it('nothing else the vault’s message says can make a 32-byte message calmer: an extra field is never drawn; the bytes alone are red', () => {
    for (const extra of [{ readable: true }, { text: 'Sign in to Partner' }, { blindHash: false }, { summary: { headline: ['calm'] } }]) {
      show(personal(utf8(READABLE_32), extra), ON);
      // The page's strict message check ignores it: no request is drawn and nothing can be approved.
      expect(request(), JSON.stringify(extra)).toBeNull();
      expect(document.querySelector('button.primary'), JSON.stringify(extra)).toBeNull();
      expect(pageText(), JSON.stringify(extra)).not.toContain(READABLE_32);
    }
    // The same bytes with nothing extra: red.
    show(personal(utf8(READABLE_32)), ON);
    expect(redBox()?.textContent).toBe(RAW_RED);
    expect(row()?.getAttribute('data-form')).toBe('red');
  });

  it('a subject kind can’t lower it: the same 32 bytes as a Stellar message, or as raw, are red too', () => {
    for (const make of [() => stellar(utf8(READABLE_32)), () => raw(utf8(READABLE_32))]) {
      show(make(), ON);
      expect(redBox()?.textContent).toBe(RAW_RED);
      expect(pageText()).not.toContain(READABLE_32);
    }
  });
});

describe('every other message keeps today’s window', () => {
  it.each([
    ['31 readable characters', () => personal(utf8(READABLE_32.slice(0, 31)))],
    ['33 readable characters', () => personal(utf8(`${READABLE_32}!`))],
    ['a sentence holding a hash', () => personal(utf8(`Sign this: 0x${HASH_HEX}`))],
    ['a Stellar message of 33 characters', () => stellar(utf8(`${READABLE_32}!`))],
    ['a Stellar message, base64 of 32 bytes without its "="', () => stellar(utf8(HASH_B64.slice(0, 43)))],
    ['a Stellar message, base64 of 32 bytes with a newline after', () => stellar(utf8(`${HASH_B64}\n`))],
    ['a Stellar message, base64 of 31 bytes', () => stellar(utf8(base64Encode(HASH.subarray(0, 31))))],
    ['a Stellar message, base64 of 33 bytes', () => stellar(utf8(base64Encode(Uint8Array.from([...HASH, 1]))))],
    ['personal_sign, base64 of 32 bytes (only Stellar reads base64)', () => personal(utf8(HASH_B64))],
    ['a Solana message of 31 characters', () => solana(utf8(READABLE_32.slice(0, 31)))],
    ['a Solana message of 33 characters', () => solana(utf8(`${READABLE_32}!`))],
    ['a Solana off-chain message whose body is 33 characters', () => solana(offchain(`${READABLE_32}!`))],
    ['a Sui message of 33 characters', () => sui(utf8(`${READABLE_32}!`))],
    ['a Sui message holding a hash in a sentence', () => sui(utf8(`Sign this: 0x${HASH_HEX}`))],
    ['a Solana message, base58 of 33 bytes', () => solana(utf8(base58.encode(Uint8Array.from([...HASH, 1]))))],
    ['a Solana message, base58 of 32 bytes with a space before', () => solana(utf8(` ${base58.encode(HASH)}`))],
    ['a Sui message, base58 of 31 bytes', () => sui(utf8(base58.encode(HASH.subarray(0, 31))))],
    ['a Stellar message, base58 of 32 bytes (only Solana and Sui read base58)', () => stellar(utf8(base58.encode(HASH)))],
    ['personal_sign, base58 of 32 bytes', () => personal(utf8(base58.encode(HASH)))],
  ])('%s: the text, the blue note, no red box', (_, make) => {
    show(make(), ON);
    expect(redBox()).toBeNull();
    expect(document.querySelector('.request pre.message')).not.toBeNull();
    expect(inView('.no-network.message-agree')).toHaveLength(1);
    expect(row()?.getAttribute('data-form')).toBe('plain');
  });

  it.each([
    ['48 unreadable bytes', () => personal(new Uint8Array(48).fill(0xff))],
    ['31 unreadable bytes', () => personal(new Uint8Array(31).fill(0xff))],
    ['33 unreadable bytes', () => stellar(new Uint8Array(33).fill(0xff))],
    ['hex text behind a BOM', () => personal(utf8(`\ufeff0x${HASH_HEX}`))],
  ])('%s: the amber window, word for word', (_, make) => {
    show(make(), ON);
    expect(redBox()).toBeNull();
    expect(document.querySelector('.request > .risk-box.warning-box p.risk-lead')?.textContent).toBe('Journear can’t read this message, so it’s shown below in its raw form. Approve only if you expected this from Partner App.');
    expect(inView('.no-network').map((n) => n.textContent)).toEqual([UNREADABLE_NO_NETWORK_NOTE]);
    expect(row()?.getAttribute('data-form')).toBe('plain');
  });
});
