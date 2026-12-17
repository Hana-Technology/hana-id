// Auto-approve policies, vault side (docs/batch-b-spec.md "Auto-approve policies"; Tests → Web unit → Auto-approve).
// The matcher and the validator are @hana-id/core's (tested there reason by reason); these tests cover the vault's
// wiring: consent, signing without a popup, the reasons shown in the popup, counters, expiry and revocation.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { functionSelector } from '@hana-id/core/decode';
import { policyId } from '@hana-id/core/policy';
import { openRecordStore, recordKey } from '../../src/vault/record.ts';
import { POPUP_REUSE_MS } from '../../src/vault/approvals.ts';
import { POLICY_FRESH_MS, POLICY_REFRESH_MS } from '../../src/vault/vault.ts';
import {
  APP_ID,
  Browser,
  ENV,
  type FakeWindow,
  type Google,
  HOUR,
  PARTNER,
  SCOPE,
  START_MS,
  type Tab,
  answer,
  answerConsent,
  approveDigest,
  apiError,
  deliverToken,
  google,
  login,
  makeConfig,
  openApproval,
  partnerApproval,
  persisted,
  popupHello,
  readyTab,
  sleepReal,
  waitLauncher,
} from './harness.ts';
import {
  CHAIN,
  EVM_FRIEND,
  EVM_VAULT,
  ISSUER,
  PASSPHRASE,
  POOL,
  UNLISTED,
  addr,
  authCall,
  authPreimage,
  authPreimageOf,
  changeTrust,
  evmCreation,
  evmTx,
  evmTxSigner,
  feeBump,
  invoke,
  invokeWithAuth,
  payment,
  stellarAuthSignedBy,
  stellarTx,
  stellarTxSignedBy,
  typedData,
  typedSigner,
  withdraw,
} from './chains.ts';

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
});

const entry = (signature: string, addressArgs?: 'self-or-listed' | 'any') => ({ selector: functionSelector(signature), signature, ...(addressArgs ? { addressArgs } : {}) });

const POLICY = () => ({
  v: 1,
  label: 'Swaps on Example',
  maxConsentMs: 6 * HOUR,
  limits: { perDayCount: 3 },
  stellar: {
    networkPassphrases: [PASSPHRASE],
    maxFeeStroops: '100000',
    contracts: [{ id: POOL, name: 'Example pool', functions: [{ name: 'swap' }] }],
    changeTrustAssets: [`USDC:${ISSUER}`],
  },
  evm: {
    chains: [
      {
        chainId: CHAIN,
        // evmTx's maximum fee is 100 000 wei (gas 100 000 at 1 wei), which counts with the value against both limits.
        maxValueWei: '101000',
        maxValueWeiPerDay: '301500',
        maxFeeWei: '100000',
        contracts: [{ address: EVM_VAULT, name: 'Example vault', selectors: [entry('deposit(uint256)'), entry('withdraw(address,uint256)', 'self-or-listed')] }],
        typedData: [{ verifyingContract: EVM_VAULT, primaryType: 'Order' }],
      },
    ],
  },
});

interface Session {
  t: Tab;
  stellar: string;
  evm: string;
}

async function session(browser = new Browser(), policy: Record<string, unknown> | null = POLICY(), over: Parameters<typeof makeConfig>[0] = {}, tabOptions: { fakePerf?: boolean } = {}): Promise<Session> {
  // The API's clock moves with the test's: the vault re-anchors its clock on the serverTimeMs of each GET /v1/app.
  browser.backend.serverNow = () => browser.timers.now;
  const config = makeConfig({ ...over, settings: { autoApprovePolicy: policy, ...over.settings } });
  const t = await readyTab(browser, { googleJwk: g.jwk, config, ...tabOptions });
  tabs.push(t);
  const status = (await t.ready()) as { status: string; addresses?: { stellar: string; evm: string } };
  if (status.status === 'logged_in') return { t, ...status.addresses! };
  const { reply } = await login(t, g);
  const a = (reply.result as { addresses: { stellar: string; evm: string } }).addresses;
  return { t, stellar: a.stellar, evm: a.evm };
}

/** Event-driven (the launcher view and its `ui` event on the port), so a loaded machine only slows it down. */
const waitLabel = (t: Tab, label: string): Promise<void> => waitLauncher(t, label);

/**
 * Waits until `n` requests are with the approval queue (waiting or on show): the label shows with the first, and the
 * rest join only as the vault handles them, which a fixed real-time wait left to the machine's speed (a window opened
 * on a loaded machine then said fewer `queued` than the test sent).
 */
const queued = (t: Tab, n: number): Promise<void> =>
  t.waitUntil(() => ((t.vault as unknown as { approvals: { pending: number } | null }).approvals?.pending ?? 0) === n, `${n} requests waiting for approval`);

/** Opens the popup from the launcher and returns the consent screen it shows. */
async function consentScreen(s: Session): Promise<{ popup: FakeWindow; m: Record<string, unknown> }> {
  await waitLabel(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  return { popup, m: await popup.next('hana:consent-request') };
}

/** Grants consent through hana_requestAutoApprove. */
async function grant(s: Session): Promise<FakeWindow> {
  const reply = s.t.request('hana_requestAutoApprove');
  const { popup, m } = await consentScreen(s);
  answerConsent(s.t, popup, m, true);
  expect((await reply).result).toMatchObject({ granted: true });
  return popup;
}

const PID = policyId(POLICY(), { sessionTtlMs: 12 * HOUR });

const STRANGER = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const ORDER_TYPES = [
  { name: 'owner', type: 'address' },
  { name: 'amount', type: 'uint256' },
];
const order = (owner: string, over: { verifyingContract?: string; primaryType?: string; chainId?: number } = {}) =>
  typedData(over.verifyingContract ?? EVM_VAULT, over.primaryType ?? 'Order', { owner, amount: '5' }, ORDER_TYPES, over.chainId);
/** swap(self) → swap(self) → swap(`deepest`): an auth tree three calls deep. */
const nested = (self: string, deepest: string) => authCall(POOL, 'swap', [addr(self)], [authCall(POOL, 'swap', [addr(self)], [authCall(POOL, 'swap', [addr(deepest)])])]);

describe('consent', () => {
  it('no consent: a matching request opens the consent screen, then signs under it without an approval screen', async () => {
    const s = await session();
    const tx = evmTx();
    const reply = s.t.request('eth_signTransaction', { tx });
    const { popup, m } = await consentScreen(s);
    expect(m).toMatchObject({ appName: 'Partner', parentOrigin: PARTNER, policyId: PID, expiresAtMs: START_MS + 6 * HOUR, position: 1, queued: 1 });
    expect((m.policy as { label: string }).label).toBe('Swaps on Example');
    answerConsent(s.t, popup, m, true);
    expect(evmTxSigner((await reply).result as string, tx)).toBe(s.evm);
    expect(popup.posted.filter((p) => p.message.t === 'hana:approve-request')).toHaveLength(0);
    expect(await s.t.waitEvent('autoApproved')).toEqual({ kind: 'eth_signTransaction', chain: 'evm', contract: EVM_VAULT, function: 'deposit(uint256)' });
    expect((await s.t.request('hana_autoApproveStatus')).result).toEqual({ policyId: PID, label: 'Swaps on Example', expiresAtMs: START_MS + 6 * HOUR, used: { count: 1, native: '100000' } });
  });

  it('an Allow with a digest for another policy, origin or end time stores nothing', async () => {
    const s = await session();
    const reply = s.t.request('hana_requestAutoApprove');
    const { popup, m } = await consentScreen(s);
    answerConsent(s.t, popup, { ...m, policyId: 'f'.repeat(64) }, true);
    expect((await reply).result).toEqual({ granted: false });
    expect((await s.t.request('hana_autoApproveStatus')).result).toBeNull();
  });

  it('declined: the request goes to the approval screen (with the policy note), and later matches skip the consent screen', async () => {
    const s = await session();
    const reply = s.t.request('eth_signTransaction', { tx: evmTx() });
    const { popup, m } = await consentScreen(s);
    answerConsent(s.t, popup, m, false);
    const a = await popup.next('hana:approve-request');
    expect(a.autoApprove).toEqual({ label: 'Swaps on Example', active: false });
    answer(s.t, popup, a, true);
    expect((await reply).result).toMatch(/^0x02/u);
    const again = s.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x2' }) });
    const a2 = await popup.next('hana:approve-request', 1);
    expect(popup.posted.filter((p) => p.message.t === 'hana:consent-request')).toHaveLength(1);
    answer(s.t, popup, a2, false);
    expect((await again).error?.code).toBe(4001);
  });

  it('hana_requestAutoApprove grants once; a second call answers at once', async () => {
    const s = await session();
    await grant(s);
    const opened = s.t.opened.length;
    expect((await s.t.request('hana_requestAutoApprove')).result).toEqual({ granted: true, policyId: PID, expiresAtMs: START_MS + 6 * HOUR });
    expect(s.t.opened.length).toBe(opened);
  });

  it('hana_requestAutoApprove is 4100 when the app has no policy in force (and removal is immediate)', async () => {
    const s = await session(new Browser(), null);
    expect((await s.t.request('hana_requestAutoApprove')).error?.code).toBe(4100);
    expect((await s.t.request('hana_autoApproveStatus')).result).toBeNull();
  });

  it('a policy that fails the validator is treated as no policy', async () => {
    const bad = { ...POLICY(), limits: { perDayCount: 100_000 } };
    const s = await session(new Browser(), bad);
    expect((await s.t.request('hana_requestAutoApprove')).error?.code).toBe(4100);
  });
});

describe('with consent', () => {
  it('a matching request signs with no popup and no launcher, emits autoApproved and flashes the launcher', async () => {
    const s = await session();
    await grant(s);
    const opened = s.t.opened.length;
    const xdr = stellarTx(s.stellar, [invoke(POOL, 'swap', [addr(s.stellar)])]);
    const r = (await s.t.request('stellar_signTransaction', { xdr, networkPassphrase: PASSPHRASE })).result as { signedTxXdr: string };
    expect(stellarTxSignedBy(r.signedTxXdr, s.stellar)).toBe(true);
    expect(s.t.opened.length).toBe(opened);
    expect(await s.t.waitEvent('autoApproved')).toEqual({ kind: 'stellar_signTransaction', chain: 'stellar', contract: POOL, function: 'swap' });
    expect(s.t.launcher.history).toContain('Signed by Journear Passport under Swaps on Example');
  });

  it('a matching request whose popup the partner page opened in the click (D99) closes that popup unseen', async () => {
    const s = await session();
    const consentPopup = await grant(s);
    s.t.dispatch({ data: { v: 1, t: 'hana:approve-bye' }, origin: ENV.authOrigin, source: consentPopup });
    const closes = (w: FakeWindow) => w.posted.filter((p) => p.message.t === 'hana:approve-close');
    const shown = (w: FakeWindow) => w.posted.filter((p) => p.message.t !== 'hana:approve-close');
    const launcherSince = s.t.launcher.history.length;

    // The popup loaded first: told to close once the request is signed, having been sent nothing to approve.
    const first = partnerApproval(s.t);
    const xdr = stellarTx(s.stellar, [invoke(POOL, 'swap', [addr(s.stellar)])]);
    const r = (await s.t.request('stellar_signTransaction', { xdr, networkPassphrase: PASSPHRASE }, { popupOpened: true })).result as { signedTxXdr: string };
    expect(stellarTxSignedBy(r.signedTxXdr, s.stellar)).toBe(true);
    await s.t.waitUntil(() => closes(first).length === 1, 'approve-close');
    expect(shown(first)).toEqual([]);

    // The request was signed before its popup loaded: the popup is told to close on arrival.
    const r2 = await s.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x2' }) }, { popupOpened: true });
    expect(evmTxSigner(r2.result as string, evmTx({ nonce: '0x2' }))).toBe(s.evm);
    const late = partnerApproval(s.t);
    expect(closes(late)).toHaveLength(1);
    expect(shown(late)).toEqual([]);
    expect(s.t.launcher.history.slice(launcherSince)).not.toContain('Review in Journear Passport');
  });

  it.each([
    ['an unlisted contract', () => ['eth_signTransaction', { tx: evmTx({ to: EVM_FRIEND }) }], 'contract_not_listed'],
    ['an unlisted selector', () => ['eth_signTransaction', { tx: evmTx({ data: `${functionSelector('steal()')}` }) }], 'selector_not_listed'],
    ['an unlisted (test) chain', () => ['eth_signTransaction', { tx: evmTx({ chainId: '0xaa36a7' }) }], 'chain_not_listed'],
    ['an address argument that is not self or listed', () => ['eth_signTransaction', { tx: evmTx({ data: withdraw(EVM_FRIEND, 1n) }) }], 'address_not_allowed'],
    ['a value over the limit', () => ['eth_signTransaction', { tx: evmTx({ value: `0x${(101_001).toString(16)}` }) }], 'value_too_high'],
    ['a value over the limit with the maximum fee', () => ['eth_signTransaction', { tx: evmTx({ value: '0x3e9' }) }], 'value_plus_fee_too_high'],
    ['a fee over the limit', () => ['eth_signTransaction', { tx: evmTx({ maxFeePerGas: '0x2' }) }], 'fee_too_high'],
    ['calldata that does not decode', () => ['eth_signTransaction', { tx: evmTx({ data: `${functionSelector('deposit(uint256)')}00` }) }], 'calldata_mismatch'],
    ['contract creation', () => ['eth_signTransaction', { tx: evmCreation() }], 'contract_creation'],
    ['an unlisted Stellar contract', (s: Session) => ['stellar_signTransaction', { xdr: stellarTx(s.stellar, [invoke(UNLISTED, 'swap', [addr(s.stellar)])]), networkPassphrase: PASSPHRASE }], 'contract_not_listed'],
    ['a Stellar address argument that is not self', (s: Session) => ['stellar_signTransaction', { xdr: stellarTx(s.stellar, [invoke(POOL, 'swap', [addr('GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ')])]), networkPassphrase: PASSPHRASE }], 'address_not_allowed'],
    ['an auth entry for an unlisted contract', (s: Session) => ['stellar_signAuthEntry', { preimageXdr: authPreimage(UNLISTED, 'swap', [addr(s.stellar)]), networkPassphrase: PASSPHRASE }], 'contract_not_listed'],
    ['an auth entry whose address argument at depth 3 is a stranger', (s: Session) => ['stellar_signAuthEntry', { preimageXdr: authPreimageOf(nested(s.stellar, STRANGER)), networkPassphrase: PASSPHRASE }], 'address_not_allowed'],
    ['a transaction whose auth tree passes a stranger at depth 3', (s: Session) => ['stellar_signTransaction', { xdr: stellarTx(s.stellar, [invokeWithAuth(POOL, 'swap', [addr(s.stellar)], nested(s.stellar, STRANGER))]), networkPassphrase: PASSPHRASE }], 'address_not_allowed'],
    ['typed data with an unlisted primaryType', (s: Session) => ['eth_signTypedData_v4', [s.evm, order(s.evm, { primaryType: 'Permit' })]], 'typed_data_not_listed'],
    ['typed data for an unlisted verifyingContract', (s: Session) => ['eth_signTypedData_v4', [s.evm, order(s.evm, { verifyingContract: EVM_FRIEND })]], 'typed_data_not_listed'],
    ['typed data whose domain chainId is not listed', (s: Session) => ['eth_signTypedData_v4', [s.evm, order(s.evm, { chainId: 11155111 })]], 'chain_not_listed'],
    ['typed data with an address field that is not self or listed', (s: Session) => ['eth_signTypedData_v4', [s.evm, order(EVM_FRIEND)]], 'address_not_allowed'],
    ['a classic operation other than a listed changeTrust', (s: Session) => ['stellar_signTransaction', { xdr: stellarTx(s.stellar, [payment()]), networkPassphrase: PASSPHRASE }], 'operation_not_allowed'],
    ['a fee-bump', (s: Session) => ['stellar_signTransaction', { xdr: feeBump(stellarTx(s.stellar, [changeTrust()]), s.stellar), networkPassphrase: PASSPHRASE }], 'fee_bump'],
    ['an unlisted (test) network', (s: Session) => ['stellar_signTransaction', { xdr: stellarTx(s.stellar, [changeTrust()]), networkPassphrase: 'Test SDF Future Network ; October 2022' }], 'network_not_listed'],
  ] as const)('%s goes to the approval popup with the reason', async (_, make, reason) => {
    const s = await session();
    const popup = await grant(s);
    const [method, params] = (make as unknown as (s: Session) => readonly [string, unknown])(s);
    const reply = s.t.request(method, params);
    const shown = (await popup.next('hana:approve-request').catch(async () => {
      await waitLabel(s.t, 'Review in Journear Passport');
      return openApproval(s.t).next('hana:approve-request');
    })) as Record<string, unknown>;
    expect(shown.autoApprove).toEqual({ label: 'Swaps on Example', active: true, reason });
    answer(s.t, popup.closed ? s.t.opened.at(-1)! : popup, shown, false);
    expect((await reply).error?.code).toBe(4001);
    expect(s.t.events.some((e) => e.event === 'autoApproved')).toBe(false);
  });

  it('a listed auth entry, nested calls included, is auto-approved and signed by the vault key', async () => {
    const s = await session();
    await grant(s);
    const opened = s.t.opened.length;
    const preimageXdr = authPreimageOf(nested(s.stellar, s.stellar));
    const r = (await s.t.request('stellar_signAuthEntry', { preimageXdr, networkPassphrase: PASSPHRASE })).result as { signedAuthEntry: string };
    expect(stellarAuthSignedBy(preimageXdr, r.signedAuthEntry, s.stellar)).toBe(true);
    expect(s.t.opened.length).toBe(opened);
    expect(await s.t.waitEvent('autoApproved')).toEqual({ kind: 'stellar_signAuthEntry', chain: 'stellar', contract: POOL, function: 'swap' });
  });

  it('a transaction whose auth tree is all self or listed is auto-approved', async () => {
    const s = await session();
    await grant(s);
    const xdr = stellarTx(s.stellar, [invokeWithAuth(POOL, 'swap', [addr(s.stellar)], nested(s.stellar, POOL))]);
    const r = (await s.t.request('stellar_signTransaction', { xdr, networkPassphrase: PASSPHRASE })).result as { signedTxXdr: string };
    expect(stellarTxSignedBy(r.signedTxXdr, s.stellar)).toBe(true);
  });

  it('listed typed data (verifyingContract, primaryType, owner self) is auto-approved', async () => {
    const s = await session();
    await grant(s);
    const json = order(s.evm);
    expect(typedSigner(json, (await s.t.request('eth_signTypedData_v4', [s.evm, json])).result as string)).toBe(s.evm);
    expect(await s.t.waitEvent('autoApproved')).toEqual({ kind: 'eth_signTypedData_v4', chain: 'evm', contract: EVM_VAULT, function: 'Order' });
  });

  it('a listed changeTrust is auto-approved', async () => {
    const s = await session();
    await grant(s);
    const xdr = stellarTx(s.stellar, [changeTrust()]);
    expect((await s.t.request('stellar_signTransaction', { xdr, networkPassphrase: PASSPHRASE })).result).toHaveProperty('signedTxXdr');
  });

  it('raw, personal_sign, stellar_signMessage (blind hashes included) and contract creation always need approval', async () => {
    // A live app: a test app can't sign raw, nor a blind hash message, at all (D39).
    const s = await session(new Browser(), POLICY(), { publishableKey: 'pk_live_1111111111111111111111', settings: { rawSign: 'approval' } });
    const popup = await grant(s);
    const requests: [string, unknown][] = [
      ['hana_signRaw', { chain: 'evm', digest: new Uint8Array(32).fill(1) }],
      ['personal_sign', ['0x6869', s.evm]],
      ['personal_sign', [`0x${'ab'.repeat(32)}`, s.evm]],
      ['stellar_signMessage', { message: 'hi' }],
      ['stellar_signMessage', { message: new Uint8Array(32).fill(2) }],
      ['eth_signTransaction', { tx: evmCreation() }],
    ];
    for (const [i, [method, params]] of requests.entries()) {
      const reply = s.t.request(method, params);
      const m = await popup.next('hana:approve-request', i);
      answer(s.t, popup, m, true);
      expect((await reply).error).toBeUndefined();
    }
    expect(s.t.events.some((e) => e.event === 'autoApproved')).toBe(false);
  });

  it('counts per day: perDayCount reached and the daily native value go to the popup', async () => {
    const s = await session();
    const popup = await grant(s);
    // Each spends value 1000 plus the maximum fee 100 000: 202 000 today.
    expect((await s.t.request('eth_signTransaction', { tx: evmTx({ value: '0x3e8' }) })).result).toMatch(/^0x02/u);
    expect((await s.t.request('eth_signTransaction', { tx: evmTx({ value: '0x3e8', nonce: '0x2' }) })).result).toMatch(/^0x02/u);
    // A third would pass the per-transaction limit but take the day to 303 000, over 301 500.
    const over = s.t.request('eth_signTransaction', { tx: evmTx({ value: '0x3e8', nonce: '0x3' }) });
    const m = await popup.next('hana:approve-request');
    expect((m.autoApprove as { reason: string }).reason).toBe('daily_value_exceeded');
    answer(s.t, popup, m, false);
    await over;
    // A cheaper one (gas 21 000, no value) still fits: 223 000.
    const cheap = (nonce: string) => evmTx({ nonce, gas: '0x5208' });
    expect((await s.t.request('eth_signTransaction', { tx: cheap('0x4') })).result).toMatch(/^0x02/u);
    expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ used: { count: 3, native: '223000' } });
    const fourth = s.t.request('eth_signTransaction', { tx: cheap('0x5') });
    const m4 = await popup.next('hana:approve-request', 1);
    expect((m4.autoApprove as { reason: string }).reason).toBe('daily_count_reached');
    answer(s.t, popup, m4, false);
    await fourth;
  });

  it('counters reset at the UTC day boundary', async () => {
    const browser = new Browser();
    const day = 86_400_000;
    const nearMidnight = (Math.floor(START_MS / day) + 1) * day - 30 * 60_000;
    browser.timers.now = nearMidnight;
    browser.backend.serverNow = () => browser.timers.now;
    const s = await session(browser, POLICY(), { serverTimeMs: nearMidnight });
    await grant(s);
    for (let i = 1; i <= 3; i++) expect((await s.t.request('eth_signTransaction', { tx: evmTx({ nonce: `0x${i}` }) })).result).toMatch(/^0x02/u);
    browser.timers.advance(31 * 60_000);
    expect((await s.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x9' }) })).result).toMatch(/^0x02/u);
    expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ used: { count: 1 } });
  });
});

describe('after a window waited for the sign-in (quiet sign-in piece 2, D1009; PR 317 review)', { retry: 0 }, () => {
  it('the waiting window takes the consent screen; a covered request sent with its own window is then signed as always, with nothing drawn and that unused window told to close', async () => {
    const browser = new Browser();
    browser.backend.serverNow = () => browser.timers.now;
    const t = await readyTab(browser, { googleJwk: g.jwk, sdk: '0.6.0', config: makeConfig({ settings: { autoApprovePolicy: POLICY() } }) });
    tabs.push(t);
    await t.ready();
    // A sign-in held at POST /v1/login: the wallet is loading.
    let open!: () => void;
    const gate = new Promise<undefined>((r) => (open = () => r(undefined)));
    let seen!: () => void;
    const reached = new Promise<void>((r) => (seen = r));
    browser.backend.overrides.set('/v1/login', () => {
      seen();
      return gate;
    });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    await reached;
    const waiting = partnerApproval(t);
    const waits = () => waiting.posted.filter((p) => p.message.t === 'hana:approve-wait').map((p) => p.message.state);
    expect(waits()).toEqual(['loading']);
    open();
    const a = ((await pending).result as { addresses: { stellar: string; evm: string } }).addresses;
    expect(waits()).toEqual(['loading', 'done']);

    // The call that waited was requestAutoApprove(): its consent screen is drawn in the window that waited.
    const consent = t.request('hana_requestAutoApprove', undefined, { popupOpened: true });
    const c = await waiting.next('hana:consent-request');
    answerConsent(t, waiting, c, true);
    expect((await consent).result).toMatchObject({ granted: true });
    t.dispatch({ data: { v: 1, t: 'hana:approve-bye' }, origin: ENV.authOrigin, source: waiting });

    // A covered request, its own window opened in the click: signed under the policy exactly as today.
    const drawn = (w: FakeWindow) => w.posted.filter((p) => p.message.t === 'hana:approve-request');
    const closes = (w: FakeWindow) => w.posted.filter((p) => p.message.t === 'hana:approve-close');
    const own = partnerApproval(t);
    const xdr = stellarTx(a.stellar, [invoke(POOL, 'swap', [addr(a.stellar)])]);
    const r = (await t.request('stellar_signTransaction', { xdr, networkPassphrase: PASSPHRASE }, { popupOpened: true })).result as { signedTxXdr: string };
    expect(stellarTxSignedBy(r.signedTxXdr, a.stellar)).toBe(true);
    await t.waitUntil(() => closes(own).length === 1, 'approve-close');
    expect(drawn(own)).toEqual([]);
    expect(drawn(waiting)).toEqual([]);
    expect(own.posted.filter((p) => p.message.t === 'hana:approve-wait')).toEqual([]);
    await persisted(t);
  });
});

describe('the policy in force, re-read while the vault stays open', () => {
  /** Past the freshness bound and the 15 s popup reuse window (so the launcher opens a new popup). */
  const STALE_MS = Math.max(POLICY_FRESH_MS, POPUP_REUSE_MS + 1);

  it('the freshness bound is the documented 10 s (docs/integration.md section 9)', () => {
    expect(POLICY_FRESH_MS).toBe(10_000);
  });

  /**
   * Sends a request the policy covers and returns the approval request it got instead (rejected). Every caller moved
   * the clock past the 15 s popup reuse window, so the launcher opens a new popup.
   */
  async function shownForApproval(s: Session): Promise<Record<string, unknown>> {
    const reply = s.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0xa' }) });
    await waitLabel(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    answer(s.t, popup, m, false);
    expect((await reply).error?.code).toBe(4001);
    return m;
  }

  it('a removal stops auto-approval without a reload: the background re-read drops the policy', async () => {
    const s = await session();
    await grant(s);
    expect((await s.t.request('eth_signTransaction', { tx: evmTx() })).result).toMatch(/^0x02/u);
    s.t.browser.backend.autoApprovePolicy = null;
    const before = s.t.browser.backend.count('/v1/app');
    s.t.browser.timers.advance(POLICY_REFRESH_MS);
    for (let i = 0; i < 100 && s.t.browser.backend.count('/v1/app') === before; i++) await sleepReal(5);
    // Its answer applied: wait for the policy to go, not for a guessed time.
    for (let i = 0; i < 200 && (await s.t.request('hana_autoApproveStatus')).result !== null; i++) await sleepReal(5);
    expect((await s.t.request('hana_autoApproveStatus')).result).toBeNull();
    expect((await s.t.request('hana_requestAutoApprove')).error?.code).toBe(4100);
    const m = await shownForApproval(s);
    // No policy any more: no note, and nothing was auto-signed.
    expect(m.autoApprove).toBeUndefined();
    expect(s.t.events.filter((e) => e.event === 'autoApproved')).toHaveLength(1);
  });

  it('a stale check is redone before an auto-sign, even when the background timer never ran (a throttled tab)', async () => {
    const s = await session();
    await grant(s);
    s.t.browser.backend.autoApprovePolicy = null;
    // The clock moves past the freshness window without running any timer.
    s.t.browser.timers.now += STALE_MS;
    const before = s.t.browser.backend.count('/v1/app');
    const m = await shownForApproval(s);
    expect(m.autoApprove).toBeUndefined();
    expect(s.t.browser.backend.count('/v1/app')).toBe(before + 1);
    expect(s.t.events.some((e) => e.event === 'autoApproved')).toBe(false);
  });

  it('a removal stops auto-signing once the last check is 10 s old, with no timer run', async () => {
    const s = await session();
    await grant(s);
    s.t.browser.backend.autoApprovePolicy = null;
    // Within the bound the cached check still holds (one burst shares one read)…
    s.t.browser.timers.now += POLICY_FRESH_MS - 1_000;
    expect((await s.t.request('eth_signTransaction', { tx: evmTx() })).result).toMatch(/^0x02/u);
    // …and at the bound it is re-read first: the removed policy signs nothing more.
    s.t.browser.timers.now += POPUP_REUSE_MS + 1;
    const m = await shownForApproval(s);
    expect(m.autoApprove).toBeUndefined();
    expect(s.t.events.filter((e) => e.event === 'autoApproved')).toHaveLength(1);
  });

  it('two auto-signs more than 3 s apart, the second after more than 10 s idle: no clickable launcher, one GET /v1/app', async () => {
    const s = await session();
    await grant(s);
    await waitLauncher(s.t, null);
    const mark = s.t.events.length;
    const before = s.t.browser.backend.count('/v1/app');
    expect((await s.t.request('eth_signTransaction', { tx: evmTx() })).result).toMatch(/^0x02/u);
    // Past the 3-second notice and the 10-second freshness bound, with no timer run (a throttled tab).
    s.t.browser.timers.now += POLICY_FRESH_MS + 5_000;
    expect((await s.t.request('eth_signTransaction', { tx: evmTx() })).result).toMatch(/^0x02/u);
    const since = s.t.events.slice(mark);
    expect(since.filter((e) => e.event === 'autoApproved')).toHaveLength(2);
    // Every launcher shown meanwhile is the notice, announced as not clickable just before its `ui` show.
    const kinds = since.filter((e) => e.event === 'launcherKind').map((e) => (e.data as { clickable: boolean }).clickable);
    const shows = since.filter((e) => e.event === 'ui' && (e.data as { launcher: string }).launcher === 'show').map((e) => (e.data as { label: string }).label);
    expect(shows.length).toBeGreaterThan(0);
    expect(new Set(shows)).toEqual(new Set(['Signed by Journear Passport under Swaps on Example']));
    expect(kinds).toHaveLength(shows.length);
    expect(kinds.every((k) => !k)).toBe(true);
    for (const [i, e] of since.entries()) if (e.event === 'ui' && (e.data as { launcher: string }).launcher === 'show') expect(since[i - 1]?.event).toBe('launcherKind');
    // `ui` itself is what every shipped SDK reads: exactly its two fields.
    for (const e of since.filter((x) => x.event === 'ui')) expect(Object.keys(e.data as object).sort()).toEqual(['label', 'launcher']);
    // The stale check is redone once, for the second request.
    expect(s.t.browser.backend.count('/v1/app')).toBe(before + 1);
    expect(s.t.opened.filter((w) => w.url.endsWith('/approve')).length).toBe(1);
  });

  it('a fresh check signs without another GET /v1/app', async () => {
    const s = await session();
    await grant(s);
    const before = s.t.browser.backend.count('/v1/app');
    expect((await s.t.request('eth_signTransaction', { tx: evmTx() })).result).toMatch(/^0x02/u);
    expect(s.t.browser.backend.count('/v1/app')).toBe(before);
  });

  it('a changed policy (another policyId) served by the API is no policy until a reload', async () => {
    const s = await session();
    await grant(s);
    s.t.browser.backend.autoApprovePolicy = { ...POLICY(), limits: { perDayCount: 4 } };
    s.t.browser.timers.now += STALE_MS;
    const m = await shownForApproval(s);
    expect(m.autoApprove).toBeUndefined();
    expect(s.t.events.some((e) => e.event === 'autoApproved')).toBe(false);
  });

  it('a failed re-read sends that request to approval; the next good one signs again', async () => {
    const s = await session();
    await grant(s);
    const backend = s.t.browser.backend;
    backend.overrides.set('/v1/app', () => apiError(503, 'config_unavailable'));
    s.t.browser.timers.now += STALE_MS;
    const m = await shownForApproval(s);
    expect(m.autoApprove).toBeUndefined();
    backend.overrides.delete('/v1/app');
    expect((await s.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x7' }) })).result).toMatch(/^0x02/u);
    expect(await s.t.waitEvent('autoApproved')).toMatchObject({ kind: 'eth_signTransaction' });
  });

  it('a consent screen answered after the policy was removed signs nothing under it', async () => {
    const s = await session();
    const reply = s.t.request('eth_signTransaction', { tx: evmTx() });
    const { popup, m } = await consentScreen(s);
    s.t.browser.backend.autoApprovePolicy = null;
    s.t.browser.timers.now += STALE_MS;
    answerConsent(s.t, popup, m, true);
    const a = await popup.next('hana:approve-request');
    answer(s.t, popup, a, false);
    expect((await reply).error?.code).toBe(4001);
    expect(s.t.events.some((e) => e.event === 'autoApproved')).toBe(false);
  });
});

describe('persistence and tabs', () => {
  it('a consent given while the login’s record is still being made goes into the record (D79), not only into memory', async () => {
    const browser = new Browser();
    browser.backend.serverNow = () => browser.timers.now;
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    browser.backend.overrides.set('/v1/vault/shares', async () => {
      await opened;
      return undefined;
    });
    const config = makeConfig({ settings: { autoApprovePolicy: POLICY() } });
    const t = await readyTab(browser, { googleJwk: g.jwk, config });
    tabs.push(t);
    const pending = t.request('hana_login');
    await deliverToken(t, g, await popupHello(t));
    expect((await pending).result).toHaveProperty('addresses');
    // The consent request waits for the share and record; then it is sealed into the record.
    const reply = t.request('hana_requestAutoApprove');
    await sleepReal(20);
    expect(t.launcher.label).not.toBe('Review in Journear Passport');
    open();
    const { popup, m } = await consentScreen({ t, stellar: '', evm: '' });
    answerConsent(t, popup, m, true);
    expect((await reply).result).toMatchObject({ granted: true });
    // Another tab (a reload) sees it: it is in the record.
    const other = await readyTab(browser, { googleJwk: g.jwk, config });
    tabs.push(other);
    expect((await other.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: PID });
  });

  it('counters survive a reload (inside the encrypted record) and are shared across tabs', async () => {
    const browser = new Browser();
    const a = await session(browser);
    await grant(a);
    expect((await a.t.request('eth_signTransaction', { tx: evmTx({ gas: '0x5208' }) })).result).toMatch(/^0x02/u);
    const b = await session(browser);
    expect((await b.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: PID, used: { count: 1 } });
    expect((await b.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x2', gas: '0x5208' }) })).result).toMatch(/^0x02/u);
    expect((await a.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x3', gas: '0x5208' }) })).result).toMatch(/^0x02/u);
    // The third is used up across both tabs: the fourth (in either tab) needs approval. Gas 21 000 keeps the four
    // maximum fees (84 000) inside the daily value limit, so the count is what runs out.
    const fourth = b.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x4', gas: '0x5208' }) });
    await waitLabel(b.t, 'Review in Journear Passport');
    const popup = openApproval(b.t);
    const m = await popup.next('hana:approve-request');
    expect((m.autoApprove as { reason: string }).reason).toBe('daily_count_reached');
    answer(b.t, popup, m, false);
    await fourth;
  });

  it('hana_autoApproveStatus answers a dormant session from the last known consent, without an unlock; the next covered signature, with nobody there for 2 hours, wakes the tab and is asked in the approval window: nothing is auto-signed, nothing ends, and the Approve brings auto-approve back (D971)', async () => {
    // The app's idle limit is its session's 12 h, as the default limits are equal: the server share is alive at 2 h.
    const s = await session(new Browser(), POLICY(), { settings: { idleTtlMs: 12 * HOUR } });
    await grant(s);
    expect((await s.t.request('eth_signTransaction', { tx: evmTx() })).result).toMatch(/^0x02/u);
    const unlocks = () => s.t.browser.backend.count('/v1/vault/unlock');
    const store = await openRecordStore(s.t.browser.idb);
    for (let i = 0; i < 200 && (await store.get(recordKey(ENV.signer, APP_ID, SCOPE, 0))) === undefined; i++) await sleepReal(5);
    expect(await store.get(recordKey(ENV.signer, APP_ID, SCOPE, 0))).toBeDefined();
    // The idle limit (2 h) passes with no request that uses the key: PRK is gone, the session dormant.
    s.t.browser.timers.advance(2 * HOUR);
    expect((s.t.vault as unknown as { session: unknown }).session).toBeNull();
    const before = unlocks();
    expect((await s.t.request('hana_autoApproveStatus')).result).toEqual({ policyId: PID, label: 'Swaps on Example', expiresAtMs: START_MS + 6 * HOUR, used: { count: 1, native: '100000' } });
    expect(unlocks()).toBe(before);
    expect((s.t.vault as unknown as { session: unknown }).session).toBeNull();
    // The next covered signature wakes the tab (one unlock, said to be a wake), and the API then says the consent is
    // idle: the Allow was the last thing a person pressed, 2 hours ago. Nothing is auto-signed: the person is asked.
    const share = [...s.t.browser.backend.shares.values()].at(-1)!;
    const allowedAt = share.lastApprovedAtMs;
    const autoSigned = () => s.t.events.filter((e) => e.event === 'autoApproved').length;
    const signed = autoSigned();
    const ended = () => s.t.events.filter((e) => e.event === 'sessionExpired' || e.event === 'disconnect' || (e.event === 'accountsChanged' && (e.data as { addresses: unknown }).addresses === null)).length;
    const endedBefore = ended();
    const asked = s.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x2' }) });
    await waitLabel(s.t, 'Review in Journear Passport');
    expect(unlocks()).toBe(before + 1);
    expect((s.t.browser.backend.calls.filter((c) => c.path === '/v1/vault/unlock').at(-1)!.body as { wake?: unknown }).wake).toBe(true);
    // The wake and the request moved nothing a person's press moves.
    expect(share.lastApprovedAtMs).toBe(allowedAt);
    expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(0);
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m.t).toBe('hana:approve-request');
    expect(m.autoApprove).toBeUndefined();
    answer(s.t, popup, m, true);
    expect((await asked).result).toMatch(/^0x02/u);
    popup.closed = true;
    expect(autoSigned()).toBe(signed);
    // The Approve is a person's press, told to the API at once; the next covered request is auto-signed again.
    for (let i = 0; i < 200 && share.lastApprovedAtMs === allowedAt; i++) await sleepReal(5);
    expect(share.lastApprovedAtMs).toBe(s.t.browser.timers.now);
    expect((await s.t.request('eth_signTransaction', { tx: evmTx({ nonce: '0x3' }) })).result).toMatch(/^0x02/u);
    expect(autoSigned()).toBe(signed + 1);
    // Nobody was signed out: the same session, the same share, the same record, the same consent.
    expect(ended()).toBe(endedBefore);
    expect(((await s.t.request('hana_status')).result as { status: string }).status).toBe('logged_in');
    expect(share.revoked).toBe(false);
    expect(await store.get(recordKey(ENV.signer, APP_ID, SCOPE, 0))).toBeDefined();
    expect(s.t.browser.backend.consents.size).toBe(1);
  });

  it('hana_requestAutoApprove with a consent in force neither restarts the idle limit nor unlocks a dormant session (VAUL-1, D112)', async () => {
    const s = await session();
    await grant(s);
    const unlocks = () => s.t.browser.backend.count('/v1/vault/unlock');
    const live = () => (s.t.vault as unknown as { session: unknown }).session;
    s.t.browser.timers.advance(2 * HOUR - 60_000);
    expect((await s.t.request('hana_requestAutoApprove')).result).toEqual({ granted: true, policyId: PID, expiresAtMs: START_MS + 6 * HOUR });
    // The limit still counts from the consent (the last request that used the key).
    s.t.browser.timers.advance(60_000);
    expect(live()).toBeNull();
    const before = unlocks();
    expect((await s.t.request('hana_requestAutoApprove')).result).toEqual({ granted: true, policyId: PID, expiresAtMs: START_MS + 6 * HOUR });
    expect(unlocks()).toBe(before);
    expect(live()).toBeNull();
  });

  it('a changed policy (new policyId) ignores the old consent', async () => {
    const browser = new Browser();
    const a = await session(browser);
    await grant(a);
    const changed = { ...POLICY(), limits: { perDayCount: 4 } };
    const b = await session(browser, changed);
    expect((await b.t.request('hana_autoApproveStatus')).result).toBeNull();
    const reply = b.t.request('eth_signTransaction', { tx: evmTx() });
    const { popup, m } = await consentScreen(b);
    expect(m.policyId).toBe(policyId(changed, { sessionTtlMs: 12 * HOUR }));
    expect(m.policyId).not.toBe(PID);
    answerConsent(b.t, popup, m, true);
    expect((await reply).result).toMatch(/^0x02/u);
  });

  it('a record with a tampered consent fails its check: the record is deleted and the vault disconnects', async () => {
    const browser = new Browser();
    const a = await session(browser);
    await grant(a);
    const store = await openRecordStore(browser.idb);
    const key = recordKey(ENV.signer, APP_ID, SCOPE, 0);
    const r = (await store.get(key)) as { consent: { ct: Uint8Array } };
    r.consent.ct[0]! ^= 1;
    await store.put(key, r as never);
    expect((await a.t.request('eth_signTransaction', { tx: evmTx() })).error?.code).toBe(4900);
    expect(await store.get(key)).toBeUndefined();
  });

  it('"none" mode keeps the consent in memory', async () => {
    const s = await session(new Browser(), POLICY(), { settings: { persistence: 'none' } });
    await grant(s);
    expect((await s.t.request('eth_signTransaction', { tx: evmTx() })).result).toMatch(/^0x02/u);
  });
});

describe('the consent ends', () => {
  it('at its expiry', async () => {
    const s = await session();
    await grant(s);
    s.t.browser.timers.advance(6 * HOUR);
    expect((await s.t.request('hana_autoApproveStatus')).result).toBeNull();
  });

  it('at session expiry, when that comes first', async () => {
    const s = await session(new Browser(), { ...POLICY(), maxConsentMs: 12 * HOUR });
    const reply = s.t.request('hana_requestAutoApprove');
    const { popup, m } = await consentScreen(s);
    expect(m.expiresAtMs).toBe(START_MS + 12 * HOUR);
    answerConsent(s.t, popup, m, true);
    await reply;
  });

  it('on hana_revokeAutoApprove', async () => {
    const s = await session();
    await grant(s);
    expect((await s.t.request('hana_revokeAutoApprove')).result).toBeNull();
    expect((await s.t.request('hana_autoApproveStatus')).result).toBeNull();
  });

  it('on "Stop auto-approving" in the approval popup (only from the vault\'s popup)', async () => {
    const s = await session();
    const popup = await grant(s);
    s.t.dispatch({ data: { v: 1, t: 'hana:auto-approve-stop' }, origin: 'https://evil.test', source: popup });
    await sleepReal(20);
    expect((await s.t.request('hana_autoApproveStatus')).result).not.toBeNull();
    s.t.dispatch({ data: { v: 1, t: 'hana:auto-approve-stop' }, origin: ENV.authOrigin, source: popup });
    for (let i = 0; i < 50 && (await s.t.request('hana_autoApproveStatus')).result !== null; i++) await sleepReal(5);
    expect((await s.t.request('hana_autoApproveStatus')).result).toBeNull();
  });

  it('on logout (the record and its consent are gone)', async () => {
    const browser = new Browser();
    const s = await session(browser);
    await grant(s);
    await s.t.request('hana_logout');
    const again = await session(browser);
    expect((await again.t.request('hana_autoApproveStatus')).result).toBeNull();
  });
});

describe('D971: auto-approve needs a person every 2 hours (D539 on the stored last-use time)', () => {
  /** The API's share row (the fake models `last_opened_at`, `last_approved_at` and `idle_until`). */
  const shareOf = (s: Session) => [...s.t.browser.backend.shares.values()].at(-1)!;
  const autoSigned = (s: Session) => s.t.events.filter((e) => e.event === 'autoApproved').length;
  const status = async (s: Session) => ((await s.t.request('hana_status')).result as { status: string }).status;
  const covered = (s: Session, nonce: string) => s.t.request('eth_signTransaction', { tx: evmTx({ nonce, gas: '0x5208' }) });
  /** A request the policy doesn't cover (an unlisted contract): it goes to the approval window, and a person approves. */
  async function approveUncovered(s: Session): Promise<Record<string, unknown>> {
    const reply = s.t.request('stellar_signTransaction', { xdr: stellarTx(s.stellar, [invoke(UNLISTED, 'swap', [addr(s.stellar)])]), networkPassphrase: PASSPHRASE });
    await waitLabel(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    // Never the "auto-approve is paused" line: auto-approve wouldn't have signed this one.
    expect(m.autoApprovePaused).toBeUndefined();
    answer(s.t, popup, m, true);
    expect((await reply).result).toBeDefined();
    popup.closed = true;
    return m;
  }
  /**
   * A request the policy covers that is asked all the same: it shows the normal approval window (no consent screen,
   * no note), a person approves, and it is signed without counting as an auto-signature. `why`: `'paused'` when the
   * pause is the only reason it is asked (the window is told so, to say it in one line), `'other'` when anything else
   * also stands in the way (the window is told nothing).
   */
  async function approveCovered(s: Session, nonce: string, why: 'paused' | 'other' = 'paused'): Promise<Record<string, unknown>> {
    const before = autoSigned(s);
    const reply = covered(s, nonce);
    await waitLabel(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m.autoApprove).toBeUndefined();
    expect(m.autoApprovePaused).toBe(why === 'paused' ? true : undefined);
    answer(s.t, popup, m, true);
    expect((await reply).result).toMatch(/^0x02/u);
    popup.closed = true;
    expect(autoSigned(s)).toBe(before);
    return m;
  }
  /** The same, declined: nobody pressed Approve. (It is asked only because of the pause, and its window is told so.) */
  async function declineCovered(s: Session, nonce: string): Promise<void> {
    const reply = covered(s, nonce);
    await waitLabel(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    expect(m).toMatchObject({ autoApprovePaused: true });
    expect(m.autoApprove).toBeUndefined();
    answer(s.t, popup, m, false);
    expect((await reply).error?.code).toBe(4001);
    popup.closed = true;
  }
  /** Everything that tells a page its user was signed out. */
  const endings = (s: Session) => s.t.events.filter((e) => e.event === 'sessionExpired' || e.event === 'disconnect' || (e.event === 'accountsChanged' && (e.data as { addresses: unknown }).addresses === null)).length;
  /**
   * The API has written the press: the share's stored time is `ms`. (A touch is counted when it arrives and written
   * once the fake API has checked its signature, so a test waits for the value, not for the count.)
   */
  async function written(s: Session, ms: number): Promise<void> {
    for (let i = 0; i < 400 && shareOf(s).lastApprovedAtMs !== ms; i++) await sleepReal(5);
    expect(shareOf(s).lastApprovedAtMs).toBe(ms);
  }
  const DAY_LONG = { settings: { idleTtlMs: 12 * HOUR } };
  /** The test policy with room for a long test: 50 auto-signatures a day and no daily value limit in the way. */
  const ROOMY = () => {
    const p = POLICY();
    return { ...p, limits: { perDayCount: 50 }, evm: { chains: p.evm.chains.map((c) => ({ ...c, maxValueWeiPerDay: '5000000' })) } };
  };
  const ROOMY_PID = policyId(ROOMY(), { sessionTtlMs: 12 * HOUR });
  /** A page load now: the page's config carries the API's time as it is (the vault sets its clock by it). */
  const reload = (browser: Browser, settings: { idleTtlMs: number } = DAY_LONG.settings) => session(browser, POLICY(), { serverTimeMs: browser.timers.now, settings });

  it('a session that only auto-approves is signed until 2 hours after the last thing a person pressed (the Allow); its next covered request is then asked in the approval window, with no sign-out and no new Allow, and one Approve is reported at once and brings auto-approve back under the same consent', async () => {
    const s = await session(new Browser(), POLICY(), DAY_LONG);
    await grant(s);
    const allowedAt = shareOf(s).lastApprovedAtMs;
    expect(allowedAt).toBe(s.t.browser.timers.now);
    // (The test policy allows 3 auto-signatures a day and a consent of 6 hours: this test stays inside both.)
    s.t.browser.timers.advance(2 * HOUR - 60_000);
    expect((await covered(s, '0x2')).result).toMatch(/^0x02/u);
    expect(autoSigned(s)).toBe(1);
    // An auto-signature moved nothing: no touch, the same stored times, the same idle limit (D539).
    expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(0);
    expect(shareOf(s)).toMatchObject({ lastApprovedAtMs: allowedAt, lastOpenedAtMs: START_MS, idleUntilMs: START_MS + 12 * HOUR });
    // 2 h 1 min after the Allow. The key is still in memory (the request kept it there) and the share is live.
    s.t.browser.timers.advance(2 * 60_000);
    expect(await status(s)).toBe('logged_in');
    const ended = endings(s);
    const consents = s.t.browser.backend.consents.size;
    const consentScreens = s.t.browser.backend.count('/v1/vault/consents');
    // Asked, and turned down: a Decline is nobody's press. Nothing is reported, and the next one is asked again.
    await declineCovered(s, '0x3');
    expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(0);
    expect(shareOf(s).lastApprovedAtMs).toBe(allowedAt);
    // It still shows as granted (it now means "will ask once"), and asking for it again shows no screen.
    expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: PID, used: { count: 1 } });
    expect((await s.t.request('hana_requestAutoApprove')).result).toMatchObject({ granted: true, policyId: PID });
    // Asked again, and approved: that one press is told to the API at once.
    await approveCovered(s, '0x3');
    for (let i = 0; i < 200 && s.t.browser.backend.count('/v1/vault/touch') === 0; i++) await sleepReal(5);
    expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(1);
    for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs === allowedAt; i++) await sleepReal(5);
    expect(shareOf(s).lastApprovedAtMs).toBe(s.t.browser.timers.now);
    // Auto-approve works again: the next covered requests are signed with nobody asked, for another 2 hours.
    expect((await covered(s, '0x4')).result).toMatch(/^0x02/u);
    s.t.browser.timers.advance(2 * HOUR - 60_000);
    expect((await covered(s, '0x5')).result).toMatch(/^0x02/u);
    expect(autoSigned(s)).toBe(3);
    s.t.browser.timers.advance(2 * 60_000);
    // Asked again. This one is also past the policy's 3 auto-signatures a day, so the pause is not the only reason
    // it is asked: its window is not told "paused" (an Approve here would not have the next one signed unasked).
    await approveCovered(s, '0x6', 'other');
    // Nobody was signed out, and nothing was allowed a second time: the same session, share and consent throughout.
    expect(endings(s)).toBe(ended);
    expect(await status(s)).toBe('logged_in');
    expect(shareOf(s).revoked).toBe(false);
    expect(s.t.browser.backend.count('/v1/vault/revoke')).toBe(0);
    expect(s.t.browser.backend.consents.size).toBe(consents);
    expect(s.t.browser.backend.count('/v1/vault/consents')).toBe(consentScreens);
    expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: PID });
  });

  it('several covered requests that arrive together with nobody recent: none is auto-signed; each is asked, one after the other', async () => {
    const s = await session(new Browser(), POLICY(), DAY_LONG);
    await grant(s);
    s.t.browser.timers.advance(2 * HOUR + 60_000);
    const first = covered(s, '0x1');
    const second = covered(s, '0x2');
    await waitLabel(s.t, 'Review in Journear Passport');
    // Both are waiting for the window before it is opened.
    await queued(s.t, 2);
    const popup = openApproval(s.t);
    const m1 = await popup.next('hana:approve-request');
    expect(m1).toMatchObject({ position: 1, queued: 2 });
    answer(s.t, popup, m1, true);
    // The second was already waiting behind the first: it is shown in the same window, and is not auto-signed
    // because the first was just approved.
    const m2 = await popup.next('hana:approve-request', 1);
    expect(m2).toMatchObject({ position: 2, queued: 2 });
    expect(m2.id).not.toBe(m1.id);
    expect(m2.autoApprove).toBeUndefined();
    answer(s.t, popup, m2, true);
    expect((await first).result).toMatch(/^0x02/u);
    expect((await second).result).toMatch(/^0x02/u);
    popup.closed = true;
    expect(autoSigned(s)).toBe(0);
    // After those presses, the next one is auto-signed.
    for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs === START_MS; i++) await sleepReal(5);
    expect((await covered(s, '0x3')).result).toMatch(/^0x02/u);
    expect(autoSigned(s)).toBe(1);
  });

  it('with nobody recent, a request the policy doesn’t cover goes to the approval window (no note, nothing ended); the approval is a person’s use, and the next covered request is auto-signed again under the same consent', async () => {
    const s = await session(new Browser(), POLICY(), DAY_LONG);
    await grant(s);
    s.t.browser.timers.advance(HOUR);
    expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
    s.t.browser.timers.advance(HOUR + 60_000);
    const m = await approveUncovered(s);
    expect(m.autoApprove).toBeUndefined();
    expect(await status(s)).toBe('logged_in');
    // The approval's touch tells the API (the first since the sign-in: more than 10 minutes ago).
    await written(s, s.t.browser.timers.now);
    expect((await covered(s, '0x2')).result).toMatch(/^0x02/u);
    expect(autoSigned(s)).toBe(2);
    expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: PID, used: { count: 2 } });
    // And 2 hours after that approval, with only auto-signatures since, auto-approve has nobody recent again.
    s.t.browser.timers.advance(HOUR);
    expect((await covered(s, '0x3')).result).toMatch(/^0x02/u);
    s.t.browser.timers.advance(HOUR + 60_000);
    expect((await approveUncovered(s)).autoApprove).toBeUndefined();
    expect(shareOf(s).revoked).toBe(false);
    expect(await status(s)).toBe('logged_in');
  });

  it('the covered request right after an approval waits for the touch that tells the API, and is auto-signed', async () => {
    const s = await session(new Browser(), POLICY(), DAY_LONG);
    await grant(s);
    s.t.browser.timers.advance(HOUR);
    expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
    s.t.browser.timers.advance(HOUR + 60_000);
    // The touch is held on the network while the next covered request arrives.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    s.t.browser.backend.overrides.set('/v1/vault/touch', async () => {
      await held;
      return undefined;
    });
    await approveUncovered(s);
    const next = covered(s, '0x2');
    await sleepReal(30);
    expect(autoSigned(s)).toBe(1);
    expect(await status(s)).toBe('logged_in');
    release();
    expect((await next).result).toMatch(/^0x02/u);
    expect(autoSigned(s)).toBe(2);
  });

  it('a touch that never reaches the API: the API still says nobody was there, so the next covered request is asked in the approval window too (the tab’s own memory of the press signs nothing where the sign-in is saved); the session goes on', async () => {
    const s = await session(new Browser(), POLICY(), DAY_LONG);
    await grant(s);
    s.t.browser.timers.advance(HOUR);
    expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
    s.t.browser.timers.advance(HOUR + 60_000);
    s.t.browser.backend.overrides.set('/v1/vault/touch', () => apiError(503, 'config_unavailable'));
    await approveUncovered(s);
    const reply = covered(s, '0x2');
    await waitLabel(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    answer(s.t, popup, await popup.next('hana:approve-request'), true);
    expect((await reply).result).toMatch(/^0x02/u);
    expect(autoSigned(s)).toBe(1);
    expect(await status(s)).toBe('logged_in');
    // The consent was never cleared: it still stands.
    expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: PID });
  });

  it('opening the app is not a person’s press: after a reload 3 hours in, the page load’s unlock works and is recorded as opened, and the first covered request is asked; nobody is signed out in either tab, and the Approve brings auto-approve back in both', async () => {
    const browser = new Browser();
    const a = await session(browser, POLICY(), DAY_LONG);
    await grant(a);
    const allowedAt = shareOf(a).lastApprovedAtMs;
    browser.timers.advance(3 * HOUR);
    const b = await reload(browser);
    expect(await status(b)).toBe('logged_in');
    expect(shareOf(b)).toMatchObject({ lastOpenedAtMs: START_MS + 3 * HOUR, lastApprovedAtMs: allowedAt, idleUntilMs: START_MS + 12 * HOUR });
    expect((await b.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: PID });
    const ended = endings(a) + endings(b);
    await approveCovered(b, '0x1');
    for (let i = 0; i < 200 && shareOf(b).lastApprovedAtMs === allowedAt; i++) await sleepReal(5);
    expect(shareOf(b).lastApprovedAtMs).toBe(browser.timers.now);
    expect((await covered(b, '0x2')).result).toMatch(/^0x02/u);
    expect(autoSigned(b)).toBe(1);
    // The other tab of the same sign-in was not ended, and is auto-approved again too (it pressed nothing itself).
    expect((await covered(a, '0x3')).result).toMatch(/^0x02/u);
    expect(autoSigned(a)).toBe(1);
    expect(endings(a) + endings(b)).toBe(ended);
    expect(await status(a)).toBe('logged_in');
    expect(await status(b)).toBe('logged_in');
    // Another reload right after: the saved sign-in is still there, and auto-approve still works with nobody asked.
    const c = await reload(browser);
    expect(await status(c)).toBe('logged_in');
    expect((await covered(c, '0x4')).result).toMatch(/^0x02/u);
    expect(autoSigned(c)).toBe(1);
  });

  it('the limit is the app’s idle limit when that is shorter than 2 hours, counted from the person’s press, not from a later page load', async () => {
    const browser = new Browser();
    const short = { settings: { idleTtlMs: HOUR } };
    const a = await session(browser, POLICY(), short);
    await grant(a);
    // A page load 50 minutes in slides the share's idle limit (D55) and is no person's press.
    browser.timers.advance(50 * 60_000);
    const b = await reload(browser, short.settings);
    expect(shareOf(b).idleUntilMs).toBe(START_MS + 50 * 60_000 + HOUR);
    browser.timers.advance(9 * 60_000);
    expect((await covered(b, '0x1')).result).toMatch(/^0x02/u);
    // 1 h 1 min after the Allow: the share is live for another 49 minutes, and auto-approve has no recent person.
    browser.timers.advance(2 * 60_000);
    await approveCovered(b, '0x2');
    expect(await status(b)).toBe('logged_in');
    expect(shareOf(b).revoked).toBe(false);
    for (let i = 0; i < 200 && shareOf(b).lastApprovedAtMs === START_MS; i++) await sleepReal(5);
    expect((await covered(b, '0x3')).result).toMatch(/^0x02/u);
    expect(autoSigned(b)).toBe(2);
  });

  it('two tabs share the stored time: an approval pressed in one keeps auto-approve working in the other, which saw nobody itself', async () => {
    const browser = new Browser();
    const a = await session(browser, POLICY(), DAY_LONG);
    await grant(a);
    browser.timers.advance(HOUR);
    const b = await reload(browser);
    browser.timers.advance(30 * 60_000);
    await approveUncovered(a);
    await written(a, browser.timers.now);
    // 2 h 30 min after the Allow, an hour after the approval in the other tab.
    browser.timers.advance(HOUR);
    expect((await covered(b, '0x1')).result).toMatch(/^0x02/u);
    expect(autoSigned(b)).toBe(1);
    // And the other way round. B's person approves now (2 h 30); at 4 h 20 tab A's own last press (1 h 30) is 2 h 50
    // old, and A is auto-approved all the same: where the sign-in is saved, the stored time decides, not a tab's memory.
    await approveUncovered(b);
    for (let i = 0; i < 200 && shareOf(b).lastApprovedAtMs !== browser.timers.now; i++) await sleepReal(5);
    expect(shareOf(b).lastApprovedAtMs).toBe(browser.timers.now);
    browser.timers.advance(HOUR + 50 * 60_000);
    expect((await covered(a, '0x2')).result).toMatch(/^0x02/u);
    expect(autoSigned(a)).toBe(1);
  });

  describe('the approval window is told when the pause is the only reason it asks (`autoApprovePaused`; the Tech Lead’s wording of 2026-12-07)', () => {
    /** A request waiting for the approval window: its message, with the window left open. */
    async function shown(s: Session, n = 0, popup?: FakeWindow): Promise<{ popup: FakeWindow; m: Record<string, unknown> }> {
      if (!popup) await waitLabel(s.t, 'Review in Journear Passport');
      const w = popup ?? openApproval(s.t);
      return { popup: w, m: await w.next('hana:approve-request', n) };
    }
    const uncovered = (s: Session) => s.t.request('stellar_signTransaction', { xdr: stellarTx(s.stellar, [invoke(UNLISTED, 'swap', [addr(s.stellar)])]), networkPassphrase: PASSPHRASE });
    const touching = (s: Session) => (s.t.vault as unknown as { session: { touching?: unknown } | null }).session?.touching;
    /** The press's touch was answered and the vault has dealt with the answer. */
    async function reported(s: Session): Promise<void> {
      await written(s, s.t.browser.timers.now);
      for (let i = 0; i < 400 && touching(s); i++) await sleepReal(5);
      expect(touching(s) ?? null).toBeNull();
    }
    const unsaved = (policy: Record<string, unknown> = ROOMY()) => session(new Browser(), policy, { settings: { persistence: 'none', idleTtlMs: 12 * HOUR } });

    it('a saved sign-in: told for a covered request while paused, on every ask until an Approve; never for a request the policy doesn’t cover; and not after the Approve (an out-of-policy request then has its ordinary note)', async () => {
      const s = await session(new Browser(), POLICY(), DAY_LONG);
      await grant(s);
      // (Past the 15 seconds in which the consent screen's window would be reused.)
      s.t.browser.timers.advance(60_000);
      // Not paused: a request outside the policy is asked with the ordinary note, and no word of a pause.
      const ordinary = uncovered(s);
      const o = await shown(s);
      expect(o.m.autoApprove).toMatchObject({ active: true, reason: expect.any(String) });
      expect(o.m.autoApprovePaused).toBeUndefined();
      answer(s.t, o.popup, o.m, false);
      expect((await ordinary).error?.code).toBe(4001);
      o.popup.closed = true;
      s.t.browser.timers.advance(2 * HOUR + 60_000);
      // Paused. A covered request: told, with no auto-approve note beside it. A Decline changes nothing: told again.
      for (const nonce of ['0x1', '0x2']) {
        const reply = covered(s, nonce);
        const { popup, m } = await shown(s);
        expect(m.autoApprovePaused).toBe(true);
        expect(m.autoApprove).toBeUndefined();
        answer(s.t, popup, m, false);
        expect((await reply).error?.code).toBe(4001);
        popup.closed = true;
      }
      expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(0);
      // Paused, and a request the policy doesn't cover: auto-approve would not have signed it, so nothing is said.
      const outside = uncovered(s);
      const u = await shown(s);
      expect(u.m.autoApprovePaused).toBeUndefined();
      expect(u.m.autoApprove).toBeUndefined();
      answer(s.t, u.popup, u.m, false);
      expect((await outside).error?.code).toBe(4001);
      u.popup.closed = true;
      // The covered request, approved: the flag is no part of what is approved or signed.
      const signed = await approveCovered(s, '0x3');
      expect(signed.autoApprovePaused).toBe(true);
      await reported(s);
      // Auto-approve is back: a covered request is signed unasked, and one outside the policy has its ordinary note.
      expect((await covered(s, '0x4')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(1);
      const after = uncovered(s);
      const a = await shown(s);
      expect(a.m.autoApprove).toMatchObject({ active: true, reason: expect.any(String) });
      expect(a.m.autoApprovePaused).toBeUndefined();
      answer(s.t, a.popup, a.m, false);
      expect((await after).error?.code).toBe(4001);
    });

    it('the signature is the same with the line or without it: the paused request’s approved signature equals the one auto-approve makes for the same transaction', async () => {
      const a = await session(new Browser(), ROOMY(), DAY_LONG);
      await grant(a);
      const auto = (await covered(a, '0x7')).result;
      const b = await session(new Browser(), ROOMY(), DAY_LONG);
      await grant(b);
      b.t.browser.timers.advance(2 * HOUR + 60_000);
      const reply = covered(b, '0x7');
      const { popup, m } = await shown(b);
      expect(m.autoApprovePaused).toBe(true);
      // The digest the window must answer with is over the request alone: the same as for the message without the flag.
      const { autoApprovePaused: _flag, ...plain } = m;
      expect(approveDigest(m)).toEqual(approveDigest(plain));
      // An answer with another digest approves nothing, flag or no flag.
      answer(b.t, popup, m, true, new Uint8Array(32));
      expect((await reply).result).toBeUndefined();
      popup.closed = true;
      // Asked again and approved with its digest: the very signature auto-approve makes for these bytes.
      const again = covered(b, '0x7');
      const next = await shown(b);
      expect(next.m.autoApprovePaused).toBe(true);
      answer(b.t, next.popup, next.m, true);
      expect((await again).result).toBe(auto);
      expect(autoSigned(b)).toBe(0);
    });

    // One test per case: four sign-ins in one test took 0.7 s on an idle machine, the next most likely to outrun vitest's
    // 5 s limit under load (2026-12-09).
    describe('not told when something else also stands in the way: today’s limit is used up, the consent was stopped from another device, the consent has run out, or the user never allowed auto-approve', () => {
      it('today’s limit used up', async () => {
        // Today's limit (3 auto-signatures) used up, then the pause.
        const limit = await session(new Browser(), POLICY(), DAY_LONG);
        await grant(limit);
        for (const nonce of ['0x1', '0x2', '0x3']) expect((await covered(limit, nonce)).result).toMatch(/^0x02/u);
        limit.t.browser.timers.advance(2 * HOUR + 60_000);
        await approveCovered(limit, '0x4', 'other');
      });

      it('the consent stopped from another device', async () => {
        // Stopped at the API (another device, or Home) while paused: the vault learns it on this request.
        const stopped = await session(new Browser(), POLICY(), DAY_LONG);
        await grant(stopped);
        stopped.t.browser.timers.advance(2 * HOUR + 60_000);
        [...stopped.t.browser.backend.consents.values()].at(-1)!.revoked = true;
        const r1 = covered(stopped, '0x1');
        const w1 = await shown(stopped);
        expect(w1.m.autoApprovePaused).toBeUndefined();
        answer(stopped.t, w1.popup, w1.m, false);
        expect((await r1).error?.code).toBe(4001);
      });

      it('the consent run out', async () => {
        // Run out (the test policy's consent lasts 6 hours): the consent screen comes first; turned down, the request
        // is asked with the "not on" note and no word of a pause.
        const expired = await session(new Browser(), POLICY(), DAY_LONG);
        await grant(expired);
        expired.t.browser.timers.advance(6 * HOUR + 60_000);
        const r2 = covered(expired, '0x1');
        const c2 = await consentScreen(expired);
        answerConsent(expired.t, c2.popup, c2.m, false);
        const w2 = await shown(expired, 0, c2.popup);
        expect(w2.m.autoApprove).toMatchObject({ active: false });
        expect(w2.m.autoApprovePaused).toBeUndefined();
        answer(expired.t, w2.popup, w2.m, false);
        expect((await r2).error?.code).toBe(4001);
      });

      it('auto-approve never allowed', async () => {
        // Never allowed, 2 hours after the sign-in: the same.
        const never = await session(new Browser(), POLICY(), DAY_LONG);
        never.t.browser.timers.advance(2 * HOUR + 60_000);
        const r3 = covered(never, '0x1');
        const c3 = await consentScreen(never);
        answerConsent(never.t, c3.popup, c3.m, false);
        const w3 = await shown(never, 0, c3.popup);
        expect(w3.m.autoApprove).toMatchObject({ active: false });
        expect(w3.m.autoApprovePaused).toBeUndefined();
        answer(never.t, w3.popup, w3.m, false);
        expect((await r3).error?.code).toBe(4001);
      });
    });

    it('not told for an app with no auto-approve rules, however long nobody pressed anything', async () => {
      const s = await session(new Browser(), null, DAY_LONG);
      s.t.browser.timers.advance(2 * HOUR + 60_000);
      const reply = covered(s, '0x1');
      const { popup, m } = await shown(s);
      expect(m.autoApprovePaused).toBeUndefined();
      expect(m.autoApprove).toBeUndefined();
      answer(s.t, popup, m, false);
      expect((await reply).error?.code).toBe(4001);
    });

    it('not told when the API gives no answer about the consent: the vault doesn’t know that a pause is the reason', async () => {
      const s = await session(new Browser(), POLICY(), DAY_LONG);
      await grant(s);
      s.t.browser.timers.advance(2 * HOUR + 60_000);
      s.t.browser.backend.overrides.set('/v1/app', () => apiError(503, 'config_unavailable'));
      const reply = covered(s, '0x1');
      const { popup, m } = await shown(s);
      expect(m.autoApprovePaused).toBeUndefined();
      expect(m.autoApprove).toBeUndefined();
      answer(s.t, popup, m, false);
      expect((await reply).error?.code).toBe(4001);
      expect(autoSigned(s)).toBe(0);
    });

    it('several covered requests waiting together: each window is told until an Approve has been reported to the API; the one shown after that is still asked, with no line', async () => {
      const s = await session(new Browser(), POLICY(), DAY_LONG);
      await grant(s);
      s.t.browser.timers.advance(2 * HOUR + 60_000);
      const replies = ['0x1', '0x2', '0x3', '0x4'].map((nonce) => covered(s, nonce));
      await waitLabel(s.t, 'Review in Journear Passport');
      await queued(s.t, 4);
      const first = await shown(s);
      expect(first.m).toMatchObject({ position: 1, queued: 4, autoApprovePaused: true });
      // A Decline is nobody's press: the next one is told too.
      answer(s.t, first.popup, first.m, false);
      expect((await replies[0]!).error?.code).toBe(4001);
      const second = await shown(s, 1, first.popup);
      expect(second.m).toMatchObject({ position: 2, autoApprovePaused: true });
      // An Approve whose report is still on its way to the API: the next one is told as well.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      s.t.browser.backend.overrides.set('/v1/vault/touch', async () => {
        await held;
        return undefined;
      });
      answer(s.t, first.popup, second.m, true);
      expect((await replies[1]!).result).toMatch(/^0x02/u);
      const third = await shown(s, 2, first.popup);
      expect(third.m).toMatchObject({ position: 3, autoApprovePaused: true });
      // The report lands while the third is on screen. The fourth was already waiting, so it is still asked; but
      // auto-approve is no longer paused, and its window doesn't say that it is.
      release();
      await reported(s);
      answer(s.t, first.popup, third.m, true);
      expect((await replies[2]!).result).toMatch(/^0x02/u);
      const fourth = await shown(s, 3, first.popup);
      expect(fourth.m).toMatchObject({ position: 4 });
      expect(fourth.m.autoApprovePaused).toBeUndefined();
      expect(fourth.m.autoApprove).toBeUndefined();
      answer(s.t, first.popup, fourth.m, true);
      expect((await replies[3]!).result).toMatch(/^0x02/u);
      first.popup.closed = true;
      // None of the four counted as an auto-signature; a request that arrives now is signed unasked.
      expect(autoSigned(s)).toBe(0);
      expect((await covered(s, '0x5')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(1);
    });

    // One test per case: the five sign-ins in one test took over 1 s on an idle machine and outran vitest's 5 s limit
    // under load, ending with its requests still waiting (2026-12-09).
    describe('a request that waited in the queue says what is true when it is shown: no line once the user stopped auto-approve, the app’s rules were taken away, the consent ran out, or the API said auto-approve is on again (an Approve in another tab)', () => {
      /** Two covered requests waiting while paused, the first on screen (told); `between` happens; the second's message. */
      async function secondAfter(x: Session, between: () => Promise<void>): Promise<Record<string, unknown>> {
        const r1 = covered(x, '0x1');
        const r2 = covered(x, '0x2');
        await waitLabel(x.t, 'Review in Journear Passport');
        await queued(x.t, 2);
        const one = await shown(x);
        expect(one.m).toMatchObject({ queued: 2, autoApprovePaused: true });
        await between();
        answer(x.t, one.popup, one.m, false);
        expect((await r1).error?.code).toBe(4001);
        const two = await shown(x, 1, one.popup);
        expect(two.m.autoApprove).toBeUndefined();
        answer(x.t, one.popup, two.m, false);
        expect((await r2).error?.code).toBe(4001);
        return two.m;
      }

      it('nothing in between: the second is told too (the check of the other cases)', async () => {
        const same = await session(new Browser(), POLICY(), DAY_LONG);
        await grant(same);
        same.t.browser.timers.advance(2 * HOUR + 60_000);
        expect((await secondAfter(same, async () => undefined)).autoApprovePaused).toBe(true);
      });

      it('the consent ran out', async () => {
        // The consent runs out (6 hours after the Allow) while the first window is up.
        const late = await session(new Browser(), POLICY(), DAY_LONG);
        await grant(late);
        late.t.browser.timers.advance(6 * HOUR - 60_000);
        expect((await secondAfter(late, async () => late.t.browser.timers.advance(2 * 60_000))).autoApprovePaused).toBeUndefined();
      });

      it('an Approve in another tab', async () => {
        // Another tab's Approve reached the API, and this tab's background read hears that auto-approve is on again.
        const other = await session(new Browser(), POLICY(), DAY_LONG);
        await grant(other);
        other.t.browser.timers.advance(2 * HOUR + 60_000);
        const heard = await secondAfter(other, async () => {
          shareOf(other).lastApprovedAtMs = other.t.browser.timers.now;
          const read = () => (other.t.vault as unknown as { consentRead: { status: string } | null }).consentRead?.status;
          expect(read()).toBe('idle');
          other.t.browser.timers.advance(POLICY_REFRESH_MS);
          for (let i = 0; i < 400 && read() !== 'active'; i++) await sleepReal(5);
          expect(read()).toBe('active');
        });
        expect(heard.autoApprovePaused).toBeUndefined();
      });

      it('stopped by the user', async () => {
        // Stopped by the user (here from the page's own call) while the first window is up.
        const s = await session(new Browser(), POLICY(), DAY_LONG);
        await grant(s);
        s.t.browser.timers.advance(2 * HOUR + 60_000);
        const a1 = covered(s, '0x1');
        const a2 = covered(s, '0x2');
        await waitLabel(s.t, 'Review in Journear Passport');
        await queued(s.t, 2);
        const first = await shown(s);
        expect(first.m).toMatchObject({ queued: 2, autoApprovePaused: true });
        expect((await s.t.request('hana_revokeAutoApprove')).result).toBeNull();
        answer(s.t, first.popup, first.m, false);
        expect((await a1).error?.code).toBe(4001);
        const second = await shown(s, 1, first.popup);
        expect(second.m.autoApprovePaused).toBeUndefined();
        answer(s.t, first.popup, second.m, false);
        expect((await a2).error?.code).toBe(4001);
      });

      it('the app’s rules taken away', async () => {
        // The app's rules removed (the background read drops the policy) while the first window is up.
        const p = await session(new Browser(), POLICY(), DAY_LONG);
        await grant(p);
        p.t.browser.timers.advance(2 * HOUR + 60_000);
        const b1 = covered(p, '0x1');
        const b2 = covered(p, '0x2');
        await waitLabel(p.t, 'Review in Journear Passport');
        await queued(p.t, 2);
        const one = await shown(p);
        expect(one.m).toMatchObject({ queued: 2, autoApprovePaused: true });
        p.t.browser.backend.autoApprovePolicy = null;
        p.t.browser.timers.advance(POLICY_REFRESH_MS);
        for (let i = 0; i < 200 && (await p.t.request('hana_autoApproveStatus')).result !== null; i++) await sleepReal(5);
        expect((await p.t.request('hana_autoApproveStatus')).result).toBeNull();
        answer(p.t, one.popup, one.m, false);
        expect((await b1).error?.code).toBe(4001);
        const two = await shown(p, 1, one.popup);
        expect(two.m.autoApprovePaused).toBeUndefined();
        answer(p.t, one.popup, two.m, false);
        expect((await b2).error?.code).toBe(4001);
      });
    });

    it('a sign-in that isn’t saved: told for a covered request once the tab saw no press for 2 hours; not for one the policy doesn’t cover or one past today’s limit; of several waiting, each is told until one is approved', async () => {
      const s = await unsaved();
      await grant(s);
      // (A request on the way keeps the key in this tab's memory: an unsaved sign-in is dropped after 2 idle hours.)
      s.t.browser.timers.advance(90 * 60_000);
      expect((await covered(s, '0x9')).result).toMatch(/^0x02/u);
      s.t.browser.timers.advance(30 * 60_000);
      // Outside the policy while paused: no line, and no note (as before).
      const outside = uncovered(s);
      const u = await shown(s);
      expect(u.m.autoApprovePaused).toBeUndefined();
      expect(u.m.autoApprove).toBeUndefined();
      answer(s.t, u.popup, u.m, false);
      expect((await outside).error?.code).toBe(4001);
      u.popup.closed = true;
      // Four covered requests together.
      const replies = ['0x1', '0x2', '0x3', '0x5'].map((nonce) => covered(s, nonce));
      await waitLabel(s.t, 'Review in Journear Passport');
      await queued(s.t, 4);
      const first = await shown(s);
      expect(first.m).toMatchObject({ position: 1, queued: 4, autoApprovePaused: true });
      expect(first.m.autoApprove).toBeUndefined();
      answer(s.t, first.popup, first.m, false);
      expect((await replies[0]!).error?.code).toBe(4001);
      const second = await shown(s, 1, first.popup);
      expect(second.m).toMatchObject({ autoApprovePaused: true });
      answer(s.t, first.popup, second.m, true);
      expect((await replies[1]!).result).toMatch(/^0x02/u);
      // The third was put on screen at the moment of that Approve, before the vault had dealt with it: told as well.
      const third = await shown(s, 2, first.popup);
      expect(third.m).toMatchObject({ autoApprovePaused: true });
      answer(s.t, first.popup, third.m, true);
      expect((await replies[2]!).result).toMatch(/^0x02/u);
      // By now the tab has seen an Approve: the fourth, already waiting, is still asked, with no line.
      const fourth = await shown(s, 3, first.popup);
      expect(fourth.m.autoApprovePaused).toBeUndefined();
      expect(fourth.m.autoApprove).toBeUndefined();
      answer(s.t, first.popup, fourth.m, true);
      expect((await replies[3]!).result).toMatch(/^0x02/u);
      first.popup.closed = true;
      expect(autoSigned(s)).toBe(1);
      expect((await covered(s, '0x4')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(2);
      expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(0);

      // Today's limit (3) used up before the pause: not told.
      const limit = await unsaved(POLICY());
      await grant(limit);
      for (const nonce of ['0x1', '0x2']) expect((await covered(limit, nonce)).result).toMatch(/^0x02/u);
      limit.t.browser.timers.advance(90 * 60_000);
      expect((await covered(limit, '0x3')).result).toMatch(/^0x02/u);
      limit.t.browser.timers.advance(30 * 60_000);
      await approveCovered(limit, '0x4', 'other');
    });
  });

  describe('the touch that tells the API of a press (the review of PR 210)', () => {
    const MIN = 60_000;
    const touches = (b: Browser) => b.backend.count('/v1/vault/touch');
    const settle = () => sleepReal(30);
    /** The vault's one delayed touch is armed (here: the retry of a touch that got no answer). */
    const touchTimerOf = (x: Session) => (x.t.vault as unknown as { session: { touchTimer?: unknown } | null }).session?.touchTimer ?? null;
    const retryArmed = async (x: Session) => {
      for (let i = 0; i < 200 && touchTimerOf(x) === null; i++) await sleepReal(5);
      expect(touchTimerOf(x)).not.toBeNull();
    };
    const touched = async (b: Browser, n: number) => {
      for (let i = 0; i < 200 && touches(b) < n; i++) await sleepReal(5);
      expect(touches(b)).toBe(n);
    };
    /**
     * The touch on its way has been answered, well or badly, and the vault has dealt with the answer. A touch is
     * counted when it arrives at the fake API, before it is answered: a test that moves the clock next must wait
     * for this, or the touch's own 15-second limit fires in the jump.
     */
    const answered = async (x: Session) => {
      const touching = () => (x.t.vault as unknown as { session: { touching?: unknown } | null }).session?.touching;
      for (let i = 0; i < 400 && touching(); i++) await sleepReal(5);
      expect(touching() ?? null).toBeNull();
    };

    it('a press inside the 10-minute window is not dropped: one delayed touch at the window’s end reports it, so another tab is auto-approved 1 h 56 min after that press', async () => {
      const browser = new Browser();
      const a = await session(browser, POLICY(), DAY_LONG);
      await grant(a);
      browser.timers.advance(HOUR);
      const b = await reload(browser);
      await approveUncovered(a);
      await touched(browser, 1);
      await written(a, START_MS + HOUR);
      // The person approves again 9 minutes later: inside the window, so no touch yet.
      browser.timers.advance(9 * MIN);
      await approveUncovered(a);
      await settle();
      expect(touches(browser)).toBe(1);
      expect(shareOf(a).lastApprovedAtMs).toBe(START_MS + HOUR);
      // The window's end, a minute later: the press is reported.
      browser.timers.advance(MIN);
      await touched(browser, 2);
      await written(a, START_MS + HOUR + 10 * MIN);
      // Nothing re-arms: with no further press, no further touch.
      browser.timers.advance(10 * MIN);
      await settle();
      browser.timers.advance(10 * MIN);
      await settle();
      expect(touches(browser)).toBe(2);
      // 3 h 05: the first touch is 2 h 05 old, the last press 1 h 56. The other tab, which saw nobody, is auto-approved.
      browser.timers.advance(95 * MIN);
      expect((await covered(b, '0x1')).result).toMatch(/^0x02/u);
      expect(autoSigned(b)).toBe(1);
      // 3 h 11: more than 2 hours after the API's time (1 h 10). Nobody since: the request is asked.
      browser.timers.advance(6 * MIN);
      await approveCovered(b, '0x2');
      expect(await status(b)).toBe('logged_in');
    });

    it('while the API says the consent is idle, an approval is reported at once, even inside the tab’s 10-minute window, and auto-approve works again', async () => {
      const browser = new Browser();
      const s = await session(browser, POLICY(), DAY_LONG);
      await grant(s);
      browser.timers.advance(HOUR);
      await approveUncovered(s);
      await touched(browser, 1);
      await answered(s);
      // 5 minutes into the tab's window, the API's time is found far behind (as a test stack that moves it back does).
      browser.timers.advance(5 * MIN);
      shareOf(s).lastApprovedAtMs = browser.timers.now - 2 * HOUR - MIN;
      // The tab's last `active` answer is good for 10 seconds: after that it asks again and hears `idle`.
      await settle();
      browser.timers.advance(11_000);
      await approveUncovered(s);
      await touched(browser, 2);
      for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs !== browser.timers.now; i++) await sleepReal(5);
      expect(shareOf(s).lastApprovedAtMs).toBe(browser.timers.now);
      expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(1);
      expect(await status(s)).toBe('logged_in');
    });

    it('only a press causes a touch: none with no press, none from a timer that fires late (the press is then too old to report), none after the session ended', async () => {
      const browser = new Browser();
      const s = await session(browser, POLICY(), DAY_LONG);
      await grant(s);
      browser.timers.advance(HOUR);
      await approveUncovered(s);
      await touched(browser, 1);
      await answered(s);
      // Covered requests, status reads and time: no touch, and no timer is left armed for one.
      expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
      await s.t.request('hana_autoApproveStatus');
      browser.timers.advance(10 * MIN);
      await settle();
      browser.timers.advance(30 * MIN);
      await settle();
      expect(touches(browser)).toBe(1);
      // A press inside a new window, then the device sleeps: the timer fires an hour late and reports nothing.
      await approveUncovered(s);
      await touched(browser, 2);
      await answered(s);
      browser.timers.advance(5 * MIN);
      await approveUncovered(s);
      const stored = shareOf(s).lastApprovedAtMs;
      browser.timers.advance(HOUR);
      await settle();
      expect(touches(browser)).toBe(2);
      expect(shareOf(s).lastApprovedAtMs).toBe(stored);
      // A press inside a window, then a sign-out before the window's end: the timer is gone with the session.
      await approveUncovered(s);
      await touched(browser, 3);
      await answered(s);
      browser.timers.advance(5 * MIN);
      await approveUncovered(s);
      expect((await s.t.request('hana_logout')).error).toBeUndefined();
      browser.timers.advance(5 * MIN);
      await settle();
      browser.timers.advance(HOUR);
      await settle();
      expect(touches(browser)).toBe(3);
    });

    it('a touch the API doesn’t answer is sent once more 30 seconds later; if that fails too, nothing more is sent until the next press, which sends at once', async () => {
      const browser = new Browser();
      const s = await session(browser, POLICY(), DAY_LONG);
      await grant(s);
      browser.timers.advance(HOUR);
      browser.backend.overrides.set('/v1/vault/touch', () => apiError(503, 'config_unavailable'));
      await approveUncovered(s);
      await touched(browser, 1);
      await retryArmed(s);
      expect(shareOf(s).lastApprovedAtMs).toBe(START_MS);
      // The one retry, answered this time: the API's time is the retry's.
      browser.backend.overrides.delete('/v1/vault/touch');
      browser.timers.advance(30_000);
      await touched(browser, 2);
      for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs === START_MS; i++) await sleepReal(5);
      expect(shareOf(s).lastApprovedAtMs).toBe(START_MS + HOUR + 30_000);
      // A press 20 minutes later whose touch and retry both fail: two attempts, then none.
      browser.timers.advance(20 * MIN);
      browser.backend.overrides.set('/v1/vault/touch', () => apiError(503, 'config_unavailable'));
      await approveUncovered(s);
      await touched(browser, 3);
      await retryArmed(s);
      browser.timers.advance(30_000);
      await touched(browser, 4);
      await answered(s);
      await settle();
      expect(touchTimerOf(s)).toBeNull();
      browser.timers.advance(30_000);
      await settle();
      browser.timers.advance(10 * MIN);
      await settle();
      expect(touches(browser)).toBe(4);
      expect(shareOf(s).lastApprovedAtMs).toBe(START_MS + HOUR + 30_000);
      // The next press is sent at once (the failed ones started no window), and lands.
      browser.backend.overrides.delete('/v1/vault/touch');
      await approveUncovered(s);
      await touched(browser, 5);
      for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs === START_MS + HOUR + 30_000; i++) await sleepReal(5);
      expect(shareOf(s).lastApprovedAtMs).toBe(browser.timers.now);
    });

    it('a refusal the API answered with (400, 401, 403) is not retried: no second touch after 30 seconds, and the next press sends at once', async () => {
      const browser = new Browser();
      const s = await session(browser, POLICY(), DAY_LONG);
      await grant(s);
      browser.timers.advance(HOUR);
      let n = 0;
      for (const [httpStatus, code] of [
        [400, 'bad_request'],
        [401, 'invalid_signature'],
        [403, 'origin_not_allowed'],
      ] as const) {
        browser.backend.overrides.set('/v1/vault/touch', () => apiError(httpStatus, code));
        await approveUncovered(s);
        await touched(browser, ++n);
        await answered(s);
        await settle();
        expect(touchTimerOf(s), String(httpStatus)).toBeNull();
        browser.timers.advance(30_000);
        await settle();
        expect(touches(browser), String(httpStatus)).toBe(n);
        expect(await status(s)).toBe('logged_in');
      }
      expect(shareOf(s).lastApprovedAtMs).toBe(START_MS);
      // The refused touches started no window: the next press, seconds later, is sent at once and lands.
      browser.backend.overrides.delete('/v1/vault/touch');
      await approveUncovered(s);
      await touched(browser, n + 1);
      for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs === START_MS; i++) await sleepReal(5);
      expect(shareOf(s).lastApprovedAtMs).toBe(browser.timers.now);
    });

    it('a touch that waits for the app’s lock until its press is over 10 minutes old is dropped under the lock, before it is signed: nothing is sent, nothing is retried; one that gets the lock in time is sent', async () => {
      const browser = new Browser();
      const s = await session(browser, POLICY(), DAY_LONG);
      await grant(s);
      browser.timers.advance(HOUR);
      const lockName = (s.t.vault as unknown as { lockName: string }).lockName;
      /** Another tab's call holding the app's lock (one the API is slow to answer): resolves once it is held. */
      const hold = async (): Promise<() => void> => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        let entered!: () => void;
        const inLock = new Promise<void>((resolve) => (entered = resolve));
        void browser.locks.request(lockName, async () => {
          entered();
          await held;
        });
        await inLock;
        return release;
      };
      /** An approval pressed while the lock is held: its touch queues behind the holder. */
      const approveBehindLock = async (): Promise<() => void> => {
        const reply = s.t.request('stellar_signTransaction', { xdr: stellarTx(s.stellar, [invoke(UNLISTED, 'swap', [addr(s.stellar)])]), networkPassphrase: PASSPHRASE });
        await waitLabel(s.t, 'Review in Journear Passport');
        const popup = openApproval(s.t);
        const m = await popup.next('hana:approve-request');
        const release = await hold();
        answer(s.t, popup, m, true);
        expect((await reply).result).toBeDefined();
        popup.closed = true;
        await settle();
        expect((s.t.vault as unknown as { session: { touching?: unknown } }).session.touching).toBeTruthy();
        return release;
      };
      // Held for 10 minutes and a millisecond: the press is too old when the touch gets the lock.
      const late = await approveBehindLock();
      expect(touches(browser)).toBe(0);
      browser.timers.advance(10 * MIN + 1);
      late();
      for (let i = 0; i < 200 && (s.t.vault as unknown as { session: { touching?: unknown } }).session.touching; i++) await sleepReal(5);
      expect(touches(browser)).toBe(0);
      expect(shareOf(s).lastApprovedAtMs).toBe(START_MS);
      expect(touchTimerOf(s)).toBeNull();
      browser.timers.advance(30_000);
      await settle();
      expect(touches(browser)).toBe(0);
      expect(await status(s)).toBe('logged_in');
      // Held for exactly 10 minutes: still in time, so it is signed and sent, and the API's time is that moment.
      const inTime = await approveBehindLock();
      expect(touches(browser)).toBe(0);
      browser.timers.advance(10 * MIN);
      inTime();
      await touched(browser, 1);
      for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs === START_MS; i++) await sleepReal(5);
      expect(shareOf(s).lastApprovedAtMs).toBe(browser.timers.now);
    });

    it('a touch that never answers is given up after 15 seconds: the covered request waiting on it is then asked in the approval window and the session goes on; the next press sends at once, and its unanswered touch is sent once more', async () => {
      const s = await session(new Browser(), POLICY(), DAY_LONG);
      await grant(s);
      s.t.browser.timers.advance(2 * HOUR + MIN);
      s.t.browser.backend.overrides.set('/v1/vault/touch', () => new Promise<undefined>(() => undefined));
      await approveUncovered(s);
      await touched(s.t.browser, 1);
      const reply = covered(s, '0x1');
      await settle();
      expect(s.t.launcher.label).not.toBe('Review in Journear Passport');
      s.t.browser.timers.advance(15_000);
      await waitLabel(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      const asked = await popup.next('hana:approve-request');
      // The touch was given up, and the read that followed was answered `idle` (the API heard of no press): told.
      expect(asked.autoApprovePaused).toBe(true);
      expect(asked.autoApprove).toBeUndefined();
      answer(s.t, popup, asked, true);
      expect((await reply).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(0);
      expect(await status(s)).toBe('logged_in');
      // That approval's press is sent at once (the touch given up started no window); the API is still silent.
      await touched(s.t.browser, 2);
      expect(shareOf(s).lastApprovedAtMs).toBe(START_MS);
      // The API answers again. The second touch is given up at its 15 seconds, and sent once more 30 seconds later:
      // answered, it makes the next covered request auto-approved.
      s.t.browser.backend.overrides.delete('/v1/vault/touch');
      s.t.browser.timers.advance(15_000);
      await retryArmed(s);
      expect(touches(s.t.browser)).toBe(2);
      s.t.browser.timers.advance(30_000);
      await touched(s.t.browser, 3);
      for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs === START_MS; i++) await sleepReal(5);
      expect(shareOf(s).lastApprovedAtMs).toBe(START_MS + 2 * HOUR + MIN + 60_000);
      expect((await covered(s, '0x2')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(1);
    });
  });

  describe('an `idle` answer, then an API that doesn’t answer (the review of PR 210)', () => {
    it('the covered request is asked and the person’s Approve signs it; while the API hasn’t heard of the press nothing is auto-signed (the next covered request is asked again), and once it answers, the next press brings auto-approve back', async () => {
      const browser = new Browser();
      const s = await session(browser, POLICY(), DAY_LONG);
      await grant(s);
      browser.timers.advance(2 * HOUR + 60_000);
      const ended = endings(s);
      browser.backend.overrides.set('/v1/vault/touch', () => apiError(503, 'config_unavailable'));
      /** The touch of the press just made was sent and refused (not still on its way when the test goes on). */
      const touchFailed = async (n: number) => {
        for (let i = 0; i < 200 && browser.backend.count('/v1/vault/touch') < n; i++) await sleepReal(5);
        for (let i = 0; i < 200 && (s.t.vault as unknown as { session: { touching?: unknown } }).session.touching; i++) await sleepReal(5);
        expect(browser.backend.count('/v1/vault/touch')).toBe(n);
        expect(shareOf(s).lastApprovedAtMs).toBe(START_MS);
      };
      await approveCovered(s, '0x1');
      await touchFailed(1);
      // The API's answer is still `idle`: asked again. This tab saw the press a moment ago, and that signs nothing.
      await approveCovered(s, '0x2');
      await touchFailed(2);
      expect(autoSigned(s)).toBe(0);
      // The API answers again, and still says `idle` (it heard of no press): asked once more. This press's touch lands,
      // and the next covered request is auto-signed.
      browser.backend.overrides.delete('/v1/vault/touch');
      await approveCovered(s, '0x3');
      for (let i = 0; i < 200 && shareOf(s).lastApprovedAtMs === START_MS; i++) await sleepReal(5);
      expect(shareOf(s).lastApprovedAtMs).toBe(browser.timers.now);
      expect((await covered(s, '0x4')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(1);
      // Through all of it nobody was signed out: no revoke, no unlock, the record kept.
      expect(endings(s)).toBe(ended);
      expect(await status(s)).toBe('logged_in');
      expect(browser.backend.count('/v1/vault/revoke')).toBe(0);
      expect(shareOf(s).revoked).toBe(false);
      const store = await openRecordStore(browser.idb);
      expect(await store.get(recordKey(ENV.signer, APP_ID, SCOPE, 0))).toBeDefined();
    });

    it('an `idle` answer that has gone stale decides nothing: with the API then silent, a covered request is asked in the approval window, nothing is auto-signed and the session is not ended', async () => {
      const s = await session(new Browser(), POLICY(), DAY_LONG);
      await grant(s);
      s.t.browser.timers.advance(2 * HOUR + 60_000);
      // A request the policy doesn't cover reads the status (`idle`) and is turned down in its window: nobody pressed Approve.
      const first = s.t.request('stellar_signTransaction', { xdr: stellarTx(s.stellar, [invoke(UNLISTED, 'swap', [addr(s.stellar)])]), networkPassphrase: PASSPHRASE });
      await waitLabel(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      answer(s.t, popup, await popup.next('hana:approve-request'), false);
      expect((await first).error?.code).toBe(4001);
      popup.closed = true;
      expect((s.t.vault as unknown as { consentRead: { status: string } | null }).consentRead?.status).toBe('idle');
      // The API stops answering; 11 seconds later the `idle` answer is too old to act on.
      s.t.browser.backend.overrides.set('/v1/app', () => apiError(503, 'config_unavailable'));
      s.t.browser.timers.advance(11_000);
      const reply = covered(s, '0x1');
      await waitLabel(s.t, 'Review in Journear Passport');
      const second = openApproval(s.t);
      const asked = await second.next('hana:approve-request');
      // A stale `idle` is no answer: the window is not told "paused" (the vault doesn't know that it is).
      expect(asked.autoApprovePaused).toBeUndefined();
      expect(asked.autoApprove).toBeUndefined();
      answer(s.t, second, asked, false);
      expect((await reply).error?.code).toBe(4001);
      expect(autoSigned(s)).toBe(0);
      expect(await status(s)).toBe('logged_in');
      expect(shareOf(s).revoked).toBe(false);
    });
  });

  it('an idle consent stays granted: hana_requestAutoApprove answers granted with no screen, the status read still shows it, and the minute’s background read clears nothing and ends nothing', async () => {
    const s = await session(new Browser(), POLICY(), DAY_LONG);
    await grant(s);
    s.t.browser.timers.advance(HOUR);
    expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
    s.t.browser.timers.advance(HOUR + 60_000);
    const id = [...s.t.browser.backend.consents.keys()].at(-1)!;
    expect(s.t.browser.backend.consentStatusOf(id)).toBe('idle');
    // Minutes of background reads, each answered 'idle'.
    for (let i = 0; i < 5; i++) {
      s.t.browser.timers.advance(POLICY_REFRESH_MS);
      await sleepReal(10);
    }
    expect(await status(s)).toBe('logged_in');
    expect((await s.t.request('hana_requestAutoApprove')).result).toMatchObject({ granted: true, policyId: PID });
    expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: PID, used: { count: 1 } });
    expect(s.t.browser.backend.consents.get(id)!.revoked).toBe(false);
  });

  describe('a sign-in that isn’t saved (`none` mode): the same rule, from the tab’s own memory of the last press', () => {
    const MIN = 60_000;
    /** A sign-in kept in this tab only; the app's idle limit is 12 h, so the key stays in memory 2 h after each request. */
    const memoryOnly = (settings: { idleTtlMs?: number } = {}, tabOptions: { fakePerf?: boolean } = {}) =>
      session(new Browser(), ROOMY(), { settings: { persistence: 'none', idleTtlMs: 12 * HOUR, ...settings } }, tabOptions);
    /** The tab's memory of the last press (not secret: two clock readings). */
    const pressOf = (s: Session) => {
      const seen = (s.t.vault as unknown as { session: { personSeen: { at: number; perf: number } | null } | null }).session?.personSeen;
      return seen ? { ...seen } : null;
    };
    const sessionOf = (s: Session) => (s.t.vault as unknown as { session: { share: unknown; touchTimer?: unknown; unreported?: unknown; touching?: unknown } }).session;

    it('a tab kept busy by covered requests is auto-signed until exactly 2 hours after the last press (the Allow), then asked; nobody is signed out, one Approve brings auto-approve back, and the API is told nothing', async () => {
      const s = await memoryOnly();
      // The sign-in is a press.
      expect(pressOf(s)!.at).toBe(s.t.browser.timers.now);
      s.t.browser.timers.advance(10 * MIN);
      await grant(s);
      const allowedAt = s.t.browser.timers.now;
      expect(pressOf(s)!.at).toBe(allowedAt);
      expect(sessionOf(s).share).toBeNull();
      s.t.browser.timers.advance(90 * MIN);
      expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
      // One millisecond short of 2 hours after the Allow: auto-signed.
      s.t.browser.timers.advance(30 * MIN - 1);
      expect((await covered(s, '0x2')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(2);
      // At 2 hours: asked. The covered requests before it kept the key in memory and refreshed nothing else.
      s.t.browser.timers.advance(1);
      expect(pressOf(s)!.at).toBe(allowedAt);
      const ended = endings(s);
      await declineCovered(s, '0x3');
      expect(pressOf(s)!.at).toBe(allowedAt);
      await approveCovered(s, '0x3');
      expect(pressOf(s)!.at).toBe(s.t.browser.timers.now);
      expect((await covered(s, '0x4')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(3);
      // 2 more hours from that Approve.
      s.t.browser.timers.advance(2 * HOUR - 1);
      expect((await covered(s, '0x5')).result).toMatch(/^0x02/u);
      s.t.browser.timers.advance(1);
      await approveCovered(s, '0x6');
      expect(autoSigned(s)).toBe(4);
      // The same session and the same consent throughout; no share exists, and nothing was reported or revoked.
      expect(endings(s)).toBe(ended);
      expect(await status(s)).toBe('logged_in');
      expect(s.t.browser.backend.consents.size).toBe(1);
      expect([...s.t.browser.backend.consents.values()][0]!.revoked).toBe(false);
      expect(s.t.browser.backend.shares.size).toBe(0);
      expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(0);
      expect(s.t.browser.backend.count('/v1/vault/consents/revoke')).toBe(0);
      expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: ROOMY_PID });
    });

    it('nothing a page can do by itself refreshes it: covered requests, reads, asking for auto-approve again, declined windows and time arm no timer and leave the last press where it was', async () => {
      const s = await memoryOnly();
      await grant(s);
      const press = pressOf(s)!;
      for (let i = 1; i <= 5; i++) {
        s.t.browser.timers.advance(20 * MIN);
        expect((await covered(s, `0x${i}`)).result).toMatch(/^0x02/u);
        await s.t.request('hana_status');
        await s.t.request('eth_accounts');
        expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: ROOMY_PID });
        expect((await s.t.request('hana_requestAutoApprove')).result).toMatchObject({ granted: true, policyId: ROOMY_PID });
        expect(pressOf(s)).toEqual(press);
        // No timer that could report or renew a press is armed, and no touch is on its way (there is no share).
        expect(sessionOf(s).touchTimer ?? null).toBeNull();
        expect(sessionOf(s).unreported ?? null).toBeNull();
        expect(sessionOf(s).touching ?? null).toBeNull();
      }
      expect(autoSigned(s)).toBe(5);
      // 1 h 40 min in: a request the policy doesn't cover is shown and declined. A window that was only shown is no press.
      const uncovered = s.t.request('stellar_signTransaction', { xdr: stellarTx(s.stellar, [invoke(UNLISTED, 'swap', [addr(s.stellar)])]), networkPassphrase: PASSPHRASE });
      await waitLabel(s.t, 'Review in Journear Passport');
      const popup = openApproval(s.t);
      answer(s.t, popup, await popup.next('hana:approve-request'), false);
      expect((await uncovered).error?.code).toBe(4001);
      popup.closed = true;
      expect(pressOf(s)).toEqual(press);
      // 2 h 1 min: asked, however busy the page kept the tab; and asked again, and again after asking for auto-approve.
      s.t.browser.timers.advance(21 * MIN);
      await declineCovered(s, '0x6');
      expect((await s.t.request('hana_requestAutoApprove')).result).toMatchObject({ granted: true, policyId: ROOMY_PID });
      expect((await s.t.request('hana_autoApproveStatus')).result).toMatchObject({ policyId: ROOMY_PID, used: { count: 5 } });
      await declineCovered(s, '0x6');
      expect(pressOf(s)).toEqual(press);
      expect(autoSigned(s)).toBe(5);
      expect(await status(s)).toBe('logged_in');
      expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(0);
    });

    it('an approval of a request the policy doesn’t cover is a press too, and the 2 hours count from the latest press, not from the sign-in', async () => {
      const s = await memoryOnly();
      await grant(s);
      s.t.browser.timers.advance(90 * MIN);
      await approveUncovered(s);
      expect(pressOf(s)!.at).toBe(s.t.browser.timers.now);
      // 3 h 29 after the Allow, 1 h 59 after that approval: auto-signed. Two minutes later: asked.
      s.t.browser.timers.advance(119 * MIN);
      expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(1);
      s.t.browser.timers.advance(2 * MIN);
      await approveCovered(s, '0x2');
      expect(s.t.browser.backend.count('/v1/vault/touch')).toBe(0);
    });

    it('the limit is the app’s idle limit when that is shorter than 2 hours', async () => {
      const s = await memoryOnly({ idleTtlMs: 30 * MIN });
      await grant(s);
      s.t.browser.timers.advance(20 * MIN);
      expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
      s.t.browser.timers.advance(10 * MIN - 1);
      expect((await covered(s, '0x2')).result).toMatch(/^0x02/u);
      s.t.browser.timers.advance(1);
      await approveCovered(s, '0x3');
      expect((await covered(s, '0x4')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(3);
      expect(await status(s)).toBe('logged_in');
    });

    it('two clocks, the larger wins: a device that slept (the monotonic timer stood still) is asked by the wall clock, and a device clock that stood still or went back is asked by the monotonic timer', async () => {
      // Asleep: 31 minutes pass on the wall clock only.
      const asleep = await memoryOnly({}, { fakePerf: true });
      await grant(asleep);
      asleep.t.browser.timers.advance(90 * MIN);
      expect((await covered(asleep, '0x1')).result).toMatch(/^0x02/u);
      asleep.t.browser.timers.now += 31 * MIN;
      await approveCovered(asleep, '0x2');
      // The wall clock held still (set back as fast as it ran): 31 minutes pass on the monotonic timer only.
      const setBack = await memoryOnly({}, { fakePerf: true });
      await grant(setBack);
      setBack.t.browser.timers.advance(90 * MIN);
      expect((await covered(setBack, '0x1')).result).toMatch(/^0x02/u);
      setBack.t.browser.timers.perf += 31 * MIN;
      await approveCovered(setBack, '0x2');
      // With both clocks short of the limit (1 h 59 on each), nothing is asked.
      const inTime = await memoryOnly({}, { fakePerf: true });
      await grant(inTime);
      inTime.t.browser.timers.advance(90 * MIN);
      expect((await covered(inTime, '0x1')).result).toMatch(/^0x02/u);
      inTime.t.browser.timers.advance(29 * MIN);
      expect((await covered(inTime, '0x2')).result).toMatch(/^0x02/u);
      expect(autoSigned(inTime)).toBe(2);
    });

    it('a sign-in the browser couldn’t save (storage refused) is kept in this tab only, and gets the same rule', async () => {
      const browser = new Browser();
      browser.storeFails = true;
      const s = await session(browser, POLICY(), DAY_LONG);
      expect(sessionOf(s).share).toBeNull();
      await grant(s);
      s.t.browser.timers.advance(90 * MIN);
      expect((await covered(s, '0x1')).result).toMatch(/^0x02/u);
      s.t.browser.timers.advance(31 * MIN);
      await approveCovered(s, '0x2');
      expect((await covered(s, '0x3')).result).toMatch(/^0x02/u);
      expect(autoSigned(s)).toBe(2);
    });
  });
});
