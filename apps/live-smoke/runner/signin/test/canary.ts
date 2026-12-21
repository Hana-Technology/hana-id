// The canary runs for the no-leak tests: every channel the helper reads from is poisoned with the secrets (errors
// from fetch and from the page that quote the URL, the key, the address or the code), and everything the helper says
// (each log line and the whole result) is searched for any form of them.
import { signInCore } from '../signin.ts';
import { type Secrets, type World, codeMail, secretFile, world } from './fakes.ts';

export const CANARY: Secrets = { inbox: 'Canary.Inbox+lss@agentmail.to', apiKey: 'am_not-real_CANARY_c4n4ry_9f8e7d6c5b4a', code: '864209' };

const forms = (s: string): string[] => [s, s.toLowerCase(), s.toUpperCase(), encodeURIComponent(s), encodeURIComponent(s.toLowerCase())];
const LOCAL = CANARY.inbox.split('@')[0]!;
const NEEDLES = [...forms(CANARY.apiKey), ...forms(CANARY.inbox), ...forms(LOCAL), CANARY.code, 'c4n4ry'];

const decoded = (text: string): string[] => {
  const html = text.replace(/&#x([0-9a-f]+);/giu, (_m, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/gu, (_m, d: string) => String.fromCodePoint(Number(d)));
  const pct = html.replace(/(?:%[0-9a-f]{2})+/giu, (m) => {
    try {
      return decodeURIComponent(m);
    } catch {
      return m;
    }
  });
  return [text, html, pct, pct.replace(/\s|\\[nrt]/gu, '')];
};

/** Every needle found in the text, also once it is HTML- and percent-decoded and its whitespace removed. */
export const leaks = (text: string): string[] => {
  const views = decoded(text);
  return NEEDLES.filter((n) => views.some((v) => v.includes(n)));
};

const url = `https://api.agentmail.to/v0/inboxes/${encodeURIComponent(CANARY.inbox)}/messages`;

export const SCENARIOS: Record<string, (w: World) => void | Promise<void>> = {
  'the happy path': () => undefined,
  'fetch throws quoting the URL and the key': (w) => {
    for (const n of [1, 2, 3]) w.fetchThrows.set(n, new Error(`request to ${url} failed (Authorization: Bearer ${CANARY.apiKey}; token ${CANARY.apiKey})`));
  },
  'a 500 whose body holds the key': (w) => {
    for (const n of [1, 2, 3]) w.statuses.set(n, 500);
  },
  'a 401': (w) => void w.statuses.set(0, 401),
  'the address step throws quoting the address': (w) => void w.popup.throwOn.set('#email-address', new Error(`fill "${CANARY.inbox.toUpperCase()}" failed`)),
  'the send click throws quoting the address': (w) => void w.popup.throwOn.set('#email-send', new Error(`click failed; value=${encodeURIComponent(CANARY.inbox)}`)),
  'the code step throws quoting the code and the key': (w) => void w.popup.throwOn.set('#email-code', new Error(`fill("${CANARY.code}") failed near ${JSON.stringify({ apiKey: CANARY.apiKey })}`)),
  'the verify click throws quoting the code': (w) => void w.popup.throwOn.set('#email-verify', new Error(`locator.click: code ${CANARY.code} for ${CANARY.inbox}`)),
  'the code step throws quoting the key split across lines': (w) =>
    void w.popup.throwOn.set('#email-code', new Error(`bad token ${CANARY.apiKey.slice(0, 12)}\n${CANARY.apiKey.slice(12)} rejected`)),
  'the send click throws quoting the address HTML-escaped and the local part alone': (w) =>
    void w.popup.throwOn.set('#email-send', new Error(`<input value="${CANARY.inbox.replace('@', '&#64;').replace('+', '&#x2b;')}"> for ${CANARY.inbox.split('@')[0]}`)),
  'the verify click throws quoting the key percent-encoded byte by byte': (w) =>
    void w.popup.throwOn.set('#email-verify', new Error(`url ?k=${[...CANARY.apiKey].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('')}`)),
  'a wrong code': (w) => void (w.popup.expected = '000001'),
  'no mail at all': (w) => void (w.onSend = () => undefined),
  'a mail without a code': (w) => void (w.onSend = (ww) => ww.inbox.push(codeMail(CANARY, ww.t + 3_000, { preview: `For ${CANARY.inbox}: no code here` }))),
  'a secret file that is not JSON': async (w) => void (w.ctx.mailboxPath = await secretFile(CANARY, 0o600, `{"apiKey": "${CANARY.apiKey}", "inbox": "${CANARY.inbox}"`)),
  'a secret file with the key and no inbox': async (w) => void (w.ctx.mailboxPath = await secretFile(CANARY, 0o600, JSON.stringify({ provider: 'agentmail', inbox: 42, apiKey: CANARY.apiKey }))),
  'a secret file at 0644': async (w) => void (w.ctx.mailboxPath = await secretFile(CANARY, 0o644)),
};

/** Runs one scenario and returns what the helper logged and returned (each on its own), and whether it threw. */
export async function said(name: string): Promise<{ logs: string; result: string; threw: boolean }> {
  const w = await world(CANARY);
  await SCENARIOS[name]!(w);
  let threw = false;
  let out = '';
  try {
    out = JSON.stringify(await signInCore(w.page, w.ctx));
  } catch (e) {
    threw = true;
    out = String(e instanceof Error ? `${e.message} ${e.stack}` : e);
  }
  return { logs: w.logs.join('\n'), result: out, threw };
}
