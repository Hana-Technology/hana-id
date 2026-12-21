// Fakes for the sign-in helper's tests: a page and popup that behave like the test calls page and the email step, an
// inbox that answers in AgentMail's recorded list shape, and a clock that moves only when the helper sleeps.
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboxMessage } from '../agentmail.ts';
import type { SignInContext, SignInPage } from '../types.ts';

export const SENDER = 'Journear Passport (testnet) <team@hanawallet.io>';
export const T0 = Date.parse('2026-12-21T10:00:00.000Z');

export interface Secrets {
  inbox: string;
  apiKey: string;
  code: string;
}

export const DEFAULT_SECRETS: Secrets = { inbox: 'smoke-inbox-test@agentmail.to', apiKey: 'am_not-real_test_key_0000000000000000', code: '482913' };

export async function secretFile(s: Secrets, mode = 0o600, body?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lss-signin-'));
  const path = join(dir, 'mailbox.json');
  await writeFile(path, body ?? JSON.stringify({ provider: 'agentmail', inbox: s.inbox, apiKey: s.apiKey }));
  await chmod(path, mode);
  return path;
}

/** A code mail as the issuer sends it, in the list item's shape (preview = the start of the text part). */
export function codeMail(s: Secrets, at: number, over: Partial<InboxMessage> & { code?: string } = {}): InboxMessage & { visibleAt: number } {
  const code = over.code ?? s.code;
  return {
    message_id: over.message_id ?? `<msg-${Math.random().toString(36).slice(2)}@sendgrid.net>`,
    timestamp: over.timestamp ?? new Date(at).toISOString(),
    from: over.from ?? SENDER,
    to: over.to ?? [s.inbox],
    subject: 'subject' in over ? over.subject : 'Your sign-in code for Live smoke',
    preview: 'preview' in over ? over.preview : `Your code to sign in to “Live smoke” with Journear:\n\n${code}\n\nIt expires in 10 minutes.`,
    labels: over.labels ?? ['received', 'unread'],
    visibleAt: at,
  };
}

export interface World {
  t: number;
  page: FakePage;
  popup: FakePopup;
  inbox: (InboxMessage & { visibleAt: number })[];
  calls: { url: string; auth: string | null }[];
  /** Status per read (index = read number); default 200. */
  statuses: Map<number, number>;
  /** Throw on a read: the error the fetch throws. */
  fetchThrows: Map<number, Error>;
  logs: string[];
  /** Called when the popup sends (or resends) a code. */
  onSend: (w: World, resend: boolean) => void;
  ctx: SignInContext;
}

export class FakePopup implements SignInPage {
  closed = false;
  chooser = false;
  fills: Record<string, string> = {};
  clicks: string[] = [];
  codeShown = false;
  resendEnabled = true;
  videoOn = false;
  throwOn: Map<string, Error> = new Map();
  constructor(private readonly w: () => World) {}
  private guard(sel: string) {
    const e = this.throwOn.get(sel);
    if (e) throw e;
  }
  async click(sel: string): Promise<void> {
    this.guard(sel);
    this.clicks.push(sel);
    const w = this.w();
    if (sel === '#continue-email') this.chooser = false;
    if (sel === '#email-send') {
      this.codeShown = true;
      w.onSend(w, false);
    }
    if (sel === '#email-resend') w.onSend(w, true);
    if (sel === '#email-verify') {
      if (this.expected !== null && this.fills['#email-code'] === this.expected) {
        this.closed = true;
        w.page.state = 'signed-in';
      } else w.page.state = 'error';
    }
  }
  expected: string | null = null;
  async fill(sel: string, value: string): Promise<void> {
    this.guard(sel);
    this.fills[sel] = value;
  }
  async waitForSelector(sel: string): Promise<unknown> {
    this.guard(sel);
    if (sel === '#email-code' && !this.codeShown) throw new Error('timeout waiting for #email-code');
    return {};
  }
  async getAttribute(): Promise<string | null> {
    return null;
  }
  async isEnabled(sel: string): Promise<boolean> {
    return sel === '#email-resend' ? this.resendEnabled : true;
  }
  async $(sel: string): Promise<unknown> {
    if (sel === '#email-address') return this.chooser ? null : {};
    return {};
  }
  waitForEvent(): Promise<SignInPage> {
    return Promise.reject(new Error('not a page with popups'));
  }
  isClosed(): boolean {
    return this.closed;
  }
  video(): unknown {
    return this.videoOn ? {} : null;
  }
  context() {
    return { tracing: { stop: async () => Promise.reject(new Error('Must start tracing before stopping')) } };
  }
}

export class FakePage implements SignInPage {
  state = 'signed-out';
  clicks: string[] = [];
  videoOn = false;
  tracing = false;
  traceStops = 0;
  throwOn: Map<string, Error> = new Map();
  constructor(private readonly popup: () => FakePopup) {}
  async click(sel: string): Promise<void> {
    const e = this.throwOn.get(sel);
    if (e) throw e;
    this.clicks.push(sel);
  }
  async fill(): Promise<void> {}
  async waitForSelector(sel: string): Promise<unknown> {
    const e = this.throwOn.get(sel);
    if (e) throw e;
    return {};
  }
  async getAttribute(_sel: string, name: string): Promise<string | null> {
    return name === 'data-state' ? this.state : null;
  }
  async isEnabled(): Promise<boolean> {
    return true;
  }
  async $(): Promise<unknown> {
    return {};
  }
  async waitForEvent(): Promise<SignInPage> {
    return this.popup();
  }
  isClosed(): boolean {
    return false;
  }
  video(): unknown {
    return this.videoOn ? {} : null;
  }
  context() {
    return {
      tracing: {
        stop: async () => {
          this.traceStops += 1;
          if (!this.tracing) throw new Error('Must start tracing before stopping');
          this.tracing = false;
        },
      },
    };
  }
}

/** A world where the code mail arrives `delayMs` after each send (null: never). */
export async function world(s: Secrets = DEFAULT_SECRETS, opts: { delayMs?: number | null; path?: string } = {}): Promise<World> {
  const path = opts.path ?? (await secretFile(s));
  const delay = opts.delayMs === undefined ? 9_000 : opts.delayMs;
  let w!: World;
  const popup = new FakePopup(() => w);
  const page = new FakePage(() => popup);
  popup.expected = s.code;
  w = {
    t: T0,
    page,
    popup,
    inbox: [],
    calls: [],
    statuses: new Map(),
    fetchThrows: new Map(),
    logs: [],
    onSend: (ww) => {
      if (delay !== null) ww.inbox.push(codeMail(s, ww.t + delay));
    },
    ctx: {
      mailboxPath: path,
      expectedFrom: SENDER,
      now: () => w.t,
      sleep: async (ms) => {
        w.t += ms;
      },
      log: (l) => w.logs.push(l),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        w.calls.push({ url, auth: headers.get('authorization') });
        const n = w.calls.length - 1;
        const thrown = w.fetchThrows.get(n);
        if (thrown) throw thrown;
        const status = w.statuses.get(n) ?? 200;
        if (status !== 200) return new Response(JSON.stringify({ name: 'Error', message: `status ${status}` }), { status });
        const visible = w.inbox.filter((m) => m.visibleAt <= w.t).map(({ visibleAt: _v, ...m }) => ({ inbox_id: s.inbox, thread_id: 't', size: 100, updated_at: m.timestamp, created_at: m.timestamp, ...m }));
        visible.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
        return new Response(JSON.stringify({ count: visible.length, limit: 50, messages: visible }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    },
  };
  return w;
}
