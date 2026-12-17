// passkey-spec.md piece 6, P5-a: `passkey` as a sign-in method. The vault deploys before any API lists it, so it must
// take a `GET /v1/app` that names a passkey, and pass nothing about it on: the sign-in window is offered exactly what
// it is offered today (it can't show a passkey until piece 6), and no page, whatever its SDK, is ever sent a message
// naming a passkey. Old SDKs (0.7.0 and earlier) refuse an account answer or a link change naming one (the design's
// question 3), so this is what keeps them working unchanged.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Browser, EMAIL_ENV, ENV, SCOPE, SUB, type EmailIssuer, type Google, type Tab, emailIssuer, enableEmail, google, login, readyTab } from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

/** The SDKs partners run today, and the first that will take a passkey. */
const SDKS = ['0.0.0', '0.5.2', '0.7.0', '0.8.0'];

async function tab(browser: Browser, o: Parameters<typeof readyTab>[1] = {}): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env: ENV, ...o });
  tabs.push(t);
  return t;
}

/** A browser whose `GET /v1/app` answers `loginMethods` as given (the rest as the harness's app). */
function browserWith(loginMethods: string[] | null, email = false): Browser {
  const b = new Browser();
  if (email) enableEmail(b.backend, issuer);
  if (loginMethods) b.backend.app = { ...b.backend.app, loginMethods };
  return b;
}

const noPasskey = (t: Tab, what: string) => expect(JSON.stringify(t.portMessages), what).not.toContain('passkey');

// One SDK per test: each test is one or two whole sign-ins (real BLS work on both sides). Looping every SDK in one test
// put eight sign-ins inside vitest's 5 s budget, which a loaded machine (load average 120 and more) ran past.
describe('an app whose GET /v1/app lists a passkey', () => {
  for (const sdk of SDKS) {
    it(`SDK ${sdk}: a Google sign-in runs as without it: the same window parameters, the same wallet, nothing about a passkey`, async () => {
      const plain = await tab(browserWith(['google']), { sdk });
      const before = await login(plain, g);
      const t = await tab(browserWith(['google', 'passkey']), { sdk });
      const after = await login(t, g);
      expect(after.reply.error).toBeUndefined();
      expect(Object.keys(after.run.params).sort()).toEqual(Object.keys(before.run.params).sort());
      expect(after.run.params).not.toHaveProperty('methods');
      expect((after.reply.result as { addresses: unknown }).addresses).toEqual((before.reply.result as { addresses: unknown }).addresses);
      expect([...t.browser.backend.sessions.values()][0]!.path).toBe(`${SCOPE}#google#${SUB}#0`);
      noPasskey(t, sdk);
      expect(JSON.stringify(after.run.params)).not.toContain('passkey');
    });

    it(`SDK ${sdk}: with email on too, the window is offered Google and email only`, async () => {
      const t = await tab(browserWith(['google', 'email', 'passkey'], true), { env: EMAIL_ENV, sdk });
      const { reply, run } = await login(t, g);
      expect(reply.error).toBeUndefined();
      expect(run.params.methods).toEqual(['google', 'email']);
      noPasskey(t, sdk);
    });

    it(`SDK ${sdk}: hana.account() and linkChanged never name a passkey, even if the chain listed one in the wallet`, async () => {
      const b = browserWith(['google', 'passkey']);
      const t = await tab(b, { sdk });
      await login(t, g);
      // No contract method makes a passkey a member (passkey-spec.md 6.1); the vault reports Google and email only
      // whatever the chain's view says.
      b.backend.link({ provider: 'google', sub: SUB }, { provider: 'passkey', sub: 'pk1' }, { active: false, effectiveAtMs: 1_800_090_000_000 });
      t.browser.timers.advance(60_000);
      // An SDK that takes passkeys also gets the account's `passkeyRemoval` (piece 6-3): null for a wallet not made with
      // one. Older SDKs get exactly the answer they take.
      const methods = [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }];
      expect((await t.request('hana_account')).result).toEqual(sdk === '0.8.0' ? { methods, passkeyRemoval: null } : { methods });
      expect(JSON.stringify(t.portMessages).replaceAll('"passkeyRemoval":null', '')).not.toContain('passkey');
      expect(t.events.filter((e) => e.event === 'linkChanged')).toEqual([]);
    });
  }
});
