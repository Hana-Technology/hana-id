// Passport Home's removal code for an email backup (D1046): `POST /v1/email/home/start` with `kind: 'retire'`, then the
// shared `resend` and `verify`. Only for someone signed in to Passport Home as the address, only where the chain shows
// that address as an active backup of that passkey's wallet, with the nonce computed here (action and actor fixed), a
// token for `email:{scope}` marked as Home's, the removal's own mail words (no app named), the limits of every other
// Home code, and nothing at all on a contract before layout v7.
import { HOME_RETIRE_JTI_PREFIX, isHomeRetireJti } from '@hana-id/core/home';
import { emailSub } from '@hana-id/email';
import { describe, expect, it } from 'vitest';
import { toHex } from '../src/bytes.ts';
import { commitmentNonce, homeRetireNonce, parseHomeRetireCommitment } from '../src/commitment.ts';
import { HOME_ISSUER_APP, HOME_RETIRE_REFUSED, PASSKEY_PROVIDER } from '../src/handlers.ts';
import { importKeys, suppressionKey } from '../src/keys.ts';
import { RETIRE_ROOT_ACTION, identityKey, sessionNonceOf } from '../src/layouts.ts';
import { REMOVAL_CODE_FIRST_LINE, REMOVAL_MOVE_MONEY_LINE } from '../src/mail.ts';
import { type Harness, captureLogs, decodeToken, env, harness, seedApp, uid } from './helpers.ts';

const HOME_START = '/v1/email/home/start';
const WEEK = 7 * 86_400_000;
const ROOT_SUB = 'ab'.repeat(32);
const GOOGLE_SUB = '1098765432';
const addr = (tag: string) => `${tag}${uid().replace(/[^a-z0-9]/gu, '')}@example.com`;
const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

const subOf = async (email: string): Promise<string> => emailSub((await importKeys(env)).sub, email);

/** A Passport Home sign-in of `email`: the identity token a removal code needs. */
async function idFor(h: Harness, email: string): Promise<string> {
  const homePublicKey = bytes(32);
  const salt = bytes(32);
  const expiresAtMs = h.clock.now + 15 * 60_000;
  const s = await h.call(HOME_START, { email, kind: 'identity', commitment: { homePublicKey: [...homePublicKey], expiresAtMs, salt: [...salt] } });
  expect(s.status).toBe(202);
  const { challengeId } = (await s.json()) as { challengeId: string };
  const v = await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) });
  expect(v.status).toBe(200);
  return ((await v.json()) as { idToken: string }).idToken;
}

/** A scope on chain with no app anywhere, and a passkey's wallet in it with `email` as a backup. */
async function wallet(h: Harness, email: string, opts: { active?: boolean; root?: [string, string]; emailClient?: boolean } = {}) {
  h.chain.retireDelay = WEEK;
  const scope = `s${uid().replace(/[^a-z0-9]/gu, '')}`.slice(0, 40);
  h.chain.addScope(scope, { email: opts.emailClient ?? true, google: [] });
  const root = opts.root ?? [PASSKEY_PROVIDER, ROOT_SUB];
  const sub = await subOf(email);
  h.chain.open(scope, ...root);
  h.chain.link(scope, root, ['google', GOOGLE_SUB]);
  h.chain.link(scope, root, ['email', sub], opts.active ?? true);
  const key = (provider: string, s: string): string => toHex(identityKey(scope, provider, s));
  const salt = [...bytes(32)];
  return { scope, root, sub, rootKey: key(...root), emailKey: key('email', sub), commitment: { scopeId: scope, rootIk: key(...root), epoch: 2, salt } };
}

/** The API's IssuerRpc made unreachable: any read of an app fails the test. */
function noAppReads(h: Harness): void {
  const refuse = () => {
    throw new Error('Passport Home’s route must not read an app');
  };
  h.deps.env = { ...h.deps.env, API: { appByKey: refuse, appById: refuse, scopeHasEmailApp: refuse } as unknown as typeof h.deps.env.API };
}

const retire = (h: Harness, email: string, commitment: unknown, identity: unknown, opts: Parameters<Harness['call']>[2] = {}) => h.call(HOME_START, { email, kind: 'retire', commitment, ...(identity === undefined ? {} : { identity }) }, opts);
const answer = async (r: Response) => ({ status: r.status, body: await r.json() });
const codeMails = (h: Harness, email: string) => h.sender.to(email).filter((m) => m.kind === 'code');

describe('Passport Home’s removal code: what is minted', () => {
  it('the removal’s own mail, naming no app; {idToken} only, for email:{scope}, the retire-root nonce of this address’s own identity, marked as Home’s', async () => {
    const h = await harness();
    noAppReads(h);
    const email = addr('backup');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    h.sender.sent.length = 0;
    const s = await retire(h, email, w.commitment, id);
    expect(s.status).toBe(202);
    expect(s.headers.get('access-control-allow-origin')).toBe('https://auth.test');
    const started = (await s.json()) as { challengeId: string };
    expect(Object.keys(started).sort()).toEqual(['challengeId', 'expiresAtMs', 'resendAfterMs']);
    const mail = codeMails(h, email).at(-1)!;
    const code = h.sender.codeFor(email);
    // The existing removal code mail, in its form for no app: every line was chosen before (D1017), none names an app.
    expect(mail.subject).toBe('Your code to remove a sign-in method');
    expect(mail.text).toBe(
      [
        'This code removes a passkey from your wallet. Not you? Don’t use it.',
        '',
        code,
        '',
        'It expires in 10 minutes.',
        '',
        'Type this code only in the Journear window you opened (auth.test). Journear never asks for it by phone, chat or on another site.',
        '',
        'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.',
        '',
      ].join('\n'),
    );
    expect(mail.text.split('\n')[0]).toBe(REMOVAL_CODE_FIRST_LINE);
    expect(mail.text).toContain(REMOVAL_MOVE_MONEY_LINE);
    expect(mail.html).toContain('>Your code to remove a sign-in method<');
    for (const part of [mail.subject, mail.text, mail.html]) expect(part).not.toMatch(/an app|Passport Home|“|sign in to/u);
    expect(mail.html).not.toMatch(/href=/u);
    expect(mail.subject).not.toContain(code);
    expect(mail.appId).toBe(HOME_ISSUER_APP);

    const v = await h.call('/v1/email/verify', { challengeId: started.challengeId, code });
    expect(v.status).toBe(200);
    const body = (await v.json()) as Record<string, unknown>;
    // As every Home code: no device ticket, no sealed address, no case B.
    expect(Object.keys(body)).toEqual(['idToken']);
    const t = await decodeToken(body.idToken as string);
    expect(t.verified).toBe(true);
    expect(Object.keys(t.claims)).toEqual(['iss', 'aud', 'sub', 'iat', 'exp', 'nonce', 'jti']);
    // The scope's own email client (what the contract's `retire_root` takes), never `hana-home`.
    expect(t.claims.aud).toBe(`email:${w.scope}`);
    expect(t.claims.sub).toBe(w.sub);
    // The contract's `link_change` nonce: action `retire-root`, member field = the ACTOR, this address's identity key.
    const want = commitmentNonce(env.SIGNER_ACCOUNT, 'link_change', { scopeId: w.scope, action: RETIRE_ROOT_ACTION, rootIk: w.rootKey, memberIk: w.emailKey, epoch: 2, salt: w.commitment.salt }, 0);
    expect(want.ok && t.claims.nonce).toBe(want.ok && want.value.nonce);
    // The mark the API's Home route asks for.
    expect(isHomeRetireJti(t.claims.jti)).toBe(true);
    expect((t.claims.jti as string).startsWith(HOME_RETIRE_JTI_PREFIX)).toBe(true);
    const row = await env.DB.prepare('SELECT app_id, purpose FROM email_issuance WHERE jti = ?1').bind(t.claims.jti).first<{ app_id: string; purpose: string }>();
    expect(row).toEqual({ app_id: HOME_ISSUER_APP, purpose: 'link_change' });
    // Not an app's login: nothing goes to the user directory.
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM user_emails WHERE provider = 'email' AND sub = ?1").bind(w.sub).first<{ n: number }>()).toEqual({ n: 0 });
    // The code is used: a second verify mints nothing.
    expect((await h.call('/v1/email/verify', { challengeId: started.challengeId, code })).status).toBe(410);
  });

  it('the token is no Passport Home sign-in: it can’t ask for another code', async () => {
    const h = await harness();
    const email = addr('reuse');
    const w = await wallet(h, email);
    const s = await retire(h, email, w.commitment, await idFor(h, email));
    const { challengeId } = (await s.json()) as { challengeId: string };
    const token = ((await (await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) })).json()) as { idToken: string }).idToken;
    const again = await retire(h, email, { ...w.commitment, salt: [...bytes(32)] }, token);
    expect(await answer(again)).toMatchObject({ status: 401, body: { code: 'home_identity_invalid' } });
  });

  it('an app’s own removal code is never marked: its jti is base64url alone', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.chain.retireDelay = WEEK;
    const email = addr('app');
    const s = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'link_change', commitment: { scopeId: app.scope, action: RETIRE_ROOT_ACTION, rootIk: 'ab'.repeat(32), memberIk: 'cd'.repeat(32), epoch: 2, salt: Array(16).fill(5) } });
    const { challengeId } = (await s.json()) as { challengeId: string };
    const v = await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) });
    const t = await decodeToken(((await v.json()) as { idToken: string }).idToken);
    expect(t.claims.jti).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(isHomeRetireJti(t.claims.jti)).toBe(false);
  });

  it('the mark is exact', () => {
    const id = 'A'.repeat(22);
    expect(isHomeRetireJti(`home-retire.${id}`)).toBe(true);
    for (const v of [id, `home-retire.${id}x`, `home-retire.${id.slice(1)}`, `Home-retire.${id}`, ` home-retire.${id}`, `home-retire.${id}\n`, `home-retire:${id}`, `home-retire.${'A'.repeat(21)}.`, '', null, 7, undefined]) expect(isHomeRetireJti(v)).toBe(false);
  });

  it('the wallet’s other email sign-ins are told as the token leaves; the asker is not', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = addr('asker');
    const other = addr('other');
    h.chain.retireDelay = WEEK;
    const root: [string, string] = [PASSKEY_PROVIDER, ROOT_SUB];
    h.chain.open(app.scope, ...root);
    h.chain.link(app.scope, root, ['email', await subOf(email)]);
    h.chain.link(app.scope, root, ['email', await subOf(other)]);
    // The other backup verified a code for this scope once: its address is on record.
    const login = await h.call('/v1/email/start', { pk: app.pk, email: other, purpose: 'link_change', commitment: { scopeId: app.scope, action: 'cancel', rootIk: '11'.repeat(32), memberIk: '22'.repeat(32), epoch: 0, salt: Array(16).fill(1) } });
    expect((await h.call('/v1/email/verify', { challengeId: ((await login.json()) as { challengeId: string }).challengeId, code: h.sender.codeFor(other) })).status).toBe(200);
    const rootKey = toHex(identityKey(app.scope, ...root));
    const s = await retire(h, email, { scopeId: app.scope, rootIk: rootKey, epoch: 2, salt: [...bytes(32)] }, await idFor(h, email));
    expect(s.status).toBe(202);
    h.sender.sent.splice(0, h.sender.sent.length, ...h.sender.sent.filter((m) => m.kind === 'code'));
    const v = await h.call('/v1/email/verify', { challengeId: ((await s.json()) as { challengeId: string }).challengeId, code: h.sender.codeFor(email) });
    expect(v.status).toBe(200);
    const notices = h.sender.sent.filter((m) => m.kind === 'removal_notice');
    expect(notices.map((m) => m.to)).toEqual([other]);
  });
});

describe('Passport Home’s removal code: the commitment has no action, no actor and no nonce', () => {
  it('exactly {scopeId, rootIk, epoch, salt}; anything else is refused before anything is mailed', async () => {
    const h = await harness();
    const email = addr('shape');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    const mails = h.sender.sent.length;
    const ip = { n: 0 };
    const bad = async (commitment: unknown) => {
      const r = await retire(h, email, commitment, id, { ip: `10.201.${ip.n++}.7` });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { code: string }).code).toBe('bad_request');
    };
    for (const extra of [{ action: 'cancel' }, { action: RETIRE_ROOT_ACTION }, { memberIk: w.rootKey }, { actorIk: w.emailKey }, { nonce: 'x'.repeat(43) }, { aud: 'hana-home' }, { pk: 'pk_test_x' }]) await bad({ ...w.commitment, ...extra });
    await bad({ ...w.commitment, rootIk: w.rootKey.toUpperCase() });
    await bad({ ...w.commitment, rootIk: w.rootKey.slice(2) });
    await bad({ ...w.commitment, epoch: -1 });
    await bad({ ...w.commitment, epoch: 1.5 });
    await bad({ ...w.commitment, salt: Array(15).fill(1) });
    await bad({ ...w.commitment, salt: Array(65).fill(1) });
    await bad({ ...w.commitment, scopeId: 'Not A Scope' });
    await bad({ scopeId: w.scope, rootIk: w.rootKey, epoch: 2 });
    await bad(null);
    await bad('retire-root');
    expect(h.sender.sent.length).toBe(mails);
    // A top-level field is refused too.
    const r = await h.call(HOME_START, { email, kind: 'retire', commitment: w.commitment, identity: id, action: 'cancel' });
    expect(r.status).toBe(400);
  });

  it('the nonce is the retire-root nonce and nothing else: the actor decides it, the action is fixed', () => {
    const c = parseHomeRetireCommitment({ scopeId: 's5', rootIk: '00'.repeat(32), epoch: 3, salt: Array(16).fill(9) });
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const mine = homeRetireNonce('signer.test', c.value, '11'.repeat(32));
    const of = (action: string, memberIk: string) => {
      const n = commitmentNonce('signer.test', 'link_change', { scopeId: 's5', action, rootIk: '00'.repeat(32), memberIk, epoch: 3, salt: Array(16).fill(9) }, 0);
      return n.ok ? n.value.nonce : '';
    };
    expect(mine).toBe(of('retire-root', '11'.repeat(32)));
    for (const action of ['cancel', 'unlink', 'cancel-retire-root']) expect(mine).not.toBe(of(action, '11'.repeat(32)));
    expect(mine).not.toBe(of('retire-root', '22'.repeat(32)));
    // Never a session's nonce.
    expect(mine).not.toBe(sessionNonceOf('signer.test', { scopeId: 's5', sessionPublicKey: new Uint8Array(32), expiresAtMs: 3, keyIndex: 0, maxUses: 1, salt: new Uint8Array(16).fill(9) }));
  });
});

describe('Passport Home’s removal code: only for the address’s own Home sign-in', () => {
  it('no identity, another address’s, a forged one and an app’s token are refused; nothing is mailed', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = addr('own');
    const w = await wallet(h, email);
    const own = await idFor(h, email);
    const mails = h.sender.to(email).length;
    // No identity: the unknown kind's own 400 (the words an issuer without removals has always used).
    const none = await answer(await retire(h, email, w.commitment, undefined));
    expect(none.status).toBe(400);
    expect(none).toEqual(await answer(await h.call(HOME_START, { email, kind: 'nothing', commitment: w.commitment })));
    const refused = async (token: unknown) => {
      const r = await retire(h, email, w.commitment, token);
      expect(await answer(r)).toMatchObject({ status: 401, body: { code: 'home_identity_invalid' } });
    };
    await refused(await idFor(h, addr('other')));
    await refused('not-a-token');
    const t = JSON.parse(own) as { payload: string; signatures: unknown[] };
    const claims = JSON.parse(Buffer.from(t.payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    await refused(JSON.stringify({ ...t, payload: Buffer.from(JSON.stringify({ ...claims, exp: (claims.exp as number) + 3600 })).toString('base64url') }));
    // A scope's own session token of this very address (an app's login).
    const c = { scopeId: app.scope, sessionPublicKey: [...bytes(32)], expiresAtMs: h.clock.now + 60_000, keyIndex: 0, maxUses: 1, salt: [...bytes(16)] };
    const s = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: c });
    const login = await h.call('/v1/email/verify', { challengeId: ((await s.json()) as { challengeId: string }).challengeId, code: h.sender.codeFor(email) });
    await refused(((await login.json()) as { idToken: string }).idToken);
    // Only the app login's own code went to the address.
    expect(h.sender.to(email).length).toBe(mails + 1);
    // The address's own sign-in, then ended (its 10 minutes and the 60 s of skew).
    h.clock.now += 11 * 60_000 + 1;
    await refused(own);
  });

  it('someone signed in as another address can’t have a code sent to a backup’s address', async () => {
    const h = await harness();
    const victim = addr('victim');
    const w = await wallet(h, victim);
    const attackerId = await idFor(h, addr('attacker'));
    const mails = h.sender.to(victim).length;
    const r = await retire(h, victim, w.commitment, attackerId);
    expect(r.status).toBe(401);
    expect(h.sender.to(victim).length).toBe(mails);
  });
});

describe('Passport Home’s removal code: only for an active backup of that passkey’s wallet, refused in one answer', () => {
  const REFUSED = { status: 409, body: { error: 'Passport Home can’t send a code to remove that passkey', code: HOME_RETIRE_REFUSED } };

  it('not in the wallet, still waiting, not a passkey’s wallet, another root, another epoch, a removal waiting or in force, no email client: the same answer, no mail', async () => {
    const h = await harness();
    const cases: (() => Promise<{ email: string; commitment: unknown }>)[] = [
      // Not a member of any wallet.
      async () => {
        const email = addr('nobody');
        const w = await wallet(h, addr('someone'));
        return { email, commitment: w.commitment };
      },
      // A link still waiting (not active yet).
      async () => {
        const email = addr('waiting');
        return { email, commitment: (await wallet(h, email, { active: false })).commitment };
      },
      // The wallet was made with Google, not a passkey.
      async () => {
        const email = addr('google');
        return { email, commitment: (await wallet(h, email, { root: ['google', '555'] })).commitment };
      },
      // Another wallet's root.
      async () => {
        const email = addr('root');
        return { email, commitment: { ...(await wallet(h, email)).commitment, rootIk: 'cd'.repeat(32) } };
      },
      // The request's own email identity named as the root.
      async () => {
        const email = addr('self');
        const w = await wallet(h, email);
        return { email, commitment: { ...w.commitment, rootIk: w.emailKey } };
      },
      // An older epoch, and a later one.
      async () => {
        const email = addr('old');
        return { email, commitment: { ...(await wallet(h, email)).commitment, epoch: 1 } };
      },
      async () => {
        const email = addr('new');
        return { email, commitment: { ...(await wallet(h, email)).commitment, epoch: 3 } };
      },
      // A removal already waits (the epoch as the chain has it now).
      async () => {
        const email = addr('waits');
        const w = await wallet(h, email);
        h.chain.retire(w.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.emailKey, { requestedAtMs: h.clock.now, effectiveAtMs: h.clock.now + WEEK });
        return { email, commitment: { ...w.commitment, epoch: 3 } };
      },
      // One is in force.
      async () => {
        const email = addr('force');
        const w = await wallet(h, email);
        h.chain.retire(w.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.emailKey, { requestedAtMs: h.clock.now - WEEK, effectiveAtMs: h.clock.now, inForce: true });
        return { email, commitment: { ...w.commitment, epoch: 3 } };
      },
      // The scope lists no email client (never the exit's `hana-home` audience instead).
      async () => {
        const email = addr('noclient');
        return { email, commitment: (await wallet(h, email, { emailClient: false })).commitment };
      },
      // An unknown scope.
      async () => {
        const email = addr('noscope');
        return { email, commitment: { ...(await wallet(h, email)).commitment, scopeId: 'nosuchscope' } };
      },
    ];
    for (const make of cases) {
      const { email, commitment } = await make();
      const id = await idFor(h, email);
      const mails = h.sender.sent.length;
      expect(await answer(await retire(h, email, commitment, id))).toEqual(REFUSED);
      expect(h.sender.sent.length).toBe(mails);
    }
  });

  it('the two providers must agree, and a chain that can’t be read mails nothing', async () => {
    const h = await harness();
    const email = addr('differ');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    const mails = h.sender.sent.length;
    h.chain.disagree = true;
    expect((await retire(h, email, w.commitment, id)).status).toBe(502);
    h.chain.disagree = false;
    h.chain.failConfig = true;
    expect((await retire(h, email, w.commitment, id)).status).toBe(502);
    expect(h.sender.sent.length).toBe(mails);
    h.chain.failConfig = false;
    expect(h.chain.bothReads).toBeGreaterThan(0);
    expect((await retire(h, email, w.commitment, id)).status).toBe(202);
  });

  it('the wallet is read again before the code is compared: a change refuses without spending it, and a blip leaves it usable', async () => {
    const h = await harness();
    const email = addr('again');
    const w = await wallet(h, email);
    const s = await retire(h, email, w.commitment, await idFor(h, email));
    const { challengeId } = (await s.json()) as { challengeId: string };
    const code = h.sender.codeFor(email);
    h.chain.disagree = 1;
    expect((await h.call('/v1/email/verify', { challengeId, code })).status).toBe(502);
    // The ways to sign in changed (the epoch moved): refused, nothing minted.
    h.chain.bumpEpoch(w.scope, [PASSKEY_PROVIDER, ROOT_SUB]);
    const issued = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM email_issuance WHERE jti LIKE 'home-retire.%' AND iat >= ?1").bind(Math.floor(h.clock.now / 1000)).first<{ n: number }>())!.n;
    const before = await issued();
    expect(await answer(await h.call('/v1/email/verify', { challengeId, code }))).toEqual(REFUSED);
    expect(await issued()).toBe(before);
    h.clock.now += 31_000;
    const mails = h.sender.sent.length;
    expect(await answer(await h.call('/v1/email/resend', { challengeId }))).toEqual(REFUSED);
    expect(h.sender.sent.length).toBe(mails);
  });

  it('a backup removed between the mail and the code gets no token', async () => {
    const h = await harness();
    const email = addr('removed');
    const w = await wallet(h, email);
    const s = await retire(h, email, w.commitment, await idFor(h, email));
    const { challengeId } = (await s.json()) as { challengeId: string };
    h.chain.unlink(w.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['email', w.sub]);
    expect(await answer(await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) }))).toEqual(REFUSED);
  });
});

describe('Passport Home’s removal code: Home’s email sign-in stopped (the exit list’s emergency removal)', () => {
  const REFUSED = { status: 409, body: { error: 'Passport Home can’t send a code to remove that passkey', code: HOME_RETIRE_REFUSED } };

  it('no code is mailed once ("email", "hana-home") is out of force, and one already mailed gives no token', async () => {
    const h = await harness();
    const email = addr('stop');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    const s = await retire(h, email, w.commitment, id);
    expect(s.status).toBe(202);
    const { challengeId } = (await s.json()) as { challengeId: string };
    const mails = h.sender.sent.length;
    h.chain.homeExit = false;
    expect(await answer(await retire(h, email, { ...w.commitment, salt: [...bytes(32)] }, id, { ip: '10.203.1.7' }))).toEqual(REFUSED);
    h.clock.now += 31_000;
    expect(await answer(await h.call('/v1/email/resend', { challengeId }))).toEqual(REFUSED);
    expect(await answer(await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) }))).toEqual(REFUSED);
    expect(h.sender.sent.length).toBe(mails);
    // Back in force: the same code still works (the refusal never spent it).
    h.chain.homeExit = true;
    expect((await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) })).status).toBe(200);
  });
});

describe('Passport Home’s removal code: the address and the shape are checked before the chain is read', () => {
  it('a bad address, a malformed commitment and a missing identity are 400 with the chain down, in the words of an unknown kind, with no read', async () => {
    const h = await harness();
    const email = addr('order');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    for (const delay of [WEEK, null]) {
      h.chain.retireDelay = delay;
      h.chain.failConfig = true;
      const calls = h.chain.calls.length;
      const reads = h.chain.bothReads;
      const mails = h.sender.sent.length;
      let n = 0;
      const ip = () => ({ ip: `10.204.${delay === null ? 1 : 2}.${n++}` });
      expect(await answer(await retire(h, 'not an address', w.commitment, id, ip()))).toEqual({ status: 400, body: { error: 'Not a valid email address', code: 'invalid_email' } });
      const unknown = async (commitment: unknown, identity: unknown) => answer(await h.call(HOME_START, { email, kind: 'nothing', commitment, ...(identity === undefined ? {} : { identity }) }, ip()));
      const malformed = { ...w.commitment, action: 'cancel' };
      for (const [commitment, identity] of [[malformed, id], [malformed, undefined], [w.commitment, undefined], [null, undefined]] as const) {
        const got = await answer(await retire(h, email, commitment, identity, ip()));
        expect(got.status).toBe(400);
        expect(got).toEqual(await unknown(commitment, identity));
      }
      expect(h.chain.calls.length).toBe(calls);
      expect(h.chain.bothReads).toBe(reads);
      expect(h.sender.sent.length).toBe(mails);
      h.chain.failConfig = false;
    }
  });
});

describe('Passport Home’s removal code: a contract before layout v7', () => {
  it('`retire` is the unknown kind it has always been: the same answers, nothing mailed, no wallet read', async () => {
    const h = await harness();
    const email = addr('off');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    h.chain.retireDelay = null;
    const mails = h.sender.sent.length;
    const reads = h.chain.bothReads;
    for (const identity of [undefined, id]) {
      const unknown = await answer(await h.call(HOME_START, { email, kind: 'nothing', commitment: w.commitment, ...(identity ? { identity } : {}) }));
      expect(unknown.status).toBe(400);
      expect(await answer(await retire(h, email, w.commitment, identity))).toEqual(unknown);
    }
    expect(h.sender.sent.length).toBe(mails);
    expect(h.chain.bothReads).toBe(reads);
  });

  it('a code asked while removals existed is not honoured once they don’t', async () => {
    const h = await harness();
    const email = addr('gone');
    const w = await wallet(h, email);
    const s = await retire(h, email, w.commitment, await idFor(h, email));
    const { challengeId } = (await s.json()) as { challengeId: string };
    h.chain.retireDelay = null;
    expect((await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) })).status).toBe(409);
  });
});

describe('Passport Home’s removal code: the limits of every other Home code', () => {
  it('counts in the mailbox’s windows with app logins and Home codes, and gets the same generic 429', async () => {
    const h = await harness();
    const email = addr('limit');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    const app = await seedApp(h);
    const ip = '10.77.3.9';
    // Production: 3 code mails per mailbox and requester per 15 minutes (and 3 Home starts per address per 10 minutes).
    const c = { scopeId: app.scope, sessionPublicKey: [...bytes(32)], expiresAtMs: h.clock.now + 60_000, keyIndex: 0, maxUses: 3, salt: [...bytes(16)] };
    expect((await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: c }, { ip })).status).toBe(202);
    for (let n = 0; n < 2; n++) expect((await retire(h, email, { ...w.commitment, salt: [...bytes(32)] }, id, { ip })).status).toBe(202);
    const r = await retire(h, email, w.commitment, id, { ip });
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('900');
    expect(((await r.json()) as { code: string }).code).toBe('rate_limited');
  });

  it('Home’s own per-IP window covers it: a fourth Home start from one address within 10 minutes is refused, before the wallet is read', async () => {
    const h = await harness();
    const ip = '10.88.4.9';
    const email = addr('ip');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    for (let n = 0; n < 3; n++) expect((await retire(h, email, { ...w.commitment, epoch: 9 }, id, { ip })).status).toBe(409);
    const reads = h.chain.bothReads;
    const r = await retire(h, email, w.commitment, id, { ip });
    expect(r.status).toBe(429);
    expect(h.chain.bothReads).toBe(reads);
  });

  it('a wrong code counts as at any login (five end the challenge), and a resend mails the removal’s words again', async () => {
    const h = await harness();
    const email = addr('wrong');
    const w = await wallet(h, email);
    const s = await retire(h, email, w.commitment, await idFor(h, email));
    const { challengeId } = (await s.json()) as { challengeId: string };
    h.clock.now += 31_000;
    expect((await h.call('/v1/email/resend', { challengeId })).status).toBe(202);
    expect(codeMails(h, email).slice(-2).map((m) => m.subject)).toEqual(['Your code to remove a sign-in method', 'Your code to remove a sign-in method']);
    expect(codeMails(h, email).at(-1)!.text.startsWith(REMOVAL_CODE_FIRST_LINE)).toBe(true);
    const code = h.sender.codeFor(email);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 4; i >= 0; i -= 1) {
      const v = await h.call('/v1/email/verify', { challengeId, code: wrong });
      expect(v.status).toBe(400);
      expect(((await v.json()) as { data: { attemptsLeft: number } }).data.attemptsLeft).toBe(i);
    }
    expect((await h.call('/v1/email/verify', { challengeId, code })).status).toBe(410);
  });

  it('a suppressed address gets the same 202 and no mail, and no code is ever right', async () => {
    const h = await harness();
    const email = addr('bounced');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    await env.DB.prepare("INSERT INTO email_suppressions (email_key, reason, at_ms) VALUES (?1, 'complaint', ?2)").bind(await suppressionKey(await importKeys(env), email), h.clock.now).run();
    const mails = h.sender.sent.length;
    const s = await retire(h, email, w.commitment, id);
    expect(s.status).toBe(202);
    expect(h.sender.sent.length).toBe(mails);
    const { challengeId } = (await s.json()) as { challengeId: string };
    expect((await h.call('/v1/email/verify', { challengeId, code: '123456' })).status).toBe(400);
  });

  it('only the auth origin may call it, and only with a client address', async () => {
    const h = await harness();
    const email = addr('origin');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    expect((await retire(h, email, w.commitment, id, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await retire(h, email, w.commitment, id, { origin: null })).status).toBe(403);
    expect((await retire(h, email, w.commitment, id, { ip: null })).status).toBe(400);
  });

  it('logs no address, code, token, sub or identity key', async () => {
    const h = await harness();
    const email = addr('logs');
    const w = await wallet(h, email);
    const id = await idFor(h, email);
    const { result: token, lines } = await captureLogs(async () => {
      const refused = await retire(h, email, { ...w.commitment, epoch: 9 }, id);
      expect(refused.status).toBe(409);
      const s = await retire(h, email, w.commitment, id);
      const { challengeId } = (await s.json()) as { challengeId: string };
      const v = await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) });
      return ((await v.json()) as { idToken: string }).idToken;
    });
    const all = lines.join('\n');
    expect(all).toContain('token_minted');
    for (const secret of [email, email.split('@')[0]!, h.sender.codeFor(email), token, id, w.sub, w.emailKey, w.rootKey]) expect(all).not.toContain(secret);
  });
});
