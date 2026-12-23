// The link routes with a passkey as the account's side or the actor (src/links.ts; docs/passkey-spec.md piece 6, P5-b;
// the contract takes one since layout v7, D1013): `/v1/link`'s `accountJwt`, `/v1/link/cancel`'s and `/unlink`'s `jwt`.
// Each route with the passkey's ordinary proof, the app's choice (an add only), the passkey brakes (the address's block,
// the app's stop for an add, the open-relay slots), every refusal before a relay, the contract's refusals as answers,
// and that with the switch off, or a contract before v7, every route answers exactly as before. The contract here is a
// stand-in that checks nothing: what the API itself decides is the subject.
import { passkeyAud } from '@hana-id/core/passkey';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromHex, hex } from '../src/bytes.ts';
import { ipKey, limiter } from '../src/handlers.ts';
import { clearLinkViewCaches } from '../src/link-views.ts';
import { LINK_ADDS_PER_ROOT_MINUTE, LINK_CANCEL_ENDPOINT, LINK_CHANGES_PER_ROOT_MINUTE, LINK_ENDPOINT, LINK_UNLINK_ENDPOINT, type LinkEndpoint, actingRoot, linkRootWindow, toLinkBody } from '../src/links.ts';
import { clearPanicCache } from '../src/panic-cache.ts';
import { forgetPasskeyConfig } from '../src/passkey/chain.ts';
import { PASSKEY_MISMATCH, PASSKEY_OPEN, PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN_LEASE_MS, passkeyOpenLimiterKey } from '../src/passkey/limits.ts';
import { passkeyLinksOn } from '../src/passkey/verify.ts';
import { linkAccountNonce, linkChangeNonce, linkNewNonce } from '../src/session-crypto.ts';
import { clearViewCaches } from '../src/views.ts';
import { type EmailChain, emailAud, emailEnv, emailToken, ikSync, setLoginMethods, withEmail } from './email-helpers.ts';
import { GOOGLE_ISS, call, chain, google, seedApp, uid } from './helpers.ts';
import { hanaHeaders } from './login-helpers.ts';
import { RP_ID, RP_ORIGIN, type TestPasskey, es256Passkey, proofFor, recordKey } from './passkey-helpers.ts';
import { FakeIssuer, emailSubOf, setSwitch } from './one-wallet-helpers.ts';
import { usageOf } from './usage-ledger.ts';

const OWN = 'partner-own.apps.googleusercontent.com';
const WEEK = 7 * 86_400_000;

type Json = Record<string, unknown>;
const json = (r: Response): Promise<Json> => r.json() as Promise<Json>;
/** A body's text with its request id (new for every request) taken out. */
const noId = (text: string): string => text.replace(/"requestId":"[^"]+"/u, '"requestId":"-"');
const b64uBytes = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/gu, '+').replace(/_/gu, '/')), (c) => c.charCodeAt(0));
const randomIp = (): string => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const newSalt = (): number[] => Array.from(crypto.getRandomValues(new Uint8Array(32)));

interface Retirement {
  requested_by: string;
  requested_at_ms: number;
  effective_at_ms: number;
  in_force: boolean;
  in_force_at_ms: number | null;
  recorded: boolean;
}

let near: EmailChain;
let scope: string;
let app: Awaited<ReturnType<typeof seedApp>>;
let passkey: TestPasskey;
/** The Google identity the routes add, cancel or unlink. */
let G: string;
const E = 'e1.backup';
let v7: boolean;
let retirement: Retirement | null;
let epoch: number;

/** `PASSKEYS` on and email tokens on: an env where a passkey may act on a wallet's sign-ins (with a v7 contract). */
const onEnv = (): Partial<typeof env> => ({ ...emailEnv(), PASSKEYS: 'on' });

const rootIk = (): string => ikSync(scope, 'passkey', passkey.sub);
const gIk = (): string => ikSync(scope, 'google', G);

/** The passkey wallet: root `passkey`, Google `G` as given, and an active email backup `E`. */
function wallet(google: 'active' | 'pending' | 'none'): void {
  const root = { provider: 'passkey', sub: passkey.sub };
  near.identities.set(`passkey#${passkey.sub}`, { status: 'own', opened: true });
  near.identities.set(`email#${E}`, { status: 'member', opened: false, root });
  const members = [{ provider: 'email', sub: E, active: true }];
  if (google === 'none') near.identities.delete(`google#${G}`);
  else {
    near.identities.set(`google#${G}`, { status: google === 'active' ? 'member' : 'pending', opened: false, root });
    members.push({ provider: 'google', sub: G, active: google === 'active' });
  }
  near.accounts.set(`passkey#${passkey.sub}`, { root, members, epoch });
  fresh();
}

const waiting = (inForce = false): Retirement => ({ requested_by: ikSync(scope, 'email', E), requested_at_ms: Date.now() - 1000, effective_at_ms: Date.now() + WEEK, in_force: inForce, in_force_at_ms: inForce ? Date.now() - 1 : null, recorded: inForce });

function fresh(): void {
  clearViewCaches();
  clearLinkViewCaches();
  forgetPasskeyConfig();
  clearPanicCache();
}

/** Which wallet state each route acts on: an add needs no Google yet, a cancel a waiting one, an unlink an active one. */
const STATE: Record<LinkEndpoint, 'none' | 'pending' | 'active'> = { [LINK_ENDPOINT]: 'none', [LINK_CANCEL_ENDPOINT]: 'pending', [LINK_UNLINK_ENDPOINT]: 'active' };
const METHOD: Record<LinkEndpoint, string> = { [LINK_ENDPOINT]: 'link_identity', [LINK_CANCEL_ENDPOINT]: 'cancel_link', [LINK_UNLINK_ENDPOINT]: 'unlink_identity' };
const ROUTES: LinkEndpoint[] = [LINK_ENDPOINT, LINK_CANCEL_ENDPOINT, LINK_UNLINK_ENDPOINT];
const REMOVALS: LinkEndpoint[] = [LINK_CANCEL_ENDPOINT, LINK_UNLINK_ENDPOINT];

interface ProofOpts {
  epoch?: number;
  salt?: number[];
  aud?: string;
  form?: 'registering' | 'ordinary';
  breakSignature?: boolean;
  /** Who signs the acting side: the passkey (default) or a stranger's passkey the chain has no record of. */
  signer?: TestPasskey;
  /** The nonce made for another route's action. */
  as?: LinkEndpoint;
}

/** The passkey's ordinary proof carrying the nonce `endpoint` needs from the acting side (link_account, or link_change). */
async function passkeyProof(endpoint: LinkEndpoint, o: ProofOpts & { salt: number[] }): Promise<string> {
  const e = o.epoch ?? epoch;
  const salt = Uint8Array.from(o.salt);
  const kind = o.as ?? endpoint;
  const nonce =
    kind === LINK_ENDPOINT
      ? await linkAccountNonce(env.SIGNER_ACCOUNT, scope, fromHex(rootIk()), fromHex(gIk()), e, salt)
      : await linkChangeNonce(env.SIGNER_ACCOUNT, scope, kind === LINK_CANCEL_ENDPOINT ? 'cancel' : 'unlink', fromHex(rootIk()), fromHex(gIk()), e, salt);
  return proofFor(o.signer ?? passkey, scope, b64uBytes(nonce), { form: o.form ?? 'ordinary', ...(o.aud ? { aud: o.aud } : {}), ...(o.breakSignature ? { breakSignature: true } : {}) });
}

/** Google `G`'s token for the new side of an add (`link_new`). */
async function newGoogle(salt: number[], e = epoch): Promise<string> {
  const nonce = await linkNewNonce(env.SIGNER_ACCOUNT, scope, fromHex(rootIk()), 'google', e, Uint8Array.from(salt));
  return google.sign({ iss: GOOGLE_ISS, aud: OWN, sub: G, nonce, exp: Math.floor(Date.now() / 1000) + 600 });
}

/** The route's body with the passkey acting. */
async function bodyFor(endpoint: LinkEndpoint, o: ProofOpts = {}): Promise<Json> {
  const salt = o.salt ?? newSalt();
  const proof = await passkeyProof(endpoint, { ...o, salt });
  const e = o.epoch ?? epoch;
  return endpoint === LINK_ENDPOINT ? { accountJwt: proof, newJwt: await newGoogle(salt, e), epoch: e, salt } : { jwt: proof, memberKey: gIk(), epoch: e, salt };
}

async function send(endpoint: LinkEndpoint, body: unknown, o: { env?: Partial<typeof env>; ip?: string } = {}): Promise<Response> {
  return call(endpoint, { headers: { ...hanaHeaders(app), 'cf-connecting-ip': o.ip ?? randomIp() }, body, env: o.env ?? onEnv() });
}

const sentOf = (method: string) => near.sent.filter((t) => t.method === method);
const refusal = async (r: Response): Promise<[number, unknown, unknown]> => {
  const b = await json(r);
  return [r.status, b.code, b.reason];
};
const passkeyReads = (): string[] => near.viewCalls.map((v) => v.method).filter((m) => m.startsWith('get_passkey') || m === 'get_rsa_passkeys');

beforeEach(async () => {
  G = `1${uid().replace(/\D/gu, '').padEnd(12, '7').slice(0, 12)}`;
  scope = `s${uid()}`.toLowerCase().replace(/[^a-z0-9]/gu, '').slice(0, 60);
  passkey = es256Passkey();
  v7 = true;
  retirement = null;
  epoch = 3;
  near = withEmail(chain({ [OWN]: scope }), [scope]);
  const scopeFor = near.views.scope_for_client!;
  near.views.scope_for_client = (a) => (a.provider === 'passkey' ? (a.aud === passkeyAud(scope) ? scope : null) : scopeFor(a));
  near.views.get_passkey_config = () => ({ origins: [[RP_ID, RP_ORIGIN]], pending_origins: [] });
  near.views.get_passkey = (a) => (`${a.cred as string}:${a.key_id as string}` === recordKey(passkey) ? { alg: passkey.alg, key: hex(passkey.key) } : null);
  const config = near.views.get_config!;
  near.views.get_config = () => ({ ...(config({}) as Json), ...(v7 ? { retire_delay_ms: WEEK, pending_retire_delay: null } : {}) });
  const account = near.views.get_account!;
  near.views.get_account = (a) => {
    const v = account(a) as Json | null;
    return v && v7 ? { ...v, retirement } : v;
  };
  const identity = near.views.get_identity!;
  near.views.get_identity = (a) => ({ ...(identity(a) as Json), ...(v7 ? { retirement } : {}) });
  near.contract.link_identity = () => Date.now() + 86_400_000;
  near.contract.cancel_link = () => null;
  near.contract.unlink_identity = () => null;
  near.install();
  app = await seedApp({ scope });
  await setLoginMethods(app.id, 'google,passkey');
  wallet('none');
});
afterEach(() => vi.restoreAllMocks());

describe('off: the switch off, or a contract before layout v7', () => {
  it('with PASSKEYS off (every generated config) a passkey proof on any link route is refused exactly as before, and nothing more is read', async () => {
    for (const endpoint of ROUTES) {
      wallet(STATE[endpoint]);
      const body = await bodyFor(endpoint);
      // Before passkeys, a passkey proof's text is no ID token: the same 400 as any other text that isn't one.
      const garbage = await send(endpoint, { ...body, ...(endpoint === LINK_ENDPOINT ? { accountJwt: 'x' } : { jwt: 'x' }) }, { env: emailEnv() });
      const want = { status: garbage.status, body: noId(await garbage.text()), type: garbage.headers.get('content-type') };
      expect(want.status).toBe(400);
      expect(JSON.parse(want.body)).toEqual({ error: endpoint === LINK_ENDPOINT ? 'accountJwt and newJwt must be ID tokens' : 'jwt must be an ID token', code: 'bad_request', requestId: '-' });
      for (const bindings of [emailEnv(), { ...emailEnv(), PASSKEYS: '1' }, { ...emailEnv(), PASSKEYS: 'ON' }, { ...emailEnv(), PASSKEYS: 'off' }] as Partial<typeof env>[]) {
        near.viewCalls.length = 0;
        const r = await send(endpoint, body, { env: bindings });
        expect({ status: r.status, body: noId(await r.text()), type: r.headers.get('content-type') }, `${endpoint} ${String(bindings.PASSKEYS)}`).toEqual(want);
        // Not even get_config: the switch is asked first.
        expect(near.viewCalls).toEqual([]);
      }
    }
    expect(near.sent).toEqual([]);
    expect(await passkeyLinksOn({ ...env, PASSKEYS: 'off' })).toBe(false);
  });

  it('with PASSKEYS on and a contract of layout v5 or v6 (no retire_delay_ms) the same 400, and only the cached get_config is read', async () => {
    v7 = false;
    for (const endpoint of ROUTES) {
      wallet(STATE[endpoint]);
      const body = await bodyFor(endpoint);
      const off = await send(endpoint, body, { env: emailEnv() });
      near.viewCalls.length = 0;
      const on = await send(endpoint, body);
      expect([on.status, noId(await on.text())]).toEqual([off.status, noId(await off.text())]);
      expect(new Set(near.viewCalls.map((v) => v.method))).toEqual(new Set(['get_config']));
    }
    expect(near.sent).toEqual([]);
    // A contract config that can't be read with the switch on: 502, nothing relayed.
    v7 = true;
    near.views.get_config = () => {
      throw new Error('down');
    };
    fresh();
    expect((await refusal(await send(LINK_CANCEL_ENDPOINT, await bodyFor(LINK_CANCEL_ENDPOINT)))).slice(0, 2)).toEqual([502, 'near_unavailable']);
    expect(near.sent).toEqual([]);
  });

  it('a token request answers the same with the switch on as off: the same body, the same transaction, the same chain reads', async () => {
    // A wallet made with Google, its email waiting: Google cancels the email's link, once with each switch setting.
    const R = `2${G.slice(1)}`;
    const root = { provider: 'google', sub: R };
    const outcomes = [];
    for (const bindings of [emailEnv(), onEnv()]) {
      near.identities.set(`google#${R}`, { status: 'own', opened: true });
      near.identities.set(`email#${E}`, { status: 'pending', opened: false, root });
      near.accounts.set(`google#${R}`, { root, members: [{ provider: 'email', sub: E, active: false }], epoch: 1 });
      fresh();
      const salt = newSalt();
      const nonce = await linkChangeNonce(env.SIGNER_ACCOUNT, scope, 'cancel', fromHex(ikSync(scope, 'google', R)), fromHex(ikSync(scope, 'email', E)), 1, Uint8Array.from(salt));
      const jwt = await google.sign({ iss: GOOGLE_ISS, aud: OWN, sub: R, nonce, exp: Math.floor(Date.now() / 1000) + 600 });
      near.viewCalls.length = 0;
      const before = near.sent.length;
      const r = await send(LINK_CANCEL_ENDPOINT, { jwt, memberKey: ikSync(scope, 'email', E), epoch: 1, salt }, { env: bindings });
      const tx = near.sent.slice(before);
      outcomes.push({
        status: r.status,
        body: noId(await r.text()).replace(/"nearTx":"[^"]+"/u, '"nearTx":"-"'),
        tx: tx.map((t) => [t.method, Object.keys(t.args)]),
        reads: near.viewCalls.map((v) => v.method).sort(),
      });
      expect(tx[0]!.args.jwt).toBe(jwt);
    }
    expect(outcomes[0]!.status).toBe(200);
    expect(outcomes[1]).toEqual(outcomes[0]);
  });

  it('toLinkBody without the env’s passkeys says what it always said, for a passkey proof too', async () => {
    const body = await bodyFor(LINK_ENDPOINT);
    expect(toLinkBody(LINK_ENDPOINT, body)).toEqual({ error: 'accountJwt and newJwt must be ID tokens' });
    expect(toLinkBody(LINK_ENDPOINT, body, true)).toMatchObject({ kind: 'link', accountJwt: body.accountJwt });
    const cancel = await bodyFor(LINK_CANCEL_ENDPOINT);
    expect(toLinkBody(LINK_CANCEL_ENDPOINT, cancel)).toEqual({ error: 'jwt must be an ID token' });
    expect(toLinkBody(LINK_UNLINK_ENDPOINT, cancel, true)).toMatchObject({ kind: 'unlink', jwt: cancel.jwt });
    // The new side is never a passkey; a text that only starts like a proof is not one.
    expect(toLinkBody(LINK_ENDPOINT, { ...body, newJwt: body.accountJwt }, true)).toEqual({ error: 'accountJwt must be an ID token or a passkey proof, and newJwt an ID token' });
    expect(toLinkBody(LINK_CANCEL_ENDPOINT, { ...cancel, jwt: 'passkey:not base64url!' }, true)).toEqual({ error: 'jwt must be an ID token or a passkey proof' });
    expect(toLinkBody(LINK_CANCEL_ENDPOINT, { ...cancel, jwt: `passkey:${'A'.repeat(5000)}` }, true)).toEqual({ error: 'jwt must be an ID token or a passkey proof' });
  });
});

describe('each route with the passkey’s ordinary proof', () => {
  it('POST /v1/link: the passkey is the account’s side, Google the new one; link_identity relayed with the exact arguments', async () => {
    const body = await bodyFor(LINK_ENDPOINT);
    const r = await send(LINK_ENDPOINT, body);
    const b = await json(r);
    expect(r.status, JSON.stringify(b)).toBe(200);
    expect(b).toEqual({ result: { effectiveAtMs: expect.any(Number) }, nearTx: expect.any(String), requestId: expect.any(String) });
    expect(near.sent).toHaveLength(1);
    expect([near.sent[0]!.method, near.sent[0]!.args]).toEqual(['link_identity', { scope_id: scope, account_jwt: body.accountJwt, new_jwt: body.newJwt, epoch, salt: body.salt }]);
    expect((body.accountJwt as string).startsWith('passkey:')).toBe(true);
    expect(usageOf(app.id).map((e) => [e.endpoint, e.outcome, e.relayed])).toEqual([['link', 'ok', true]]);
  });

  it('POST /v1/link/cancel and /unlink: the passkey (the wallet’s root) cancels a waiting Google link and removes an active one', async () => {
    for (const endpoint of REMOVALS) {
      wallet(STATE[endpoint]);
      const body = await bodyFor(endpoint);
      const r = await send(endpoint, body);
      const b = await json(r);
      expect(r.status, `${endpoint} ${JSON.stringify(b)}`).toBe(200);
      expect(b).toEqual({ result: null, nearTx: expect.any(String), requestId: expect.any(String) });
      expect(near.sent.at(-1)!.method).toBe(METHOD[endpoint]);
      expect(near.sent.at(-1)!.args).toEqual({ scope_id: scope, jwt: body.jwt, member_key: gIk(), epoch, salt: body.salt });
    }
    expect(usageOf(app.id).map((e) => [e.endpoint, e.relayed])).toEqual([
      ['link_cancel', true],
      ['link_unlink', true],
    ]);
  });

  it('a registering proof, a hana-home proof, a proof for another scope, a broken signature and an unknown passkey are refused before anything is relayed, on every route', async () => {
    for (const endpoint of ROUTES) {
      wallet(STATE[endpoint]);
      expect(await refusal(await send(endpoint, await bodyFor(endpoint, { form: 'registering' }))), endpoint).toEqual([422, 'link_refused', 'registering_proof']);
      expect((await refusal(await send(endpoint, await bodyFor(endpoint, { aud: 'hana-home' })))).slice(0, 2), endpoint).toEqual([403, 'scope_mismatch']);
      expect((await refusal(await send(endpoint, await bodyFor(endpoint, { aud: passkeyAud('otherscope') })))).slice(0, 2)).toEqual([403, 'scope_mismatch']);
      expect((await refusal(await send(endpoint, await bodyFor(endpoint, { breakSignature: true })))).slice(0, 2)).toEqual([401, 'invalid_passkey_proof']);
      expect((await refusal(await send(endpoint, await bodyFor(endpoint, { signer: es256Passkey() })))).slice(0, 2)).toEqual([409, 'passkey_not_set_up']);
    }
    expect(near.sent).toEqual([]);
  });

  it('a proof made for another route’s nonce, another epoch or another salt is refused; the epoch the account doesn’t have is stale', async () => {
    for (const endpoint of ROUTES) {
      wallet(STATE[endpoint]);
      const other = endpoint === LINK_UNLINK_ENDPOINT ? LINK_CANCEL_ENDPOINT : LINK_UNLINK_ENDPOINT;
      expect(await refusal(await send(endpoint, await bodyFor(endpoint, { as: other }))), endpoint).toEqual([422, 'link_refused', 'link_mismatch']);
      const body = await bodyFor(endpoint);
      expect(await refusal(await send(endpoint, { ...body, salt: newSalt() }))).toEqual([422, 'link_refused', 'link_mismatch']);
      expect(await refusal(await send(endpoint, { ...body, epoch: epoch + 1 }))).toEqual([422, 'link_refused', 'link_mismatch']);
      expect(await refusal(await send(endpoint, await bodyFor(endpoint, { epoch: epoch + 1 })))).toEqual([422, 'link_refused', 'stale_epoch']);
    }
    expect(near.sent).toEqual([]);
  });

  it('a passkey whose removal is in force can do nothing here (409 sign_in_removed); while the removal only waits it still can', async () => {
    for (const endpoint of ROUTES) {
      wallet(STATE[endpoint]);
      retirement = waiting(true);
      fresh();
      expect((await refusal(await send(endpoint, await bodyFor(endpoint)))).slice(0, 2), endpoint).toEqual([409, 'sign_in_removed']);
    }
    expect(near.sent).toEqual([]);
    // Waiting: "Remove that sign-in" (the passkey unlinks the backup that asked) and a cancel go; an add does not
    // (passkey linking piece 4, D1065: `409 removal_waiting`, below).
    for (const endpoint of REMOVALS) {
      wallet(STATE[endpoint]);
      retirement = waiting();
      fresh();
      expect((await send(endpoint, await bodyFor(endpoint))).status, endpoint).toBe(200);
    }
    expect(near.sent.map((t) => t.method)).toEqual(['cancel_link', 'unlink_identity']);
  });

  it('D1065 (passkey linking piece 4): no add while the passkey’s removal waits: 409 removal_waiting, nothing relayed; once it is gone the same add goes', async () => {
    retirement = waiting();
    fresh();
    const body = await bodyFor(LINK_ENDPOINT);
    const r = await send(LINK_ENDPOINT, body);
    const b = await json(r);
    expect([r.status, b.code, b.error]).toEqual([409, 'removal_waiting', 'This wallet’s passkey is being removed; no sign-in can be added until that is settled']);
    expect(near.sent).toEqual([]);
    expect(usageOf(app.id).filter((e) => e.relayed)).toEqual([]);
    // Asked by the passkey itself rather than a backup: the same.
    retirement = { ...waiting(), requested_by: rootIk() };
    fresh();
    expect((await refusal(await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT)))).slice(0, 2)).toEqual([409, 'removal_waiting']);
    expect(near.sent).toEqual([]);
    // The removal stopped: the add goes.
    retirement = null;
    fresh();
    expect((await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT))).status).toBe(200);
    expect(near.sent.map((t) => t.method)).toEqual(['link_identity']);
  });

  it('D1065 (D1059 answer 4): a backup never adds another: its own token as the account’s side is 422 passkey_required, nothing relayed', async () => {
    await setLoginMethods(app.id, 'google,email,passkey');
    const salt = newSalt();
    const nonce = await linkAccountNonce(env.SIGNER_ACCOUNT, scope, fromHex(rootIk()), fromHex(gIk()), epoch, Uint8Array.from(salt));
    const accountJwt = await emailToken({ aud: emailAud(scope), sub: E, nonce });
    for (const r of [null, waiting(true)]) {
      // Whatever the removal: with it in force too (the backups then hold the wallet, and still can't add).
      retirement = r;
      fresh();
      const res = await send(LINK_ENDPOINT, { accountJwt, newJwt: await newGoogle(salt), epoch, salt });
      expect((await refusal(res)).slice(0, 3), JSON.stringify(r)).toEqual([422, 'link_refused', 'passkey_required']);
    }
    expect(near.sent).toEqual([]);
  });

  it('D1065: the app’s passkey method and its stop still hold an add first, whatever the removal', async () => {
    retirement = waiting();
    fresh();
    await setLoginMethods(app.id, 'google,email');
    expect((await refusal(await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT)))).slice(0, 2)).toEqual([403, 'login_method_disabled']);
    await setLoginMethods(app.id, 'google,passkey');
    await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches) VALUES (?1, ?2, 5)').bind(app.id, Date.now()).run();
    expect((await refusal(await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT)))).slice(0, 2)).toEqual([503, 'passkey_relays_stopped']);
    expect(near.sent).toEqual([]);
  });

  it('the new side is never a passkey: a proof there is 400, nothing read for it', async () => {
    const body = await bodyFor(LINK_ENDPOINT);
    near.viewCalls.length = 0;
    const r = await send(LINK_ENDPOINT, { ...body, newJwt: body.accountJwt });
    expect([r.status, (await json(r)).error]).toEqual([400, 'accountJwt must be an ID token or a passkey proof, and newJwt an ID token']);
    expect(passkeyReads()).toEqual([]);
    expect(near.sent).toEqual([]);
  });

  it('one relay per proof; a request the contract refused as pending is answered from the panic cache, not sent again', async () => {
    const body = await bodyFor(LINK_CANCEL_ENDPOINT);
    wallet('pending');
    expect((await send(LINK_CANCEL_ENDPOINT, body)).status).toBe(200);
    expect((await refusal(await send(LINK_CANCEL_ENDPOINT, body))).slice(0, 2)).toEqual([409, 'link_in_flight']);
    // The chain moved between the API's reads and the block: the contract says the link state is pending. That answer
    // is remembered for the request's verified content, so the same request is not paid for twice.
    near.contract.cancel_link = () => {
      throw new Error('Sign-in method link is pending');
    };
    const again = await bodyFor(LINK_CANCEL_ENDPOINT);
    expect((await refusal(await send(LINK_CANCEL_ENDPOINT, again))).slice(0, 2)).toEqual([409, 'link_pending']);
    expect((await refusal(await send(LINK_CANCEL_ENDPOINT, again))).slice(0, 2)).toEqual([409, 'link_pending']);
    expect(sentOf('cancel_link')).toHaveLength(2);
  });

  it('nothing in a log line names a proof, a sub or an identity key', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((l: string) => void lines.push(String(l)));
    const bodies: Json[] = [];
    for (const endpoint of ROUTES) {
      wallet(STATE[endpoint]);
      const body = await bodyFor(endpoint);
      bodies.push(body);
      expect((await send(endpoint, body)).status).toBe(200);
      expect((await send(endpoint, await bodyFor(endpoint, { epoch: 9 }))).status).toBe(422);
    }
    const all = lines.join('\n');
    for (const b of bodies) {
      const proof = (b.accountJwt ?? b.jwt) as string;
      for (const secret of [proof, proof.slice(8, 60)]) expect(all).not.toContain(secret);
    }
    for (const secret of [passkey.sub, G, rootIk(), gIk()]) expect(all).not.toContain(secret);
  });
});

describe('the app’s choice: an add needs passkey in login_methods, a removal does not (as email)', () => {
  it('an app whose login_methods does not name passkey: /v1/link refused 403 login_method_disabled before any passkey read; cancel and unlink go', async () => {
    for (const methods of ['google', 'google,email']) {
      await setLoginMethods(app.id, methods);
      wallet('none');
      near.viewCalls.length = 0;
      const r = await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT));
      expect([r.status, ...(await refusal(r)).slice(1, 2)], methods).toEqual([403, 'login_method_disabled']);
      expect(passkeyReads()).toEqual([]);
    }
    expect(near.sent).toEqual([]);
    for (const endpoint of REMOVALS) {
      wallet(STATE[endpoint]);
      expect((await send(endpoint, await bodyFor(endpoint))).status, endpoint).toBe(200);
    }
    expect(near.sent.map((t) => t.method)).toEqual(['cancel_link', 'unlink_identity']);
    // With it named, the add goes.
    await setLoginMethods(app.id, 'google,email,passkey');
    wallet('none');
    expect((await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT))).status).toBe(200);
  });

  it('D1059 piece 1: an app that listed passkey and no longer does: the wallet’s owner still cancels and removes its backups from the banner (the passkey’s proof); a new add is refused', async () => {
    // The backup was added while the app listed passkey.
    await setLoginMethods(app.id, 'google,email,passkey');
    wallet('none');
    expect((await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT))).status).toBe(200);
    // The partner then drops passkey from its sign-in methods.
    await setLoginMethods(app.id, 'google,email');
    near.sent.length = 0;
    for (const endpoint of REMOVALS) {
      wallet(STATE[endpoint]);
      const r = await send(endpoint, await bodyFor(endpoint));
      expect(r.status, endpoint).toBe(200);
    }
    expect(near.sent.map((t) => t.method)).toEqual(['cancel_link', 'unlink_identity']);
    wallet('none');
    const r = await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT));
    expect([r.status, ...(await refusal(r)).slice(1, 2)]).toEqual([403, 'login_method_disabled']);
    expect(near.sent.map((t) => t.method)).toEqual(['cancel_link', 'unlink_identity']);
    await setLoginMethods(app.id, 'google,email,passkey');
  });

  it('a token’s add is not changed by passkey in login_methods (an email token still needs email there)', async () => {
    // Google root R adds email E: refused with 'google,passkey', as with 'google'.
    const R = `2${G.slice(1)}`;
    near.identities.set(`google#${R}`, { status: 'own', opened: true });
    near.identities.delete(`email#${E}`);
    fresh();
    const salt = newSalt();
    const rIk = fromHex(ikSync(scope, 'google', R));
    const accountJwt = await google.sign({ iss: GOOGLE_ISS, aud: OWN, sub: R, nonce: await linkAccountNonce(env.SIGNER_ACCOUNT, scope, rIk, fromHex(ikSync(scope, 'email', E)), 0, Uint8Array.from(salt)), exp: Math.floor(Date.now() / 1000) + 600 });
    const newJwt = await emailToken({ aud: emailAud(scope), sub: E, nonce: await linkNewNonce(env.SIGNER_ACCOUNT, scope, rIk, 'email', 0, Uint8Array.from(salt)) });
    expect((await refusal(await send(LINK_ENDPOINT, { accountJwt, newJwt, epoch: 0, salt }))).slice(0, 2)).toEqual([403, 'login_method_disabled']);
    await setLoginMethods(app.id, 'google,email,passkey');
    expect((await send(LINK_ENDPOINT, { accountJwt, newJwt, epoch: 0, salt })).status).toBe(200);
  });
});

describe('the passkey brakes', () => {
  it('the app’s stop holds an add, never a cancel or an unlink', async () => {
    await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches) VALUES (?1, ?2, 5)').bind(app.id, Date.now()).run();
    near.viewCalls.length = 0;
    expect((await refusal(await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT)))).slice(0, 2)).toEqual([503, 'passkey_relays_stopped']);
    expect(passkeyReads()).toEqual([]);
    for (const endpoint of REMOVALS) {
      wallet(STATE[endpoint]);
      expect((await send(endpoint, await bodyFor(endpoint))).status, endpoint).toBe(200);
    }
    expect(near.sent.map((t) => t.method)).toEqual(['cancel_link', 'unlink_identity']);
  });

  it('an address blocked after refused passkey proofs is refused on every route before any passkey read; a token from it, or the passkey from elsewhere, is not', async () => {
    const ip = '203.0.113.78';
    await limiter(env, ipKey(new Request('https://api.test/', { headers: { 'cf-connecting-ip': ip } }))).reserve('passkey-mismatch-block', Date.now() + 60_000, Date.now());
    for (const endpoint of ROUTES) {
      wallet(STATE[endpoint]);
      near.viewCalls.length = 0;
      expect((await refusal(await send(endpoint, await bodyFor(endpoint), { ip }))).slice(0, 2), endpoint).toEqual([429, 'rate_limited']);
      expect(passkeyReads()).toEqual([]);
    }
    expect(near.sent).toEqual([]);
    wallet('pending');
    expect((await send(LINK_CANCEL_ENDPOINT, await bodyFor(LINK_CANCEL_ENDPOINT))).status).toBe(200);
    // Google (the waiting member itself) cancels its own link from the blocked address.
    const salt = newSalt();
    const nonce = await linkChangeNonce(env.SIGNER_ACCOUNT, scope, 'cancel', fromHex(rootIk()), fromHex(gIk()), epoch, Uint8Array.from(salt));
    const jwt = await google.sign({ iss: GOOGLE_ISS, aud: OWN, sub: G, nonce, exp: Math.floor(Date.now() / 1000) + 600 });
    expect((await send(LINK_CANCEL_ENDPOINT, { jwt, memberKey: gIk(), epoch, salt }, { ip })).status).toBe(200);
  });

  it('an add takes an open-relay slot from the app’s pool; a cancel and an unlink from the wallet’s own, which other wallets can’t fill', async () => {
    for (let i = 0; i < PASSKEY_OPEN.perApp; i++) expect(await limiter(env, passkeyOpenLimiterKey(app.id)).lease(PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN.perApp, `held_${i}`, Date.now() + PASSKEY_OPEN_LEASE_MS, Date.now())).toBe(true);
    const busy = await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT));
    expect([busy.status, (await json(busy)).reason, busy.headers.get('retry-after')]).toEqual([429, 'passkey_busy', '5']);
    expect(near.sent).toEqual([]);
    for (const endpoint of REMOVALS) {
      wallet(STATE[endpoint]);
      expect((await send(endpoint, await bodyFor(endpoint))).status, endpoint).toBe(200);
    }
    // The refused add's proof was not left claimed: once a slot is free it goes.
    await limiter(env, passkeyOpenLimiterKey(app.id)).unlease(PASSKEY_OPEN_APP_LEASE, 'held_0');
    wallet('none');
    expect((await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT))).status).toBe(200);
    expect(near.sent.map((t) => t.method)).toEqual(['cancel_link', 'unlink_identity', 'link_identity']);
  });

  it('the link limits are a token’s: the account’s add and change windows hold the passkey too, and a refusal leaves its proof unclaimed', async () => {
    for (const [endpoint, add, max, words] of [
      [LINK_ENDPOINT, true, LINK_ADDS_PER_ROOT_MINUTE, 'links per account per minute'],
      [LINK_UNLINK_ENDPOINT, false, LINK_CHANGES_PER_ROOT_MINUTE, 'link changes per account per minute'],
    ] as const) {
      wallet(STATE[endpoint]);
      const w = linkRootWindow(scope, rootIk(), add);
      for (let i = 0; i < max; i++) expect((await limiter(env, w.subject).hit(w.limits, Date.now())).ok).toBe(true);
      const body = await bodyFor(endpoint);
      const over = await send(endpoint, body);
      expect([over.status, (await json(over)).error], endpoint).toEqual([429, `Rate limit exceeded (${words})`]);
      for (let i = 0; i < max; i++) await limiter(env, w.subject).unhit(w.limits, Date.now());
      expect((await send(endpoint, body)).status, endpoint).toBe(200);
    }
    expect(near.sent.map((t) => t.method)).toEqual(['link_identity', 'unlink_identity']);
  });

  it('a proof the API accepted and the contract’s passkey check refused: the refusal as the answer, one passkey_verifier_mismatch event for the app; a link-state refusal is none', async () => {
    const events = async (): Promise<unknown[]> => (await env.DB.prepare("SELECT detail_json FROM security_events WHERE app_id = ?1 AND kind = 'passkey_verifier_mismatch'").bind(app.id).all<{ detail_json: string }>()).results.map((r) => JSON.parse(r.detail_json));
    near.contract.unlink_identity = () => {
      throw new Error('Invalid passkey signature');
    };
    wallet('active');
    const r = await send(LINK_UNLINK_ENDPOINT, await bodyFor(LINK_UNLINK_ENDPOINT));
    const out = await json(r);
    expect([r.status, out.code]).toEqual([422, 'contract_rejected']);
    expect(await events()).toEqual([{ nearTx: out.nearTx, overThreshold: false, threshold: PASSKEY_MISMATCH.perAppHour, stopped: false }]);
    near.contract.unlink_identity = () => {
      throw new Error('Wrong epoch');
    };
    expect((await refusal(await send(LINK_UNLINK_ENDPOINT, await bodyFor(LINK_UNLINK_ENDPOINT)))).slice(0, 2)).toEqual([422, 'contract_rejected']);
    expect(await events()).toHaveLength(1);
  });
});

// Security review of PR 348 (Medium): once the passkey's removal is in force the contract gives the root's power to the
// oldest active member (retire.rs `acting_root`), and refuses an unlink that would leave no active sign-in
// (`after_member_left`). The API now judges both as the contract does, so the owner's remaining backup can remove a
// hostile one, and a self-unlink of the last backup is refused before it is paid for.
describe('unlink under a passkey removal in force: the oldest active member holds the root’s power', () => {
  /** The wallet with Google `G` and email `E`, each active or waiting, with the given effective times. */
  function backups(g: { active: boolean; at: number } | null, e: { active: boolean; at: number } | null, removal: Retirement | null): void {
    const root = { provider: 'passkey', sub: passkey.sub };
    near.identities.set(`passkey#${passkey.sub}`, { status: 'own', opened: true });
    const members = [];
    if (g) {
      near.identities.set(`google#${G}`, { status: g.active ? 'member' : 'pending', opened: false, root });
      members.push({ provider: 'google', sub: G, active: g.active, effectiveAtMs: g.at });
    } else near.identities.delete(`google#${G}`);
    if (e) {
      near.identities.set(`email#${E}`, { status: e.active ? 'member' : 'pending', opened: false, root });
      members.push({ provider: 'email', sub: E, active: e.active, effectiveAtMs: e.at });
    } else near.identities.delete(`email#${E}`);
    near.accounts.set(`passkey#${passkey.sub}`, { root, members, epoch });
    retirement = removal;
    fresh();
  }
  const eIk = (): string => ikSync(scope, 'email', E);
  /** `who` (a backup's token) unlinks `memberKey`. */
  async function unlinkBy(who: 'google' | 'email', memberKey: string): Promise<Response> {
    const salt = newSalt();
    const nonce = await linkChangeNonce(env.SIGNER_ACCOUNT, scope, 'unlink', fromHex(rootIk()), fromHex(memberKey), epoch, Uint8Array.from(salt));
    const jwt = who === 'google' ? await google.sign({ iss: GOOGLE_ISS, aud: OWN, sub: G, nonce, exp: Math.floor(Date.now() / 1000) + 600 }) : await emailToken({ aud: emailAud(scope), sub: E, nonce });
    return send(LINK_UNLINK_ENDPOINT, { jwt, memberKey, epoch, salt });
  }

  it('the member with the lowest effective time removes the other; the other may not remove it', async () => {
    backups({ active: true, at: 1000 }, { active: true, at: 2000 }, waiting(true));
    expect(await refusal(await unlinkBy('email', gIk()))).toEqual([422, 'link_refused', 'not_allowed']);
    expect(near.sent).toEqual([]);
    const r = await unlinkBy('google', eIk());
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(200);
    expect(sentOf('unlink_identity').map((t) => t.args.member_key)).toEqual([eIk()]);
    // The other way round when email is older.
    backups({ active: true, at: 3000 }, { active: true, at: 2000 }, waiting(true));
    expect(await refusal(await unlinkBy('google', eIk()))).toEqual([422, 'link_refused', 'not_allowed']);
    expect((await unlinkBy('email', gIk())).status).toBe(200);
  });

  it('a tie on the effective time goes to the lower identity key; a waiting member is never the holder', async () => {
    backups({ active: true, at: 5000 }, { active: true, at: 5000 }, waiting(true));
    const [low, high] = gIk() < eIk() ? (['google', 'email'] as const) : (['email', 'google'] as const);
    const keyOf = (w: 'google' | 'email'): string => (w === 'google' ? gIk() : eIk());
    expect(await refusal(await unlinkBy(high, keyOf(low)))).toEqual([422, 'link_refused', 'not_allowed']);
    expect((await unlinkBy(low, keyOf(high))).status).toBe(200);
    // A waiting member, older by its time, holds nothing: the active one is the holder.
    backups({ active: false, at: 1 }, { active: true, at: 9000 }, waiting(true));
    const account = { root: { provider: 'passkey', sub: passkey.sub }, members: [
      { key: gIk(), provider: 'google', effectiveAtMs: 1, active: false, auto: false },
      { key: eIk(), provider: 'email', effectiveAtMs: 9000, active: true, auto: false },
    ], epoch, unlinked: [], retirement: { requestedBy: eIk(), requestedAtMs: 0, effectiveAtMs: 1, inForce: true, inForceAtMs: 1, recorded: true } };
    expect(actingRoot(account, rootIk())).toBe(eIk());
    expect(actingRoot({ ...account, members: [account.members[1]!, { ...account.members[1]!, key: '00'.repeat(32) }] }, rootIk())).toBe('00'.repeat(32));
    expect(actingRoot({ ...account, members: [account.members[0]!] }, rootIk())).toBe(rootIk());
    expect(actingRoot({ ...account, retirement: { ...account.retirement, inForce: false, inForceAtMs: null, recorded: false } }, rootIk())).toBe(rootIk());
    expect(actingRoot({ ...account, retirement: null }, rootIk())).toBe(rootIk());
  });

  it('a self-unlink that would leave no active sign-in is refused before a relay (last_sign_in); with another active backup it goes', async () => {
    backups(null, { active: true, at: 1000 }, waiting(true));
    expect(await refusal(await unlinkBy('email', eIk()))).toEqual([422, 'link_refused', 'last_sign_in']);
    // The other backup only waiting: still the last way in.
    backups({ active: false, at: Date.now() + 86_400_000 }, { active: true, at: 1000 }, waiting(true));
    expect(await refusal(await unlinkBy('email', eIk()))).toEqual([422, 'link_refused', 'last_sign_in']);
    expect(near.sent).toEqual([]);
    backups({ active: true, at: 2000 }, { active: true, at: 1000 }, waiting(true));
    expect((await unlinkBy('email', eIk())).status).toBe(200);
    expect((await unlinkBy('google', gIk())).status).toBe(200);
    expect(sentOf('unlink_identity')).toHaveLength(2);
  });

  it('a removal that only waits changes nothing: the root’s power is the passkey’s, and the last backup may leave (it voids the removal)', async () => {
    backups({ active: true, at: 1000 }, { active: true, at: 2000 }, waiting(false));
    expect(await refusal(await unlinkBy('google', eIk()))).toEqual([422, 'link_refused', 'not_allowed']);
    expect(await refusal(await unlinkBy('email', gIk()))).toEqual([422, 'link_refused', 'not_allowed']);
    backups(null, { active: true, at: 1000 }, waiting(false));
    expect((await unlinkBy('email', eIk())).status).toBe(200);
    // No removal at all: the same.
    backups({ active: true, at: 1000 }, { active: true, at: 2000 }, null);
    expect(await refusal(await unlinkBy('google', eIk()))).toEqual([422, 'link_refused', 'not_allowed']);
    expect(sentOf('unlink_identity')).toHaveLength(1);
  });
});

describe('one wallet per person: an add to a passkey’s wallet is checked too (src/one-wallet.ts)', () => {
  let issuer: FakeIssuer;
  const on = (): Partial<typeof env> => ({ ...onEnv(), ...issuer.bindings });
  beforeEach(async () => {
    await setSwitch('on');
    issuer = new FakeIssuer();
    issuer.addresses.set(G, emailSubOf('theirs'));
  });
  afterEach(() => setSwitch('off'));

  it('the added Google sign-in is the mark, the passkey the wallet it joins; the attempt hears the relay’s end', async () => {
    expect((await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT), { env: on() })).status).toBe(200);
    expect(issuer.checks).toMatchObject([{ mode: 'on', marks: [{ provider: 'google', sub: G }], joins: { provider: 'passkey', sub: passkey.sub }, unread: false }]);
    expect([issuer.results, issuer.marks.map((m) => m.hasWallet)]).toEqual([[], [false]]);
    // Nothing left this server: the mark goes.
    const nobody = { RELAYER_KEYS: undefined as unknown as string };
    expect((await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT), { env: { ...on(), ...nobody } })).status).toBe(503);
    expect(issuer.results).toMatchObject([{ markId: issuer.checks[1]!.markId, outcome: 'not_sent' }]);
    expect(issuer.marks).toHaveLength(1);
  });

  it('refused by the check, or by a full slot pool after it: nothing sent, the mark taken back, the proof free again', async () => {
    issuer.onCheck = () => ({ v: 1, result: 'refused', reason: 'has_wallet', method: 'email' });
    const body = await bodyFor(LINK_ENDPOINT);
    const no = await send(LINK_ENDPOINT, body, { env: on() });
    expect([no.status, await json(no)]).toEqual([409, expect.objectContaining({ code: 'other_sign_in_has_wallet', method: 'email' })]);
    issuer.onCheck = null;
    for (let i = 0; i < PASSKEY_OPEN.perApp; i++) await limiter(env, passkeyOpenLimiterKey(app.id)).lease(PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN.perApp, `held_${i}`, Date.now() + PASSKEY_OPEN_LEASE_MS, Date.now());
    expect(await refusal(await send(LINK_ENDPOINT, body, { env: on() }))).toEqual([429, 'rate_limited', 'passkey_busy']);
    expect([near.sent, issuer.marks, issuer.results.map((r) => r.outcome)]).toEqual([[], [], ['not_sent', 'not_sent']]);
    await limiter(env, passkeyOpenLimiterKey(app.id)).unlease(PASSKEY_OPEN_APP_LEASE, 'held_0');
    expect((await send(LINK_ENDPOINT, body, { env: on() })).status).toBe(200);
  });

  it('a passkey without a wallet takes no sign-in while the check decides; its own sign-in is never a mark', async () => {
    near.identities.set(`passkey#${passkey.sub}`, { status: 'own', opened: false });
    near.accounts.clear();
    epoch = 0;
    expect(await refusal(await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT), { env: on() }))).toEqual([409, 'wallet_not_open', undefined]);
    expect([issuer.checks, near.sent]).toEqual([[], []]);
    await setSwitch('report');
    expect((await send(LINK_ENDPOINT, await bodyFor(LINK_ENDPOINT), { env: on() })).status).toBe(200);
    expect(issuer.checks.map((c) => c.marks.map((m) => m.provider))).toEqual([['google']]);
  });
});
