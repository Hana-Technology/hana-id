// The vault's sponsored EVM action (D855, D856; src/vault/evm-sponsor.ts) against a fake sponsorship API that checks
// what the real one will: the session proof on both calls (core checkEvmSponsorSessionProof), the Execute signature
// over the pinned implementation, the authorization. Thinking as a malicious page and as a lying API: neither may get
// a signature over anything the window didn't show, nor choose the delegate, relayer, chain or account; no signature
// reaches the page, an error or the result.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkEvmSponsorSessionProof, parsePortRequest } from '@hana-id/core';
import { decodeSponsoredAction } from '@hana-id/core/decode';
import { APP_ID, type ApiCall, Browser, apiError, deliverToken, persisted, ENV, type Google, PK, popupHello, sleepReal, type Tab, START_MS, REJECT_ENDS, answer, endUnapproved, google, login, makeConfig, openApproval, readyTab, waitLauncher } from './harness.ts';
import { SPONSOR_DELEGATES, decodeSponsorSubject, recoverAuthorization, recoverExecuteSigner } from '@hana-id/core/evm-sponsor';
import type { HanaEnv } from '../../src/hana-env.ts';
import { SPONSOR_TEXT, approvedSubject, setupNonce, sponsorChains, sponsorPreflight, sponsoredApproval } from '../../src/vault/evm-sponsor.ts';
import { PERSIST_SHARE_TIMEOUT_MS } from '../../src/vault/vault.ts';

/** A well-known test address (anvil's first published dev account). */
const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as const;

const DELEGATE = (SPONSOR_DELEGATES[31337] as { address: `0x${string}` }).address;
/** anvil's published second dev account's address (a public test vector), as the e2e stack's relayer. */
const RELAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const CHECK_IN = '0xa84BBd91a395ae028eE2890DcA0e20570C1Aa39e';
const CALL = { to: CHECK_IN, value: '0x0' as const, data: '0x183ff085' as const };
const RPC_A = 'https://evm-a.test/a';
const RPC_B = 'https://evm-b.test/b';
const SPONSOR_ENV: HanaEnv = Object.freeze({ ...ENV, name: 'local-test', evmSponsor: Object.freeze({ '31337': Object.freeze({ delegate: DELEGATE, relayer: RELAYER, rpc: RPC_A, rpcFallback: RPC_B }) }) });
const DESIGNATOR = `0xef0100${DELEGATE.slice(2).toLowerCase()}`;
const OTHER_DESIGNATOR = `0xef0100${'42'.repeat(20)}`;

/**
 * The chain as the build's two endpoints answer it (D855): the account's code and its latest and pending transaction
 * counts. Each endpoint can lie (`lies`) or be down (`down`); `reads` counts what the vault asked.
 */
class FakeEvmChain {
  code = '0x';
  latest = 3n;
  pending = 3n;
  chainId = 31337;
  readonly down = new Set<string>();
  readonly lies = new Map<string, Partial<{ code: string; latest: bigint; pending: bigint; chainId: number }>>();
  readonly reads: { endpoint: string; method: string }[] = [];
  /** Turns an endpoint's honest JSON-RPC answer (its body text) into the HTTP answer it gives (an error status, padding). */
  readonly raw = new Map<string, (body: string) => Response>();

  constructor(t: Tab) {
    for (const [path, endpoint] of [['/a', RPC_A], ['/b', RPC_B]] as const) t.browser.backend.overrides.set(path, (call) => this.answer(endpoint, call));
  }

  private answer(endpoint: string, call: ApiCall): Response {
    if (this.down.has(endpoint)) throw new TypeError('Failed to fetch');
    const b = call.body as { id: unknown; method: string; params: unknown[] };
    this.reads.push({ endpoint, method: b.method });
    const v = { code: this.code, latest: this.latest, pending: this.pending, chainId: this.chainId, ...this.lies.get(endpoint) };
    const result =
      b.method === 'eth_chainId' ? `0x${v.chainId.toString(16)}` : b.method === 'eth_getCode' ? v.code : b.method === 'eth_getTransactionCount' ? `0x${(b.params[1] === 'pending' ? v.pending : v.latest).toString(16)}` : null;
    const raw = this.raw.get(endpoint);
    const text = JSON.stringify({ jsonrpc: '2.0', id: b.id, result });
    return raw ? raw(text) : new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
  }

  /** The account set up with the pinned delegate, as a send with an authorization leaves it. */
  setUp(): void {
    this.code = DESIGNATOR;
    this.latest += 1n;
    this.pending = this.latest;
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** The sponsorship API as the vault meets it: prepare's hints, send's checks; each request's proof checked. */
class FakeSponsorApi {
  delegation: 'none' | 'journear' | 'other' = 'none';
  executeNonce = 0n;
  /** An accountNonce for prepare to answer instead of the chain's (a lying API). */
  lieNonce: bigint | null = null;
  /** Fields of prepare's answer to replace (a lying API). */
  lie: Record<string, unknown> = {};
  /** An answer to send instead of the normal one (a refusal, a network failure). */
  sendAnswer: (() => Response | Promise<Response>) | null = null;
  /** Resolves send when set (held until the test releases it). */
  hold: Promise<void> | null = null;
  readonly prepares: Record<string, unknown>[] = [];
  readonly sends: Record<string, unknown>[] = [];
  readonly proofRefusals: string[] = [];
  /** Prepare also checks the session's share, as the API does in 'session' mode; how often it found none. */
  checkShare = false;
  shareRefusals = 0;
  private seq = 0;

  readonly chain: FakeEvmChain;

  constructor(private readonly t: Tab) {
    this.chain = new FakeEvmChain(t);
    t.browser.backend.overrides.set('/v1/evm/sponsor/prepare', (call) => this.prepare(call));
    t.browser.backend.overrides.set('/v1/evm/sponsor/send', (call) => this.send(call));
  }

  private proof(call: ApiCall, method: 'prepare' | 'send'): Response | null {
    const r = checkEvmSponsorSessionProof({ method, body: call.body as Record<string, unknown>, ctx: { signer: ENV.signer, appId: APP_ID, parentOrigin: call.headers['x-hana-parent-origin'] ?? '' }, nowMs: this.t.browser.backend.serverNow() });
    if (r.ok) return null;
    this.proofRefusals.push(r.reason);
    return apiError(401, r.reason);
  }

  /**
   * The session's share, as the API's step after the proof (apps/api identity/token.ts `checkShare`): an app that keeps
   * logins has a share for the session, or the session is taken to have ended (410 `session_ended`, `unknown_share`).
   */
  private share(call: ApiCall): Response | null {
    const pk = JSON.stringify((call.body as { sessionProof?: { sessionPublicKey?: unknown } }).sessionProof?.sessionPublicKey);
    for (const s of this.t.browser.backend.shares.values()) if (JSON.stringify(Array.from(s.sessionPk)) === pk && !s.revoked) return null;
    this.shareRefusals += 1;
    return json(410, { error: 'The Journear Passport session has ended', code: 'session_ended', reason: 'unknown_share', requestId: 'rq' });
  }

  private prepare(call: ApiCall): Response {
    this.prepares.push(call.body as Record<string, unknown>);
    const refused = this.proof(call, 'prepare') ?? (this.checkShare ? this.share(call) : null);
    if (refused) return refused;
    return json(200, {
      delegation: this.delegation,
      accountNonce: (this.lieNonce ?? this.chain.latest).toString(),
      executeNonce: this.delegation === 'other' ? null : this.executeNonce.toString(),
      serverNow: Math.floor(this.t.browser.backend.serverNow() / 1000),
      relayer: RELAYER,
      implementation: DELEGATE,
      minGasFloor: '100000',
      maxMinGas: '240000',
      deadlineMaxS: 600,
      allowed: this.delegation !== 'other',
      ...(this.delegation === 'other' ? { reason: 'delegated_elsewhere' } : {}),
      requestId: 'rq',
      ...this.lie,
    });
  }

  private async send(call: ApiCall): Promise<Response> {
    const b = call.body as Record<string, unknown>;
    this.sends.push(b);
    const refused = this.proof(call, 'send');
    if (refused) return refused;
    if (this.hold) await this.hold;
    if (this.sendAnswer) return this.sendAnswer();
    const calls = (b.calls as { to: `0x${string}`; value: string; data: `0x${string}` }[]).map((c) => ({ to: c.to, value: BigInt(c.value), data: c.data }));
    // The implementation is always the pinned delegate (never the request's), as the API's step 3.
    const input = { chainId: b.chainId as number, account: b.account as `0x${string}`, implementation: DELEGATE, calls, nonce: BigInt(b.executeNonce as string), deadline: BigInt(b.deadline as string), relayer: b.relayer as `0x${string}`, minGas: BigInt(b.minGas as string) };
    if (recoverExecuteSigner(input, b.signature as `0x${string}`) !== b.account) return apiError(401, 'invalid_signature');
    const a = b.authorization as Record<string, unknown> | undefined;
    if (this.delegation === 'none' && !a) return apiError(409, 'delegation_required');
    if (a && recoverAuthorization({ chainId: a.chainId as number, address: a.address as `0x${string}`, nonce: BigInt(a.nonce as string), yParity: a.yParity as 0 | 1, r: a.r as `0x${string}`, s: a.s as `0x${string}` }) !== b.account) return apiError(401, 'invalid_authorization_signature');
    if (a) this.chain.setUp();
    this.delegation = 'journear';
    this.executeNonce += 1n;
    this.seq += 1;
    return json(200, { transactionHash: `0x${this.seq.toString(16).padStart(64, 'a')}`, status: 'executed', requestId: 'rq', extra: 'dropped' });
  }
}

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

async function session(o: { env?: HanaEnv; sdk?: string; config?: ReturnType<typeof makeConfig> } = {}): Promise<{ t: Tab; evm: `0x${string}`; api: FakeSponsorApi }> {
  const t = await readyTab(new Browser(), { googleJwk: g.jwk, env: o.env ?? SPONSOR_ENV, sdk: o.sdk ?? '0.5.0', ...(o.config ? { config: o.config } : {}) });
  tabs.push(t);
  const api = new FakeSponsorApi(t);
  const { reply } = await login(t, g);
  return { t, api, evm: (reply.result as { addresses: { evm: `0x${string}` } }).addresses.evm };
}

const send = (t: Tab, calls: unknown[] = [CALL], chainId = 31337) => t.request('evm_sendSponsored', { chainId, calls });

/**
 * The approval window the request is waiting on and its message: opened from the launcher, or `open` (the window an
 * earlier request used, which the vault keeps for the next one) with its `n`th request.
 */
async function windowOf(t: Tab, open?: { popup: ReturnType<typeof openApproval>; n: number }) {
  if (open) return { popup: open.popup, m: await open.popup.next('hana:approve-request', open.n) };
  await waitLauncher(t, 'Review in Journear Passport');
  const popup = openApproval(t);
  return { popup, m: await popup.next('hana:approve-request') };
}

const noWindow = (t: Tab) => expect(t.launcher.label).toBeNull();
/** No signature, authorization or digest of the batch is anywhere in what the page got. */
function nothingSigned(t: Tab, api: FakeSponsorApi): void {
  const page = JSON.stringify(t.portMessages);
  for (const b of api.sends) {
    expect(page).not.toContain((b.signature as string).slice(2, 40));
    const a = b.authorization as { r: string } | undefined;
    if (a) expect(page).not.toContain(a.r.slice(2, 40));
  }
}

describe('the build’s sponsored chains (status and ready, D855)', () => {
  it('are reported to an SDK of 0.5.0 or later, logged out and in', async () => {
    const { t } = await session();
    expect((await t.request('hana_status')).result).toMatchObject({ status: 'logged_in', sponsoredChains: [31337] });
    const fresh = await readyTab(new Browser(), { env: SPONSOR_ENV, sdk: '0.5.0' });
    tabs.push(fresh);
    expect((await fresh.request('hana_status')).result).toEqual({ status: 'logged_out', persistence: 'session', sponsoredChains: [31337] });
  });

  it('never to an older SDK (its validators refuse the key), nor from a build without sponsorship', async () => {
    const old = await readyTab(new Browser(), { env: SPONSOR_ENV, sdk: '0.4.1' });
    const none = await readyTab(new Browser(), { sdk: '0.5.0' });
    tabs.push(old, none);
    expect((await old.request('hana_status')).result).not.toHaveProperty('sponsoredChains');
    expect((await none.request('hana_status')).result).not.toHaveProperty('sponsoredChains');
  });

  it('a local chain only in a local build; a delegate other than the pinned one, a bad relayer or a mainnet never', () => {
    const entry = { delegate: DELEGATE, relayer: RELAYER, rpc: RPC_A };
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '31337': entry } }).map((c) => c.chainId)).toEqual([31337]);
    expect(sponsorChains({ name: 'sandbox-dev', evmSponsor: { '31337': entry } })).toEqual([]);
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '31337': { ...entry, delegate: RELAYER } } })).toEqual([]);
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '31337': { ...entry, relayer: '0x0000000000000000000000000000000000000000' } } })).toEqual([]);
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '31337': { ...entry, relayer: DELEGATE } } })).toEqual([]);
    // Chain 1 (a mainnet) and 84532 (no pinned delegate yet) never; nor a non-canonical key.
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '1': entry, '84532': entry, '031337': entry, '0': entry } })).toEqual([]);
    // Sonic testnet (14601) is a test chain but core pins no delegate there: even a build that names it sponsors nothing
    // (the vault's own check, after the generators'); Sonic mainnet (146) never.
    expect(SPONSOR_DELEGATES[14601]).toBeUndefined();
    const sonic = { delegate: DELEGATE, relayer: RELAYER, rpc: 'https://rpc.testnet.soniclabs.com', rpcFallback: 'https://sonic-testnet-v2.drpc.org' };
    expect(sponsorChains({ name: 'sandbox-dev', evmSponsor: { '14601': sonic, '146': sonic } })).toEqual([]);
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '14601': sonic } })).toEqual([]);
  });
});

describe('refused before any window or API call (D855)', () => {
  it.each([
    ['a chain the build doesn’t sponsor', [CALL], 84532, 'chain_not_sponsored', SPONSOR_TEXT.notOffered],
    ['a call to the relayer', [{ ...CALL, to: RELAYER }], 31337, 'target_not_allowed', SPONSOR_TEXT.notForThis],
    ['a call to the delegate', [{ ...CALL, to: DELEGATE }], 31337, 'target_not_allowed', SPONSOR_TEXT.notForThis],
  ])('%s', async (_n, calls, chainId, reason, message) => {
    const { t, api } = await session();
    const r = await send(t, calls, chainId);
    expect(r.error).toMatchObject({ code: 4100, message, data: { reason } });
    expect(api.prepares).toHaveLength(0);
    noWindow(t);
  });

  it('a call to the user’s own account', async () => {
    const { t, api, evm } = await session();
    expect((await send(t, [{ ...CALL, to: evm }])).error).toMatchObject({ code: 4100, data: { reason: 'target_not_allowed' } });
    expect(api.prepares).toHaveLength(0);
  });

  it('a test app on a mainnet: mainnet_not_allowed (D39), even with the chain in the build', async () => {
    const env = { ...SPONSOR_ENV, evmSponsor: { ...SPONSOR_ENV.evmSponsor, '1': { delegate: DELEGATE, relayer: RELAYER } } };
    const { t, api } = await session({ env });
    expect((await send(t, [CALL], 1)).error).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed' } });
    expect(api.prepares).toHaveLength(0);
  });

  it('a live app on a mainnet the build lists: not sponsored (testnets only)', async () => {
    const env = { ...SPONSOR_ENV, evmSponsor: { ...SPONSOR_ENV.evmSponsor, '8453': { delegate: DELEGATE, relayer: RELAYER } } };
    const { t, api } = await session({ env, config: makeConfig({ publishableKey: PK.replace('pk_test_', 'pk_live_') }) });
    expect((await send(t, [CALL], 8453)).error).toMatchObject({ code: 4100, data: { reason: 'chain_not_sponsored' } });
    expect(api.prepares).toHaveLength(0);
  });

  it('value, a bare call, chain 0 or an extra field are refused at the port (protocol), before the vault', () => {
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'evm_sendSponsored', params: { chainId: 31337, calls: [CALL] } })).not.toBeNull();
    for (const params of [
      { chainId: 31337, calls: [{ ...CALL, value: '0x1' }] },
      { chainId: 31337, calls: [{ ...CALL, data: '0x' }] },
      { chainId: 0, calls: [CALL] },
      { chainId: 31337, calls: [CALL], relayer: RELAYER },
      { chainId: 31337, calls: [{ ...CALL, gas: '0x1' }] },
    ]) {
      expect(parsePortRequest({ v: 1, id: 'r1', method: 'evm_sendSponsored', params })).toBeNull();
    }
  });

  it('logged out: 4100', async () => {
    const t = await readyTab(new Browser(), { env: SPONSOR_ENV, sdk: '0.5.0' });
    tabs.push(t);
    expect((await send(t)).error?.code).toBe(4100);
  });
});

describe('the first action: one window with the setup, then the authorization and the batch (D831, D855)', () => {
  it('signs exactly the shown subject, sends it from the vault, answers {transactionHash, status}', async () => {
    const { t, api, evm } = await session();
    const reply = send(t);
    const { popup, m } = await windowOf(t);
    expect(m.kind).toBe('evm_sponsored');
    // The popup's own decode, with the build's chains, accepts it and sees the setup.
    const decoded = decodeSponsoredAction(m.bytes as Uint8Array, 31337, evm, SPONSOR_ENV.evmSponsor, START_MS);
    expect(decoded.setup).toBe(true);
    const subject = decodeSponsorSubject(m.bytes as Uint8Array);
    expect(subject).toMatchObject({ chainId: 31337, account: evm, delegate: DELEGATE, relayer: RELAYER, authNonce: 3n, executeNonce: 0n, minGas: 240000n, deadline: BigInt(START_MS / 1000 + 300) });
    expect(subject.calls).toEqual([{ to: CHECK_IN, value: 0n, data: '0x183ff085' }]);
    expect(api.sends).toHaveLength(0);
    answer(t, popup, m, true);
    const r = await reply;
    expect(r.result).toEqual({ transactionHash: `0x${'1'.padStart(64, 'a')}`, status: 'executed' });
    expect(api.proofRefusals).toEqual([]);
    const b = api.sends[0]!;
    // Every value of the send is the approved subject's.
    expect(b).toMatchObject({ chainId: 31337, account: evm, executeNonce: '0', deadline: String(subject.deadline), relayer: RELAYER, minGas: '240000', calls: [{ to: CHECK_IN, value: '0', data: '0x183ff085' }] });
    expect(b.authorization).toMatchObject({ chainId: 31337, address: DELEGATE, nonce: '3' });
    nothingSigned(t, api);
  });

  it('a later action: no setup in the window and no authorization sent', async () => {
    const { t, api } = await session();
    api.delegation = 'journear';
    api.chain.setUp();
    api.executeNonce = 4n;
    const reply = send(t);
    const { popup, m } = await windowOf(t);
    expect(decodeSponsorSubject(m.bytes as Uint8Array)).toMatchObject({ authNonce: null, executeNonce: 4n });
    answer(t, popup, m, true);
    expect((await reply).result).toMatchObject({ status: 'executed' });
    expect(api.sends[0]).not.toHaveProperty('authorization');
  });

  it('an approved sponsored action is a person’s press (D971): its touch writes the share’s last-approved time; a declined one writes nothing', async () => {
    const { t } = await session();
    await persisted(t);
    const share = [...t.browser.backend.shares.values()].at(-1)!;
    expect(share.lastApprovedAtMs).toBe(START_MS);
    // 11 minutes after the sign-in (which counted as a touch): a declined window first, then an approved one.
    t.browser.timers.advance(11 * 60_000);
    const declined = send(t);
    const first = await windowOf(t);
    answer(t, first.popup, first.m, false);
    expect((await declined).error?.code).toBe(4001);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(t.browser.backend.count('/v1/vault/touch')).toBe(0);
    expect(share.lastApprovedAtMs).toBe(START_MS);
    const reply = send(t);
    const second = await windowOf(t, { popup: first.popup, n: 1 });
    answer(t, second.popup, second.m, true);
    expect((await reply).result).toMatchObject({ status: 'executed' });
    // (The call is counted when it arrives; the fake API writes once it has checked the signature.)
    for (let i = 0; i < 400 && share.lastApprovedAtMs === START_MS; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(t.browser.backend.count('/v1/vault/touch')).toBe(1);
    expect(share.lastApprovedAtMs).toBe(START_MS + 11 * 60_000);
    expect(share.lastOpenedAtMs).toBe(START_MS);
  });

  it('declined: 4001, nothing signed or sent', async () => {
    const { t, api } = await session();
    const reply = send(t);
    const { popup, m } = await windowOf(t);
    answer(t, popup, m, false);
    expect((await reply).error?.code).toBe(4001);
    expect(api.sends).toHaveLength(0);
  });

  it('D1156: an SDK of 0.9.0 is told why in data.reason (Reject, a closed window, 5 min); 0.8.0 is not', async () => {
    for (const sdk of ['0.9.0', '0.8.0']) {
      for (const [end, reason] of REJECT_ENDS) {
        const { t, api } = await session({ sdk });
        const reply = send(t);
        const { popup, m } = await windowOf(t);
        endUnapproved(t, popup, m, end);
        const want = sdk === '0.9.0' ? { code: 4001, message: 'The user rejected the request', data: { reason } } : { code: 4001, message: 'The user rejected the request' };
        expect((await reply).error, `${sdk} ${end}`).toEqual(want);
        expect(api.sends).toHaveLength(0);
      }
    }
  });

  it('an approval of other bytes (a forged digest) signs nothing', async () => {
    const { t, api } = await session();
    const reply = send(t);
    const { popup, m } = await windowOf(t);
    answer(t, popup, m, true, new Uint8Array(32).fill(1));
    // A wrong digest is never an approval: the vault keeps waiting, then the test rejects it properly.
    answer(t, popup, m, false);
    expect((await reply).error?.code).toBe(4001);
    expect(api.sends).toHaveLength(0);
  });
});

describe('right after a sign-in, while the session’s share is still being stored (D79)', () => {
  // The vault reports a sign-in before POST /v1/vault/shares has answered. The sponsorship API checks that share, so
  // an action sent in that gap was refused "session_ended" although the user had just signed in (a click on a
  // gas-free button within about half a second of signing in; an action that waited for the wallet, at once).
  async function justSignedIn() {
    const browser = new Browser();
    let stored!: () => void;
    const storing = new Promise<void>((resolve) => (stored = resolve));
    browser.backend.overrides.set('/v1/vault/shares', async () => {
      await storing;
      return undefined;
    });
    const t = await readyTab(browser, { googleJwk: g.jwk, env: SPONSOR_ENV, sdk: '0.5.0' });
    tabs.push(t);
    const api = new FakeSponsorApi(t);
    api.checkShare = true;
    const pending = t.request('hana_login');
    await deliverToken(t, g, await popupHello(t));
    expect((await pending).result).toHaveProperty('addresses');
    expect(browser.backend.shares.size).toBe(0);
    return { t, api, stored };
  }

  it('a sponsored action waits for the share: nothing is sent to the API before it exists, then one window and the action goes through', async () => {
    const { t, api, stored } = await justSignedIn();
    const reply = send(t);
    await sleepReal(30);
    // Held: no prepare yet (it would be refused), no window, no answer.
    expect(api.prepares).toHaveLength(0);
    noWindow(t);
    stored();
    const { popup, m } = await windowOf(t);
    expect(m.kind).toBe('evm_sponsored');
    answer(t, popup, m, true);
    expect((await reply).result).toMatchObject({ status: 'executed' });
    expect(api.prepares).toHaveLength(1);
    expect(api.shareRefusals).toBe(0);
    expect(api.proofRefusals).toEqual([]);
  });

  it('the proof’s time is taken after the wait, so a slow store never makes a stale proof', async () => {
    const { t, api, stored } = await justSignedIn();
    const reply = send(t);
    await sleepReal(10);
    t.browser.timers.advance(50_000);
    stored();
    const { popup, m } = await windowOf(t);
    answer(t, popup, m, true);
    expect((await reply).result).toMatchObject({ status: 'executed' });
    expect(api.proofRefusals).toEqual([]);
  });

  it('signed out while it waits: 4900 (the session ended), as after a prepare; nothing sent', async () => {
    const { t, api, stored } = await justSignedIn();
    const reply = send(t);
    await sleepReal(10);
    await t.request('hana_logout');
    stored();
    expect((await reply).error).toMatchObject({ code: 4900 });
    expect(api.prepares).toHaveLength(0);
    noWindow(t);
  });

  /** A sign-in whose POST /v1/vault/shares never answers for the tries `stall` names (1 is the first). */
  async function stalledStore(stall: (n: number) => boolean) {
    const browser = new Browser();
    let tries = 0;
    browser.backend.overrides.set('/v1/vault/shares', () => {
      tries += 1;
      return stall(tries) ? new Promise<undefined>(() => undefined) : undefined;
    });
    const t = await readyTab(browser, { googleJwk: g.jwk, env: SPONSOR_ENV, sdk: '0.5.0' });
    tabs.push(t);
    const api = new FakeSponsorApi(t);
    api.checkShare = true;
    const pending = t.request('hana_login');
    await deliverToken(t, g, await popupHello(t));
    expect((await pending).result).toHaveProperty('addresses');
    /** Waits (real time, briefly) until try `n` of the store has been sent: its time limit is then running. */
    const sent = async (n: number) => {
      for (let i = 0; tries < n; i++) {
        if (i > 400) throw new Error(`try ${n} of the share's store was never sent`);
        await sleepReal(5);
      }
      await sleepReal(10);
    };
    /** Try `n`'s time limit passes (the clock is the test's: no real 10 s). */
    const limit = async (n: number) => {
      await sent(n);
      browser.timers.advance(PERSIST_SHARE_TIMEOUT_MS);
    };
    return { t, api, browser, limit, sent, tries: () => tries };
  }

  it('the share’s store stalls once: the try is given up after its time limit, the second try stores it, and the waiting action goes through', async () => {
    const { t, api, browser, sent, tries } = await stalledStore((n) => n === 1);
    const reply = send(t);
    await sent(1);
    expect(api.prepares).toHaveLength(0);
    // Just short of the limit nothing has moved.
    browser.timers.advance(PERSIST_SHARE_TIMEOUT_MS - 1);
    await sleepReal(30);
    expect(tries()).toBe(1);
    expect(api.prepares).toHaveLength(0);
    browser.timers.advance(1);
    const { popup, m } = await windowOf(t);
    expect(tries()).toBe(2);
    answer(t, popup, m, true);
    expect((await reply).result).toMatchObject({ status: 'executed' });
    expect(api.shareRefusals).toBe(0);
  });

  it('the share’s store stalls on both tries: the wait ends, the action is refused in the existing words (no window), and the session stays, kept in memory only', async () => {
    const { t, api, limit, tries } = await stalledStore(() => true);
    const reply = send(t);
    await limit(1);
    await limit(2);
    const r = await reply;
    expect(tries()).toBe(2);
    // The API has no share for the session and says so; the words are the sponsored action's own (D861).
    expect(r.error).toMatchObject({ code: 'session_ended', message: SPONSOR_TEXT.signInEnded });
    expect(api.prepares).toHaveLength(1);
    expect(api.sends).toHaveLength(0);
    noWindow(t);
    expect((await t.request('hana_status')).result).toMatchObject({ status: 'logged_in', persistence: 'none' });
    expect(await t.waitEvent('persistenceChanged')).toEqual({ persistence: 'none' });
  });

  it('the identity token, which waits for the share too, gets its end as well: identity_unavailable (no share)', async () => {
    const { t, limit } = await stalledStore(() => true);
    const reply = t.request('hana_identityToken');
    await limit(1);
    await limit(2);
    expect((await reply).error).toMatchObject({ code: 'identity_unavailable', data: { reason: 'no_share' } });
  });

  it('with the share stored (every other test here), nothing waits: prepare is sent at once', async () => {
    const { t, api } = await session();
    api.checkShare = true;
    const reply = send(t);
    const { popup, m } = await windowOf(t);
    answer(t, popup, m, true);
    expect((await reply).result).toMatchObject({ status: 'executed' });
    expect(api.shareRefusals).toBe(0);
  });
});

describe('a lying or refusing prepare (D840, D855)', () => {
  it('delegated elsewhere: a plain refusal, no window', async () => {
    const { t, api } = await session();
    api.delegation = 'other';
    expect((await send(t)).error).toMatchObject({ code: 4100, message: SPONSOR_TEXT.delegatedElsewhere, data: { reason: 'delegated_elsewhere' } });
    noWindow(t);
    // Even with `allowed: true` (an API that forgot the rule).
    api.lie = { allowed: true, reason: undefined, executeNonce: null };
    expect((await send(t)).error).toMatchObject({ code: 4100, data: { reason: 'delegated_elsewhere' } });
  });

  it.each([
    ['budget_exhausted', SPONSOR_TEXT.budgetUsed],
    ['gas_too_high', SPONSOR_TEXT.tooBig],
    ['not_available', SPONSOR_TEXT.notAvailable],
    ['some_new_reason', SPONSOR_TEXT.notAvailable],
  ])('allowed: false (%s): refused before any window', async (reason, message) => {
    const { t, api } = await session();
    api.lie = { allowed: false, reason };
    expect((await send(t)).error).toMatchObject({ code: 4100, message });
    noWindow(t);
    expect(api.sends).toHaveLength(0);
  });

  it.each([
    ['another relayer', { relayer: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' }],
    ['another implementation', { implementation: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' }],
    ['a gas window above the vault’s bound', { maxMinGas: '2000001' }],
    ['a floor above the most', { minGasFloor: '300000' }],
    ['a deadline window out of bounds', { deadlineMaxS: 86_400 }],
    ['a clock a few minutes off the vault’s, within the device bound', { serverNow: START_MS / 1000 + 120 }],
    ['another shape', { accountNonce: 3 }],
    ['a nonce past 2^64', { executeNonce: '18446744073709551616' }],
  ])('%s: not ready, nothing shown or signed', async (_n, lie) => {
    const { t, api } = await session();
    api.lie = lie;
    expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', message: SPONSOR_TEXT.notReady, data: { reason: 'bad_answer' } });
    noWindow(t);
    expect(api.sends).toHaveLength(0);
  });

  it('a device clock far off the API’s: “your device’s clock is wrong”', async () => {
    const { t, api } = await session();
    api.lie = { serverNow: START_MS / 1000 + 600 };
    expect((await send(t)).error).toMatchObject({ code: 4100, message: SPONSOR_TEXT.clockWrong, data: { reason: 'clock_wrong' } });
  });

  it('a gas window too small for the calls: too big', async () => {
    const { t, api } = await session();
    // The vault's own floor is 50,000 per call (D855, after the review of PR 76): 99,999 for two calls is too little.
    api.lie = { minGasFloor: '10000', maxMinGas: '99999' };
    expect((await send(t, [{ ...CALL }, { ...CALL }])).error).toMatchObject({ code: 4100, data: { reason: 'gas_too_high' } });
  });

  it('a huge deadline window still signs at most 5 minutes; a short one less', async () => {
    const { t, api } = await session();
    api.lie = { deadlineMaxS: 3600 };
    let reply = send(t);
    let w = await windowOf(t);
    expect(decodeSponsorSubject(w.m.bytes as Uint8Array).deadline).toBe(BigInt(START_MS / 1000 + 300));
    answer(t, w.popup, w.m, false);
    await reply;
    api.lie = { deadlineMaxS: 200 };
    reply = send(t);
    w = await windowOf(t, { popup: w.popup, n: 1 });
    expect(decodeSponsorSubject(w.m.bytes as Uint8Array).deadline).toBe(BigInt(START_MS / 1000 + 140));
    answer(t, w.popup, w.m, false);
    await reply;
    api.lie = { deadlineMaxS: 150 };
    expect((await send(t)).error).toMatchObject({ code: 4100, data: { reason: 'not_available' } });
  });

  it('a prepare refusal keeps only exact-shape fields; a proof refusal is not shown as anything else', async () => {
    const { t } = await session();
    t.browser.backend.overrides.set('/v1/evm/sponsor/prepare', () => apiError(429, 'rate_limited', { retryAfterS: 7, secret: 'x', transactionHash: 'nope' }));
    const r = await send(t);
    expect(r.error).toMatchObject({ code: 'rate_limited', message: SPONSOR_TEXT.tooMany });
    expect(r.error?.data).toEqual({ status: 429, reason: 'rate_limited', retryAfterS: 7 });
  });
});

describe('send’s answers (D788’s style)', () => {
  async function sentWith(answerFn: () => Response | Promise<Response>, o: { setUp?: boolean } = {}) {
    const s = await session();
    if (o.setUp) {
      s.api.delegation = 'journear';
      s.api.chain.setUp();
    }
    s.api.sendAnswer = answerFn;
    const reply = send(s.t);
    const { popup, m } = await windowOf(s.t);
    answer(s.t, popup, m, true);
    return { ...s, r: await reply };
  }

  it('reverted on a later action: plain words, the hash, nothing else of the body', async () => {
    const hash = `0x${'cd'.repeat(32)}`;
    const { r, t, api } = await sentWith(() => apiError(422, 'reverted', { transactionHash: hash, revertData: '0xdead', signature: 'x' }), { setUp: true });
    expect(r.error).toMatchObject({ code: 4100, message: SPONSOR_TEXT.failed });
    expect(r.error?.data).toEqual({ status: 422, reason: 'reverted', transactionHash: hash });
    nothingSigned(t, api);
  });

  it.each(['reverted', 'not_executed'])('%s on the first action: the setup may still have been done, said plainly', async (code) => {
    const { r } = await sentWith(() => apiError(422, code, { transactionHash: `0x${'cd'.repeat(32)}` }));
    expect(r.error).toMatchObject({ code: 4100, message: SPONSOR_TEXT.failedAfterSetup, data: { reason: code } });
    expect(SPONSOR_TEXT.failedAfterSetup).toBe('The action didn’t go through. Your account’s one-time setup may still have been done. Nothing else changed.');
  });

  it('simulation_reverted names the call; a timeout its hash (api_unavailable)', async () => {
    let { r } = await sentWith(() => apiError(422, 'simulation_reverted', { callIndex: 0 }));
    expect(r.error).toMatchObject({ code: 4100, message: SPONSOR_TEXT.wouldFail, data: { callIndex: 0 } });
    ({ r } = await sentWith(() => apiError(504, 'timeout', { transactionHash: `0x${'ef'.repeat(32)}` })));
    expect(r.error).toMatchObject({ code: 'api_unavailable', message: SPONSOR_TEXT.notConfirmed, data: { status: 504, transactionHash: `0x${'ef'.repeat(32)}` } });
  });

  it('a 429 with retry-after: rate_limited with retryAfterS', async () => {
    const { r } = await sentWith(() => json(429, { error: 'x', code: 'app_budget_exhausted', requestId: 'rq' }, { 'retry-after': '3600' }));
    expect(r.error).toMatchObject({ code: 'rate_limited', message: SPONSOR_TEXT.budgetUsed, data: { retryAfterS: 3600, reason: 'app_budget_exhausted' } });
  });

  it('no answer: the outcome is unknown, said plainly', async () => {
    const { r } = await sentWith(() => {
      throw new TypeError('Failed to fetch');
    });
    expect(r.error).toMatchObject({ code: 'api_unavailable', message: SPONSOR_TEXT.unknownOutcome, data: { reason: 'unknown_outcome' } });
  });

  it('a 200 of another shape is not a success', async () => {
    const { r } = await sentWith(() => json(200, { transactionHash: 'abc', status: 'executed' }));
    expect(r.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'unknown_outcome' } });
  });

  it('the session ended on chain: session_ended, plainly', async () => {
    const { r } = await sentWith(() => apiError(410, 'session_ended'));
    expect(r.error).toMatchObject({ code: 'session_ended', message: SPONSOR_TEXT.signInEnded });
  });
});

describe('one action per account at a time; the clock after the approval (D855)', () => {
  it('a second action while one is in flight is refused busy, before any API call; the next one after it works', async () => {
    const { t, api } = await session();
    let release!: () => void;
    api.hold = new Promise<void>((r) => (release = r));
    const first = send(t);
    const { popup, m } = await windowOf(t);
    answer(t, popup, m, true);
    await t.waitUntil(() => api.sends.length === 1, 'the first send');
    const second = await send(t);
    expect(second.error).toMatchObject({ code: 'busy', message: SPONSOR_TEXT.busy, data: { reason: 'sponsor_in_flight' } });
    expect(api.prepares).toHaveLength(1);
    release();
    expect((await first).result).toMatchObject({ status: 'executed' });
    api.hold = null;
    const third = send(t);
    const w = await windowOf(t, { popup, n: 1 });
    answer(t, w.popup, w.m, true);
    expect((await third).result).toMatchObject({ status: 'executed' });
  });

  it('across tabs: another tab of the app is refused busy while one tab’s action is in flight (the shared lock)', async () => {
    const browser = new Browser();
    const t1 = await readyTab(browser, { googleJwk: g.jwk, env: SPONSOR_ENV, sdk: '0.5.0' });
    tabs.push(t1);
    const api = new FakeSponsorApi(t1);
    await login(t1, g);
    await persisted(t1);
    const t2 = await readyTab(browser, { googleJwk: g.jwk, env: SPONSOR_ENV, sdk: '0.5.0' });
    tabs.push(t2);
    expect((await t2.request('hana_status')).result).toMatchObject({ status: 'logged_in' });
    let release!: () => void;
    api.hold = new Promise<void>((r) => (release = r));
    const first = send(t1);
    const { popup, m } = await windowOf(t1);
    answer(t1, popup, m, true);
    await t1.waitUntil(() => api.sends.length === 1, 'the first send');
    const prepares = api.prepares.length;
    expect((await send(t2)).error).toMatchObject({ code: 'busy', data: { reason: 'sponsor_in_flight' } });
    expect(api.prepares).toHaveLength(prepares);
    release();
    expect((await first).result).toMatchObject({ status: 'executed' });
    // Freed: the other tab's next action goes ahead.
    api.hold = null;
    const next = send(t2);
    const w = await windowOf(t2);
    answer(t2, w.popup, w.m, false);
    expect((await next).error?.code).toBe(4001);
  });

  it('a refused first action frees the slot', async () => {
    const { t, api } = await session();
    api.delegation = 'other';
    await send(t);
    api.delegation = 'journear';
    api.chain.setUp();
    const reply = send(t);
    const w = await windowOf(t);
    answer(t, w.popup, w.m, false);
    expect((await reply).error?.code).toBe(4001);
  });

  it('approved too late (under 45 s left): nothing signed or sent', async () => {
    const { t, api } = await session();
    const reply = send(t);
    const { popup, m } = await windowOf(t);
    t.browser.timers.now += 260_000;
    answer(t, popup, m, true);
    expect((await reply).error).toMatchObject({ code: 4100, message: SPONSOR_TEXT.tooSlow, data: { reason: 'deadline_passed' } });
    expect(api.sends).toHaveLength(0);
  });
});

describe('the vault reads the account itself, from the build’s endpoints (D855, after the review of PR 76)', () => {
  it('a fresh account: both endpoints asked (chain, code, latest, pending), the authorization at their nonce', async () => {
    const { t, api } = await session();
    const reply = send(t);
    const { popup, m } = await windowOf(t);
    expect(decodeSponsorSubject(m.bytes as Uint8Array).authNonce).toBe(3n);
    for (const endpoint of [RPC_A, RPC_B]) expect(api.chain.reads.filter((r) => r.endpoint === endpoint).map((r) => r.method).sort()).toEqual(['eth_chainId', 'eth_getCode', 'eth_getTransactionCount', 'eth_getTransactionCount']);
    answer(t, popup, m, true);
    expect((await reply).result).toMatchObject({ status: 'executed' });
  });

  it('a lying prepare says `none` for an account the chain shows set up with the pinned delegate: not ready, no window', async () => {
    const { t, api } = await session();
    api.chain.setUp();
    expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', message: SPONSOR_TEXT.notReady, data: { reason: 'bad_answer' } });
    noWindow(t);
  });

  it('a lying prepare says `journear` for an account with no code: not ready (never a batch without its setup)', async () => {
    const { t, api } = await session();
    api.delegation = 'journear';
    expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'bad_answer' } });
    noWindow(t);
  });

  it.each([
    ['says `none`', 'none'],
    ['says `journear`', 'journear'],
  ] as const)('an account set up by another app while the API %s: the D840 refusal, no window, nothing signed', async (_n, delegation) => {
    const { t, api } = await session();
    api.delegation = delegation;
    api.chain.code = OTHER_DESIGNATOR;
    expect((await send(t)).error).toMatchObject({ code: 4100, message: SPONSOR_TEXT.delegatedElsewhere, data: { reason: 'delegated_elsewhere' } });
    noWindow(t);
    // Contract code is "elsewhere" too.
    api.chain.code = '0x6080604052';
    expect((await send(t)).error).toMatchObject({ code: 4100, data: { reason: 'delegated_elsewhere' } });
  });

  it.each([
    ['a future nonce from the API', (api: FakeSponsorApi) => (api.lieNonce = 9n)],
    ['a pending transaction (latest ≠ pending)', (api: FakeSponsorApi) => (api.chain.pending = 4n)],
  ])('%s: no authorization is signed (not ready)', async (_n, change) => {
    const { t, api } = await session();
    change(api);
    expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'bad_answer' } });
    noWindow(t);
  });

  it('the one-time setup needs both endpoints: one down refuses it (not ready), whichever is down', async () => {
    for (const down of [RPC_A, RPC_B]) {
      const { t, api } = await session();
      api.chain.down.add(down);
      expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', message: SPONSOR_TEXT.notReady, data: { reason: 'bad_answer' } });
      noWindow(t);
    }
  });

  it('a later action (no setup): one endpoint down is fine, the other answers alone', async () => {
    const { t, api } = await session();
    api.delegation = 'journear';
    api.chain.setUp();
    api.chain.down.add(RPC_A);
    const reply = send(t);
    const { popup, m } = await windowOf(t);
    answer(t, popup, m, false);
    expect((await reply).error?.code).toBe(4001);
  });

  it('readAt: a non-OK HTTP answer is no answer, even with an honest body: so a setup refuses (both are needed)', async () => {
    const { t, api } = await session();
    api.chain.raw.set(RPC_A, (body) => new Response(body, { status: 500 }));
    expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'bad_answer' } });
    noWindow(t);
  });

  it('readAt: a body over 64 KiB is never parsed (not ready), even when it is valid JSON', async () => {
    const { t, api } = await session();
    api.chain.raw.set(RPC_B, (body) => new Response(`${' '.repeat(65_536)}${body}`, { status: 200 }));
    expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'bad_answer' } });
    noWindow(t);
  });

  it('both endpoints down: not ready, never the API’s word', async () => {
    const { t, api } = await session();
    api.chain.down.add(RPC_A);
    api.chain.down.add(RPC_B);
    expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', message: SPONSOR_TEXT.notReady, data: { reason: 'bad_answer' } });
    noWindow(t);
  });

  it.each([
    ['disagree on the code', (c: FakeEvmChain) => c.lies.set(RPC_B, { code: DESIGNATOR })],
    ['disagree on the nonce', (c: FakeEvmChain) => c.lies.set(RPC_B, { latest: 5n, pending: 5n })],
    ['one is on another chain', (c: FakeEvmChain) => c.lies.set(RPC_B, { chainId: 1 })],
    ['answer garbage', (c: FakeEvmChain) => c.lies.set(RPC_A, { code: 'nope' })],
  ])('the endpoints %s: unreadable, not ready', async (_n, lie) => {
    const { t, api } = await session();
    lie(api.chain);
    expect((await send(t)).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'bad_answer' } });
    noWindow(t);
  });

  it('setupNonce: a setup on one endpoint’s word only in a local build with one endpoint configured', () => {
    const answer = { delegation: 'none' as const, accountNonce: 3n, executeNonce: 0n, serverNow: START_MS / 1000, relayer: RELAYER, implementation: DELEGATE, minGasFloor: 100_000n, maxMinGas: 240_000n, deadlineMaxS: 600, allowed: true, reason: null };
    const view = (answered: number) => ({ code: '0x', latest: 3n, pending: 3n, answered });
    const chain = (local: boolean, rpcs: string[]) => ({ chainId: 31337, delegate: DELEGATE, relayer: RELAYER as `0x${string}`, rpcs, local });
    expect(setupNonce(view(2), answer, chain(false, [RPC_A, RPC_B]))).toBe(3n);
    expect(() => setupNonce(view(1), answer, chain(false, [RPC_A, RPC_B]))).toThrow(SPONSOR_TEXT.notReady);
    expect(() => setupNonce(view(1), answer, chain(false, [RPC_A]))).toThrow(SPONSOR_TEXT.notReady);
    expect(() => setupNonce(view(1), answer, chain(true, [RPC_A, RPC_B]))).toThrow(SPONSOR_TEXT.notReady);
    expect(setupNonce(view(1), answer, chain(true, [RPC_A]))).toBe(3n);
    // No setup: one answer is enough anywhere.
    expect(setupNonce({ code: DESIGNATOR, latest: 4n, pending: 4n, answered: 1 }, { ...answer, delegation: 'journear' }, chain(false, [RPC_A, RPC_B]))).toBeNull();
  });

  it('a chain without an endpoint in the build is not sponsored', () => {
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '31337': { delegate: DELEGATE, relayer: RELAYER } } })).toEqual([]);
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '31337': { delegate: DELEGATE, relayer: RELAYER, rpc: 'ftp://x.test' } } })).toEqual([]);
    expect(sponsorChains({ name: 'sandbox-x', evmSponsor: { '84532': { delegate: DELEGATE, relayer: RELAYER, rpc: 'http://127.0.0.1:8545' } } })).toEqual([]);
    expect(sponsorChains({ name: 'local-x', evmSponsor: { '31337': { delegate: DELEGATE, relayer: RELAYER, rpc: 'http://127.0.0.1:8545' } } }).map((c) => c.rpcs)).toEqual([['http://127.0.0.1:8545']]);
  });
});

describe('approvedSubject compares the approved bytes with a copy taken when the window was built (review item 5)', () => {
  it('bytes changed after the window was built are refused; the same bytes pass', () => {
    const plan = sponsorPreflight({ v: 1, id: 'r', method: 'evm_sendSponsored', params: { chainId: 31337, calls: [{ ...CALL }] } }, ACCOUNT, sponsorChains(SPONSOR_ENV));
    const subject = { chainId: 31337, account: ACCOUNT, delegate: DELEGATE, authNonce: null, calls: plan.calls, executeNonce: 0n, deadline: BigInt(START_MS / 1000 + 300), relayer: RELAYER as `0x${string}`, minGas: 100_000n };
    const approval = sponsoredApproval(subject);
    const shown = Uint8Array.from(approval.bytes);
    expect(approvedSubject(approval.bytes, shown, plan, START_MS).executeNonce).toBe(0n);
    const changed = Uint8Array.from(approval.bytes);
    changed[changed.length - 1] = (changed[changed.length - 1] as number) ^ 1;
    expect(() => approvedSubject(changed, shown, plan, START_MS)).toThrow(SPONSOR_TEXT.notReady);
  });
});

describe('the user-visible words follow the plain-wording rule', () => {
  it('no chain jargon in any refusal text', () => {
    for (const text of Object.values(SPONSOR_TEXT)) {
      expect(text).not.toMatch(/gas|nonce|relayer|delegat|contract|EIP|7702|signature|upgrade|smart account|Hana\b/iu);
      expect(text.length).toBeLessThan(130);
    }
  });
});
