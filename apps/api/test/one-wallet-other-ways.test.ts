// A new wallet opens at POST /v1/login only, where it is checked: POST /v1/sessions and POST /v1/derive open wallets
// that exist and nothing else, whatever the switch says. And a scope made while the check decides is known to it from
// its first wallet on.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearLinkViewCaches } from '../src/link-views.ts';
import { clearViewCaches } from '../src/views.ts';
import { type EmailChain, withEmail } from './email-helpers.ts';
import { appHeaders, call, chain, deriveBody, newSessionKey, seedApp, sessionBody, uid } from './helpers.ts';
import { withCombinedCall } from './login-helpers.ts';
import { setSwitch } from './one-wallet-helpers.ts';
import { adminRpc, hana, orgApp } from './rpc-helpers.ts';

const SUB = '1234567890';
const fresh = (): void => {
  clearViewCaches();
  clearLinkViewCaches();
};
beforeEach(fresh);
afterEach(() => setSwitch('off'));

async function setup() {
  const app = await seedApp();
  const aud = `${uid()}.apps.googleusercontent.com`;
  const near = withEmail(withCombinedCall(chain({ [aud]: app.scope })), [app.scope]);
  return { app, aud, near };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const answered = async (res: Response): Promise<[number, unknown]> => [res.status, ((await res.json()) as { code?: string }).code];
const session = async (s: Setup): Promise<Response> => call('/v1/sessions', { headers: appHeaders(s.app), body: await sessionBody(s.app.scope, s.aud) });

/** A session on `path`, as if made straight on the contract, and a derive with it. */
async function derive(s: Setup, path: string, used = 0): Promise<Response> {
  const key = newSessionKey();
  s.near.sessions.set(JSON.stringify(key), { path, scope_id: s.app.scope, expires_at_ms: Date.now() + 3_600_000, max_uses: 10, used });
  return call('/v1/derive', { headers: appHeaders(s.app), body: await deriveBody(key, { counter: used + 1 }) });
}
const unread = (near: EmailChain): void => {
  near.views.get_identity = () => {
    throw new Error('rpc down');
  };
};

describe('POST /v1/sessions opens existing wallets only', () => {
  it('a sign-in with no wallet: 409 wallet_not_open, in every state of the switch, nothing relayed', async () => {
    const s = await setup();
    for (const state of ['off', 'report', 'closing', 'on'] as const) {
      await setSwitch(state);
      expect(await answered(await session(s)), state).toEqual([409, 'wallet_not_open']);
    }
    expect(s.near.sent).toEqual([]);
  });

  it('its own wallet, or an active member’s account: as before', async () => {
    const s = await setup();
    s.near.identities.set(`google#${SUB}`, { status: 'own', opened: true });
    expect((await session(s)).status).toBe(200);
    s.near.identities.set(`google#${SUB}`, { status: 'member', opened: false, root: { provider: 'email', sub: 'e1.root' } });
    fresh();
    expect((await session(s)).status).toBe(200);
  });

  it('whether there is a wallet can’t be read, or links aren’t open: 502 near_unavailable, nothing relayed', async () => {
    const s = await setup();
    s.near.identities.set(`google#${SUB}`, { status: 'own', opened: true });
    s.near.unrecordedWallets = true;
    expect(await answered(await session(s))).toEqual([502, 'near_unavailable']);
    s.near.unrecordedWallets = false;
    unread(s.near);
    fresh();
    expect(await answered(await session(s))).toEqual([502, 'near_unavailable']);
    expect(s.near.sent).toEqual([]);
  });
});

describe('POST /v1/derive: a session that never derived opens no new wallet', () => {
  it('Google or email, unused, no wallet on its path: 409, nothing relayed; with a wallet it derives', async () => {
    const s = await setup();
    for (const who of [`google#${SUB}`, 'email#e1.alice']) {
      expect(await answered(await derive(s, `${s.app.scope}#${who}#0`)), who).toEqual([409, 'wallet_not_open']);
      expect(s.near.sent.filter((t) => t.method === 'derive_key')).toEqual([]);
    }
    for (const who of [`google#${SUB}`, 'email#e1.alice']) {
      s.near.identities.set(who, { status: 'own', opened: true });
      fresh();
      expect((await derive(s, `${s.app.scope}#${who}#0`)).status, who).toBe(200);
    }
  });

  it('a session that has derived goes on without a read: a key step that failed can be repeated', async () => {
    const s = await setup();
    unread(s.near);
    expect((await derive(s, `${s.app.scope}#google#${SUB}#0`, 1)).status).toBe(200);
    expect(s.near.viewCalls.filter((v) => v.method === 'get_identity')).toEqual([]);
  });

  it('unread, or a path nobody can read: 502, nothing relayed', async () => {
    const s = await setup();
    expect(await answered(await derive(s, `${s.app.scope}#google#${SUB}`))).toEqual([502, 'near_unavailable']);
    unread(s.near);
    expect(await answered(await derive(s, `${s.app.scope}#google#${SUB}#0`))).toEqual([502, 'near_unavailable']);
    expect(s.near.sent).toEqual([]);
  });

  it('a passkey’s path isn’t asked about: it has no address, so nothing to compare', async () => {
    const s = await setup();
    unread(s.near);
    expect((await derive(s, `${s.app.scope}#passkey#${'a'.repeat(64)}#0`)).status).toBe(200);
  });
});

describe('a new scope (AdminRpc.createApp)', () => {
  it('is complete only when made while the check decides, and a second app on it changes nothing', async () => {
    const { org } = await orgApp();
    const near = chain();
    near.views.get_scope = (a) => ({ id: a.scope_id, owners: [{ Near: { account_id: 'owner.test.near' } }], clients: [], pending: [], action_nonce: 0, allow_shared: false });
    const complete = async (scopeId: string): Promise<unknown> => (await env.DB.prepare('SELECT how FROM one_wallet_scopes WHERE scope_id = ?1').bind(scopeId).first<{ how: string }>())?.how;
    const create = async (scopeId: string): Promise<void> => {
      const r = await adminRpc().createApp({ ...hana(), orgId: org, scopeId, environment: 'test', name: `App ${uid()}`, origins: [], orgOwnerSubs: [] });
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    };
    for (const [state, how] of [['off', undefined], ['report', undefined], ['closing', undefined], ['on', 'created']] as const) {
      await setSwitch(state);
      const scopeId = `s${uid()}`;
      await create(scopeId);
      expect(await complete(scopeId), state).toBe(how);
      if (state === 'off') {
        // The scope was there before: another app made while the check decides doesn't make it complete.
        await setSwitch('on');
        await create(scopeId);
        expect(await complete(scopeId)).toBeUndefined();
      }
    }
  });
});
