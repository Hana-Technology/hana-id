// D1061 (under D1059, passkey linking piece 3): a wallet made with a passkey takes no automatic link. The contract's
// `auto_link` doesn't look at the target root's kind, so the issuer is the gate: for a target account whose root is a
// passkey it decides "not linkable" and mints nothing an automatic link could use: no silent token at google-match
// (A', hosted), no code challenge (A', not hosted), no case-B ticket at verify (B'). The decision is still reported;
// verify's case-B answer says `root: 'passkey'`. A Google or email root's answers are unchanged, key for key (but for google-match's
// `check` and `address`, which every answer has).
import { describe, expect, it } from 'vitest';
import { emailSub, normalizeEmail } from '@hana-id/email';
import { toHex } from '../src/bytes.ts';
import { judge, type Side } from '../src/decide.ts';
import { PASSKEY_PROVIDER, identityKey } from '../src/layouts.ts';
import { GOOGLE_CLIENT, type GoogleAccount, type Harness, type TestApp, emailLogin, env, harness, nonceFor, seedApp, sessionCommitment, uid } from './helpers.ts';

type Match = { decision: string; googleHosted: boolean; linkable: boolean; emailToken?: string; linkImmediate?: boolean; challenge?: unknown; sealedEmail?: string; code?: string };

async function match(h: Harness, app: TestApp, account: GoogleAccount, opts: { link?: boolean; linkTicket?: string } = {}) {
  const commitment = sessionCommitment(app.scope, h.clock.now);
  const googleIdToken = await h.google.idToken(account, GOOGLE_CLIENT, nonceFor(commitment));
  const accessToken = h.google.accessToken(account, GOOGLE_CLIENT);
  const res = await h.call('/v1/email/google-match', { pk: app.pk, accessToken, googleIdToken, commitment: commitment.json, link: opts.link ?? true, ...(opts.linkTicket ? { linkTicket: opts.linkTicket } : {}) });
  return { status: res.status, body: (await res.json()) as Match };
}

const sub = async (h: Harness, email: string) => {
  const r = normalizeEmail(email);
  if (!r.ok) throw new Error(email);
  return emailSub((await h.deps.keys()).sub, r.email);
};
const gAccount = (email: string, over: Partial<GoogleAccount> = {}): GoogleAccount => ({ sub: `1${Math.floor(Math.random() * 1e15)}`, email, ...over });
/** A passkey's `sub`: 64 lowercase hex. */
const passkeySub = (): string => toHex(crypto.getRandomValues(new Uint8Array(32)));
const issued = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM email_issuance').first<number>('n')) ?? 0;
const SEALED = expect.stringMatching(/^se1\./u);

/** A wallet made with a passkey (its path opened) with `member` as an active backup. */
function passkeyWallet(h: Harness, app: TestApp, member: [string, string]): string {
  const p = passkeySub();
  h.chain.open(app.scope, PASSKEY_PROVIDER, p);
  h.chain.link(app.scope, [PASSKEY_PROVIDER, p], member);
  return p;
}

describe('A′: the address is an email backup of a passkey wallet; Google signs in with it', () => {
  it('Google-hosted: no silent token, no issuance, no link mail; the decision is still case_a', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `pa${uid()}@gmail.com`;
    passkeyWallet(h, app, ['email', await sub(h, email)]);
    const before = await issued();
    const { status, body } = await match(h, app, gAccount(email));
    expect(status).toBe(200);
    expect(body).toEqual({ decision: 'case_a', googleHosted: true, linkable: false, check: 'match', address: 'known', sealedEmail: SEALED });
    expect(await issued()).toBe(before);
    expect(h.sender.sent).toEqual([]);
  });

  it('not Google-hosted: no code challenge is prepared and no mailbox slot is taken', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `pn${uid()}@corp.example`;
    passkeyWallet(h, app, ['email', await sub(h, email)]);
    const { body } = await match(h, app, gAccount(email));
    expect(body).toEqual({ decision: 'case_a', googleHosted: false, linkable: false, check: 'match', address: 'known', sealedEmail: SEALED });
    expect(h.sender.sent).toEqual([]);
    // Every live-challenge slot is still free: five `start`s are admitted (the cap is five).
    for (let i = 0; i < 5; i++) {
      const c = sessionCommitment(app.scope, h.clock.now);
      expect((await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: c.json })).status).toBe(202);
    }
  });

  it('the email sign-in itself still gets its session token (the backup opens the passkey wallet)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `ps${uid()}@gmail.com`;
    passkeyWallet(h, app, ['email', await sub(h, email)]);
    await match(h, app, gAccount(email));
    const login = await emailLogin(h, app, email);
    expect(login.googleWallet).toBe(false);
    expect(login.idToken).toBeDefined();
  });
});

describe('B′: the address’s Google account is a backup of a passkey wallet; email signs in with it', () => {
  for (const [tag, email, over] of [
    ['Google-hosted', () => `pb${uid()}@gmail.com`, {}],
    ['not Google-hosted', () => `pc${uid()}@corp.example`, { hd: 'other.example' }],
  ] as const) {
    it(`${tag}: verify withholds the token and gives no ticket, with root: passkey; Google’s step mints nothing`, async () => {
      const h = await harness();
      const app = await seedApp(h);
      const address = email();
      const acc = gAccount(address, over);
      passkeyWallet(h, app, ['google', acc.sub]);
      // The backup's own Google sign-in wrote the hint (its decision: case B into the passkey's wallet, not linkable).
      expect((await match(h, app, acc)).body).toMatchObject({ decision: 'case_b', linkable: false });
      const before = await issued();
      const { commitment: _c, ...login } = await emailLogin(h, app, address);
      expect(login).toEqual({ googleWallet: true, deviceTicket: expect.any(String), root: 'passkey' });
      expect(await issued()).toBe(before);
      // Google's step, link or not: the decision is reported, nothing minted or mailed.
      const sent = h.sender.sent.length;
      for (const link of [true, false]) {
        const { body } = await match(h, app, acc, { link });
        expect(body).toEqual({ decision: 'case_b', googleHosted: tag === 'Google-hosted', linkable: false, check: 'clear', address: 'known', sealedEmail: SEALED });
      }
      expect(await issued()).toBe(before);
      expect(h.sender.sent.length).toBe(sent);
    });
  }

  it('a ticket given while the root was Google’s (the chain has since moved): Google’s step mints nothing for the passkey root', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const address = `pt${uid()}@gmail.com`;
    const acc = gAccount(address);
    // A Google wallet of its own first (case B with a ticket), then that Google identity becomes a passkey's backup.
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    const first = await emailLogin(h, app, address);
    expect(first.linkTicket).toBeDefined();
    passkeyWallet(h, app, ['google', acc.sub]);
    const { body } = await match(h, app, acc, { linkTicket: first.linkTicket! });
    expect(body).toEqual({ decision: 'case_b', googleHosted: true, linkable: false, check: 'clear', address: 'known', sealedEmail: SEALED });
    const { commitment: _c, ...again } = await emailLogin(h, app, address);
    expect(again).toEqual({ googleWallet: true, deviceTicket: expect.any(String), root: 'passkey' });
  });
});

describe('a lying RPC can’t steer the join into a passkey wallet (security review M1)', () => {
  it('an identity view that reports the passkey root’s key as its own (own, opened, no account): 502 near_unavailable, nothing minted', async () => {
    for (const side of ['email', 'google'] as const) {
      const h = await harness();
      const app = await seedApp(h);
      const email = `pl${uid()}@gmail.com`;
      const eSub = await sub(h, email);
      const acc = gAccount(email);
      const p = passkeyWallet(h, app, side === 'email' ? ['email', eSub] : ['google', acc.sub]);
      const rootKey = h.chain.ik(app.scope, PASSKEY_PROVIDER, p);
      const real = h.chain.identity.bind(h.chain);
      const realAccount = h.chain.account.bind(h.chain);
      // The primary RPC lies about the backup: its own wallet, keyed as the passkey root, in no account.
      h.chain.identity = async (scope, provider, s) => (provider === side && s === (side === 'email' ? eSub : acc.sub) ? { key: rootKey, status: 'own', opened: true, root: null, accountEpoch: 1 } : real(scope, provider, s));
      h.chain.account = async (scope, provider, s) => (provider === side && s === (side === 'email' ? eSub : acc.sub) ? null : realAccount(scope, provider, s));
      const before = await issued();
      if (side === 'email') {
        const { status, body } = await match(h, app, acc);
        expect([status, body.code], side).toEqual([502, 'near_unavailable']);
      } else {
        await match(h, app, acc);
        const commitment = sessionCommitment(app.scope, h.clock.now);
        const s = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: commitment.json });
        const { challengeId } = (await s.json()) as { challengeId: string };
        const v = await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) });
        expect(v.status, side).toBe(502);
      }
      expect(await issued(), side).toBe(before);
      expect(h.sender.sent.filter((m) => m.kind === 'link_notice'), side).toEqual([]);
    }
  });
});

describe('two hinted Google identities: one Google wallet that links, one passkey backup (security review L1)', () => {
  it('verify gives the ticket and no `root`, so the passkey line never sits beside “Link and continue”', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `ph${uid()}@gmail.com`;
    const own = gAccount(email);
    const backup = gAccount(email);
    await match(h, app, own);
    h.chain.open(app.scope, 'google', own.sub);
    passkeyWallet(h, app, ['google', backup.sub]);
    await match(h, app, backup);
    const { commitment: _c, ...login } = await emailLogin(h, app, email);
    expect(login).toEqual({ googleWallet: true, deviceTicket: expect.any(String), linkTicket: expect.any(String), sub: await sub(h, email) });
  });
});

describe('a Google or email root: unchanged, key for key', () => {
  it('case A, Google-hosted, email root: the silent token as before; no `root`', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `ua${uid()}@gmail.com`;
    h.chain.open(app.scope, 'email', await sub(h, email));
    const { body } = await match(h, app, gAccount(email));
    expect(body).toEqual({ decision: 'case_a', googleHosted: true, linkable: true, check: 'match', address: 'known', sealedEmail: SEALED, emailToken: expect.any(String), linkImmediate: true });
  });

  it('case A, not hosted, email root: the challenge as before; no `root`', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `un${uid()}@corp.example`;
    h.chain.open(app.scope, 'email', await sub(h, email));
    const { body } = await match(h, app, gAccount(email));
    expect(body).toEqual({ decision: 'case_a', googleHosted: false, linkable: true, check: 'match', address: 'known', sealedEmail: SEALED, challenge: { challengeId: expect.any(String), expiresAtMs: expect.any(Number), to: expect.any(String) } });
  });

  it('case A where E is a member of a Google root: as before (no `root`)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `ug${uid()}@gmail.com`;
    const g = `7${uid()}`;
    h.chain.open(app.scope, 'google', g);
    h.chain.link(app.scope, ['google', g], ['email', await sub(h, email)]);
    // A Google account is the account's root already: provider taken, as before.
    const { body } = await match(h, app, gAccount(email));
    expect(body).toEqual({ decision: 'case_a', googleHosted: true, linkable: false, check: 'match', address: 'known', sealedEmail: SEALED });
  });

  it('case B, Google root: verify’s answer is exactly as before (a ticket and the `sub`, no `root`)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `ub${uid()}@gmail.com`;
    const acc = gAccount(email);
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    const { commitment: _c, ...login } = await emailLogin(h, app, email);
    expect(login).toEqual({ googleWallet: true, deviceTicket: expect.any(String), linkTicket: expect.any(String), sub: await sub(h, email) });
  });

  it('case B, Google root that is itself a member of an email root: as before', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `ue${uid()}@gmail.com`;
    const acc = gAccount(email);
    await match(h, app, acc);
    const r = await sub(h, `root${uid()}@example.com`);
    h.chain.open(app.scope, 'email', r);
    h.chain.link(app.scope, ['email', r], ['google', acc.sub]);
    const { commitment: _c, ...login } = await emailLogin(h, app, email);
    // The email kind is taken in that account (its root): a wallet, no ticket, no `root`.
    expect(login).toEqual({ googleWallet: true, deviceTicket: expect.any(String) });
  });
});

describe('judge (pure)', () => {
  const SCOPE = 'pkjudge';
  const key = (p: string, s: string) => toHex(identityKey(SCOPE, p, s));
  const own = (p: string, s: string, opened = false): Side => ({ sub: s, identity: { key: key(p, s), status: 'own', opened, root: null, accountEpoch: 0 }, account: null });
  const memberOf = (p: string, s: string, root: { provider: string; sub: string }, withAccount: boolean): Side => ({
    sub: s,
    identity: { key: key(p, s), status: 'member', opened: false, root, accountEpoch: 3 },
    account: withAccount ? { root, members: [{ key: key(p, s), provider: p, active: true }], epoch: 3, unlinked: [] } : null,
  });

  it('a passkey root, named by the account record or by the side’s own view alone: not linkable, no join, root passkey', () => {
    const pk = { provider: PASSKEY_PROVIDER, sub: passkeySub() };
    for (const withAccount of [true, false]) {
      expect(judge(SCOPE, own('google', 'g1'), memberOf('email', 'e1', pk, withAccount))).toEqual({ decision: 'case_a', linkable: false, join: null, root: 'passkey' });
      expect(judge(SCOPE, memberOf('google', 'g1', pk, withAccount), own('email', 'e1'))).toEqual({ decision: 'case_b', linkable: false, join: null, root: 'passkey' });
    }
  });

  it('every other judgement carries no `root` key', () => {
    const g = { provider: 'google', sub: 'g9' };
    const cases = [judge(SCOPE, own('google', 'g1'), own('email', 'e1', true)), judge(SCOPE, own('google', 'g1', true), own('email', 'e1')), judge(SCOPE, own('google', 'g1'), memberOf('email', 'e1', g, true)), judge(SCOPE, own('google', 'g1'), own('email', 'e1'))];
    for (const j of cases) expect(Object.keys(j).sort()).toEqual(['decision', 'join', 'linkable']);
  });
});
