// @vitest-environment happy-dom
// The logos and the names of listed coins on the approval windows (marks.ts, marks-register.ts, render-marks.ts).
// Held here: a logo is found by network and address only (an unknown or look-alike token gets none); every listed token
// has a kind, and a bridged or wrapped one always says so and is never "Real"; the files are the reviewed ones, inert and
// small, each with its owner's terms written down, and one line switches one off; a window with a red box shows letters;
// what is decoded, said and signed is the same with and without them; a logo that fails leaves the letter; they are
// silent for screen readers and ask the network for nothing.
import { type ApprovalDigestInput, KNOWN_TOKENS, STELLAR_MAINNET_PASSPHRASE, STELLAR_TESTNET_PASSPHRASE, type TokenNetwork, approvalDigest, evmTxSigningPayload, knownToken, newRequestId, parseEvmTxRequest } from '@hana-id/core';
import { type DecodedApproval, decodeApprovalRequest, parseFunctionSignature, summarizeApproval } from '@hana-id/core/decode';
import type { PreviewRun, PreviewSource } from '@hana-id/core/evm-preview';
import { Asset, Operation, type xdr } from '@stellar/stellar-base';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { dom } from '../../src/auth/dom.ts';
import { MARK_ART, MARK_SOURCES, type MarkName } from '../../src/auth/marks-register.ts';
import { TOKEN_FACES, coinMark, copyLine, faceName, isCopy, movementNetwork, networkMark, tokenFace } from '../../src/auth/marks.ts';
import { authPageCsp } from '../../src/auth/pages.ts';
import { estimateAllowName, estimateName, previewSlot } from '../../src/auth/preview/render-preview.ts';
import { renderApproval } from '../../src/auth/render-approval.ts';
import { windowPreview } from '../../src/auth/preview/window-preview.ts';
import { lettersOnly, networkMarkEl, tokenDisc } from '../../src/auth/render-marks.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { NEAR_USER, functionCall, nearTxBytes, transfer } from '../../../core/test/near-fixtures.ts';
import { OTHER as STELLAR_OTHER, PASSPHRASE, USDC as LOOKALIKE_USDC, USER as STELLAR_USER, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { ENV as BASE_ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, flush, remoteWindow, resetDom } from './helpers.ts';

/** The build with the logos' switch on; logos-switch.test.ts holds the pages with it off. */
const ENV: HanaEnv = Object.freeze({ ...BASE_ENV, logos: true as const });
const evmNet = (chainId: number): TokenNetwork => ({ kind: 'evm', chainId });
const STELLAR_PUBLIC: TokenNetwork = { kind: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE };
const STELLAR_TEST: TokenNetwork = { kind: 'stellar', networkPassphrase: STELLAR_TESTNET_PASSPHRASE };
/** The test networks the pages' source doesn't name (approval-double-check.test.ts): their tokens keep the letter. */
const UNNAMED = new Set([421614, 11155420, 14601]);

/** Every token on Journear's list: its network, id and symbol. */
const LISTED = [
  ...Object.entries(KNOWN_TOKENS.evm).flatMap(([id, t]) => Object.entries(t).map(([a, e]) => [evmNet(Number(id)), a, e] as const)),
  ...Object.entries(KNOWN_TOKENS.stellar).flatMap(([p, t]) => Object.entries(t).map(([a, e]) => [{ kind: 'stellar', networkPassphrase: p } as TokenNetwork, a, e] as const)),
  ...(['near', 'solana', 'sui'] as const).flatMap((kind) => Object.entries(KNOWN_TOKENS[kind] ?? {}).flatMap(([network, t]) => Object.entries(t ?? {}).map(([a, e]) => [{ kind, network } as TokenNetwork, a, e] as const))),
].filter(([, , e]) => e.kind === 'token');
const NETWORKS = [...new Map(LISTED.map(([n]) => [JSON.stringify(n), n])).values()];
const nameOf = (n: TokenNetwork) => (n.kind === 'evm' ? `evm ${n.chainId}` : n.kind === 'stellar' ? n.networkPassphrase.slice(0, 6) : `${n.kind} ${n.network}`);

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_USDT = '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2';
const SONIC_WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b';
const SONIC_WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38';
/** Circle's USDC on Base Sepolia. */
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const UNLISTED = '0x1111111111111111111111111111111111111111';

afterEach(() => vi.restoreAllMocks());

describe('which logo: by network and address only', () => {
  it('the kind of every listed token, by hand: a new row on the list must be added here and in marks.ts', () => {
    const kinds: Record<string, string[]> = {};
    for (const [net, id, e] of LISTED) {
      if (net.kind === 'evm' && UNNAMED.has(net.chainId)) {
        expect(tokenFace(net, id)).toBeNull();
        expect(e.symbol).toBe('USDC');
        continue;
      }
      const f = tokenFace(net, id);
      expect(f, `${nameOf(net)} ${e.symbol} ${id} has no row in marks.ts`).not.toBeNull();
      (kinds[`${f!.origin}: ${e.symbol} is ${faceName(f, e.symbol)}, ${f!.mark}`] ??= []).push(nameOf(net));
    }
    expect(Object.keys(kinds).sort()).toEqual([
      'bridged: USDT is Bridged USDT, usdt',
      // Sonic's Gateway bridge mints it (core known-tokens.ts): a bridge's copy, by the name it has there.
      'bridged: WETH is Wrapped ETH, ethereum',
      'official: EURC is EURC, eurc',
      'official: USDC is USDC, usdc',
      'official: XLM is XLM, stellar',
      'wrapped: wNEAR is Wrapped NEAR, near',
      'wrapped: wS is Wrapped S, sonic',
    ]);
    expect(kinds['bridged: USDT is Bridged USDT, usdt']?.sort()).toEqual(['evm 146', 'evm 42161', 'evm 8453']);
    // And no row here for anything that isn't on the list.
    expect(Object.values(TOKEN_FACES).reduce((n, t) => n + Object.keys(t).length, 0)).toBe(Object.values(kinds).flat().length);
  });

  it('a listed token on any network but its own gets nothing', () => {
    for (const [net, id] of LISTED) for (const other of NETWORKS) if (knownToken(other, id) === null) expect(tokenFace(other, id), `${id} on ${nameOf(other)}`).toBeNull();
    expect(tokenFace(null, BASE_USDC)).toBeNull();
    expect(tokenFace(evmNet(999_999), BASE_USDC)).toBeNull();
    expect(tokenFace({ kind: 'stellar', networkPassphrase: 'Test SDF Future Network ; October 2022' }, 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')).toBeNull();
  });

  it('one changed character, a symbol, a name or an object key: nothing', () => {
    const changed = (id: string, i: number) => `${id.slice(0, i)}${id[i] === '3' ? '4' : '3'}${id.slice(i + 1)}`;
    for (const [net, id] of LISTED) for (const i of [2, Math.floor(id.length / 2), id.length - 1]) expect(tokenFace(net, changed(id, i)), changed(id, i)).toBeNull();
    for (const net of NETWORKS) for (const id of ['USDC', 'usdc', 'USD Coin', 'ETH', 'usdt', '', 'constructor', '__proto__', 'toString']) expect(tokenFace(net, id), id).toBeNull();
    // An EVM address is the same in any letter case; every other id is exact.
    expect(tokenFace(evmNet(8453), BASE_USDC.toLowerCase())?.mark).toBe('usdc');
    expect(tokenFace(STELLAR_TEST, 'usdc:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')).toBeNull();
    expect(tokenFace(STELLAR_TEST, LOOKALIKE_USDC.toString())).toBeNull();
  });

  it('a network’s own coin only by the symbol that network has; networks without a logo, and unknown ones, none', () => {
    expect([1, 10, 8453, 42161, 11155111, 84532].map((c) => coinMark(evmNet(c), 'ETH'))).toEqual(Array(6).fill('ethereum'));
    expect(coinMark(evmNet(146), 'S')).toBe('sonic');
    expect(coinMark(STELLAR_PUBLIC, 'XLM')).toBe('stellar');
    expect(coinMark({ kind: 'near', network: 'testnet' }, 'NEAR')).toBe('near');
    for (const [net, symbol] of [[evmNet(146), 'ETH'], [evmNet(8453), 'S'], [evmNet(8453), 'USDC'], [evmNet(137), 'ETH'], [evmNet(999_999), 'ETH'], [{ kind: 'solana', network: 'mainnet' }, 'SOL'], [{ kind: 'sui', network: 'mainnet' }, 'SUI'], [null, 'ETH']] as [TokenNetwork | null, string][])
      expect(coinMark(net, symbol), symbol).toBeNull();
    expect([1, 8453, 84532, 42161, 146].map((c) => networkMark(evmNet(c)))).toEqual(['ethereum', 'base', 'base', 'arbitrum', 'sonic']);
    expect([10, 137, 43114, 999_999].map((c) => networkMark(evmNet(c)))).toEqual([null, null, null, null]);
    expect(networkMark({ kind: 'stellar', networkPassphrase: 'Standalone Network ; February 2017' })).toBeNull();
  });

  it('what arrives elsewhere: its own network, by core’s name for it and only in the movement’s family', () => {
    const base = evmNet(8453);
    expect(movementNetwork(base, { chain: 'evm' })).toBe(base);
    expect(movementNetwork(base, { chain: 'stellar' })).toBeNull();
    expect(movementNetwork(null, { chain: 'evm' })).toBeNull();
    expect(movementNetwork(base, { chain: 'evm', network: 'Sonic' })).toEqual(evmNet(146));
    expect(movementNetwork(base, { chain: 'evm', network: 'Arbitrum' })).toEqual(evmNet(42161));
    expect(movementNetwork(base, { chain: 'stellar', network: 'Stellar' })).toEqual(STELLAR_PUBLIC);
    expect(movementNetwork(base, { chain: 'evm', network: 'Stellar' })).toBeNull();
    expect(movementNetwork(base, { chain: 'evm', network: 'base' })).toBeNull();
    expect(movementNetwork(base, { chain: 'evm', network: 'Nowhere' })).toBeNull();
  });

  it('what a copy is, in the folded details; an official coin keeps its own line', () => {
    const line = (net: TokenNetwork, id: string) => copyLine(net, tokenFace(net, id));
    expect(line(evmNet(8453), BASE_USDT)).toBe('This is USDT brought to Base by a bridge (');
    expect(line(evmNet(42161), '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9')).toBe('This is USDT brought to Arbitrum One by a bridge (');
    expect(line(evmNet(146), '0x6047828dc181963ba44974801FF68e538dA5eaF9')).toBe('This is USDT brought to Sonic by a bridge (');
    expect(line(evmNet(146), SONIC_WETH)).toBe('This is ETH brought to Sonic by a bridge (');
    expect(line(evmNet(146), SONIC_WS)).toBe('This is S in token form (');
    expect(line(evmNet(8453), BASE_USDC)).toBeNull();
    expect(line(evmNet(8453), UNLISTED)).toBeNull();
  });
});

describe('the register', () => {
  const names = Object.keys(MARK_ART) as MarkName[];

  it('every logo has its owner, its source on the owner’s own site, its terms and what they allow, and is the reviewed file', () => {
    expect(Object.keys(MARK_SOURCES).sort()).toEqual([...names].sort());
    for (const n of names) {
      const s = MARK_SOURCES[n];
      for (const v of [s.owner, s.source, s.terms, s.note, s.cleaned]) expect(v.trim().length, n).toBeGreaterThan(3);
      expect(s.source, n).toMatch(/^https:\/\/(?:www\.circle\.com|tether\.io|ethereum\.org|docs\.soniclabs\.com|github\.com\/(?:base|ArbitrumFoundation|stellar|near))[/ ]/u);
      expect(s.read, n).toMatch(/^\d{4}-\d\d-\d\d$/u);
      expect(s.originalSha256, n).toMatch(/^[0-9a-f]{64}$/u);
      const art = MARK_ART[n];
      if (art !== null) expect(createHash('sha256').update(art).digest('hex'), n).toBe(s.sha256);
    }
    // Only Stellar's own policy allows this use; every other entry says so plainly.
    expect(names.filter((n) => MARK_SOURCES[n].permission === 'policy')).toEqual(['stellar']);
    for (const n of ['usdc', 'eurc', 'usdt', 'arbitrum'] as const) expect(MARK_SOURCES[n].permission, n).toBe('none');
  });

  it('inert and small: shapes only, no script, link, outside address, style or handler; at most 4 KB each, 8 KB gzipped in all', () => {
    const all = names.map((n) => MARK_ART[n]).filter((a): a is string => a !== null);
    for (const art of all) {
      expect(art.length).toBeLessThanOrEqual(4096);
      expect(art).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[\d. ]+"(?: fill="none")?>/u);
      const doc = new DOMParser().parseFromString(art, 'image/svg+xml');
      const tags = new Set([...doc.querySelectorAll('*')].map((e) => e.tagName.toLowerCase()));
      expect([...tags].filter((t) => !['svg', 'g', 'path', 'rect', 'circle', 'polygon'].includes(t))).toEqual([]);
      for (const a of art.replace(/ xmlns="[^"]*"/u, '').matchAll(/ ([\w:-]+)="([^"]*)"/gu)) {
        expect(a[1], a[0].slice(0, 60)).toMatch(/^(?:viewBox|fill|fill-rule|clip-rule|opacity|d|x|y|r|cx|cy|rx|width|height|points|transform|stroke|stroke-width|stroke-miterlimit)$/u);
        expect(a[2]).not.toMatch(/url\(|:|\/\//u);
      }
      expect(art).not.toMatch(/<!|<\?|&/u);
    }
    expect(gzipSync(all.join('')).length).toBeLessThanOrEqual(8192);
  });

  it('one line switches one off: `null` in MARK_ART leaves the letter (or the network’s name alone) and the same words', () => {
    const d = dom(document);
    for (const n of names) {
      const on = tokenDisc(d, 'listed', 'U', n);
      expect(on.querySelectorAll('img')).toHaveLength(1);
      expect(on.textContent).toBe('U');
      const art = MARK_ART[n];
      (MARK_ART as Record<MarkName, string | null>)[n] = null;
      try {
        expect(tokenDisc(d, 'listed', 'U', n).outerHTML).toBe('<span class="tok listed" aria-hidden="true">U</span>');
        expect(networkMarkEl(d, n)).toBeNull();
      } finally {
        (MARK_ART as Record<MarkName, string | null>)[n] = art;
      }
    }
  });
});

// ---- the windows ----
const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TO = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x3333333333333333333333333333333333333333';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const send$ = (amount: bigint) => call('transfer(address,uint256)', TO, amount);
const allow$ = (amount: bigint) => call('approve(address,uint256)', SPENDER, amount);
const bytesOf = (over: Record<string, string>, chainId: number) => evmTxSigningPayload(parseEvmTxRequest({ chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x30d40', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: TO, value: '0x0', data: '0x', ...over }));
const evm = (over: Record<string, string>, chainId = 84532): DecodedApproval => decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId }, bytes: bytesOf(over, chainId) });
const stellar = (ops: xdr.Operation[]) => decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: STELLAR_USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes(ops) });
const near = (actions: Parameters<typeof nearTxBytes>[0], receiver: string) => decodeApprovalRequest({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes(actions, { receiver }) });
const wnear = (amount: string) => near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount }, 30_000_000_000_000n, 1n)], 'wrap.testnet');
const windowOf = (decoded: DecodedApproval, address = ME) => renderApproval(dom(document), decoded, 'SwapDemo', { logos: true, envNetwork: 'testnet', testApp: false, address });
const rowsOf = (el: Element) => [...el.querySelectorAll('.moves .move')].map((r) => ({ name: r.querySelector('.name')?.textContent, sub: r.querySelector('.move-sub')?.textContent, mark: r.querySelector('.tok > img')?.className ?? null, said: r.getAttribute('aria-label') }));
const netMark = (el: Element) => el.querySelector('.account-facts .net-plate > img')?.className ?? null;
const allMarks = (el: Element) => [...el.querySelectorAll('img')];

const WINDOWS: readonly (readonly [string, () => HTMLElement])[] = [
  ['a USDC send', () => windowOf(evm({ to: USDC, data: send$(25_000_000n) }))],
  ['a bridged USDT send', () => windowOf(evm({ to: BASE_USDT, data: send$(25_000_000n) }, 8453))],
  ['a wrapped ETH permission', () => windowOf(evm({ to: SONIC_WETH, data: allow$(10n ** 18n) }, 146))],
  ['an ETH send', () => windowOf(evm({ value: '0xde0b6b3a7640000' }))],
  ['an unlisted token send', () => windowOf(evm({ to: UNLISTED, data: send$(5n) }))],
  ['an XLM payment', () => windowOf(stellar([Operation.payment({ destination: STELLAR_OTHER, asset: Asset.native(), amount: '1' })]), STELLAR_USER)],
  ['a look-alike USDC payment', () => windowOf(stellar([Operation.payment({ destination: STELLAR_OTHER, asset: LOOKALIKE_USDC, amount: '5' })]), STELLAR_USER)],
  ['a wrapped NEAR send', () => windowOf(wnear('2500000000000000000000000'), NEAR_USER)],
  ['a NEAR send', () => windowOf(near([transfer(10n ** 24n)], 'bob.testnet'), NEAR_USER)],
];

describe('the logos on the window', () => {
  it('a listed coin, a network’s own coin, and the network, each by its logo', () => {
    const usdc = windowOf(evm({ to: USDC, data: send$(25_000_000n) }));
    expect(rowsOf(usdc)).toMatchObject([{ name: 'USDC', sub: 'Real USDC, checked by Journear', mark: 'tok-mark mark-usdc' }]);
    expect(netMark(usdc)).toBe('net-mark mark-base');
    expect(rowsOf(windowOf(evm({ value: '0xde0b6b3a7640000' })))).toMatchObject([{ name: 'ETH', mark: 'tok-mark mark-ethereum' }]);
    const xlm = WINDOWS[5]![1]();
    expect(rowsOf(xlm)).toMatchObject([{ name: 'XLM', mark: 'tok-mark mark-stellar' }]);
    expect(netMark(xlm)).toBe('net-mark mark-stellar');
    const n = WINDOWS[8]![1]();
    expect(rowsOf(n)).toMatchObject([{ name: 'NEAR', mark: 'tok-mark mark-near' }]);
    expect(netMark(n)).toBe('net-mark mark-near');
  });

  it('an unlisted token and a look-alike keep their mark and words: no logo', () => {
    expect(allMarks(WINDOWS[4]![1]()).map((i) => i.className)).toEqual(['net-mark mark-base']);
    const fake = WINDOWS[6]![1]();
    expect(allMarks(fake).map((i) => i.className)).toEqual(['net-mark mark-stellar']);
    // The same address as Base Sepolia's USDC, on a network where it isn't the listed one.
    expect(allMarks(windowOf(evm({ to: USDC, data: send$(5n) }, 8453))).map((i) => i.className)).toEqual(['net-mark mark-base']);
  });

  it('a window with a red box: letters, the network’s logo stays, and the names still say what a copy is', () => {
    const el = windowOf(evm({ to: BASE_USDT, data: allow$(2n ** 256n - 1n) }, 8453));
    expect(el.querySelector('.danger-box')).not.toBeNull();
    expect(rowsOf(el)).toMatchObject([{ name: 'Bridged USDT', sub: 'On Journear’s list', mark: null }]);
    expect(el.querySelector('.tok')?.outerHTML).toBe('<span class="tok listed" aria-hidden="true">U</span>');
    expect(netMark(el)).toBe('net-mark mark-base');
  });

  it('under a copy: “On Journear’s list”, with no check mark and never “checked”, beside an unknown spender too', () => {
    for (const [net, id] of LISTED) {
      if (net.kind !== 'evm' || !isCopy(tokenFace(net, id))) continue;
      for (const data of [send$(5n), allow$(5n), allow$(2n ** 256n - 1n)]) {
        const sub = windowOf(evm({ to: id, data }, net.chainId)).querySelector('.move .move-sub');
        expect(sub?.textContent).toBe('On Journear’s list');
        expect(sub?.querySelector('svg')).toBeNull();
      }
    }
    // An official coin keeps its line and its mark.
    expect(windowOf(evm({ to: USDC, data: send$(5n) })).querySelector('.move .move-sub svg.checked-mark')).not.toBeNull();
  });

  it('decorative and local: silent for screen readers, a data: image each, under the CSP the page already has', () => {
    for (const [name, make] of WINDOWS)
      for (const img of allMarks(make())) {
        expect(img.getAttribute('alt'), name).toBe('');
        expect(img.closest('[aria-hidden="true"]:not(img)'), name).not.toBeNull();
        expect(img.getAttribute('src'), name).toMatch(/^data:image\/svg\+xml,%3Csvg/u);
      }
    expect(authPageCsp(ENV, 'approve')).toMatch(/img-src 'self' data:/u);
  });

  it('a logo that can’t be drawn leaves the letter, and the network’s name alone', () => {
    const el = windowOf(evm({ to: USDC, data: send$(25_000_000n) }));
    for (const img of allMarks(el)) img.dispatchEvent(new Event('error'));
    expect(el.querySelector('.tok')?.outerHTML).toBe('<span class="tok listed" aria-hidden="true">U</span>');
    expect(el.querySelector('.net-plate')).toBeNull();
    expect(el.textContent).toContain('Base');
  });

  it('every window says exactly the same with every logo switched off, to the eye and to a screen reader', () => {
    const said = (el: Element) => [el.textContent, [...el.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label'))];
    const on = WINDOWS.map(([, make]) => said(make()));
    const art = { ...MARK_ART };
    for (const n of Object.keys(art)) (MARK_ART as Record<string, string | null>)[n] = null;
    try {
      WINDOWS.forEach(([name, make], i) => {
        const el = make();
        expect(allMarks(el), name).toHaveLength(0);
        expect(said(el), name).toEqual(on[i]);
      });
    } finally {
      Object.assign(MARK_ART, art);
    }
  });
});

describe('a bridged or wrapped coin says so', () => {
  it('sending and allowing: the row’s name, the line under it and what a screen reader hears; the title keeps the symbol', () => {
    const usdt = windowOf(evm({ to: BASE_USDT, data: send$(25_000_000n) }, 8453));
    expect(rowsOf(usdt)).toEqual([{ name: 'Bridged USDT', sub: 'On Journear’s list', mark: 'tok-mark mark-usdt', said: `You send 25 Bridged USDT, to ${TO.slice(0, 6)}…${TO.slice(-4)}` }]);
    expect(usdt.querySelector('.amt-main')?.textContent).toBe('−25');
    expect(usdt.querySelector('.summary-headline')?.textContent).toContain('USDT');
    expect(usdt.querySelector('.summary-headline')?.textContent).not.toContain('Bridged');
    const weth = windowOf(evm({ to: SONIC_WETH, data: allow$(10n ** 18n) }, 146));
    expect(rowsOf(weth)[0]).toMatchObject({ name: 'Wrapped ETH', sub: 'On Journear’s list', mark: 'tok-mark mark-ethereum' });
    expect(rowsOf(weth)[0]?.said).toMatch(/^You allow up to 1 Wrapped ETH, /u);
    expect(rowsOf(windowOf(evm({ to: SONIC_WS, data: allow$(2n ** 256n - 1n) }, 146)))[0]?.said).toMatch(/^You allow no limit on Wrapped S, /u);
    expect(rowsOf(WINDOWS[7]![1]())[0]).toMatchObject({ name: 'Wrapped NEAR', sub: 'On Journear’s list', mark: 'tok-mark mark-near' });
  });

  it('“More details” says what it is, once, with its address whole; an official coin’s line is as before', () => {
    const fold = (el: Element) => el.querySelector('.summary-line.folded')?.textContent;
    expect(fold(windowOf(evm({ to: BASE_USDT, data: send$(1n) }, 8453)))).toBe(`This is USDT brought to Base by a bridge (${BASE_USDT}).`);
    expect(fold(windowOf(evm({ to: SONIC_WETH, data: send$(1n) }, 146)))).toBe(`This is ETH brought to Sonic by a bridge (${SONIC_WETH}).`);
    expect(fold(windowOf(evm({ to: SONIC_WS, data: send$(1n) }, 146)))).toBe(`This is S in token form (${SONIC_WS}).`);
    expect(fold(WINDOWS[7]![1]())).toBe('This is NEAR in token form (wrap.testnet).');
    expect(fold(windowOf(evm({ to: USDC, data: send$(1n) })))).toBe(`This is the real USDC token (${USDC}).`);
  });

  it('“real” never appears for one, in any window of any listed one', () => {
    for (const [net, id] of LISTED) {
      const f = tokenFace(net, id);
      if (net.kind !== 'evm' || !isCopy(f)) continue;
      for (const data of [send$(1_000_000n), allow$(5n), allow$(2n ** 256n - 1n)]) {
        const el = windowOf(evm({ to: id, data }, net.chainId));
        expect(el.textContent).toContain(faceName(f, ''));
        expect(el.textContent, id).not.toMatch(/\breal\b(?! network)/iu);
      }
    }
  });

  it('the words come from our list, never from the request: the decoded request and its summary keep the token’s own symbol', () => {
    const decoded = evm({ to: BASE_USDT, data: send$(25_000_000n) }, 8453);
    const before = JSON.stringify(summarizeApproval(decoded, { address: ME }), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
    windowOf(decoded);
    expect(JSON.stringify(summarizeApproval(decoded, { address: ME }), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).toBe(before);
    expect(before).toContain('USDT');
    expect(before).not.toContain('Bridged');
  });

  it('the test run’s rows: the same names and logos, “On Journear’s list” under a copy, the letter without a network', () => {
    const d = dom(document);
    const usdt = { kind: 'listed', symbol: 'USDT', id: BASE_USDT.toLowerCase(), decimals: 6 } as const;
    const usdc = { kind: 'listed', symbol: 'USDC', id: BASE_USDC.toLowerCase(), decimals: 6 } as const;
    const move = { basis: 'estimate', complete: true, chain: 'evm' } as const;
    const view = {
      complete: true,
      lines: [],
      reason: null,
      rows: [
        { ...move, direction: 'out', token: usdt, units: 25_000_000n },
        { ...move, direction: 'in', token: usdc, units: 24_000_000n },
      ],
      permissions: [{ basis: 'estimate', complete: true, via: 'token', token: usdt, spender: SPENDER, units: null, emptyBalance: false }],
    } as unknown as Parameters<ReturnType<typeof previewSlot>['show']>[0];
    const show = (tokenNetwork?: TokenNetwork, lines: unknown[] = []) => {
      const slot = previewSlot(d, { appName: 'SwapDemo', nativeSymbol: 'ETH', ...(tokenNetwork ? { tokenNetwork } : {}) });
      document.body.replaceChildren(slot.el, slot.fold);
      slot.show({ ...view, lines } as typeof view);
      return [...slot.el.querySelectorAll('.preview-row')].map((r) => [r.getAttribute('aria-label'), r.querySelector('.name')?.textContent, r.querySelector('.move-sub')?.textContent, r.querySelector('img')?.className ?? null]);
    };
    const rows = (marks: boolean) => [
      ['Estimate: You send 25 Bridged USDT', 'Bridged USDT', 'On Journear’s list', marks ? 'tok-mark mark-usdt' : null],
      ['Estimate: You allow no limit on Bridged USDT', 'Bridged USDT', 'On Journear’s list', marks ? 'tok-mark mark-usdt' : null],
      ['Estimate: You get 24 USDC', 'USDC', 'Real USDC (on Journear’s list)', marks ? 'tok-mark mark-usdc' : null],
    ];
    expect(show(evmNet(8453))).toEqual(rows(true));
    // Its own red line: letters, the same words.
    expect(show(evmNet(8453), [{ code: 'more_leaving', level: 'danger' }])).toEqual(rows(false));
    expect(show().every((r) => r[3] === null)).toBe(true);
    expect(estimateName(view.rows[0]!, evmNet(8453))).toBe('Estimate: You send 25 Bridged USDT');
    expect(estimateAllowName({ ...view.permissions[0]!, units: 5_000_000n }, evmNet(8453))).toBe('Estimate: You allow up to 5 Bridged USDT');
  });
});

describe('the test run’s logos, in the window they are in', () => {
  const usdc = { kind: 'listed', symbol: 'USDC', id: BASE_USDC.toLowerCase(), decimals: 6 } as const;
  type View = Parameters<ReturnType<typeof previewSlot>['show']>[0];
  const view = (red: boolean) => ({ complete: true, lines: red ? [{ code: 'more_leaving', level: 'danger' }] : [], reason: null, permissions: [], rows: [{ basis: 'estimate', complete: true, chain: 'evm', direction: 'in', token: usdc, units: 24_000_000n }] }) as unknown as View;
  const inWindow = (...before: HTMLElement[]) => {
    const slot = previewSlot(dom(document), { appName: 'SwapDemo', nativeSymbol: 'ETH', tokenNetwork: evmNet(8453) });
    const request = document.createElement('section');
    request.className = 'request';
    request.append(...before, slot.el, slot.fold);
    document.body.replaceChildren(request);
    return { slot, request, marks: () => slot.el.querySelectorAll('.tok > img').length, rows: () => slot.el.querySelectorAll('.preview-row').length };
  };

  it('a window that is red already: letters in a test run that is itself clean', () => {
    const red = document.createElement('div');
    red.className = 'danger-box';
    const w = inWindow(red);
    w.slot.show(view(false));
    expect([w.rows(), w.marks()]).toEqual([1, 0]);
    const clean = inWindow();
    clean.slot.show(view(false));
    expect([clean.rows(), clean.marks()]).toEqual([1, 1]);
  });

  it('once turned red by a test run: letters stay when a second run comes back clean', () => {
    const w = inWindow();
    w.slot.show(view(true));
    lettersOnly(w.request);
    w.slot.show(view(false), true);
    expect([w.rows(), w.marks()]).toEqual([1, 0]);
  });

  it('the rows are looked up on the request’s own network: Base’s USDT is “Bridged USDT”, never “Real”', async () => {
    resetDom();
    const coin = 10n ** 15n;
    const fee = 42_000_000_000_000n;
    // A call this window can't read: its test run has a card of its own.
    const decoded = evm({ to: SPENDER, value: `0x${coin.toString(16)}`, data: '0x12345678' }, 8453);
    const run = {
      kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1000n, gasUsed: 21_000n, feePaidWei: fee,
      deltas: [
        { asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - fee - coin },
        { asset: { kind: 'erc20', token: BASE_USDT.toLowerCase() }, before: 0n, after: 3_000_000n },
      ],
    } as unknown as PreviewRun;
    const d = dom(document);
    const wp = windowPreview({ logos: true, d, decoded, from: ME, appName: 'SwapDemo', chains: [8453], mainnetDemo: true, source: () => ({ name: 'scripted', run: () => Promise.resolve(run) }) as unknown as PreviewSource, now: () => 1_800_000_000_000, onAdded: () => undefined });
    document.body.append(renderApproval(d, decoded, 'SwapDemo', { logos: true, envNetwork: 'testnet', testApp: true, address: ME, parentOrigin: PARTNER, preview: (s) => wp.place(s) }));
    wp.start();
    await vi.waitFor(() => expect(document.querySelector('.preview-row.in')).not.toBeNull());
    const row = document.querySelector('.preview-row.in');
    expect([row?.querySelector('.name')?.textContent, row?.querySelector('.move-sub')?.textContent]).toEqual(['Bridged USDT', 'On Journear’s list']);
    wp.stop();
  });
});

describe('the page: what is signed, and a test run that turns the window red', () => {
  const PREVIEW_ENV: HanaEnv = Object.freeze({ ...ENV, evmPreview: Object.freeze({ '84532': Object.freeze({ rpc: 'https://preview-a.example', rpcFallback: 'https://preview-b.example.net' }) }) }) as HanaEnv;
  let win: FakeWindow;
  let vault: RemoteWindow;
  let page: ReturnType<typeof startApprovePage>;
  const request = (over: Record<string, string>, chainId = 84532) => ({ v: 1, t: 'hana:approve-request', id: newRequestId(), appName: 'SwapDemo', parentOrigin: PARTNER, kind: 'evm_tx', chain: 'evm', address: ME, bytes: bytesOf(over, chainId), context: { chainId }, position: 1, queued: 1 });
  function start(env: HanaEnv, run?: PreviewRun): ReturnType<typeof vi.fn> {
    win = new FakeWindow('/approve');
    vault = remoteWindow();
    win.opener = asWindow(vault);
    const fetch = vi.fn(async () => new Response('{}', { status: 500 }));
    page = startApprovePage({ win, env, isGesture: () => true, fetch, ...(run ? { previewSource: () => ({ name: 'scripted', run: () => Promise.resolve(run) }) as unknown as PreviewSource } : {}) });
    win.dispatch('focus');
    return fetch;
  }
  const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
  const approve = () => {
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    win.dispatch('pointerdown', { pointerType: 'mouse' });
    document.querySelector('button.primary')?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  };
  const digests = () => vault.received.filter((m) => (m as { t?: string }).t === 'hana:approve-result').map((m) => (m as { digest: Uint8Array }).digest);

  beforeEach(() => {
    resetDom();
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
  });
  afterEach(() => {
    page?.stop();
    vi.useRealTimers();
  });

  it('the digest is the request’s, with the logos on and off, and nothing is fetched', () => {
    const msg = request({ to: USDC, data: send$(25_000_000n) });
    const want = approvalDigest({ id: msg.id, kind: msg.kind, chain: msg.chain, address: msg.address, parentOrigin: msg.parentOrigin, context: msg.context, bytes: msg.bytes } as unknown as ApprovalDigestInput);
    const art = { ...MARK_ART };
    try {
      for (const on of [true, false]) {
        if (!on) for (const n of Object.keys(art)) (MARK_ART as Record<string, string | null>)[n] = null;
        const fetch = start(ENV);
        send(msg);
        expect(document.querySelectorAll('.request img')).toHaveLength(on ? 2 : 0);
        approve();
        expect(digests()).toEqual([want]);
        expect(fetch).not.toHaveBeenCalled();
        page.stop();
        resetDom();
      }
    } finally {
      Object.assign(MARK_ART, art);
    }
  });

  it('a red line from the test run: every coin logo goes, for good, and the window’s card is otherwise the same', async () => {
    const FEE = 42_000_000_000_000n;
    const eth = 10n ** 17n;
    start(PREVIEW_ENV, {
      kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1000n, gasUsed: 42_000n, feePaidWei: FEE,
      deltas: [
        { asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE - eth },
        { asset: { kind: 'erc20', token: USDC.toLowerCase() }, before: 10n ** 12n, after: 10n ** 12n - 500_000_000n },
      ],
    } as unknown as PreviewRun);
    send(request({ value: `0x${eth.toString(16)}` }));
    expect(document.querySelector('.moves .tok > img')?.className).toBe('tok-mark mark-ethereum');
    const words = document.querySelector('.moves')?.textContent;
    await flush();
    expect(document.querySelector('.preview-line.more-leaving')).not.toBeNull();
    expect(document.querySelectorAll('.preview-row').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.tok > img')).toHaveLength(0);
    expect(document.querySelector('.moves')?.textContent).toBe(words);
    expect(document.querySelector('.net-plate > img')?.className).toBe('net-mark mark-base');
  });
});
