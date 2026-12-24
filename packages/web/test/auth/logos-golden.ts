// The proof that `approvalWindow.logos` off changes nothing, and on is what was built: every kind of window the logos
// touched, drawn as HTML. The golden file `logos-golden.json` holds each one twice, both written by this very function
// running over older code, so it imports nothing the switch added:
// - `off`: the code just before the logos (`next` @ 0be17fb8a);
// - `on`: the code with the logos and no switch (`next` @ d572540be), the pictures' own data left out.
// logos-switch.test.ts compares today's pages with it, the switch off and on.
//
// To write it again (only ever from those two commits): check each out in a worktree of its own, copy this file there and
// run a test that writes `await logosWindows()` (`logosWindows({ logos: true })` for `on`), on the golden device.
import { evmTxSigningPayload, parseEvmTxRequest, relayIdFor, sessionNonce } from '@hana-id/core';
import { type DecodedApproval, decodeApprovalRequest, parseFunctionSignature } from '@hana-id/core/decode';
import type { PreviewRun, PreviewSource } from '@hana-id/core/evm-preview';
import { Asset, Operation, type xdr } from '@stellar/stellar-base';
import { vi } from 'vitest';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import { dom } from '../../src/auth/dom.ts';
import { startEmailPage } from '../../src/auth/email-page.ts';
import { EMAIL_ENTRY_PREFIX } from '../../src/auth/email-storage.ts';
import { startExportPage } from '../../src/auth/export-page.ts';
import { startHomePage } from '../../src/auth/home-page.ts';
import { startLoginPage } from '../../src/auth/login-page.ts';
import { storeLoginEntry } from '../../src/auth/login-storage.ts';
import { windowPreview } from '../../src/auth/preview/window-preview.ts';
import { renderApproval } from '../../src/auth/render-approval.ts';
import { startSharePage } from '../../src/auth/share-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { NEAR_USER, functionCall, nearTxBytes, transfer } from '../../../core/test/near-fixtures.ts';
import { OTHER as STELLAR_OTHER, PASSPHRASE, USDC as LOOKALIKE_USDC, USER as STELLAR_USER, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { CONSENT_POLICIES } from './consent-fold-fixtures.ts';
import { consentMessage } from './consent-fold-golden.ts';
import { CLIENT_ID, ENV, FakeWindow, PARTNER, PK, asWindow, flush, remoteWindow, resetDom, vaultAcks } from './helpers.ts';

const T0 = 1_800_000_000_000;
const FILES = 'https://files.hana.test';
const LOGO = `${FILES}/logos/app_abc/${'0e'.repeat(32)}.png`;
const VAULT_FRAME = `hana-vault-${'ab'.repeat(16)}`;
const FRAMED = { frame: { top: 'https://coffeeclub.example' } };
const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TO = '0x4444444444444444444444444444444444444444';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, amount: bigint) => `${parseFunctionSignature(sig).selector}${word(TO)}${word(amount)}`;
const send = (amount: bigint) => call('transfer(address,uint256)', amount);
const allow = (amount: bigint) => call('approve(address,uint256)', amount);
const NO_LIMIT = 2n ** 256n - 1n;

const evm = (chainId: number, over: Record<string, string>) => ({
  kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId },
  bytes: evmTxSigningPayload(parseEvmTxRequest({ chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x30d40', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: TO, value: '0x0', data: '0x', ...over })),
});
const stellar = (ops: xdr.Operation[]) => ({ kind: 'stellar_tx', chain: 'stellar', address: STELLAR_USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes(ops) });
const near = (actions: Parameters<typeof nearTxBytes>[0], receiver: string) => ({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes(actions, { receiver }) });

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_USDT = '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2';
const SONIC_WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b';
const SONIC_WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38';

/** The requests drawn, by name: official, bridged and wrapped coins, networks' own coins, red windows, unlisted tokens. */
const REQUESTS: Record<string, () => ReturnType<typeof evm> | ReturnType<typeof stellar> | ReturnType<typeof near>> = {
  'USDC on Base': () => evm(8453, { to: BASE_USDC, data: send(25_000_000n) }),
  'bridged USDT on Base': () => evm(8453, { to: BASE_USDT, data: send(1_234_567_890_000n) }),
  'bridged USDT on Base, a permission': () => evm(8453, { to: BASE_USDT, data: allow(5_000_000n) }),
  'bridged USDT on Base, no limit (red)': () => evm(8453, { to: BASE_USDT, data: allow(NO_LIMIT) }),
  'WETH on Sonic': () => evm(146, { to: SONIC_WETH, data: send(10n ** 18n) }),
  'wS on Sonic, a permission': () => evm(146, { to: SONIC_WS, data: allow(10n ** 18n) }),
  'S on Sonic': () => evm(146, { value: '0xde0b6b3a7640000' }),
  'ETH on Ethereum': () => evm(1, { value: '0xde0b6b3a7640000' }),
  'an unlisted token on Base': () => evm(8453, { to: '0x1111111111111111111111111111111111111111', data: send(5n) }),
  'XLM': () => stellar([Operation.payment({ destination: STELLAR_OTHER, asset: Asset.native(), amount: '1' })]),
  'a look-alike USDC on Stellar': () => stellar([Operation.payment({ destination: STELLAR_OTHER, asset: LOOKALIKE_USDC, amount: '5' })]),
  'NEAR': () => near([transfer(10n ** 24n)], 'bob.testnet'),
  'wrapped NEAR': () => near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '2500000000000000000000000' }, 30_000_000_000_000n, 1n)], 'wrap.testnet'),
};

const SESSION = { signer: ENV.signer, scopeId: 's1', sessionPublicKey: new Uint8Array(32).fill(1), expiresAtMs: T0 + 600_000, keyIndex: 0, maxUses: 1, salt: new Uint8Array(32).fill(2) };
const authParams = (over: Record<string, unknown> = {}) => ({
  v: 1, t: 'hana:auth-params', pk: PK, appName: 'Partner App', parentOrigin: PARTNER, clientId: CLIENT_ID, mode: 'shared',
  ...structuredClone(SESSION), nonce: sessionNonce(SESSION), relayId: relayIdFor(new Uint8Array(32).fill(3)), relayKey: new Uint8Array(32).fill(3), methods: ['google', 'email'], ...over,
});

const html = (): string => (document.getElementById('app') as HTMLElement).innerHTML;
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await flush();
};

/** Every window, by name, with `over` on top of the test env. The pictures' data is left out: marks.test.ts holds it. */
export async function logosWindows(over: Record<string, unknown> = {}): Promise<Record<string, string>> {
  const env = { ...ENV, emailIssuerUrl: 'https://issuer.hana.test', emailIss: 'https://issuer.hana.test', filesOrigin: FILES, ...over } as HanaEnv;
  const out: Record<string, string> = {};
  const opened = (path: string, search = '') => {
    resetDom();
    window.localStorage.clear();
    const win = new FakeWindow(path, search);
    const vault = remoteWindow();
    win.opener = asWindow(vault);
    return { win, vault };
  };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(T0);
  try {
    const approve = (name: string, msg: Record<string, unknown>) => {
      const { win, vault } = opened('/approve');
      const page = startApprovePage({ win, env, isGesture: () => true, now: () => T0 });
      win.dispatch('focus');
      win.message(msg, ENV.vaultOrigin, vault);
      out[name] = html();
      page.stop();
    };
    for (const [name, make] of Object.entries(REQUESTS))
      approve(`request: ${name}`, { v: 1, t: 'hana:approve-request', id: 'f'.repeat(32), appName: 'Partner App', parentOrigin: PARTNER, ...make(), position: 1, queued: 1, ...(name === 'USDC on Base' ? { logoUrl: LOGO } : {}) });
    const plain = CONSENT_POLICIES.plain as Record<string, unknown>;
    for (const [name, o] of Object.entries({ 'a logo': { logoUrl: LOGO }, 'no logo': {}, 'no logo, framed': FRAMED, 'a name not shown': { appName: `0x${'ab'.repeat(20)}` } })) {
      approve(`automatic approvals: ${name}`, consentMessage(plain, o));

      const share = opened('/share-email', '?from=vault');
      startSharePage({ win: share.win, env, api: { emailPreview: async () => 'ada@example.com' }, isGesture: () => true, now: () => T0 });
      share.win.message(
        {
          v: 1, t: 'hana:email-share-request', pk: PK, appName: 'Partner App', parentOrigin: PARTNER, ownGoogleClient: false, state: 'not_asked', sealedEmail: `se1.${'A'.repeat(60)}`,
          proof: { sessionPublicKey: new Uint8Array(32).fill(1), issuedAtMs: T0, nonce: new Uint8Array(16).fill(2), signature: new Uint8Array(64).fill(3) }, ...o,
        },
        ENV.vaultOrigin,
        share.vault,
      );
      await settle();
      out[`email sharing: ${name}`] = html();

      const login = opened('/login', '?from=vault');
      vaultAcks(login.vault, login.win);
      startLoginPage({ win: login.win, env, now: () => T0 });
      login.win.message(authParams(o), ENV.vaultOrigin, login.vault);
      await settle();
      out[`sign-in: ${name}`] = html();

      const relayId = relayIdFor(new Uint8Array(32).fill(3));
      const email = opened('/login/email');
      email.win.location.hash = `#${relayId}`;
      vaultAcks(email.vault, email.win);
      storeLoginEntry(email.win.sessionStorage, relayId, new Uint8Array(32).fill(3), T0);
      const b64 = (n: number) => Buffer.from(new Uint8Array(32).fill(n)).toString('base64url');
      email.win.sessionStorage.setItem(
        EMAIL_ENTRY_PREFIX + relayId,
        JSON.stringify({ v: 1, createdAt: T0, c: { pk: PK, appName: 'Partner App', parentOrigin: PARTNER, scopeId: 's1', sessionPublicKey: b64(1), expiresAtMs: T0 + 600_000, salt: b64(2), keyIndex: 0, maxUses: 1, nonce: 'n'.repeat(43), clientId: CLIENT_ID, methods: ['google', 'email'], emailHint: null, opener: 'vault', vaultFrame: null, challengeId: null, ...o } }),
      );
      startEmailPage({ win: email.win, env, issuer: {} as never, api: {} as never, tickets: window.localStorage, now: () => T0, setTimeout: () => 0, clearTimeout: () => {} });
      await settle();
      out[`email sign-in: ${name}`] = html();

      const exporting = opened('/export');
      const { appName = 'Partner App' } = o as { appName?: string };
      startExportPage({
        win: exporting.win, env, sleep: async () => {}, isGesture: () => true, clipboard: null, hasFocus: () => true, guardNow: () => T0, jwks: async () => null,
        api: { getApp: async () => ({ scopeId: 's1', signer: ENV.signer, google: { clientId: CLIENT_ID, mode: 'shared' }, name: appName, serverTimeMs: T0, requestId: 'r' }) } as never,
        near: { getSession: async () => null, txOutcome: async () => null, view: async () => null, independent: () => null } as never,
      });
      exporting.win.message({ v: 1, t: 'hana:export-context', pk: PK, appName: 'Partner App', parentOrigin: PARTNER, scopeId: 's1', signer: ENV.signer, keyIndex: 0, chain: 'stellar', address: STELLAR_USER, ...o }, ENV.vaultOrigin, exporting.vault);
      await settle();
      out[`key export: ${name}`] = html();
    }

    // A test run's own card, with a bridged coin arriving and one allowed.
    resetDom();
    const d = dom(document);
    const asked = evm(8453, { to: TO, value: '0x38d7ea4c68000', data: '0x12345678' });
    const decoded: DecodedApproval = decodeApprovalRequest(asked as never);
    const fee = 42_000_000_000_000n;
    const run = {
      kind: 'ok', items: [], counts: [], baseBlock: 1000n, gasUsed: 21_000n, feePaidWei: fee, permissions: [],
      deltas: [
        { asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - fee - 10n ** 15n },
        { asset: { kind: 'erc20', token: BASE_USDT.toLowerCase() }, before: 0n, after: 3_000_000n },
      ],
    } as unknown as PreviewRun;
    const deps = { d, decoded, from: ME, appName: 'Partner App', chains: [8453], mainnetDemo: true as const, source: () => ({ name: 'scripted', run: () => Promise.resolve(run) }) as unknown as PreviewSource, now: () => T0, onAdded: () => undefined };
    const test = windowPreview({ ...deps, ...(over.logos ? { logos: true } : {}) } as typeof deps);
    const ctx = { envNetwork: 'testnet' as const, testApp: false, address: ME, parentOrigin: PARTNER, preview: (s: Parameters<typeof test.place>[0]) => test.place(s) };
    const app = document.getElementById('app') as HTMLElement;
    app.append(renderApproval(d, decoded, 'Partner App', { ...ctx, ...(over.logos ? { logos: true } : {}) } as typeof ctx));
    test.start();
    await vi.waitFor(() => {
      if (!document.querySelector('.preview-row.in')) throw new Error('no test run yet');
    });
    out['request: a test run with bridged USDT arriving'] = html();
    test.stop();

    const home = opened('/home');
    const page = startHomePage({
      win: home.win, env, relay: { readRelay: () => new Promise(() => {}) }, near: { independent: () => null } as never, deviceNow: () => T0, sleep: async () => {}, isGesture: () => true, clipboard: null, hasFocus: () => true, guardNow: () => T0,
      api: { config: async () => ({ serverTimeMs: T0, signer: ENV.signer, sharedGoogleClientId: CLIENT_ID, exitGoogleClientId: null, emailSignIn: false }) } as never,
    });
    await page.idle();
    out['Passport Home, signed out'] = html();
  } finally {
    clock.mockRestore();
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.replace(/src="data:image\/svg\+xml,[^"]*"/gu, 'src="data:"')]));
}
