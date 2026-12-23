// google-match (spec "How the popup gets Google's verified email", "The four cases"; D119, D122, D132, D133, D195):
// tokeninfo and userinfo checks, the Google-hosted rule, every case's decision and link mode, no token without `link`,
// the access token never revoked (D265), link tickets, and the auto_link nonce's join read from the chain at minting.
import { describe, expect, it } from 'vitest';
import { emailSub, normalizeEmail } from '@hana-id/email';
import { sha256 } from '../src/bytes.ts';
import { autoLinkPreimage, identityKey, nonceOf, sessionPreimage } from '../src/layouts.ts';
import { ChainUnavailable, NearChain } from '../src/chain.ts';
import { rememberScope, rememberedScope } from '../src/early-scope.ts';
import { IP_MATCH_LIMITS } from '../src/limits.ts';
import { ask, refusal } from './one-wallet-helpers.ts';
import {
  GOOGLE_CLIENT,
  SHARED_CLIENT,
  VAULT,
  type GoogleAccount,
  type Harness,
  type TestApp,
  captureLogs,
  decodeToken,
  emailLogin,
  env,
  harness,
  nonceFor,
  seedApp,
  sessionCommitment,
  uid,
  setOneWallet,
} from './helpers.ts';

type Match = { decision: string; googleHosted: boolean; linkable: boolean; emailToken?: string; linkImmediate?: boolean; challenge?: { challengeId: string; expiresAtMs: number; to: string } };

async function match(h: Harness, app: TestApp, account: GoogleAccount, opts: { link?: boolean; linkTicket?: string; aud?: string; tokenAud?: string; nonce?: string } = {}) {
  const commitment = sessionCommitment(app.scope, h.clock.now);
  const aud = opts.aud ?? GOOGLE_CLIENT;
  const googleIdToken = await h.google.idToken(account, aud, opts.nonce ?? nonceFor(commitment));
  const accessToken = h.google.accessToken(opts.tokenAud ? { ...account, tokenAud: opts.tokenAud } : account, aud);
  const res = await h.call('/v1/email/google-match', { pk: app.pk, accessToken, googleIdToken, commitment: commitment.json, link: opts.link ?? true, ...(opts.linkTicket ? { linkTicket: opts.linkTicket } : {}) });
  return { res, body: (await res.json()) as Match & { code?: string }, accessToken, commitment };
}

const sub = async (h: Harness, email: string) => {
  const r = normalizeEmail(email);
  if (!r.ok) throw new Error(email);
  return emailSub((await h.deps.keys()).sub, r.email);
};
const DAY = 86_400_000;
type HintRow = { email_sub: string; google_sub: string; hosted: number; updated_at_ms: number };
/** A match record written directly, so it can be older than a Google ID token may be. */
const putHint = (app: TestApp, emailSub_: string, googleSub: string, hosted: 0 | 1, at: number) =>
  env.DB.prepare('INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES (?1, ?2, ?3, ?4, ?5)').bind(app.scope, emailSub_, googleSub, hosted, at).run();
/** What Google said about an account's address, and when. */
const putAddress = (googleSub: string, emailSub_: string, at: number, hosted: 0 | 1 = 0) => env.DB.prepare('INSERT INTO google_addresses (google_sub, email_sub, hosted, seen_ms) VALUES (?1, ?2, ?4, ?3)').bind(googleSub, emailSub_, at, hosted).run();
const hintsOf = async (app: TestApp) => (await env.DB.prepare('SELECT email_sub, google_sub, hosted, updated_at_ms FROM email_hints WHERE scope_id = ?1 ORDER BY google_sub').bind(app.scope).all<HintRow>()).results;
const gAccount = (email: string, over: Partial<GoogleAccount> = {}): GoogleAccount => ({ sub: `1${Math.floor(Math.random() * 1e15)}`, email, ...over });

describe('Google checks', () => {
  it('a tokeninfo aud mismatch is refused; the access token is never revoked (D265), and never in a URL', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const { res, body, accessToken } = await match(h, app, gAccount(`a${uid()}@gmail.com`), { tokenAud: 'other.apps.googleusercontent.com' });
    expect(res.status).toBe(400);
    expect(body.code).toBe('google_token_invalid');
    expect(h.google.revoked).toEqual([]);
    // Tokens travel in bodies and headers, never in a URL.
    for (const r of h.google.requests) expect(r.url).not.toContain(accessToken);
  });

  it('D265: a successful match revokes nothing, so the same token can be sent again (the vault’s retry after a 429)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const account = gAccount(`r${uid()}@gmail.com`);
    const first = await match(h, app, account);
    expect(first.res.status).toBe(200);
    expect(h.google.revoked).toEqual([]);
    expect(h.google.requests.some((r) => r.url.includes('/revoke'))).toBe(false);
    const commitment = sessionCommitment(app.scope, h.clock.now);
    const googleIdToken = await h.google.idToken(account, GOOGLE_CLIENT, nonceFor(commitment));
    const again = await h.call('/v1/email/google-match', { pk: app.pk, accessToken: first.accessToken, googleIdToken, commitment: commitment.json, link: true });
    expect(again.status).toBe(200);
  });

  it('D264: an access token of another Google account (picked on Google’s screen) is google_account_mismatch', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const { res, body } = await match(h, app, gAccount(`m${uid()}@gmail.com`, { tokenSub: '1999' }));
    expect([res.status, body.code]).toEqual([400, 'google_account_mismatch']);
  });

  it('an ID token for another client, with the wrong nonce, or for another scope is refused', async () => {
    const h = await harness();
    const app = await seedApp(h);
    expect((await match(h, app, gAccount('x@gmail.com'), { aud: 'other.apps.googleusercontent.com' })).body.code).toBe('google_token_invalid');
    expect((await match(h, app, gAccount('x@gmail.com'), { nonce: 'A'.repeat(43) })).body.code).toBe('nonce_mismatch');
    const other = await seedApp(h);
    const c = sessionCommitment(other.scope, h.clock.now);
    const acc = gAccount('x@gmail.com');
    const r = await h.call('/v1/email/google-match', { pk: app.pk, accessToken: h.google.accessToken(acc, GOOGLE_CLIENT), googleIdToken: await h.google.idToken(acc, GOOGLE_CLIENT, nonceFor(c)), commitment: c.json, link: true });
    expect(((await r.json()) as { code: string }).code).toBe('scope_mismatch');
  });

  it('a shared client is accepted only in an allow_shared scope; the app’s own web client restricts it', async () => {
    const h = await harness();
    const shared = await seedApp(h, { scope: { google: [], allowShared: true } });
    expect((await match(h, shared, gAccount('s@gmail.com'), { aud: SHARED_CLIENT })).res.status).toBe(200);
    const own = await seedApp(h);
    expect((await match(h, own, gAccount('s@gmail.com'), { aud: SHARED_CLIENT })).body.code).toBe('google_token_invalid');
    await env.API_TEST_DB.prepare('UPDATE apps SET google_web_client_id = ?1 WHERE id = ?2').bind('web.apps.googleusercontent.com', own.id).run();
    h.chain.addScope(own.scope, { google: [GOOGLE_CLIENT, 'web.apps.googleusercontent.com'] });
    expect((await match(h, own, gAccount('s@gmail.com'))).body.code).toBe('google_token_invalid');
    expect((await match(h, own, gAccount('s@gmail.com'), { aud: 'web.apps.googleusercontent.com' })).res.status).toBe(200);
  });

  it('email_verified=false: no match, no hint', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `u${uid()}@gmail.com`;
    await emailLogin(h, app, email).then(async () => h.chain.open(app.scope, 'email', await sub(h, email)));
    const { body } = await match(h, app, gAccount(email, { emailVerified: false }));
    expect(body).toEqual({ decision: 'none', googleHosted: false, linkable: false, check: 'unsure', address: 'not_verified' });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM email_hints WHERE scope_id = ?1').bind(app.scope).first('n')).toBe(0);
  });

  it('the Google-hosted rule: Gmail, googlemail, hd equal; not hd absent or different', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const cases: [GoogleAccount, boolean][] = [
      [gAccount(`a${uid()}@gmail.com`), true],
      [gAccount(`b${uid()}@googlemail.com`), true],
      [gAccount(`c${uid()}@corp.example`, { hd: 'corp.example' }), true],
      [gAccount(`d${uid()}@corp.example`), false],
      [gAccount(`e${uid()}@corp.example`, { hd: 'other.example' }), false],
      [gAccount(`f${uid()}@gmail.com`, { hd: 'corp.example' }), false],
    ];
    for (const [acc, hosted] of cases) expect((await match(h, app, acc)).body.googleHosted).toBe(hosted);
  });
});

describe('link: false (D995, sign-in step 4: the vault’s background match)', () => {
  const userRow = async (gSub: string) => env.DB.prepare("SELECT email, email_verified, hosted FROM user_emails WHERE provider = 'google' AND sub = ?1").bind(gSub).first();
  const hintRow = async (h: Harness, app: TestApp, acc: GoogleAccount) =>
    env.DB.prepare('SELECT google_sub, hosted, updated_at_ms FROM email_hints WHERE scope_id = ?1 AND email_sub = ?2').bind(app.scope, await sub(h, acc.email)).first<{ google_sub: string; hosted: number; updated_at_ms: number }>();
  const issued = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM email_issuance').first<number>('n')) ?? 0;
  const SEALED = expect.stringMatching(/^se1\./u);

  it('a returning user (its own Google wallet): the decision and the sealed address; the directory row and the hint are written; no token, no mail, no warning', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const acc = gAccount(`lf${uid()}@gmail.com`);
    h.chain.open(app.scope, 'google', acc.sub);
    const before = await issued();
    const { result, lines } = await captureLogs(() => match(h, app, acc, { link: false }));
    expect(result.res.status).toBe(200);
    // The Google identity has a wallet and its address has none: `case_b` (never minted without a ticket and `link`).
    expect(result.body).toEqual({ decision: 'case_b', googleHosted: true, linkable: true, check: 'clear', address: 'known', sealedEmail: SEALED });
    expect(await userRow(acc.sub)).toEqual({ email: acc.email, email_verified: 1, hosted: 1 });
    expect(await hintRow(h, app, acc)).toEqual({ google_sub: acc.sub, hosted: 1, updated_at_ms: h.clock.now });
    expect(await issued()).toBe(before);
    expect(h.sender.sent).toEqual([]);
    expect(lines.some((l) => l.includes('late_match_disagrees'))).toBe(false);
  });

  it('refreshes an old hint (a skipped match would let a returning user’s hint expire)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const acc = gAccount(`lr${uid()}@corp.example`);
    h.chain.open(app.scope, 'google', acc.sub);
    await env.DB.prepare('INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES (?1, ?2, ?3, 0, ?4)').bind(app.scope, await sub(h, acc.email), acc.sub, h.clock.now - 170 * 86_400_000).run();
    await match(h, app, acc, { link: false });
    expect((await hintRow(h, app, acc))?.updated_at_ms).toBe(h.clock.now);
  });

  it('hosted case A: no link token, no issuance row, no "linked" mail; one `late_match_disagrees` warning with ids only', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `la${uid()}@gmail.com`;
    const eSub = await sub(h, email);
    h.chain.open(app.scope, 'email', eSub);
    const acc = gAccount(email);
    const before = await issued();
    const { result, lines } = await captureLogs(() => match(h, app, acc, { link: false }));
    expect(result.body).toEqual({ decision: 'case_a', googleHosted: true, linkable: true, check: 'match', address: 'known', sealedEmail: SEALED });
    expect(await issued()).toBe(before);
    expect(h.sender.sent).toEqual([]);
    const warns = lines.filter((l) => l.includes('late_match_disagrees')).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({ level: 'warn', ts: expect.any(String), service: 'email-issuer', event: 'late_match_disagrees', requestId: expect.any(String), endpoint: expect.any(String), outcome: 'ok', appId: app.id, decision: 'case_a' });
    // Nothing that names the person: not the address, its parts, either `sub`, or a token.
    const text = lines.join('\n');
    for (const secret of [email, email.split('@')[0]!, acc.sub, eSub, result.accessToken]) expect(text).not.toContain(secret);
    // The directory row and the hint are still written.
    expect(await userRow(acc.sub)).toMatchObject({ email });
    expect((await hintRow(h, app, acc))?.google_sub).toBe(acc.sub);
  });

  it('non-hosted case A: no code challenge is prepared and no mailbox slot is taken (it was, before D995); the warning is logged', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `ln${uid()}@corp.example`;
    h.chain.open(app.scope, 'email', await sub(h, email));
    const acc = gAccount(email);
    const { result, lines } = await captureLogs(() => match(h, app, acc, { link: false }));
    expect(result.body).toEqual({ decision: 'case_a', googleHosted: false, linkable: true, check: 'match', address: 'known', sealedEmail: SEALED });
    expect(result.body.challenge).toBeUndefined();
    expect(h.sender.sent).toEqual([]);
    expect(lines.filter((l) => l.includes('late_match_disagrees'))).toHaveLength(1);
    // The mailbox still has all its live-challenge slots: five `start`s are admitted afterwards (the cap is five).
    for (let i = 0; i < 5; i++) {
      const c = sessionCommitment(app.scope, h.clock.now);
      expect((await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: c.json })).status).toBe(202);
    }
    expect(h.sender.to(email)).toHaveLength(5);
    // With `link: true` the same account gets its challenge as before (the awaited match of a first-time user).
    const email2 = `lm${uid()}@corp.example`;
    h.chain.open(app.scope, 'email', await sub(h, email2));
    const awaited = await captureLogs(() => match(h, app, gAccount(email2), { link: true }));
    expect(awaited.result.body.challenge).toBeDefined();
    expect(awaited.lines.some((l) => l.includes('late_match_disagrees'))).toBe(false);
  });

  it('case B with a valid ticket: nothing is minted or mailed, and no warning (only case A disagrees)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `lb${uid()}@gmail.com`;
    const acc = gAccount(email);
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    const login = await emailLogin(h, app, email);
    const sentBefore = h.sender.sent.length;
    const before = await issued();
    const { result, lines } = await captureLogs(() => match(h, app, acc, { linkTicket: login.linkTicket!, link: false }));
    expect(result.body).toEqual({ decision: 'case_b', googleHosted: true, linkable: true, check: 'clear', address: 'known', sealedEmail: SEALED });
    expect(await issued()).toBe(before);
    expect(h.sender.sent.length).toBe(sentBefore);
    expect(lines.some((l) => l.includes('late_match_disagrees'))).toBe(false);
  });

  it('an unverified address: `none`, the directory row written, no hint, no warning', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const acc = gAccount(`lu${uid()}@example.com`, { emailVerified: false });
    const { result, lines } = await captureLogs(() => match(h, app, acc, { link: false }));
    expect(result.body).toEqual({ decision: 'none', googleHosted: false, linkable: false, check: 'unsure', address: 'not_verified' });
    expect(await userRow(acc.sub)).toMatchObject({ email_verified: 0 });
    expect(lines.some((l) => l.includes('late_match_disagrees'))).toBe(false);
  });

  it('the checks are the same as with `link: true`: another account’s access token, a wrong nonce and a missing `link` are refused', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const wrongAccount = await match(h, app, gAccount(`lx${uid()}@gmail.com`, { tokenSub: '1999' }), { link: false });
    expect([wrongAccount.res.status, wrongAccount.body.code]).toEqual([400, 'google_account_mismatch']);
    const wrongNonce = await match(h, app, gAccount(`ly${uid()}@gmail.com`), { link: false, nonce: 'A'.repeat(43) });
    expect(wrongNonce.res.status).toBe(400);
    const c = sessionCommitment(app.scope, h.clock.now);
    const acc = gAccount(`lz${uid()}@gmail.com`);
    const noLink = await h.call('/v1/email/google-match', { pk: app.pk, accessToken: h.google.accessToken(acc, GOOGLE_CLIENT), googleIdToken: await h.google.idToken(acc, GOOGLE_CLIENT, nonceFor(c)), commitment: c.json });
    expect(noLink.status).toBe(400);
  });
});

describe('the four cases', () => {
  it('case C (neither has a wallet): none, and the hint is written', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const acc = gAccount(`c${uid()}@gmail.com`);
    const { body } = await match(h, app, acc);
    expect(body).toEqual({ decision: 'none', googleHosted: true, linkable: false, check: 'clear', address: 'known', sealedEmail: expect.stringMatching(/^se1\./u) });
    const row = await env.DB.prepare('SELECT google_sub FROM email_hints WHERE scope_id = ?1 AND email_sub = ?2').bind(app.scope, await sub(h, acc.email)).first<{ google_sub: string }>();
    expect(row?.google_sub).toBe(acc.sub);
  });

  it('case A, Google-hosted: G joins E’s account at once, silently; no token without link', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `a${uid()}@gmail.com`;
    const eSub = await sub(h, email);
    h.chain.open(app.scope, 'email', eSub);
    const acc = gAccount(email);
    const none = await match(h, app, acc, { link: false });
    expect(none.body).toEqual({ decision: 'case_a', googleHosted: true, linkable: true, check: 'match', address: 'known', sealedEmail: expect.stringMatching(/^se1\./u) });
    const sentBefore = h.sender.sent.length;
    const { body, commitment } = await match(h, app, acc, { link: true });
    expect(body.decision).toBe('case_a');
    expect(body.linkImmediate).toBe(true);
    const t = await decodeToken(body.emailToken!);
    expect(t.verified).toBe(true);
    expect(t.claims.sub).toBe(eSub);
    const gIk = identityKey(app.scope, 'google', acc.sub);
    const eIk = identityKey(app.scope, 'email', eSub);
    const hash = sha256(sessionPreimage(env.SIGNER_ACCOUNT, commitment));
    expect(t.claims.nonce).toBe(nonceOf(autoLinkPreimage(env.SIGNER_ACCOUNT, app.scope, hash, gIk, { join: 1, joinerIk: gIk, targetRootIk: eIk, targetEpoch: 0, mode: 1 })));
    // A notice to the address (spec "Notices"), with no link (D862): it says where a removal is.
    const notice = h.sender.sent.slice(sentBefore).find((m) => m.kind === 'link_notice')!;
    expect(notice.to).toBe(email);
    expect(notice.text).toContain('Not you? Then someone else may have been able to open this wallet.');
    expect(notice.text).toContain('Then move what’s in this wallet to a new one.');
    expect(notice.text).not.toContain('https://');
  });

  it('case A where E is a member: the target is E’s root, with that account’s epoch', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `m${uid()}@gmail.com`;
    const eSub = await sub(h, email);
    // E is an active member of an account rooted at another email identity R (an explicit link).
    const rSub = await sub(h, `root${uid()}@example.com`);
    h.chain.open(app.scope, 'email', rSub);
    h.chain.link(app.scope, ['email', rSub], ['email', eSub]);
    h.chain.bumpEpoch(app.scope, ['email', rSub]);
    const acc = gAccount(email);
    const { body, commitment } = await match(h, app, acc);
    expect(body.decision).toBe('case_a');
    const gIk = identityKey(app.scope, 'google', acc.sub);
    const hash = sha256(sessionPreimage(env.SIGNER_ACCOUNT, commitment));
    const t = await decodeToken(body.emailToken!);
    expect(t.claims.nonce).toBe(nonceOf(autoLinkPreimage(env.SIGNER_ACCOUNT, app.scope, hash, gIk, { join: 1, joinerIk: gIk, targetRootIk: identityKey(app.scope, 'email', rSub), targetEpoch: 2, mode: 1 })));
  });

  it('case A, not Google-hosted: a prepared challenge; the code goes out on resend; verify mints the auto_link token', async () => {
    const h = await harness();
    const app = await seedApp(h, { name: 'Corp Wallet' });
    const email = `w${uid()}@corp.example`;
    const eSub = await sub(h, email);
    h.chain.open(app.scope, 'email', eSub);
    const acc = gAccount(email);
    const { body, commitment } = await match(h, app, acc, { link: true });
    expect(body.decision).toBe('case_a');
    expect(body.googleHosted).toBe(false);
    expect(body.emailToken).toBeUndefined();
    expect(body.challenge!.to).toBe(`w…@corp.example`);
    expect(h.sender.to(email)).toHaveLength(0);
    // "Link and continue": the first code.
    const r = await h.call('/v1/email/resend', { challengeId: body.challenge!.challengeId });
    expect(r.status).toBe(202);
    const mail = h.sender.to(email)[0]!;
    expect(mail.text).toContain('link your Google sign-in to the wallet this email opens in “Corp Wallet”');
    expect(mail.subject).toBe('Your code to link your Google sign-in in Corp Wallet');
    // The account moved on meanwhile (another link elsewhere bumped E's epoch): the token commits to what is read now.
    const g2 = `9${Math.floor(Math.random() * 1e15)}`;
    h.chain.link(app.scope, ['email', eSub], ['google', g2]);
    h.chain.unlink(app.scope, ['email', eSub], ['google', g2]);
    const v = await h.call('/v1/email/verify', { challengeId: body.challenge!.challengeId, code: h.sender.codeFor(email) });
    expect(v.status).toBe(200);
    const out = (await v.json()) as { idToken: string; decision: string; linkImmediate: boolean };
    expect(out.decision).toBe('case_a');
    const t = await decodeToken(out.idToken);
    const gIk = identityKey(app.scope, 'google', acc.sub);
    const eIk = identityKey(app.scope, 'email', eSub);
    const epoch = h.chain.accounts.get(h.chain.ik(app.scope, 'email', eSub))!.epoch;
    const hash = sha256(sessionPreimage(env.SIGNER_ACCOUNT, commitment));
    expect(t.claims.nonce).toBe(nonceOf(autoLinkPreimage(env.SIGNER_ACCOUNT, app.scope, hash, gIk, { join: 1, joinerIk: gIk, targetRootIk: eIk, targetEpoch: epoch, mode: 1 })));
    const row = await env.DB.prepare('SELECT purpose FROM email_issuance WHERE jti = ?1').bind(t.claims.jti).first<{ purpose: string }>();
    expect(row?.purpose).toBe('auto_link');
  });

  it('case A, not Google-hosted: no challenge for a mailbox at its live-challenge cap', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `z${uid()}@corp.example`;
    h.chain.open(app.scope, 'email', await sub(h, email));
    for (let i = 0; i < 5; i++) {
      const c = sessionCommitment(app.scope, h.clock.now);
      expect((await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: c.json })).status).toBe(202);
    }
    const { body } = await match(h, app, gAccount(email));
    expect(body).toEqual({ decision: 'case_a', googleHosted: false, linkable: true, check: 'match', address: 'known', sealedEmail: expect.stringMatching(/^se1\./u) });
  });

  it('case A, not Google-hosted: if G got a wallet before the code, verify refuses (no second wallet, no wrong join)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `y${uid()}@corp.example`;
    const eSub = await sub(h, email);
    h.chain.open(app.scope, 'email', eSub);
    const acc = gAccount(email);
    const { body } = await match(h, app, acc);
    await h.call('/v1/email/resend', { challengeId: body.challenge!.challengeId });
    h.chain.open(app.scope, 'google', acc.sub);
    const v = await h.call('/v1/email/verify', { challengeId: body.challenge!.challengeId, code: h.sender.codeFor(email) });
    expect(v.status).toBe(409);
    expect(await v.json()).toMatchObject({ code: 'link_refused', data: { decision: 'both_wallets' } });
  });

  it('case B, Google-hosted: verify withholds the session token, says googleWallet with a ticket; the Google step mints the join', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `b${uid()}@gmail.com`;
    const acc = gAccount(email);
    // An earlier Google login wrote the hint and opened G's wallet.
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    const login = await emailLogin(h, app, email);
    expect(login.googleWallet).toBe(true);
    // No session token for E, which has no wallet: the server enforces "no second wallet" (tokens review L1).
    expect(login.idToken).toBeUndefined();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM email_issuance').first('n')).toBe(0);
    expect(login.linkTicket).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    // The address's pseudonym goes with the ticket, for the vault's D139 check (D256); never the address.
    const eSub = await sub(h, email);
    expect((login as { sub?: string }).sub).toBe(eSub);
    // Without the ticket (a plain Google login), nothing is minted: never silently at a Google login.
    const plain = await match(h, app, acc);
    expect(plain.body.decision).toBe('case_b');
    expect(plain.body.emailToken).toBeUndefined();
    const { body, commitment } = await match(h, app, acc, { linkTicket: login.linkTicket! });
    expect(body.linkImmediate).toBe(true);
    const t = await decodeToken(body.emailToken!);
    expect(t.claims.sub).toBe(eSub);
    const gIk = identityKey(app.scope, 'google', acc.sub);
    const eIk = identityKey(app.scope, 'email', eSub);
    const hash = sha256(sessionPreimage(env.SIGNER_ACCOUNT, commitment));
    expect(t.claims.nonce).toBe(nonceOf(autoLinkPreimage(env.SIGNER_ACCOUNT, app.scope, hash, gIk, { join: 2, joinerIk: eIk, targetRootIk: gIk, targetEpoch: 0, mode: 1 })));
    expect(h.sender.to(email).find((m) => m.kind === 'link_notice')!.text).toContain('now both open');
    // Single use.
    expect((await match(h, app, acc, { linkTicket: login.linkTicket! })).body.emailToken).toBeUndefined();
  });

  it('a ticket counts only for the Google identities the email step found (tokens review L2)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `k${uid()}@gmail.com`;
    const acc = gAccount(email);
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    const login = await emailLogin(h, app, email);
    // Another Google account reporting the same address (its sub not hinted with a wallet) can't use the ticket.
    const other = gAccount(email);
    expect((await match(h, app, other, { linkTicket: login.linkTicket! })).body.emailToken).toBeUndefined();
  });

  it('case B, not Google-hosted: the hint is written, verify withholds the token, the join is delayed 24 h (D119)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `nh${uid()}@corp.example`;
    const acc = gAccount(email, { hd: 'other.example' });
    const first = await match(h, app, acc);
    expect(first.body.googleHosted).toBe(false);
    h.chain.open(app.scope, 'google', acc.sub);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM email_hints WHERE scope_id = ?1').bind(app.scope).first('n')).toBe(1);
    const login = await emailLogin(h, app, email);
    expect(login.googleWallet).toBe(true);
    expect(login.idToken).toBeUndefined();
    expect(login.linkTicket).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const { body, commitment } = await match(h, app, acc, { linkTicket: login.linkTicket! });
    expect(body.decision).toBe('case_b');
    expect(body.linkImmediate).toBe(false);
    const eSub = await sub(h, email);
    const t = await decodeToken(body.emailToken!);
    const gIk = identityKey(app.scope, 'google', acc.sub);
    const eIk = identityKey(app.scope, 'email', eSub);
    const hash = sha256(sessionPreimage(env.SIGNER_ACCOUNT, commitment));
    // Mode 0: the contract records the join as pending for 24 h (D119); the address gets a notice it can act on.
    expect(t.claims.nonce).toBe(nonceOf(autoLinkPreimage(env.SIGNER_ACCOUNT, app.scope, hash, gIk, { join: 2, joinerIk: eIk, targetRootIk: gIk, targetEpoch: 0, mode: 0 })));
    expect(h.sender.to(email).some((m) => m.kind === 'link_notice')).toBe(true);
  });
  it('a non-hosted hint older than 180 days is not offered, and the email login that ignores it keeps it: E gets its own session', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `st${uid()}@corp.example`;
    const acc = gAccount(email, { hd: 'other.example' });
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    // 181 days without that Google identity logging in with the address.
    h.clock.now += 181 * DAY;
    const writtenAt = h.clock.now - 181 * DAY;
    // Every later login too: reading it neither renews nor removes it.
    for (let i = 0; i < 2; i++) {
      const login = await emailLogin(h, app, email);
      expect(login.googleWallet).toBe(false);
      expect(login.idToken).toBeDefined();
      expect(login.linkTicket).toBeUndefined();
      expect(await hintsOf(app)).toEqual([{ email_sub: await sub(h, email), google_sub: acc.sub, hosted: 0, updated_at_ms: writtenAt }]);
    }
  });

  it('a Google login deletes no lapsed hint, of its own address or of others, and its own row is the only one written', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const elsewhere = await seedApp(h);
    const email = `kw${uid()}@corp.example`;
    const old = h.clock.now - 400 * DAY;
    await putHint(app, await sub(h, email), '1001', 0, old);
    await putHint(app, await sub(h, `ko${uid()}@corp.example`), '1002', 0, old);
    await putHint(elsewhere, await sub(h, email), '1003', 0, old);
    const lapsed = [...(await hintsOf(app)), ...(await hintsOf(elsewhere))];
    expect(lapsed).toHaveLength(3);
    const acc = gAccount(email, { hd: 'other.example' });
    expect((await match(h, app, acc)).res.status).toBe(200);
    const now = [...(await hintsOf(app)), ...(await hintsOf(elsewhere))];
    expect(now).toHaveLength(4);
    expect(now).toEqual(expect.arrayContaining([...lapsed, { email_sub: await sub(h, email), google_sub: acc.sub, hosted: 0, updated_at_ms: h.clock.now }]));
  });

  it('lapsed hints never hide or displace one that counts, and never join its ticket', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `kd${uid()}@corp.example`;
    const eSub = await sub(h, email);
    // Six lapsed ones (more than a verify reads), each Google identity with a wallet here and each newer than the hosted
    // one that still counts: only that one may be found.
    const stale = Array.from({ length: 6 }, (_, i) => `200${i}`);
    for (const [i, g] of stale.entries()) {
      await putHint(app, eSub, g, 0, h.clock.now - (181 + i) * DAY);
      h.chain.open(app.scope, 'google', g);
    }
    const live = gAccount(email, { hd: 'corp.example' });
    await putHint(app, eSub, live.sub, 1, h.clock.now - 300 * DAY);
    h.chain.open(app.scope, 'google', live.sub);
    const login = await emailLogin(h, app, email);
    expect(login.googleWallet).toBe(true);
    expect(login.idToken).toBeUndefined();
    expect(await hintsOf(app)).toHaveLength(7);
    // The ticket names the live identity only: a lapsed one that signs in with it gets no link token.
    const lapsedAccount = gAccount(email, { sub: stale[0]!, hd: 'corp.example' });
    expect((await match(h, app, lapsedAccount, { linkTicket: login.linkTicket! })).body.emailToken).toBeUndefined();
  });

  it('a hint that is no longer Google-hosted at a later login starts to lapse: not offered 181 days on', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `hn${uid()}@corp.example`;
    const acc = gAccount(email, { hd: 'corp.example' });
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    expect((await hintsOf(app)).map((r) => r.hosted)).toEqual([1]);
    await match(h, app, { ...acc, hd: 'other.example' });
    expect((await hintsOf(app)).map((r) => r.hosted)).toEqual([0]);
    h.clock.now += 181 * DAY;
    const login = await emailLogin(h, app, email);
    expect(login.googleWallet).toBe(false);
    expect(login.idToken).toBeDefined();
  });

  it('a hint that becomes Google-hosted at a later login stops lapsing: still offered 181 days on', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `nh${uid()}@corp.example`;
    const acc = gAccount(email, { hd: 'other.example' });
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    expect((await hintsOf(app)).map((r) => r.hosted)).toEqual([0]);
    await match(h, app, { ...acc, hd: 'corp.example' });
    expect((await hintsOf(app)).map((r) => r.hosted)).toEqual([1]);
    h.clock.now += 181 * DAY;
    const login = await emailLogin(h, app, email);
    expect(login.googleWallet).toBe(true);
    expect(login.idToken).toBeUndefined();
  });

  it('the exact limit: a non-hosted hint of 180 days is not offered, one of a millisecond less is', async () => {
    const h = await harness();
    const app = await seedApp(h);
    for (const [age, offered] of [[180 * DAY, false], [180 * DAY - 1, true]] as const) {
      const email = `ex${uid()}@corp.example`;
      const acc = gAccount(email, { hd: 'other.example' });
      await putHint(app, await sub(h, email), acc.sub, 0, h.clock.now - age);
      h.chain.open(app.scope, 'google', acc.sub);
      expect((await emailLogin(h, app, email)).googleWallet, `${age} ms`).toBe(offered);
    }
  });

  it('of five hints that count, the newest is always among those read', async () => {
    const h = await harness();
    const app = await seedApp(h);
    // Both ways round, so neither the table's own order (by Google sub) nor the order of writing can find it.
    for (const newest of [0, 4]) {
      const email = `or${uid()}@corp.example`;
      const eSub = await sub(h, email);
      const subs = Array.from({ length: 5 }, (_, i) => `30${newest}${i}`);
      for (const [i, g] of subs.entries()) await putHint(app, eSub, g, 0, h.clock.now - (1 + Math.abs(i - newest)) * DAY);
      // Only the newest one's Google identity has a wallet.
      h.chain.open(app.scope, 'google', subs[newest]!);
      expect((await emailLogin(h, app, email)).googleWallet, `newest ${newest}`).toBe(true);
    }
  });

  it('a Google login with the address brings its own kept hint back, in the same row', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `kb${uid()}@corp.example`;
    const acc = gAccount(email, { hd: 'other.example' });
    await putHint(app, await sub(h, email), acc.sub, 0, h.clock.now - 400 * DAY);
    h.chain.open(app.scope, 'google', acc.sub);
    expect((await emailLogin(h, app, email)).googleWallet).toBe(false);
    expect(await hintsOf(app)).toHaveLength(1);
    await match(h, app, acc);
    expect(await hintsOf(app)).toEqual([{ email_sub: await sub(h, email), google_sub: acc.sub, hosted: 0, updated_at_ms: h.clock.now }]);
    expect((await emailLogin(h, app, email)).googleWallet).toBe(true);
  });

  it('a hosted hint doesn’t lapse; a fresh non-hosted login renews its hint', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const hosted = `hs${uid()}@gmail.com`;
    const g = gAccount(hosted);
    await match(h, app, g);
    h.chain.open(app.scope, 'google', g.sub);
    // A non-hosted hint 170 days old, renewed by a fresh Google login (ID tokens are dated by the real clock, so the
    // old login is written directly).
    const other = `rn${uid()}@corp.example`;
    const n = gAccount(other, { hd: 'other.example' });
    await env.DB.prepare('INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES (?1, ?2, ?3, 0, ?4)').bind(app.scope, await sub(h, other), n.sub, h.clock.now - 170 * 86_400_000).run();
    await match(h, app, n);
    expect(await env.DB.prepare('SELECT updated_at_ms FROM email_hints WHERE google_sub = ?1').bind(n.sub).first('updated_at_ms')).toBe(h.clock.now);
    h.chain.open(app.scope, 'google', n.sub);
    // 170 days later it still counts (without the renewal it would be 340 days old).
    h.clock.now += 170 * 86_400_000;
    expect((await emailLogin(h, app, other)).googleWallet).toBe(true);
    h.clock.now += 230 * 86_400_000;
    expect((await emailLogin(h, app, hosted)).googleWallet).toBe(true);
    // 400 days after the renewal, the non-hosted one has lapsed.
    expect((await emailLogin(h, app, other)).googleWallet).toBe(false);
  });

  it('a record of 181 days: with the check off or in report a non-hosted one is not offered and a hosted one is, as ever; with it on both refuse', async () => {
    for (const [state, oneWallet] of [['off', undefined], ['report', { on: false, complete: true }], ['on', { on: true, complete: true }]] as const) {
      const h = await harness();
      const app = await seedApp(h);
      setOneWallet(h, oneWallet);
      for (const hosted of [0, 1] as const) {
        const email = `st${uid()}@corp.example`;
        const eSub = await sub(h, email);
        const google = `7${uid().replace(/\D/gu, '')}${hosted}`;
        const at = h.clock.now - 181 * DAY;
        await putHint(app, eSub, google, hosted, at);
        await putAddress(google, eSub, at, hosted);
        h.chain.open(app.scope, 'google', google);
        const login = await emailLogin(h, app, email);
        const refused = state === 'on' || hosted === 1;
        expect([login.googleWallet === true, login.idToken === undefined, login.linkTicket !== undefined], `${state}, hosted ${hosted}`).toEqual([refused, refused, refused]);
      }
    }
  });

  it('with the check off or in report only the latest four match records are read; with it on, all', async () => {
    for (const [oneWallet, refused] of [[undefined, false], [{ on: false, complete: true }, false], [{ on: true, complete: true }, true]] as const) {
      const h = await harness();
      const app = await seedApp(h);
      setOneWallet(h, oneWallet);
      const email = `lf${uid()}@corp.example`;
      const eSub = await sub(h, email);
      const accounts = Array.from({ length: 5 }, (_, i) => `6${i}${uid().replace(/\D/gu, '')}`);
      for (const [i, g] of accounts.entries()) {
        await putHint(app, eSub, g, 1, h.clock.now - (i + 1) * DAY);
        await putAddress(g, eSub, h.clock.now - (i + 1) * DAY, 1);
      }
      h.chain.open(app.scope, 'google', accounts[4]!);
      expect((await emailLogin(h, app, email)).googleWallet, JSON.stringify(oneWallet)).toBe(refused);
    }
  });

  it('with the check off or in report, what only the new table knows changes nothing (another app’s sign-in, or google-record’s)', async () => {
    for (const oneWallet of [undefined, { on: false, complete: true }]) {
      const h = await harness();
      const app = await seedApp(h);
      setOneWallet(h, oneWallet);
      const email = `ot${uid()}@corp.example`;
      const google = `8${uid().replace(/\D/gu, '')}`;
      await putAddress(google, await sub(h, email), h.clock.now, 1);
      h.chain.open(app.scope, 'google', google);
      expect((await emailLogin(h, app, email)).idToken).toBeDefined();
    }
  });

  it('with the check on, a Google account with a wallet is found at the address however long ago Google confirmed it, hosted or not', async () => {
    const h = await harness();
    const app = await seedApp(h);
    setOneWallet(h, { on: true, complete: true });
    for (const hd of ['corp.example', 'other.example']) {
      const email = `old${uid()}@corp.example`;
      const acc = gAccount(email, { hd });
      await putAddress(acc.sub, await sub(h, email), h.clock.now - 900 * DAY);
      h.chain.open(app.scope, 'google', acc.sub);
      const login = await emailLogin(h, app, email);
      expect(login.googleWallet, hd).toBe(true);
      expect(login.idToken, hd).toBeUndefined();
      expect(login.linkTicket, hd).toBeDefined();
    }
  });

  it('with the check on, every account known at the address is read, not only the newest few; the ticket names only those that can link', async () => {
    const h = await harness();
    const app = await seedApp(h);
    setOneWallet(h, { on: true, complete: true });
    const email = `ten${uid()}@corp.example`;
    const eSub = await sub(h, email);
    const accounts = Array.from({ length: 10 }, (_, i) => gAccount(email, { sub: `30${i}${uid()}`, hd: 'corp.example' }));
    for (const [i, a] of accounts.entries()) await putAddress(a.sub, eSub, h.clock.now - (i + 1) * DAY);
    // Only the one seen longest ago has a wallet.
    h.chain.open(app.scope, 'google', accounts[9]!.sub);
    const login = await emailLogin(h, app, email);
    expect(login.googleWallet).toBe(true);
    expect((await match(h, app, accounts[0]!, { linkTicket: login.linkTicket! })).body.emailToken).toBeUndefined();
    const again = await emailLogin(h, app, email);
    expect((await match(h, app, accounts[9]!, { linkTicket: again.linkTicket! })).body.emailToken).toBeDefined();
  });

  it('with the check on, at most ten accounts of an address are read, the latest: the rest is the check’s own to refuse, and with the first NEAR provider down a request still has calls left', async () => {
    const h = await harness();
    const app = await seedApp(h);
    setOneWallet(h, { on: true, complete: true });
    const email = `many${uid()}@corp.example`;
    const eSub = await sub(h, email);
    const accounts = Array.from({ length: 11 }, (_, i) => `7${i}${uid().replace(/\D/gu, '')}`);
    for (const [i, g] of accounts.entries()) await putAddress(g, eSub, h.clock.now - (i + 1) * DAY);
    h.chain.open(app.scope, 'google', accounts[10]!);
    // The real client over two providers, the first one down.
    const known = { get_identity: h.chain.identity.bind(h.chain), get_account: h.chain.account.bind(h.chain) };
    const asked: string[] = [];
    const near = new NearChain(['https://down.test', 'https://up.test'], env.SIGNER_ACCOUNT, (async (url: string, init: RequestInit) => {
      asked.push(url);
      if (url === 'https://down.test') return new Response('', { status: 503 });
      const { params } = JSON.parse(init.body as string) as { params: { method_name: keyof typeof known; args_base64: string } };
      const a = JSON.parse(atob(params.args_base64)) as { scope_id: string; provider: string; sub: string };
      const view = await known[params.method_name](a.scope_id, a.provider, a.sub);
      const answer = view && 'accountEpoch' in view ? { ...view, account_epoch: view.accountEpoch } : view;
      return Response.json({ result: { result: [...new TextEncoder().encode(JSON.stringify(answer))] } });
    }) as unknown as typeof fetch);
    h.chain.identity = near.identity.bind(near);
    h.chain.account = near.account.bind(near);
    expect((await emailLogin(h, app, email)).googleWallet).toBe(false);
    // Two for the address and two for each of ten accounts, each asked of both providers: 6 of the plan's 50 are left.
    expect([asked.length, asked.filter((u) => u === 'https://up.test').length]).toEqual([44, 22]);
    expect(await ask(h, app.scope, ['email', eSub], { complete: false })).toEqual(refusal('unavailable'));
    h.chain.open(app.scope, 'google', accounts[9]!);
    expect((await emailLogin(h, app, email)).googleWallet).toBe(true);
  });

  it('with the check on, nobody known at the address, or only in the old match records: a session, and nothing read on NEAR', async () => {
    const h = await harness();
    const app = await seedApp(h);
    setOneWallet(h, { on: true, complete: true });
    const email = `no${uid()}@corp.example`;
    await putHint(app, await sub(h, email), '5005', 1, h.clock.now);
    h.chain.open(app.scope, 'google', '5005');
    h.chain.calls.length = 0;
    const login = await emailLogin(h, app, email);
    expect(login.idToken).toBeDefined();
    expect(h.chain.calls).toEqual(['get_scope']);
  });

  it('case B: a ticket for another address, or another app, mints nothing; link=false mints nothing', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `t${uid()}@gmail.com`;
    const acc = gAccount(email);
    await match(h, app, acc);
    h.chain.open(app.scope, 'google', acc.sub);
    const login = await emailLogin(h, app, email);
    const other = gAccount(`o${uid()}@gmail.com`, { sub: acc.sub });
    expect((await match(h, app, other, { linkTicket: login.linkTicket! })).body.emailToken).toBeUndefined();
    const login2 = await emailLogin(h, app, email);
    expect((await match(h, app, acc, { linkTicket: login2.linkTicket!, link: false })).body.emailToken).toBeUndefined();
  });

  it('both wallets, already linked, pending, unlinked, full account', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const mk = async (tag: string) => {
      const email = `${tag}${uid()}@gmail.com`;
      return { email, acc: gAccount(email), eSub: await sub(h, email) };
    };
    const d = await mk('d');
    h.chain.open(app.scope, 'email', d.eSub);
    h.chain.open(app.scope, 'google', d.acc.sub);
    expect((await match(h, app, d.acc)).body).toMatchObject({ decision: 'both_wallets', linkable: false });

    const l = await mk('l');
    h.chain.open(app.scope, 'email', l.eSub);
    h.chain.link(app.scope, ['email', l.eSub], ['google', l.acc.sub]);
    expect((await match(h, app, l.acc)).body.decision).toBe('linked');

    const p = await mk('p');
    h.chain.open(app.scope, 'google', p.acc.sub);
    h.chain.link(app.scope, ['google', p.acc.sub], ['email', p.eSub], false);
    expect((await match(h, app, p.acc)).body.decision).toBe('pending');

    const u = await mk('u');
    h.chain.open(app.scope, 'email', u.eSub);
    h.chain.link(app.scope, ['email', u.eSub], ['google', u.acc.sub]);
    h.chain.unlink(app.scope, ['email', u.eSub], ['google', u.acc.sub]);
    expect((await match(h, app, u.acc)).body).toMatchObject({ decision: 'unlinked', linkable: false });
    expect((await match(h, app, u.acc)).body.emailToken).toBeUndefined();

    // E's account already has a Google member: case A can't link ("Sign in with email" only).
    const f = await mk('f');
    h.chain.open(app.scope, 'email', f.eSub);
    h.chain.link(app.scope, ['email', f.eSub], ['google', `8${uid()}`]);
    const full = await match(h, app, f.acc);
    expect(full.body).toMatchObject({ decision: 'case_a', linkable: false });
    expect(full.body.emailToken).toBeUndefined();
  });

  it('while the chain has unrecorded pre-v3 wallets, nothing is linkable (D135)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `r${uid()}@gmail.com`;
    h.chain.open(app.scope, 'email', await sub(h, email));
    h.chain.unrecorded = true;
    const { body } = await match(h, app, gAccount(email));
    expect(body).toMatchObject({ decision: 'case_a', linkable: false });
    expect(body.emailToken).toBeUndefined();
  });

  it('whether links are open can’t be read: no answer and no link token, never "they are open"', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const email = `r${uid()}@gmail.com`;
    h.chain.open(app.scope, 'email', await sub(h, email));
    h.chain.unrecordedWallets = () => Promise.reject(new ChainUnavailable('down'));
    const { res, body } = await match(h, app, gAccount(email));
    expect(res.status).toBe(502);
    expect(body).toMatchObject({ code: 'near_unavailable' });
    expect(body).not.toHaveProperty('emailToken');
  });

  it('a Gmail +tag is kept: Google’s name+1@gmail.com matches the email login of name+1@gmail.com only', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const base = `n${uid().replace(/[^a-z0-9]/gu, '')}`;
    const tagged = `${base}+1@gmail.com`;
    h.chain.open(app.scope, 'email', await sub(h, tagged));
    expect((await match(h, app, gAccount(`${base.slice(0, 2)}.${base.slice(2)}+1@gmail.com`))).body.decision).toBe('case_a');
    expect((await match(h, app, gAccount(`${base}@gmail.com`))).body.decision).toBe('none');
  });
});

describe('CORS on google-match', () => {
  it('a 429 exposes its retry-after to the vault’s origin (browsers hide it otherwise, D265)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const ip = '192.0.2.77';
    const body = { pk: app.pk, accessToken: 'ya29.x', googleIdToken: 'h.p.s', commitment: sessionCommitment(app.scope, h.clock.now).json, link: true };
    for (let i = 0; i < IP_MATCH_LIMITS[0]!.max; i++) expect((await h.call('/v1/email/google-match', body, { ip })).status).not.toBe(429);
    const limited = await h.call('/v1/email/google-match', body, { ip });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(limited.headers.get('access-control-allow-origin')).toBe(VAULT);
    const exposed = (limited.headers.get('access-control-expose-headers') ?? '').split(',').map((s) => s.trim().toLowerCase());
    expect(exposed).toContain('retry-after');
  });
});

/**
 * D979: google-match's independent reads run side by side (tokeninfo with userinfo, `get_scope` with `get_config`, the
 * email hint's D1 write with the chain's judgement). The answer when several fail is the one the sequential code gave:
 * tokeninfo's outcome before userinfo's, `get_scope`'s before `get_config`'s, the hint write's before the judgement's.
 */
describe('D979: side-by-side reads keep the sequential answers', () => {
  /** An env whose D1 refuses the write of `email_hints` (alone or in a batch), everything else as usual. */
  const hintWriteFails = () => {
    const sqlOf = new WeakMap<object, string>();
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            const st = target.prepare(sql);
            sqlOf.set(st, sql);
            // `bind` answers a new statement: it keeps the SQL's mark.
            const bind = st.bind.bind(st);
            st.bind = (...values: unknown[]) => {
              const bound = bind(...values);
              sqlOf.set(bound, sql);
              if (sql.startsWith('INSERT INTO email_hints')) bound.run = () => Promise.reject(new Error('D1 down'));
              return bound;
            };
            return st;
          };
        }
        if (prop === 'batch') {
          return async (stmts: D1PreparedStatement[]) => {
            if (stmts.some((s) => (sqlOf.get(s) ?? '').includes('email_hints'))) throw new Error('D1 down');
            return target.batch(stmts);
          };
        }
        const v = Reflect.get(target, prop) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    return { ...env, ENV_NAME: `t-${uid()}`, DB: db };
  };
  const googleCalls = (h: Harness) => ({
    tokeninfo: h.google.requests.filter((r) => r.url.includes('tokeninfo')).length,
    userinfo: h.google.requests.filter((r) => r.url.includes('userinfo')).length,
  });

  it('tokeninfo unreachable wins over a userinfo of another account: 502 google_unavailable', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.google.tokeninfoStatus = 503;
    try {
      const { res, body } = await match(h, app, gAccount(`p${uid()}@gmail.com`, { userinfoSub: '1999' }));
      expect([res.status, body.code]).toEqual([502, 'google_unavailable']);
    } finally {
      h.google.tokeninfoStatus = 200;
    }
  });

  it('a refused tokeninfo wins over a userinfo of another account: 400 google_token_invalid, not the mismatch', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.google.tokeninfoStatus = 400;
    try {
      const { res, body } = await match(h, app, gAccount(`p${uid()}@gmail.com`, { userinfoSub: '1999' }));
      expect([res.status, body.code]).toEqual([400, 'google_token_invalid']);
    } finally {
      h.google.tokeninfoStatus = 200;
    }
  });

  it('tokeninfo of another account wins over userinfo unreachable: 400 google_account_mismatch', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.google.userinfoStatus = 503;
    try {
      const { res, body } = await match(h, app, gAccount(`p${uid()}@gmail.com`, { tokenSub: '1999' }));
      expect([res.status, body.code]).toEqual([400, 'google_account_mismatch']);
    } finally {
      h.google.userinfoStatus = 200;
    }
  });

  it('a tokeninfo for another client wins over userinfo unreachable: 400 google_token_invalid', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.google.userinfoStatus = 503;
    try {
      const { res, body } = await match(h, app, gAccount(`p${uid()}@gmail.com`), { tokenAud: 'other.apps.googleusercontent.com' });
      expect([res.status, body.code]).toEqual([400, 'google_token_invalid']);
    } finally {
      h.google.userinfoStatus = 200;
    }
  });

  it('tokeninfo passing, userinfo decides: unreachable 502, another account 400 google_account_mismatch', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.google.userinfoStatus = 503;
    try {
      const { res, body } = await match(h, app, gAccount(`p${uid()}@gmail.com`));
      expect([res.status, body.code]).toEqual([502, 'google_unavailable']);
    } finally {
      h.google.userinfoStatus = 200;
    }
    const other = await match(h, app, gAccount(`p${uid()}@gmail.com`, { userinfoSub: '1999' }));
    expect([other.res.status, other.body.code]).toEqual([400, 'google_account_mismatch']);
  });

  it('no tokeninfo or userinfo call before the ID token and its nonce pass', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const before = googleCalls(h);
    expect((await match(h, app, gAccount('x@gmail.com'), { aud: 'other.apps.googleusercontent.com' })).body.code).toBe('google_token_invalid');
    expect((await match(h, app, gAccount('x@gmail.com'), { nonce: 'A'.repeat(43) })).body.code).toBe('nonce_mismatch');
    expect(googleCalls(h)).toEqual(before);
  });

  it('get_scope unreadable is 502 near_unavailable whatever get_config does; get_config failing counts only when shared login needs it', async () => {
    const h = await harness();
    const own = await seedApp(h);
    const shared = await seedApp(h, { scope: { google: [], allowShared: true } });
    // The scope's own client: a get_config that can't be read changes nothing.
    h.chain.failShared = true;
    try {
      expect((await match(h, own, gAccount(`o${uid()}@gmail.com`))).res.status).toBe(200);
      // A shared client is needed: get_config's failure is the answer, as before.
      const r = await match(h, shared, gAccount(`s${uid()}@gmail.com`), { aud: SHARED_CLIENT });
      expect([r.res.status, r.body.code]).toEqual([502, 'near_unavailable']);
    } finally {
      h.chain.failShared = false;
    }
    // get_scope throwing: its error, never an unhandled get_config rejection.
    const scope = h.chain.scope.bind(h.chain);
    h.chain.scope = async () => {
      throw new (await import('../src/chain.ts')).ChainUnavailable('down');
    };
    h.chain.failShared = true;
    try {
      const r = await match(h, own, gAccount(`o${uid()}@gmail.com`));
      expect([r.res.status, r.body.code]).toEqual([502, 'near_unavailable']);
    } finally {
      h.chain.scope = scope;
      h.chain.failShared = false;
    }
  });

  it('a scope with no Google client is still 409 no_google_client, with no Google call', async () => {
    const h = await harness();
    const app = await seedApp(h, { scope: { google: [] } });
    const before = googleCalls(h);
    const { res, body } = await match(h, app, gAccount(`u${uid()}@gmail.com`));
    expect([res.status, body.code]).toEqual([409, 'no_google_client']);
    expect(googleCalls(h)).toEqual(before);
  });

  it('the hint is written and awaited even when the judgement can’t be read (502 near_unavailable)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const acc = gAccount(`j${uid()}@gmail.com`);
    h.chain.failViews = true;
    const { res, body } = await match(h, app, acc);
    expect([res.status, body.code]).toEqual([502, 'near_unavailable']);
    const row = await env.DB.prepare('SELECT google_sub FROM email_hints WHERE scope_id = ?1 AND email_sub = ?2').bind(app.scope, await sub(h, acc.email)).first<{ google_sub: string }>();
    expect(row?.google_sub).toBe(acc.sub);
  });

  it('the reads D979 now makes that the sequential code skipped: read-only, and their answers unused', async () => {
    const h = await harness();
    const app = await seedApp(h);
    // userinfo after a refused tokeninfo (Google's read-only endpoint, the same token tokeninfo was given).
    const before = googleCalls(h);
    expect((await match(h, app, gAccount(`x${uid()}@gmail.com`, { tokenSub: '1999' }))).body.code).toBe('google_account_mismatch');
    expect(googleCalls(h)).toEqual({ tokeninfo: before.tokeninfo + 1, userinfo: before.userinfo + 1 });
    // get_config's shared clients in a scope without shared login (a cached view).
    const reads = h.chain.sharedReads;
    expect((await match(h, app, gAccount(`x${uid()}@gmail.com`))).res.status).toBe(200);
    expect(h.chain.sharedReads).toBe(reads + 1);
    // Nothing is recorded for a refused sign-in: no directory row, no hint.
    const refused = gAccount(`x${uid()}@gmail.com`, { tokenSub: '1999' });
    await match(h, app, refused);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM email_hints WHERE google_sub = ?1').bind(refused.sub).first('n')).toBe(0);
  });

  it('a hint write that fails is the answer (500 internal), before a judgement that fails too', async () => {
    const h = await harness({ env: hintWriteFails() });
    const app = await seedApp(h);
    const r = await match(h, app, gAccount(`w${uid()}@gmail.com`));
    expect([r.res.status, r.body.code]).toEqual([500, 'internal']);
    h.chain.failViews = true;
    const both = await match(h, app, gAccount(`w${uid()}@gmail.com`));
    expect([both.res.status, both.body.code]).toEqual([500, 'internal']);
  });
});

/**
 * D983: google-match's gate starts the scope read beside the app lookup, for the scope id remembered for the key from
 * the last gate that passed in this isolate. The lookup is not cached and decides every answer; an early answer for
 * another scope id is dropped; nothing early before the per-IP limit or for a key not remembered; an early read that
 * fails is made again.
 */
describe('D983: the scope read starts beside the app lookup', () => {
  /** An `API` binding whose app lookups can be held (to see what starts meanwhile) or made to fail. */
  const heldApi = () => {
    const api = env.API!;
    const state = { lookups: 0, held: null as Promise<void> | null, fail: false };
    const binding = {
      appByKey: async (input: { pk: string }) => {
        state.lookups += 1;
        if (state.held) await state.held;
        if (state.fail) throw new Error('API down');
        return api.appByKey(input);
      },
      appById: (input: { appId: string }) => api.appById(input),
      scopeHasEmailApp: (input: { scopeId: string }) => api.scopeHasEmailApp(input),
      isGoogleClient: (input: { clientId: string }) => api.isGoogleClient(input),
    };
    return { binding, state };
  };
  /** A harness with that binding, and every `get_scope` read recorded with its scope id (and a time mark). */
  const setup = async () => {
    const { binding, state } = heldApi();
    const h = await harness({ env: { ...env, ENV_NAME: `t-${uid()}`, API: binding } });
    const reads: { scopeId: string; lookups: number }[] = [];
    /** Each read's outcome, settled (never rejects): awaited to know a read has answered or failed. */
    const outcomes: Promise<unknown>[] = [];
    const scope = h.chain.scope.bind(h.chain);
    const failing = { left: 0, always: false, afterMs: 0, hang: false };
    const read = async (scopeId: string) => {
      if (failing.hang) await new Promise(() => {});
      if (failing.afterMs > 0) await new Promise((r) => setTimeout(r, failing.afterMs));
      if (failing.always || failing.left > 0) {
        failing.left = Math.max(0, failing.left - 1);
        throw new (await import('../src/chain.ts')).ChainUnavailable('down');
      }
      return scope(scopeId);
    };
    h.chain.scope = (scopeId: string) => {
      reads.push({ scopeId, lookups: state.lookups });
      const p = read(scopeId);
      outcomes.push(p.catch(() => undefined));
      return p;
    };
    return { h, state, reads, outcomes, failing };
  };
  /** Holds the next lookups until the returned function releases them. */
  const hold = (state: { held: Promise<void> | null }) => {
    let release!: () => void;
    state.held = new Promise<void>((r) => (release = r));
    return () => {
      state.held = null;
      release();
    };
  };
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
  /** Event-loop turns (a generous number) until `done()`. */
  const waitFor = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 2000 && !done(); i++) await tick();
  };

  it('a key seen before: get_scope is asked while the lookup is still held, and the answer is the same', async () => {
    const { h, state, reads } = await setup();
    const app = await seedApp(h);
    const first = await match(h, app, gAccount(`e${uid()}@gmail.com`));
    expect(first.res.status).toBe(200);
    // The first time: nothing remembered, so the scope is read after the lookup answered (the gate, then the check).
    expect(reads[0]).toEqual({ scopeId: app.scope, lookups: 1 });
    expect(rememberedScope(app.pk)).toBe(app.scope);
    reads.length = 0;
    const release = hold(state);
    const second = match(h, app, gAccount(`e${uid()}@gmail.com`));
    await waitFor(() => reads.length > 0);
    expect(reads).toEqual([{ scopeId: app.scope, lookups: 2 }]);
    release();
    const r = await second;
    expect(r.res.status).toBe(200);
    expect({ decision: r.body.decision, googleHosted: r.body.googleHosted, linkable: r.body.linkable }).toEqual({ decision: first.body.decision, googleHosted: first.body.googleHosted, linkable: first.body.linkable });
    // The early answer served the gate: the check's own read follows (a 60 s cache hit on a real chain).
    expect(reads.map((x) => x.scopeId)).toEqual([app.scope, app.scope]);
  });

  it('a remembered scope id that is not the lookup’s: the early answer is dropped and the lookup’s scope read', async () => {
    const { h, reads } = await setup();
    const app = await seedApp(h);
    // Another scope, with no email client: had its answer been used, the gate would say 409 no_email_client.
    const other = `s${uid().replace(/[^a-z0-9]/gu, '')}`.slice(0, 40);
    h.chain.addScope(other, { email: false });
    rememberScope(app.pk, other);
    const r = await match(h, app, gAccount(`m${uid()}@gmail.com`));
    expect(r.res.status).toBe(200);
    expect(reads.map((x) => x.scopeId)).toEqual([other, app.scope, app.scope]);
    expect(reads[0]!.lookups).toBe(1);
    // The memory now follows the lookup.
    expect(rememberedScope(app.pk)).toBe(app.scope);
  });

  it('an early read that failed before the lookup answered is read again; failing again, 502 near_unavailable as before', async () => {
    const { h, state, reads, outcomes, failing } = await setup();
    const app = await seedApp(h);
    rememberScope(app.pk, app.scope);
    failing.left = 1;
    const release = hold(state);
    const pending = match(h, app, gAccount(`f${uid()}@gmail.com`));
    // The lookup stays held until the early read has failed (event-based), then one turn of the event loop for the
    // failure to reach the gate's bookkeeping (promise steps only).
    await waitFor(() => outcomes.length > 0);
    await outcomes[0];
    await tick();
    release();
    const ok = await pending;
    expect(ok.res.status).toBe(200);
    expect(reads.slice(0, 2).map((x) => x.scopeId)).toEqual([app.scope, app.scope]);
    failing.always = true;
    const down = await match(h, app, gAccount(`f${uid()}@gmail.com`));
    expect([down.res.status, down.body.code]).toEqual([502, 'near_unavailable']);
    // A gate that didn't pass forgets the key.
    expect(rememberedScope(app.pk)).toBeUndefined();
  });

  it('after the security review of PR 241: an early read failing after the lookup answered is the answer, not read again (no slower than before)', async () => {
    const SLOW = 1000;
    const { h, reads, failing } = await setup();
    const app = await seedApp(h);
    rememberScope(app.pk, app.scope);
    failing.afterMs = SLOW;
    failing.always = true;
    const t = Date.now();
    const down = await match(h, app, gAccount(`s${uid()}@gmail.com`));
    const elapsed = Date.now() - t;
    expect([down.res.status, down.body.code]).toEqual([502, 'near_unavailable']);
    // One hanging read, as when the scope was read after the lookup: not a second one after it.
    expect(reads).toHaveLength(1);
    expect(elapsed).toBeGreaterThanOrEqual(SLOW - 20);
    // Generous: the read count above decides; a loaded machine only makes times longer.
    expect(elapsed).toBeLessThan(2 * SLOW);
  });

  it('a refusal by the lookup answers at once, without waiting on a hanging early read', async () => {
    const { h, reads, failing } = await setup();
    const app = await seedApp(h);
    rememberScope(app.pk, app.scope);
    await env.API_TEST_DB.prepare('UPDATE apps SET suspended_by = 4 WHERE id = ?1').bind(app.id).run();
    failing.hang = true;
    const refused = await Promise.race([match(h, app, gAccount(`h${uid()}@gmail.com`)), new Promise<'waited'>((r) => setTimeout(() => r('waited'), 5_000))]);
    expect(refused).not.toBe('waited');
    const r = refused as Awaited<ReturnType<typeof match>>;
    expect([r.res.status, r.body.code]).toEqual([403, 'app_suspended']);
    expect(reads).toHaveLength(1);
    expect(rememberedScope(app.pk)).toBeUndefined();
  });

  it('409 no_email_client keeps its answer and forgets the key', async () => {
    const { h, reads } = await setup();
    const app = await seedApp(h);
    rememberScope(app.pk, app.scope);
    h.chain.addScope(app.scope, { email: false });
    const r = await match(h, app, gAccount(`c${uid()}@gmail.com`));
    expect([r.res.status, r.body.code]).toEqual([409, 'no_email_client']);
    expect(reads).toEqual([{ scopeId: app.scope, lookups: 1 }]);
    expect(rememberedScope(app.pk)).toBeUndefined();
  });

  it('refusals by the lookup keep their answers, and each forgets the key: one early read at most, then none', async () => {
    const { h, state, reads } = await setup();
    const cases: [string, (app: TestApp) => Promise<unknown>, number, string][] = [
      ['suspended', (a) => env.API_TEST_DB.prepare('UPDATE apps SET suspended_by = 4 WHERE id = ?1').bind(a.id).run(), 403, 'app_suspended'],
      ['email off', (a) => env.API_TEST_DB.prepare("UPDATE apps SET login_methods = 'google' WHERE id = ?1").bind(a.id).run(), 403, 'email_not_enabled'],
      ['key revoked', (a) => env.API_TEST_DB.prepare('UPDATE app_keys SET revoked_at = ?2 WHERE key = ?1').bind(a.pk, Date.now() - 1).run(), 401, 'invalid_key'],
      ['lookup failing', async () => void (state.fail = true), 503, 'api_unavailable'],
    ];
    for (const [label, change, status, code] of cases) {
      const app = await seedApp(h);
      expect((await match(h, app, gAccount(`g${uid()}@gmail.com`))).res.status, label).toBe(200);
      await change(app);
      reads.length = 0;
      const refused = await match(h, app, gAccount(`g${uid()}@gmail.com`));
      expect([refused.res.status, refused.body.code], label).toEqual([status, code]);
      // The one early read (dropped, settled), started beside the lookup that refused.
      expect(reads, label).toEqual([{ scopeId: app.scope, lookups: state.lookups }]);
      expect(rememberedScope(app.pk), label).toBeUndefined();
      reads.length = 0;
      const again = await match(h, app, gAccount(`g${uid()}@gmail.com`));
      expect([again.res.status, again.body.code], label).toEqual([status, code]);
      expect(reads, label).toEqual([]);
      state.fail = false;
    }
  });

  it('nothing early before the per-IP limit or the key’s shape, or for a key not remembered', async () => {
    const { h, state, reads } = await setup();
    const app = await seedApp(h);
    rememberScope(app.pk, app.scope);
    const ip = `192.0.2.${Math.floor(Math.random() * 200) + 20}`;
    const commitment = sessionCommitment(app.scope, h.clock.now).json;
    // Fill the IP's window with requests refused at the key's shape (after the limit counted them): no lookup, no read.
    for (let i = 0; i < IP_MATCH_LIMITS[0]!.max; i++) {
      const r = await h.call('/v1/email/google-match', { pk: 'pk_test_short', accessToken: 'ya29.x', googleIdToken: 'h.p.s', commitment, link: true }, { ip });
      expect(r.status).toBe(401);
    }
    expect([state.lookups, reads.length]).toEqual([0, 0]);
    // The remembered key from that IP: 429 before any lookup or read.
    const limited = await h.call('/v1/email/google-match', { pk: app.pk, accessToken: 'ya29.x', googleIdToken: 'h.p.s', commitment, link: true }, { ip });
    expect(limited.status).toBe(429);
    expect([state.lookups, reads.length]).toEqual([0, 0]);
    // A malformed body: refused before the limit, nothing read.
    const bad = await h.call('/v1/email/google-match', { pk: app.pk, accessToken: 'ya29.x', commitment, link: true });
    expect(bad.status).toBe(400);
    expect([state.lookups, reads.length]).toEqual([0, 0]);
    // A key never seen here: its scope is read only after the lookup answered.
    const fresh = await seedApp(h);
    const release = hold(state);
    const pending = match(h, fresh, gAccount(`n${uid()}@gmail.com`));
    await waitFor(() => state.lookups > 0);
    await tick();
    expect(reads).toEqual([]);
    release();
    expect((await pending).res.status).toBe(200);
    expect(reads[0]).toEqual({ scopeId: fresh.scope, lookups: 1 });
  });

  it('only google-match reads early: start’s gate, for a remembered key, reads the scope after its lookup', async () => {
    const { h, state, reads } = await setup();
    const app = await seedApp(h);
    rememberScope(app.pk, app.scope);
    const release = hold(state);
    const pending = h.call('/v1/email/start', { pk: app.pk, email: `s${uid()}@gmail.com`, purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json });
    await waitFor(() => state.lookups > 0);
    await tick();
    expect(reads).toEqual([]);
    release();
    expect((await pending).status).toBe(202);
    expect(reads[0]).toEqual({ scopeId: app.scope, lookups: 1 });
  });
});
