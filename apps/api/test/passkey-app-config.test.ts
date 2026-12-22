// passkey-spec.md piece 6, P5-a: `GET /v1/app` lists `passkey` (last) only with all three of this env's `PASSKEYS`
// switch, `passkey` in the app's `login_methods` (migration 0048), and the scope's own passkey client
// (`("passkey", "passkey:<scope_id>")`) in force on chain; and only beside Google. With any of them missing the answer
// is, field for field, the one the same app gets without passkeys (the off state is today's), its 409s included. Only
// Journear's vault and pages read this answer: no SDK does, so no partner page ever sees it.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';
import { clearViewCaches } from '../src/views.ts';
import { emailAud, setLoginMethods, withEmail } from './email-helpers.ts';
import { type Chain, appHeaders, call, chain, seedApp, uid } from './helpers.ts';
import { VAULT, hanaHeaders } from './login-helpers.ts';
import { PASSKEYS_ENV } from './passkey-helpers.ts';

afterEach(() => clearViewCaches());

type Body = Record<string, unknown>;
const body = async (res: Response): Promise<Body> => (await res.json()) as Body;
const newAud = (): string => `${uid()}.apps.googleusercontent.com`;
/** The answer less what differs between two calls (the request's id, the clock, the test app's timings). */
const stable = ({ requestId: _r, serverTimeMs: _s, timings: _t, ...rest }: Body): Body => rest;

type ScopeClients = { passkey?: 'in_force' | 'pending' | 'other_scope' | 'none' };
/** The scope's clients as get_scope answers them, with the passkey client as asked (in force by default). */
function withPasskeyClient(near: Chain, o: ScopeClients = {}): Chain {
  const getScope = near.views.get_scope!;
  near.views.get_scope = (a) => {
    const v = getScope(a) as Body | null;
    if (!v) return v;
    const id = a.scope_id as string;
    const clients = [...(v.clients as unknown[])];
    const pending = [...(v.pending as unknown[])];
    const mode = o.passkey ?? 'in_force';
    if (mode === 'in_force') clients.push(['passkey', `passkey:${id}`]);
    if (mode === 'other_scope') clients.push(['passkey', `passkey:${id}x`]);
    if (mode === 'pending') pending.push({ id: 7, change: { AddClient: { client: ['passkey', `passkey:${id}`] } }, unlock_at_ms: Date.now() + 3_600_000 });
    return { ...v, clients, pending };
  };
  return near;
}

async function app(o: ScopeClients & { email?: boolean } = {}) {
  const a = await seedApp();
  const near = withPasskeyClient(chain({ [newAud()]: a.scope }), o);
  if (o.email) withEmail(near, [a.scope]);
  return a;
}

const get = async (a: { key: string }, o: { passkeys?: boolean; vault?: boolean } = {}): Promise<Response> => {
  clearViewCaches();
  return call('/v1/app', { method: 'GET', headers: o.vault ? hanaHeaders(a, VAULT) : appHeaders(a), ...(o.passkeys ? { env: PASSKEYS_ENV } : {}) });
};

describe('GET /v1/app: a passkey among the sign-in methods (P5-a)', () => {
  // That the vault takes this answer is core's isAppConfig test and the vault's own (packages/core, packages/web).
  it('all three on: `passkey` comes last; every other field is the answer without it', async () => {
    for (const email of [false, true]) {
      const a = await app({ email });
      const plain = email ? 'google,email' : 'google';
      await setLoginMethods(a.id, plain);
      const before = await body(await get(a, { passkeys: true }));
      await setLoginMethods(a.id, `${plain},passkey`);
      const res = await get(a, { passkeys: true });
      expect(res.status).toBe(200);
      const after = await body(res);
      expect(after.loginMethods).toEqual(email ? ['google', 'email', 'passkey'] : ['google', 'passkey']);
      expect({ ...stable(after), loginMethods: null }).toEqual({ ...stable(before), loginMethods: null });
      // No field of its own: the window works out `passkey:<scope>` itself (piece 6).
      expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
      if (email) expect(after.email).toEqual({ aud: emailAud(a.scope) });
      // The vault's own read answers the same.
      expect((await body(await get(a, { passkeys: true, vault: true }))).loginMethods).toEqual(after.loginMethods);
    }
  });

  it('off unless all three: without the switch, the row or the client in force, the answer is the one without passkeys', async () => {
    const cases: { name: string; methods: string; passkeys: boolean; client: ScopeClients['passkey'] }[] = [
      { name: 'switch off (every env today)', methods: 'google,passkey', passkeys: false, client: 'in_force' },
      { name: 'switch off, email too', methods: 'google,email,passkey', passkeys: false, client: 'in_force' },
      { name: 'not in the app’s row', methods: 'google', passkeys: true, client: 'in_force' },
      { name: 'not in the app’s row, email on', methods: 'google,email', passkeys: true, client: 'in_force' },
      { name: 'no passkey client', methods: 'google,passkey', passkeys: true, client: 'none' },
      { name: 'the client only waiting (AddClient in its delay)', methods: 'google,passkey', passkeys: true, client: 'pending' },
      { name: 'another scope’s passkey client', methods: 'google,passkey', passkeys: true, client: 'other_scope' },
    ];
    for (const c of cases) {
      const a = await app({ passkey: c.client, email: c.methods.includes('email') });
      const tokens = c.methods.replace(',passkey', '');
      await setLoginMethods(a.id, tokens);
      const without = await body(await get(a));
      await setLoginMethods(a.id, c.methods);
      const res = await get(a, { passkeys: c.passkeys });
      expect(res.status, c.name).toBe(200);
      const answer = await body(res);
      expect(stable(answer), c.name).toEqual(stable(without));
      expect(JSON.stringify(answer), c.name).not.toContain('passkey');
    }
  });

  it('a switch set to anything but exactly "on" is off', async () => {
    const a = await app();
    await setLoginMethods(a.id, 'google,passkey');
    for (const value of ['ON', 'true', '1', 'yes', ' on', '']) {
      clearViewCaches();
      const res = await call('/v1/app', { method: 'GET', headers: appHeaders(a), env: { PASSKEYS: value } });
      expect((await body(res)).loginMethods, value).toEqual(['google']);
    }
  });

  it('never makes an app available on its own: with no Google, the 409s are those of the app without a passkey', async () => {
    // A Google-only app whose scope has no Google client and no shared login: 409 no_google_client, with or without.
    const a = await seedApp();
    withPasskeyClient(chain({}));
    await setLoginMethods(a.id, 'google');
    const plain = await get(a, { passkeys: true });
    expect([plain.status, (await body(plain)).code]).toEqual([409, 'no_google_client']);
    await setLoginMethods(a.id, 'google,passkey');
    const pk = await get(a, { passkeys: true });
    expect([pk.status, (await body(pk)).code]).toEqual([409, 'no_google_client']);
    // A web client that is no longer the scope's: the same 409, with or without.
    await env.DB.prepare('UPDATE apps SET google_web_client_id = ?1 WHERE id = ?2').bind(newAud(), a.id).run();
    const gone = await get(a, { passkeys: true });
    expect([gone.status, (await body(gone)).code]).toEqual([409, 'no_google_client']);
  });

  it('with email on and Google unavailable: 409 no_google_client, with or without the passkey or the email client', async () => {
    const a = await seedApp();
    withEmail(withPasskeyClient(chain({})), [a.scope]);
    await setLoginMethods(a.id, 'google,email');
    const without = await get(a, { passkeys: true });
    const refusal = await body(without);
    expect([without.status, refusal.code]).toEqual([409, 'no_google_client']);
    await setLoginMethods(a.id, 'google,email,passkey');
    expect(stable(await body(await get(a, { passkeys: true })))).toEqual(stable(refusal));
    // No email client either: nothing to offer, with or without the passkey.
    const b = await seedApp();
    withPasskeyClient(chain({}));
    await setLoginMethods(b.id, 'google,email,passkey');
    const none = await get(b, { passkeys: true });
    expect([none.status, (await body(none)).code]).toEqual([409, 'no_google_client']);
  });
});
