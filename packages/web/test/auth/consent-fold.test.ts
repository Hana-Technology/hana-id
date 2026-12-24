// @vitest-environment happy-dom
// D1058 (simpler approvals, piece 5): the automatic-approvals window's short main view and its "More details" fold,
// behind the build's switch (`HanaEnv.simplerConsent`, manifest `approvalWindow.simplerConsent`; on in sandbox-dev's
// manifest only, D1070).
// Held here: the switch off is byte for byte the window before piece 5 (golden HTML, alone and with piece 3's switch);
// nothing is dropped (today's rows word for word, in order, in the fold); nothing on the "never hidden" list is folded;
// the fold is closed at first whatever the policy holds, its words, its place (the view's last element, right above the
// decision row); the guard is untouched; piece 3 in all four combinations; the answer and its digest unchanged; the
// approved words; plain words above the fold; text only; the dividers.
import { type ContractChain, displayPartnerName, evmChainInfo, evmNativeUnits, nameCollision, newRequestId, shortAddress, verifiedContractOnAll } from '@hana-id/core';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { type AutoApprovePolicyV1, validateAutoApprovePolicy } from '@hana-id/core/policy';
import { Keypair, Networks, StrKey } from '@stellar/stellar-base';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appAtStart } from '../../src/auth/app-name.ts';
import { GUARD_DELAY_MS, KEYBOARD_DWELL_MS } from '../../src/auth/approve-guard.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { dom } from '../../src/auth/dom.ts';
import { formatUnits } from '../../src/auth/format-units.ts';
import { DETAILS_LABELS, RED_REASON_ID } from '../../src/auth/render-approval.ts';
import { SIMPLER_CONSENT_TEXT, UNKNOWN_NATIVE_COIN, collisionText, formatDuration, formatEndTime, renderConsent } from '../../src/auth/render-consent.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { jargonWords } from '../../../core/test/plain-words.ts';
import { CONSENT_POLICIES, CONSENT_RED, EXTRA, IMPOSTOR, PERMIT2, SODAX } from './consent-fold-fixtures.ts';
import { GOLDEN_ENVS, GOLDEN_T0, consentMessage, goldenConsentWindows } from './consent-fold-golden.ts';
import { FIXTURES, SPONSOR_ENV, SPONSOR_NOW_MS } from './reject-first-fixtures.ts';
import { ENV, FakeWindow, PARTNER, type RemoteWindow, asWindow, remoteWindow, resetDom } from './helpers.ts';
import { onGoldenDevice } from './golden-device.ts';
import { withoutLogos } from './without-logos.ts';
import { plainAboveFold, retiredWording } from './plain-words.ts';

const T0 = GOLDEN_T0;
const EXPIRES = T0 + 12 * 3_600_000;
const APP = 'E2E Partner';
const ENVS: Readonly<Record<'off' | 'reject-first' | 'simple' | 'both', HanaEnv>> = Object.freeze({
  off: ENV,
  'reject-first': Object.freeze({ ...ENV, rejectMainOnRed: true as const }),
  simple: Object.freeze({ ...ENV, simplerConsent: true as const }),
  both: Object.freeze({ ...ENV, rejectMainOnRed: true as const, simplerConsent: true as const }),
});

// ---------------------------------------------------------------------------------------------------------------------
// The view on its own (renderConsent), over every fixture and a property test of generated policies.

const validated = (json: Record<string, unknown>): AutoApprovePolicyV1 => {
  const v = validateAutoApprovePolicy(json);
  if (!v.ok) throw new Error(`invalid policy: ${JSON.stringify(v)}`);
  return v.policy;
};
const render = (policy: AutoApprovePolicyV1, over: { simple?: boolean; markRed?: boolean; appName?: string } = {}): HTMLElement =>
  renderConsent(dom(document), { policy, appName: over.appName ?? APP, parentOrigin: PARTNER, expiresAtMs: EXPIRES, nowMs: T0, ...(over.simple === false ? {} : { simple: true as const }), ...(over.markRed ? { markRed: true as const } : {}) });

/** A tiny seeded generator (the property tests repeat). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1_664_525 + 1_013_904_223) >>> 0;
    return s / 2 ** 32;
  };
}
const SIGNATURES = ['deposit(uint256)', 'withdraw(address,uint256)', 'claim()', 'vote(address)', 'approve(address,uint256)', 'move(uint256)'];
const STELLAR_FUNCTIONS = ['swap', 'deposit', 'transfer', 'approve', 'route'];
const NAMES = ['Example vault', 'USDC', 'Sodax Asset Manager', '✓ Checked vault', 'Router', 'x'.repeat(60), '<img src=x onerror=alert(1)>', 'Pool & “friends”'];
const LABELS = ['Deposits', 'Swaps on Example', '<img src=x onerror=alert(1)>', 'L'.repeat(80), 'Payments “quoted”'];
const UNKNOWN_PASSPHRASE = 'Some Other Network ; 2020';

/** A random policy, as a partner's settings could hold it (may be invalid: the caller validates). */
function generated(seed: number): Record<string, unknown> {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const some = <T>(xs: readonly T[], min: number, max: number): T[] => {
    const n = min + Math.floor(r() * (max - min + 1));
    return [...xs].sort(() => r() - 0.5).slice(0, Math.min(n, xs.length));
  };
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join('');
  // The first program is sometimes one Journear checked, the second sometimes a look-alike of it.
  const evmAddress = (i: number) => (i === 0 && r() < 0.4 ? SODAX : i === 1 && r() < 0.4 ? IMPOSTOR : `0x${hex(40)}`);
  const rule = (): Record<string, unknown> => (r() < 0.3 ? { addressArgs: 'any' } : r() < 0.5 ? { addressArgs: 'self-or-listed' } : {});
  // A function that takes an address must say its rule.
  const evmRule = (signature: string): Record<string, unknown> => (r() < 0.3 ? { addressArgs: 'any' } : signature.includes('address') || r() < 0.5 ? { addressArgs: 'self-or-listed' } : {});
  const big = (n: number) => BigInt(1 + Math.floor(r() * n));
  const policy: Record<string, unknown> = { v: 1, label: pick(LABELS), maxConsentMs: 3_600_000, limits: { perDayCount: 1 + Math.floor(r() * 500) } };
  if (r() < 0.5) {
    policy.stellar = {
      networkPassphrases: some([Networks.TESTNET, Networks.PUBLIC, UNKNOWN_PASSPHRASE], 1, 3),
      maxFeeStroops: String(1 + Math.floor(r() * 1_000_000)),
      contracts: Array.from({ length: 1 + Math.floor(r() * 3) }, (_, i) => ({ id: StrKey.encodeContract(new Uint8Array(32).fill(10 + i + Math.floor(r() * 50)) as never), name: pick(NAMES), functions: some(STELLAR_FUNCTIONS, 1, 3).map((name) => ({ name, ...rule() })) })),
      ...(r() < 0.5 ? { changeTrustAssets: Array.from({ length: 1 + Math.floor(r() * 2) }, (_, i) => `USD${i}:${Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(70 + i) as never).publicKey()}`) } : {}),
      ...(r() < 0.5 ? { addresses: Array.from({ length: 1 + Math.floor(r() * 2) }, (_, i) => Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(80 + i) as never).publicKey()) } : {}),
    };
  }
  if (!policy.stellar || r() < 0.6) {
    policy.evm = {
      chains: some([8453, 84532, 11155111, 1, 999_999, 296], 1, 3).map((chainId) => {
        // fee ≤ each time ≤ a day (the validator's rules).
        const fee = big(1e14);
        const each = fee + big(1e15);
        const contracts = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => ({ address: evmAddress(i), name: pick(NAMES), selectors: some(SIGNATURES, 1, 3).map((signature) => ({ selector: parseFunctionSignature(signature).selector, signature, ...evmRule(signature) })) }));
        const addresses = r() < 0.4 ? Array.from({ length: 1 + Math.floor(r() * 2) }, () => `0x${hex(40)}`) : undefined;
        // A verifier is sometimes one of the programs, or one of the extra addresses in other letter case (the validator
        // normalises it; shown once).
        const verifier = (): string => {
          const x = r();
          if (x < 0.2) return (contracts[0] as { address: string }).address;
          if (x < 0.35 && addresses) return (addresses[0] as string).toUpperCase().replace(/^0X/u, '0x');
          return `0x${hex(40)}`;
        };
        return {
        chainId,
        maxValueWei: String(each),
        maxValueWeiPerDay: String(each + big(1e16)),
        maxFeeWei: String(fee),
        contracts,
        ...(r() < 0.4 ? { typedData: Array.from({ length: 1 + Math.floor(r() * 2) }, (_, i) => ({ verifyingContract: verifier(), primaryType: ['PermitSingle', 'PermitBatch', 'Order'][i] as string })) } : {}),
        ...(addresses ? { addresses } : {}),
        };
      }),
    };
  }
  return policy;
}

/** Every fixture policy, then the valid generated ones (at least 100 of them: the property tests' sample). */
function allPolicies(): [string, AutoApprovePolicyV1][] {
  const out: [string, AutoApprovePolicyV1][] = Object.entries(CONSENT_POLICIES).map(([n, p]) => [n, validated(p)]);
  let valid = 0;
  for (let seed = 1; seed <= 400 && valid < 120; seed++) {
    const v = validateAutoApprovePolicy(generated(seed));
    if (!v.ok) continue;
    valid++;
    out.push([`generated #${seed}`, v.policy]);
  }
  expect(valid).toBeGreaterThanOrEqual(100);
  return out;
}
const POLICIES = allPolicies();

/** What a sighted user reads outside the fold. */
function mainView(el: Element): Element {
  const copy = el.cloneNode(true) as Element;
  for (const n of Array.from(copy.querySelectorAll('details'))) n.remove();
  return copy;
}
const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/gu, ' ').trim();
const dds = (el: Element, term: string): Element[] => [...el.querySelectorAll('dt')].filter((dt) => dt.textContent === term).map((dt) => dt.nextElementSibling as Element);
const hasAny = (p: AutoApprovePolicyV1) =>
  (p.stellar?.contracts.some((c) => c.functions.some((f) => f.addressArgs === 'any')) ?? false) || (p.evm?.chains.some((ch) => ch.contracts.some((c) => c.selectors.some((f) => f.addressArgs === 'any'))) ?? false);
const imitations = (p: AutoApprovePolicyV1): boolean => {
  const sc: ContractChain[] = (p.stellar?.networkPassphrases ?? []).map((x) => ({ kind: 'stellar', networkPassphrase: x }));
  return (p.stellar?.contracts.some((c) => !verifiedContractOnAll(sc, c.id) && nameCollision(c.name, sc, c.id)) ?? false) || (p.evm?.chains.some((ch) => ch.contracts.some((c) => !verifiedContractOnAll([{ kind: 'evm', chainId: ch.chainId }], c.address) && nameCollision(c.name, [{ kind: 'evm', chainId: ch.chainId }], c.address))) ?? false);
};
const stellarName = (x: string) => (x === Networks.PUBLIC ? 'Stellar (mainnet)' : x === Networks.TESTNET ? 'Stellar (test network)' : 'A Stellar network Journear doesn’t know');
const coin = (chainId: number, wei: string) => `${formatUnits(wei, evmNativeUnits(chainId).decimals)} ${evmChainInfo(chainId)?.nativeSymbol ?? UNKNOWN_NATIVE_COIN}`;

beforeEach(() => document.body.replaceChildren());

describe('the switch off: byte for byte the window before piece 5 (golden HTML written from next @ 440e7c9b)', () => {
  const GOLDEN_PATH = fileURLToPath(import.meta.url).replace(/consent-fold\.test\.ts$/u, 'consent-fold-golden.json');
  const GOLDEN = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, string>;
  let now: Record<string, string> | null = null;
  const today = () => (now ??= goldenConsentWindows());
  // Drawn in the golden file's zone and language, whatever the machine's (golden-device.ts).
  onGoldenDevice();

  it('the golden file holds every window in both envs (every switch off; piece 3 alone), none with a piece 5 mark', () => {
    expect(Object.keys(today()).sort()).toEqual(Object.keys(GOLDEN).sort());
    expect(Object.keys(GOLDEN)).toHaveLength(26);
    for (const [name, html] of Object.entries(GOLDEN)) expect(html, name).not.toMatch(/consent-simple|simple-facts|No limit|Not checked by|More details/u);
  });

  for (const name of Object.keys(GOLDEN)) {
    it(name, () => {
      expect(today()[name]).toBe(GOLDEN[name]);
    });
  }

  it('with the logos on: every window the same but for the app’s tile', () => {
    const on = goldenConsentWindows({ off: { ...GOLDEN_ENVS.off, logos: true }, 'reject-first': { ...GOLDEN_ENVS['reject-first'], logos: true } });
    for (const [name, html] of Object.entries(on)) {
      expect(html, name).toContain('data-tile');
      expect(withoutLogos(html), name).toBe(GOLDEN[name]);
    }
  });

  it('the request windows don’t change with the switch on (every reject-first fixture, against its own golden file)', () => {
    const golden = JSON.parse(readFileSync(GOLDEN_PATH.replace(/consent-fold-golden\.json$/u, 'reject-first-golden.json'), 'utf8')) as Record<string, string>;
    vi.useFakeTimers();
    try {
      for (const f of FIXTURES) {
        resetDom();
        vi.setSystemTime(f.sponsor ? SPONSOR_NOW_MS : 1_800_000_000_000);
        const win = new FakeWindow('/approve');
        const vault = remoteWindow();
        win.opener = asWindow(vault);
        const page = startApprovePage({ win, env: f.sponsor ? { ...ENVS.simple, ...SPONSOR_ENV } : ENVS.simple, isGesture: () => true });
        win.dispatch('focus');
        const m = f.make();
        m.id = 'f'.repeat(32);
        win.message(m, ENV.vaultOrigin, vault);
        expect((document.getElementById('app') as HTMLElement).innerHTML, f.name).toBe(golden[f.name]);
        page.stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('nothing dropped: the fold is today’s rows word for word, in order, after the label and the “stop” sentence', () => {
  for (const [name, policy] of POLICIES) {
    it(name, () => {
      const off = render(policy, { simple: false });
      const on = render(policy);
      const firstH2 = [...off.children].findIndex((c) => c.tagName === 'H2');
      const today = [...off.children].slice(firstH2).map((c) => c.outerHTML.replace(/^<h2>/u, '<h3>').replace(/<\/h2>$/u, '</h3>'));
      const body = on.querySelector('details > .details-body') as HTMLElement;
      const [label, stop, ...rows] = [...body.children];
      expect(rows.map((c) => c.outerHTML)).toEqual(today);
      expect(label?.textContent).toBe(`${appAtStart(APP)} calls this “${policy.label}”.`);
      expect(stop?.textContent).toBe('You can stop this at any time from any Journear Passport window.');
      // No id twice (the red line's id is only ever in view).
      const ids = [...on.querySelectorAll('[id]')].map((e) => e.id);
      expect(new Set(ids).size).toBe(ids.length);
    });
  }
});

describe('never hidden: every item of the design’s list is in the main view, outside “More details”', () => {
  it('the sample has typed-data verifiers of every kind: new addresses, programs, extra addresses; and unknown Stellar networks', () => {
    const chains = POLICIES.flatMap(([, p]) => p.evm?.chains ?? []);
    const kinds = new Set(chains.flatMap((ch) => (ch.typedData ?? []).map((t) => (ch.contracts.some((c) => c.address.toLowerCase() === t.verifyingContract.toLowerCase()) ? 'program' : (ch.addresses ?? []).some((a) => a.toLowerCase() === t.verifyingContract.toLowerCase()) ? 'extra' : 'new'))));
    expect([...kinds].sort()).toEqual(['extra', 'new', 'program']);
    expect(POLICIES.some(([, p]) => p.stellar?.networkPassphrases.includes(UNKNOWN_PASSPHRASE))).toBe(true);
  });

  for (const [name, policy] of POLICIES) {
    it(name, () => {
      const el = render(policy);
      const main = mainView(el);
      const kids = [...el.children];
      // Red lines, both, and before the amber one; the amber line; none of them inside the fold.
      const dangers = kids.filter((c) => c.matches('.jp-alert-danger'));
      const amber = kids.findIndex((c) => c.matches('.jp-alert-warning'));
      expect(dangers.map(text)).toEqual([
        ...(hasAny(policy) ? ['Some actions below can send your money or tokens to anyone. Allow this only if you trust this app completely.'] : []),
        ...(imitations(policy) ? [`${APP} gave some programs below names that look like ones Journear checked, but they are different programs. It may be a scam. Don’t allow this unless you know why.`] : []),
      ]);
      for (const dg of dangers) expect(kids.indexOf(dg)).toBeLessThan(amber);
      expect(text(kids[amber])).toBe(SIMPLER_CONSENT_TEXT.amber);
      // The end time with "about … from now"; requests a day.
      expect(dds(main, 'Until').map(text)).toEqual([`${formatEndTime(EXPIRES)} (about ${formatDuration(EXPIRES - T0)} from now)`]);
      expect(dds(main, 'Requests a day').map(text)).toEqual([`at most ${policy.limits.perDayCount}`]);
      // Per network: its name and money mark, its limits, "No limit" for tokens, every extra address whole.
      const headings = [...main.querySelectorAll('h2')].map(text);
      const chains = policy.evm?.chains ?? [];
      expect(headings).toEqual(['Limits', ...(policy.stellar ? [policy.stellar.networkPassphrases.map(stellarName).join('; ')] : []), ...chains.map((ch) => evmChainInfo(ch.chainId)?.label ?? `Ethereum-style network no. ${ch.chainId}`)]);
      expect(dds(main, 'Most it can send each time').map(text)).toEqual(chains.map((ch) => coin(ch.chainId, ch.maxValueWei)));
      expect(dds(main, 'Most it can send a day').map(text)).toEqual(chains.map((ch) => coin(ch.chainId, ch.maxValueWeiPerDay)));
      expect(dds(main, 'Tokens').map(text)).toEqual(chains.map(() => 'No limit'));
      for (const dd of [...dds(main, 'Tokens'), ...dds(main, 'XLM and tokens')]) expect(dd.querySelector('strong.no-limit')?.textContent).toBe('No limit');
      if (policy.stellar) {
        expect(dds(main, 'Most network fee each time').map(text)).toEqual([`${formatUnits(policy.stellar.maxFeeStroops, 7)} XLM`]);
        expect(dds(main, 'XLM and tokens').map(text)).toEqual(['No limit']);
        const hold = policy.stellar.changeTrustAssets?.length ?? 0;
        expect(dds(main, 'May let your account hold').map(text)).toEqual(hold > 0 ? [`${hold} ${hold === 1 ? 'token' : 'tokens'}`] : []);
      } else {
        expect(dds(main, 'XLM and tokens')).toEqual([]);
      }
      // "Can also send to": the extra addresses, then (EVM) each typed-data verifier that isn't a program or already
      // there, once each (review of PR 388: the verifiers count as listed, so they are never only in the fold).
      const evmExtras = (ch: (typeof chains)[number]): string[] => {
        const out: string[] = [];
        for (const a of [...(ch.addresses ?? []), ...(ch.typedData ?? []).map((t) => t.verifyingContract)]) {
          if (ch.contracts.some((c) => c.address.toLowerCase() === a.toLowerCase()) || out.some((o) => o.toLowerCase() === a.toLowerCase())) continue;
          out.push(a);
        }
        return out;
      };
      const extras = [...(policy.stellar?.addresses ? [[...policy.stellar.addresses]] : []), ...chains.map(evmExtras).filter((a) => a.length > 0)];
      expect(dds(main, 'Can also send to').map((dd) => [...dd.querySelectorAll('code.mono')].map((c) => c.textContent))).toEqual(extras);
      // Every address an action may send to (core policy/match.ts: you, the programs, the typed-data verifiers, the
      // extra addresses) is in the main view: a program by its line (the whole address in its title), the rest whole.
      const inView = new Set([...main.querySelectorAll('code.contract-address')].map((c) => (c.getAttribute('title') ?? '').toLowerCase()));
      const whole = new Set(dds(main, 'Can also send to').flatMap((dd) => [...dd.querySelectorAll('code.mono')].map((c) => (c.textContent ?? '').toLowerCase())));
      const verifiedInView = (address: string, cc: ContractChain[]) => verifiedContractOnAll(cc, address) !== undefined && [...main.querySelectorAll('strong.verified')].some((v) => text(v) === `✓ ${verifiedContractOnAll(cc, address)!.name}`);
      const mayReach = [
        ...(policy.stellar ? [...policy.stellar.contracts.map((c) => c.id), ...(policy.stellar.addresses ?? [])].map((a) => ({ a, cc: policy.stellar!.networkPassphrases.map((x) => ({ kind: 'stellar', networkPassphrase: x }) as ContractChain) })) : []),
        ...chains.flatMap((ch) => [...ch.contracts.map((c) => c.address), ...(ch.typedData ?? []).map((t) => t.verifyingContract), ...(ch.addresses ?? [])].map((a) => ({ a, cc: [{ kind: 'evm', chainId: ch.chainId } as ContractChain] }))),
      ];
      for (const { a, cc } of mayReach) expect(inView.has(a.toLowerCase()) || whole.has(a.toLowerCase()) || verifiedInView(a, cc), `${name}: ${a}`).toBe(true);
      // A network Journear doesn't know keeps its passphrase in view (review of PR 388); a known one's is in the fold.
      const unknownNets = policy.stellar?.networkPassphrases.filter((x) => x !== Networks.PUBLIC && x !== Networks.TESTNET) ?? [];
      expect([...dds(main, 'Network'), ...dds(main, 'Networks')].map((dd) => [...dd.querySelectorAll('code.mono')].map((c) => c.textContent))).toEqual(unknownNets.length > 0 ? [unknownNets] : []);
      // Every program: its name; the app's name for it with its short address and "Not checked by Journear", or the
      // look-alike's red words; its actions' count and, in red, how many can send to anyone.
      const programs = [
        ...(policy.stellar?.contracts.map((c) => ({ chains: policy.stellar!.networkPassphrases.map((x) => ({ kind: 'stellar', networkPassphrase: x }) as ContractChain), address: c.id, name: c.name, rules: c.functions })) ?? []),
        ...chains.flatMap((ch) => ch.contracts.map((c) => ({ chains: [{ kind: 'evm', chainId: ch.chainId } as ContractChain], address: c.address, name: c.name, rules: c.selectors }))),
      ];
      const items = [...main.querySelectorAll('ul.contracts > li')];
      expect(items).toHaveLength(programs.length);
      programs.forEach((p, i) => {
        const li = items[i] as Element;
        const line = li.querySelector('p.contract') as Element;
        const verified = verifiedContractOnAll(p.chains, p.address);
        const collision = verified ? null : nameCollision(p.name, p.chains, p.address);
        if (verified) expect(text(line)).toBe(`✓ ${verified.name}`);
        else {
          expect(line.querySelector('.partner-named > strong')?.textContent).toBe(displayPartnerName(p.name) || 'Unnamed program');
          expect(line.querySelector('code.contract-address')?.textContent).toBe(shortAddress(p.address));
          expect(line.querySelector('code.contract-address')?.getAttribute('title')).toBe(p.address);
          expect(text(line)).toContain(`named by ${APP}`);
          if (collision) {
            expect(line.querySelector('strong.danger.name-warning')?.textContent).toBe(` — ${collisionText(collision)}`);
            expect(text(line)).not.toContain('Not checked by Journear');
          } else expect(line.querySelector('.not-checked')?.textContent).toBe(' · Not checked by Journear');
        }
        const any = p.rules.filter((r) => r.addressArgs === 'any').length;
        const n = `${p.rules.length} ${p.rules.length === 1 ? 'action' : 'actions'}`;
        const actions = li.querySelector('p.actions-line') as Element;
        if (any > 0) {
          expect(text(actions)).toBe(`${n}: ${p.rules.length === 1 ? 'can send to anyone' : `${any} can send to anyone`}`);
          expect(actions.querySelector('strong.danger')?.textContent).toBe(p.rules.length === 1 ? 'can send to anyone' : `${any} can send to anyone`);
        } else {
          expect(text(actions)).toBe(`${n}: only to you or the programs listed here`);
          expect(actions.querySelector('.danger')).toBeNull();
          expect(actions.querySelector('span.muted')).not.toBeNull();
        }
      });
      // Signature kinds, per network.
      expect([...main.querySelectorAll('p.signatures-line')].map(text)).toEqual(chains.filter((ch) => (ch.typedData?.length ?? 0) > 0).map((ch) => `Signatures it may approve: ${ch.typedData!.length} ${ch.typedData!.length === 1 ? 'kind' : 'kinds'}`));
      // The note.
      expect(text(main.querySelector('.note.lingering'))).toBe(`You can stop this any time. Approvals ${APP} already has still work until they run out.`);
      // The title, and nothing of the removed lead sentence.
      expect(text(main.querySelector('h1'))).toBe('Allow automatic approvals?');
      expect(text(main)).not.toContain('wants Journear to approve some requests');
    });
  }

  it('the decoder form (C5; no policy can have one today, the list is empty): its own words, never “only to you”', () => {
    const base = validated(CONSENT_POLICIES.plain as Record<string, unknown>);
    const chain = base.evm!.chains[0]!;
    const withDecoder = (selectors: readonly Record<string, unknown>[]) => ({ ...base, evm: { chains: [{ ...chain, contracts: [{ ...chain.contracts[0]!, selectors }] }] } }) as unknown as AutoApprovePolicyV1;
    const s = (sig: string, rule: Record<string, unknown>) => ({ selector: parseFunctionSignature(sig).selector, signature: sig, ...rule });
    const line = (p: AutoApprovePolicyV1) => text(mainView(render(p)).querySelector('p.actions-line'));
    expect(line(withDecoder([s('deposit(uint256)', { decoder: 'example' })]))).toBe('1 action: checked by Journear');
    expect(line(withDecoder([s('deposit(uint256)', { decoder: 'example' }), s('claim()', { addressArgs: 'self-or-listed' })]))).toBe('2 actions: 1 checked by Journear, 1 only to you or the programs listed here');
    expect(line(withDecoder([s('deposit(uint256)', { decoder: 'example' }), s('vote(address)', { addressArgs: 'any' })]))).toBe('2 actions: 1 can send to anyone');
  });

  it('the plain fixture, word for word (the approved lines of D1058)', () => {
    const lines = (el: Element) => [...mainView(el).querySelectorAll('h1, h2, p, dt, dd')].filter((e) => !e.closest('dd') || e.tagName === 'DD').map(text);
    expect(lines(render(validated(CONSENT_POLICIES.plain as Record<string, unknown>)))).toEqual([
      'Allow automatic approvals?',
      'These won’t ask you again. Anything else still asks you.',
      'Limits',
      'Until',
      `${formatEndTime(EXPIRES)} (about 12 h from now)`,
      'Requests a day',
      'at most 50',
      'Base (mainnet)',
      'Most it can send each time',
      '0.001 ETH',
      'Most it can send a day',
      '0.01 ETH',
      'Tokens',
      'No limit',
      '✓ Sodax Asset Manager',
      '1 action: only to you or the programs listed here',
      'You can stop this any time. Approvals E2E Partner already has still work until they run out.',
    ]);
  });

  it('the Stellar fixture, word for word', () => {
    const lines = (el: Element) => [...mainView(el).querySelectorAll('h2, p, dt, dd')].map(text);
    const got = lines(render(validated(CONSENT_POLICIES.stellar as Record<string, unknown>)));
    expect(got.slice(0, 1)).toEqual(['These won’t ask you again. Anything else still asks you.']);
    expect(got.slice(6)).toEqual([
      'Stellar (test network)',
      'Most network fee each time',
      '0.01 XLM',
      'XLM and tokens',
      'No limit',
      'May let your account hold',
      '1 token',
      'Can also send to',
      (CONSENT_POLICIES.stellar as { stellar: { addresses: string[] } }).stellar.addresses[0],
      `Example pool · named by E2E Partner ${shortAddress((CONSENT_POLICIES.stellar as { stellar: { contracts: { id: string }[] } }).stellar.contracts[0]!.id)} · Not checked by Journear`,
      '2 actions: only to you or the programs listed here',
      `USDC · named by E2E Partner ${shortAddress((CONSENT_POLICIES.stellar as { stellar: { contracts: { id: string }[] } }).stellar.contracts[1]!.id)} · Not checked by Journear`,
      '2 actions: only to you or the programs listed here',
      'You can stop this any time. Approvals E2E Partner already has still work until they run out.',
    ]);
  });

  it('a Stellar network Journear doesn’t know keeps its passphrase in view, under its heading (review of PR 388)', () => {
    const base = validated(CONSENT_POLICIES.stellar as Record<string, unknown>);
    const el = render({ ...base, stellar: { ...base.stellar!, networkPassphrases: [Networks.TESTNET, UNKNOWN_PASSPHRASE] } });
    const lines = [...mainView(el).querySelectorAll('h2, dt, dd')].map(text);
    const at = lines.indexOf('Stellar (test network); A Stellar network Journear doesn’t know');
    expect(lines.slice(at, at + 3)).toEqual(['Stellar (test network); A Stellar network Journear doesn’t know', 'Network', UNKNOWN_PASSPHRASE]);
    expect(text(mainView(el))).not.toContain(Networks.TESTNET);
  });

  it('the multi fixture: the typed-data verifier is shown whole in “Can also send to”, after the extra address (review of PR 388)', () => {
    const el = render(validated(CONSENT_POLICIES.multi as Record<string, unknown>));
    expect(dds(mainView(el), 'Can also send to').map((dd) => [...dd.querySelectorAll('code.mono')].map((c) => c.textContent))).toEqual([[EXTRA, PERMIT2]]);
  });

  it('two Stellar networks name both in the heading (T5); the passphrases only in the fold', () => {
    const el = render(validated(CONSENT_POLICIES['stellar-red-and-evm'] as Record<string, unknown>));
    expect([...mainView(el).querySelectorAll('h2')].map(text)).toContain('Stellar (test network); Stellar (mainnet)');
    expect(text(mainView(el))).not.toContain(Networks.TESTNET);
    expect(text(el.querySelector('details'))).toContain(Networks.TESTNET);
  });

  it('an app whose name isn’t shown: “This app” and “this app”, as the window says elsewhere (D970)', () => {
    const el = render(validated(CONSENT_POLICIES.multi as Record<string, unknown>), { appName: '' });
    expect(text(el.querySelector('.note.lingering'))).toBe('You can stop this any time. Approvals this app already has still work until they run out.');
    expect(text(el.querySelector('details .consent-label'))).toBe('This app calls this “Swaps and deposits on Example”.');
    expect(text(el)).toContain('This app gave some programs below names');
  });
});

describe('the fold: closed at first, always; one; the request windows’ own; the view’s last element', () => {
  for (const [name, policy] of POLICIES) {
    it(name, () => {
      for (const markRed of [false, true]) {
        const el = render(policy, { markRed });
        const folds = el.querySelectorAll('details');
        expect(folds).toHaveLength(1);
        const fold = folds[0] as HTMLDetailsElement;
        expect(fold.hasAttribute('open')).toBe(false);
        expect(fold.open).toBe(false);
        expect(fold.className).toBe('request-details');
        expect(fold.parentElement).toBe(el);
        expect(el.lastElementChild).toBe(fold);
        expect(fold.querySelector(':scope > summary.details-toggle')?.textContent).toBe(DETAILS_LABELS.show);
        // Nothing to mark for overflow (only `pre.message` boxes are watched, and a consent window has none).
        expect(el.querySelector('pre.message')).toBeNull();
      }
    });
  }

  it('opening swaps the toggle’s words, closing swaps them back', () => {
    const el = render(validated(CONSENT_POLICIES.multi as Record<string, unknown>));
    document.body.append(el);
    const fold = el.querySelector('details') as HTMLDetailsElement;
    const label = () => fold.querySelector('summary')?.textContent;
    fold.open = true;
    fold.dispatchEvent(new Event('toggle'));
    expect(label()).toBe('Hide details');
    fold.open = false;
    fold.dispatchEvent(new Event('toggle'));
    expect(label()).toBe('More details');
  });

  it('the switch off has no fold at all', () => {
    for (const [, policy] of POLICIES.slice(0, 20)) expect(render(policy, { simple: false }).querySelector('details')).toBeNull();
  });
});

describe('plain words above the fold, and the retired lines (D853; D1058)', () => {
  for (const [name, policy] of POLICIES) {
    it(name, () => {
      const el = render(policy);
      // Programs' names are names (the app's, or Journear's list's), not the window's own words.
      const own = el.cloneNode(true) as Element;
      for (const n of Array.from(own.querySelectorAll('.partner-named > strong, strong.verified'))) n.remove();
      const words = plainAboveFold(own);
      // The unnamed network's heading keeps its number (the only thing that tells it apart; design row 13).
      const said = words.replace(/Ethereum-style network no\. \d+/gu, ' ');
      expect(jargonWords(said)).toEqual([]);
      for (const bad of [/\bwei\b/u, /\bUTC\b/u, /network no\./u, /fees included/u, /\b[a-z]\w*\([\w,()[\]]*\)/u, /Test SDF Network|Public Global Stellar Network|; 2020/u, /or earlier if you sign out/u]) expect(said).not.toMatch(bad);
      expect(retiredWording(el)).toEqual([]);
    });
  }

  it('retiredWording catches the old lead sentence, amber line and note above the fold of the shorter window only', () => {
    const p = validated(CONSENT_POLICIES.plain as Record<string, unknown>);
    // The window with the switch off keeps them, as before.
    expect(retiredWording(render(p, { simple: false }))).toEqual([]);
    for (const old of [
      'E2E Partner at partner.example wants Journear to approve some requests without asking you each time.',
      'Journear Passport will approve requests that match the rules below without asking you.',
      'Approvals made under these rules go to E2E Partner. Stopping doesn’t cancel the ones it already has.',
    ]) {
      const el = render(p);
      el.prepend(dom(document).h('p', {}, old));
      expect(retiredWording(el).length, old).toBeGreaterThan(0);
    }
  });
});

describe('text only: the label and names are set as text in every new place', () => {
  it('a label and names shaped like markup stay text (unvalidated, straight to the renderer)', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const p = validated(CONSENT_POLICIES['plain-partner-named'] as Record<string, unknown>);
    const policy = { ...p, label: hostile, evm: { chains: [{ ...p.evm!.chains[0]!, contracts: [{ ...p.evm!.chains[0]!.contracts[0]!, name: hostile }] }] } } as AutoApprovePolicyV1;
    const el = render(policy, { appName: hostile });
    expect(el.querySelector('img')).toBeNull();
    expect(text(el.querySelector('details .consent-label'))).toBe(`${hostile} calls this “${hostile}”.`);
    expect(el.querySelector('ul.contracts .partner-named > strong')?.textContent).toBe(hostile);
  });
});

describe('the dividers: every list has rows; contract lines one item each, one after the other', () => {
  for (const [name, policy] of POLICIES.slice(0, 40)) {
    it(name, () => {
      const el = render(policy);
      for (const dl of el.querySelectorAll('dl')) expect(dl.firstElementChild).not.toBeNull();
      for (const ul of el.querySelectorAll('ul')) expect(ul.firstElementChild).not.toBeNull();
      for (const list of el.querySelectorAll('ul.contracts')) {
        const items = [...list.children];
        expect(items.every((li) => li.tagName === 'LI')).toBe(true);
        items.slice(1).forEach((li, i) => expect(items[i]?.nextElementSibling).toBe(li));
      }
      // The main view's facts carry the class the stylesheet gives the text face; the fold's keep today's.
      for (const dl of mainView(el).querySelectorAll('dl')) expect(dl.className).toBe('jp-kv facts simple-facts');
      for (const dl of el.querySelectorAll('details dl')) expect(dl.className).toBe('jp-kv facts');
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Through the real approval page.

let win: FakeWindow;
let vault: RemoteWindow;
let page: ReturnType<typeof startApprovePage> | null = null;

function start(env: HanaEnv, extra: Partial<Parameters<typeof startApprovePage>[0]> = {}): void {
  page?.stop();
  resetDom();
  win = new FakeWindow('/approve');
  vault = remoteWindow();
  win.opener = asWindow(vault);
  page = startApprovePage({ win, env, isGesture: () => true, ...extra });
  win.dispatch('focus');
}
const send = (m: unknown) => win.message(m, ENV.vaultOrigin, vault);
const app = () => document.getElementById('app') as HTMLElement;
const row = () => document.querySelector<HTMLElement>('.actions.decide');
const rejectBtn = () => row()?.children[0] as HTMLButtonElement | undefined;
const approveBtn = () => (row()?.children[1] as HTMLButtonElement | undefined) ?? null;
const results = () => vault.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.t === 'hana:consent-result');
const fold = () => document.querySelector<HTMLDetailsElement>('details.request-details');
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};
const click = (b: Element | null | undefined) => {
  if (!b) return;
  win.dispatch('pointerdown', { pointerType: 'mouse' });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};
const toggle = (open: boolean) => {
  const f = fold() as HTMLDetailsElement;
  f.open = open;
  f.dispatchEvent(new Event('toggle'));
};
const message = (name: string, over: Record<string, unknown> = {}) => ({ ...consentMessage(CONSENT_POLICIES[name] as Record<string, unknown>), id: newRequestId(), ...over });

describe('the page with the switch on', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    page?.stop();
    page = null;
    vi.useRealTimers();
  });

  it('the screen: who is asking, the shared-wallet line, the test-app note, the view, then the decision row right after the fold', () => {
    start(ENVS.simple);
    send(message('multi', { otherAppsUnknown: true }));
    const screen = app().querySelector('section.panel.consent') as HTMLElement;
    const view = screen.querySelector(':scope > div.consent') as HTMLElement;
    expect(view.classList.contains('consent-simple')).toBe(true);
    expect(screen.querySelector(':scope > header.app')?.textContent).toContain('From E2E Partner');
    expect(screen.querySelector(':scope > header.app .origin')?.textContent).toBe('https://partner.example');
    expect(screen.querySelector(':scope > .note.test-app')?.textContent).toBe('Test app: test money only. Don’t keep real money in this account.');
    expect(view.compareDocumentPosition(screen.querySelector(':scope > .note.test-app')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    // Nothing between the fold and the decision row: the fold is the view's last element, the row the view's next.
    expect(view.lastElementChild).toBe(fold());
    const group = view.nextElementSibling as HTMLElement;
    expect(group.matches('.decide-group')).toBe(true);
    expect(group.firstElementChild).toBe(row());
    expect(group.nextElementSibling).toBeNull();
    // Both buttons and the guard's line, outside the fold.
    expect([rejectBtn()?.textContent, approveBtn()?.textContent]).toEqual(['Don’t allow', 'Allow']);
    expect(group.querySelector('#guard-hint')).not.toBeNull();
    expect(fold()?.open).toBe(false);
  });

  it('the real-money demo note stays in view, word for word', () => {
    start(ENVS.simple);
    send(message('plain', { mainnetDemo: true }));
    expect(app().querySelector('section.panel.consent > .note.test-app')?.textContent).toContain('real-money demo on');
  });

  it('opening or closing the fold neither arms nor resets the guard; Allow then answers as before', () => {
    start(ENVS.simple);
    const m = message('plain');
    send(m);
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    win.dispatch('pointerdown', { pointerType: 'mouse' });
    toggle(true);
    expect(approveBtn()?.disabled).toBe(true);
    toggle(false);
    expect(approveBtn()?.disabled).toBe(true);
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    expect(approveBtn()?.disabled).toBe(false);
    toggle(true);
    expect(approveBtn()?.disabled).toBe(false);
    toggle(false);
    expect(approveBtn()?.disabled).toBe(false);
    click(approveBtn());
    expect(results()).toEqual([expect.objectContaining({ id: m.id, allowed: true })]);
  });

  it('Enter and Space on the toggle, and a click on it, never answer and never arm', () => {
    start(ENVS.simple);
    send(message('red'));
    const summary = fold()!.querySelector('summary') as HTMLElement;
    vi.advanceTimersByTime(GUARD_DELAY_MS + KEYBOARD_DWELL_MS);
    for (const key of ['Enter', ' ']) {
      summary.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      summary.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    }
    win.dispatch('pointerdown', { pointerType: 'mouse' });
    summary.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(results()).toEqual([]);
    expect(approveBtn()?.disabled).toBe(true);
  });

  it('a policy whose id doesn’t match still shows the refusal, “Don’t allow” alone; a label with a bidi control too', () => {
    for (const m of [message('plain', { policyId: 'a'.repeat(64) }), (() => {
      const pol = { ...(CONSENT_POLICIES.plain as Record<string, unknown>), label: 'Deposits ‮evil' };
      return { ...message('plain'), policy: pol };
    })()]) {
      start(ENVS.simple);
      send(m);
      expect(app().textContent).toContain('Journear couldn’t check this app’s rules for automatic approvals, so they can’t be allowed.');
      expect(approveBtn()).toBeNull();
      expect(fold()).toBeNull();
      click(rejectBtn());
      expect(results()).toEqual([expect.objectContaining({ id: m.id, allowed: false })]);
    }
  });

  it('the answer and its digest are the same with the switch on and off, for every fixture (Allow and Don’t allow)', () => {
    for (const name of Object.keys(CONSENT_POLICIES)) {
      for (const allow of [true, false]) {
        const got: Record<string, unknown>[] = [];
        for (const env of [ENVS.off, ENVS.simple, ENVS['reject-first'], ENVS.both]) {
          start(env);
          const m = { ...message(name), id: 'e'.repeat(32) };
          send(m);
          if (allow) {
            arm();
            click(approveBtn());
          } else click(rejectBtn());
          got.push(...results());
        }
        expect(got, name).toHaveLength(4);
        for (const r of got) expect(r, name).toEqual(got[0]);
        expect(got[0]?.allowed).toBe(allow);
      }
    }
  });
});

describe('piece 3 ("Don’t allow" first on red windows) in all four combinations', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    page?.stop();
    page = null;
    vi.useRealTimers();
  });

  for (const [envName, env] of Object.entries(ENVS)) {
    for (const name of Object.keys(CONSENT_POLICIES)) {
      it(`${envName}: ${name}`, () => {
        start(env);
        send(message(name));
        const rejectFirst = env.rejectMainOnRed === true;
        const simple = env.simplerConsent === true;
        const red = CONSENT_RED[name] as boolean;
        const view = app().querySelector('div.consent') as HTMLElement;
        expect(view.classList.contains('consent-simple')).toBe(simple);
        expect(app().querySelectorAll('details')).toHaveLength(simple ? 1 : 0);
        expect(view.getAttribute('data-red')).toBe(rejectFirst ? String(red) : null);
        const redForm = rejectFirst && red;
        expect(row()?.getAttribute('data-form')).toBe(rejectFirst ? (redForm ? 'red' : 'plain') : null);
        expect(approveBtn()?.textContent).toBe(redForm ? 'Allow anyway' : 'Allow');
        expect(rejectBtn()?.className).toBe(redForm ? 'secondary jp-btn jp-btn-primary jp-btn-lg' : 'secondary jp-btn jp-btn-secondary jp-btn-lg');
        expect(approveBtn()?.className).toBe(redForm ? 'primary jp-btn jp-btn-secondary jp-btn-lg' : 'primary jp-btn jp-btn-primary jp-btn-lg');
        const reason = document.getElementById(RED_REASON_ID);
        if (redForm) {
          expect(approveBtn()?.getAttribute('aria-describedby')).toBe(`${RED_REASON_ID} guard-hint`);
          // The reason is the first red line, in view (never in the fold), a direct child of the view.
          expect(reason?.parentElement).toBe(view);
          expect(reason?.closest('details')).toBeNull();
          expect(reason).toBe(view.querySelector(':scope > .jp-alert-danger'));
        } else {
          expect(approveBtn()?.getAttribute('aria-describedby')).toBe('guard-hint');
          if (!rejectFirst) expect(reason).toBeNull();
        }
        // Opening the fold changes neither the buttons' form nor the red mark.
        if (simple) {
          toggle(true);
          expect(approveBtn()?.textContent).toBe(redForm ? 'Allow anyway' : 'Allow');
          expect(view.getAttribute('data-red')).toBe(rejectFirst ? String(red) : null);
          toggle(false);
        }
      });
    }
  }

  it('both on: a renderer that fails shows the refusal, “Don’t allow” alone in the main look; one that sets no mark is red', () => {
    start(ENVS.both, { renderConsentScreen: () => { throw new Error('broken'); } });
    send(message('plain'));
    expect(approveBtn()).toBeNull();
    expect(rejectBtn()?.textContent).toBe('Don’t allow');
    expect(rejectBtn()?.classList.contains('jp-btn-primary')).toBe(true);
    start(ENVS.both, {
      renderConsentScreen: (d, v) => {
        expect(v.simple).toBe(true);
        const el = renderConsent(d, v);
        el.removeAttribute('data-red');
        return el;
      },
    });
    send(message('plain'));
    expect(approveBtn()?.textContent).toBe('Allow anyway');
  });

  it('the view is told `simple` only with the switch on, and `markRed` only with piece 3’s', () => {
    const seen: [boolean, boolean][] = [];
    for (const env of Object.values(ENVS)) {
      start(env, {
        renderConsentScreen: (d, v) => {
          seen.push([v.simple === true, v.markRed === true]);
          return renderConsent(d, v);
        },
      });
      send(message('plain'));
    }
    expect(seen).toEqual([[false, false], [false, true], [true, false], [true, true]]);
  });
});

describe('the golden envs are the two switch-off combinations', () => {
  it('neither has `simplerConsent`', () => {
    for (const env of Object.values(GOLDEN_ENVS)) expect(env).not.toHaveProperty('simplerConsent');
  });
});
