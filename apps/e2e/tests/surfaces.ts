// The "no ordinary surface" sweep's recorder (D982, the instant sign-in spec's "Tests for B"; instant-signin-sweep.spec.ts
// and instant-signin-wrong-record.spec.ts). An init script in every frame of a browser context (the partner page, the
// vault's frame, the sign-in window) records, as text, everything that goes through:
//
//   port-in / port-out      every MessagePort message received (onmessage and 'message' listeners) and posted
//   window-in               every window message the frame receives (capture phase, before any listener)
//   broadcast-in / -out     every BroadcastChannel message posted and received
//   storage                 every localStorage / sessionStorage write (setItem)
//   idb                     every IndexedDB put / add (the store, the key and the value)
//   history                 every pushState / replaceState URL
//   console                 every console.log / info / warn / error / debug / trace call's arguments
//   cookie                  every document.cookie write
//
// `dumpSurfaces` adds what is there at the moment it runs, per frame: the DOM (`dom`: the whole markup), the title, the
// window's name, localStorage, sessionStorage, every IndexedDB database's every store (all keys and values, read-only),
// document.cookie, the frame's URL and history length. `watchContext` records from the Node side every request's URL,
// body and headers, every frame navigation and every console message. Bytes become `hex:<lowercase hex>` so an address held as
// bytes is caught; CryptoKey objects can't be read and are not. Workers (dedicated, shared, service) run no init
// script: nothing in them is recorded (the product starts none).
//
// `findAddresses` scans all of it for each address in every form `needlesFor` makes (in full, as bytes, base64, the
// shortened form, 12-character head and tail fragments). `allowEvents` first takes out of the two unconfirmed events
// exactly the addresses the test expects in them, and nothing else: the rest of each event is scanned like any record.
// What else a record may carry is the caller's rule (`Allow`); everything else is a finding.
import type { BrowserContext, Frame, Page } from '@playwright/test';
import { StrKey } from '@stellar/stellar-base';
import { shortWalletAddress } from '@hana-id/core';

export type Record_ = { origin: string; surface: string; text: string };

/** The init script: records into `window.__surfaces` (an array of [surface, text]) in every frame. */
export async function recordSurfaces(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const w = window as unknown as { __surfaces?: [string, string][] };
    if (w.__surfaces) return;
    const rec: [string, string][] = (w.__surfaces = []);
    const hex = (v: ArrayBuffer | ArrayBufferView): string => {
      const b = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    };
    const text = (v: unknown): string => {
      try {
        if (typeof v === 'string') return v;
        const s = JSON.stringify(v, (_k, x: unknown) =>
          x instanceof ArrayBuffer || ArrayBuffer.isView(x) ? `hex:${hex(x as ArrayBufferView)}` : typeof x === 'bigint' ? String(x) : typeof CryptoKey !== 'undefined' && x instanceof CryptoKey ? '[CryptoKey]' : x,
        );
        return s ?? String(v);
      } catch {
        try {
          return String(v);
        } catch {
          return '[unreadable]';
        }
      }
    };
    const push = (surface: string, v: unknown): void => void rec.push([surface, text(v)]);

    const onmessage = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
    if (onmessage?.get && onmessage.set) {
      const wrapped = new WeakMap<object, unknown>();
      Object.defineProperty(MessagePort.prototype, 'onmessage', {
        configurable: true,
        enumerable: onmessage.enumerable ?? false,
        get(this: MessagePort) {
          const fn = onmessage.get!.call(this) as unknown;
          return (fn && wrapped.get(fn as object)) ?? fn;
        },
        set(this: MessagePort, fn: unknown) {
          if (typeof fn !== 'function') return onmessage.set!.call(this, fn);
          const port = this;
          const recorded = function (e: MessageEvent) {
            push('port-in', e.data);
            return (fn as (e: MessageEvent) => unknown).call(port, e);
          };
          wrapped.set(recorded, fn);
          return onmessage.set!.call(this, recorded);
        },
      });
    }
    const listen = (proto: { addEventListener: EventTarget['addEventListener'] }, surface: string) => {
      const add = proto.addEventListener;
      proto.addEventListener = function (this: EventTarget, type: string, l: EventListenerOrEventListenerObject | null, o?: boolean | AddEventListenerOptions) {
        if (type === 'message' && l) {
          // Once per target: the first listener records (a second would record the same message twice).
          const t = this as EventTarget & { __recorded?: boolean };
          if (!t.__recorded) {
            t.__recorded = true;
            add.call(this, 'message', (e: Event) => push(surface, (e as MessageEvent).data), true);
          }
        }
        return add.call(this, type, l, o);
      };
    };
    listen(MessagePort.prototype, 'port-in');
    const portPost = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, m: unknown, ...rest: unknown[]) {
      push('port-out', m);
      return (portPost as (...a: unknown[]) => void).call(this, m, ...rest);
    } as MessagePort['postMessage'];
    window.addEventListener('message', (e) => push('window-in', e.data), true);
    if (typeof BroadcastChannel === 'function') {
      listen(BroadcastChannel.prototype, 'broadcast-in');
      const bcPost = BroadcastChannel.prototype.postMessage;
      BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, m: unknown) {
        push('broadcast-out', m);
        return bcPost.call(this, m);
      };
    }
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, k: string, v: string) {
      push('storage', [k, v]);
      return setItem.call(this, k, v);
    };
    for (const m of ['put', 'add'] as const) {
      const f = IDBObjectStore.prototype[m];
      IDBObjectStore.prototype[m] = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        push('idb', [this.name, key ?? null, value]);
        return f.call(this, value, key);
      };
    }
    for (const m of ['pushState', 'replaceState'] as const) {
      const f = History.prototype[m];
      History.prototype[m] = function (this: History, data: unknown, unused: string, url?: string | URL | null) {
        push('history', [String(url ?? ''), data]);
        return f.call(this, data, unused, url);
      };
    }
    for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
      const f = console[m];
      console[m] = (...args: unknown[]) => {
        push('console', args);
        return f.apply(console, args);
      };
    }
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    if (cookie?.set && cookie.get) {
      Object.defineProperty(Document.prototype, 'cookie', {
        configurable: true,
        get(this: Document) {
          return cookie.get!.call(this);
        },
        set(this: Document, v: string) {
          push('cookie', v);
          cookie.set!.call(this, v);
        },
      });
    }
  });
}

/** What the context sends and logs, seen from Node: every request URL, every console message (any frame). */
export type Watched = Record_[] & {
  /** Settles once every header read started so far (and any started meanwhile) has been recorded. Await before a dump. */
  settled(): Promise<void>;
};

export function watchContext(context: BrowserContext): Watched {
  const pending = new Set<Promise<unknown>>();
  const out = Object.assign([] as Record_[], {
    async settled(): Promise<void> {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  });
  const page = (p: Page) => {
    p.on('console', (m) => out.push({ origin: originOf(m.location().url || p.url()), surface: 'console (node)', text: m.text() }));
    p.on('request', (r) => {
      let origin: string;
      try {
        origin = originOf(r.frame().url());
      } catch {
        origin = '[no frame]';
      }
      out.push({ origin, surface: 'request url', text: r.url() });
      const body = r.postData();
      if (body !== null) out.push({ origin, surface: 'request body', text: `${r.url()} ${body}` });
      // Every header the browser sent (cookies and the browser's own included), none exempt.
      const read = r
        .allHeaders()
        .then((h) => out.push({ origin, surface: 'request headers', text: `${r.url()} ${JSON.stringify(h)}` }))
        .catch(() => out.push({ origin, surface: 'request headers', text: `${r.url()} [unreadable]` }))
        .finally(() => pending.delete(read));
      pending.add(read);
    });
    p.on('framenavigated', (f) => out.push({ origin: originOf(f.url()), surface: 'frame url', text: f.url() }));
  };
  for (const p of context.pages()) page(p);
  context.on('page', page);
  return out;
}

const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/** One frame's records and what its storage holds now. */
async function dumpFrame(f: Frame): Promise<Record_[]> {
  let got: [string, string][];
  try {
    got = await f.evaluate(async () => {
      const out: [string, string][] = [];
      const w = window as unknown as { __surfaces?: [string, string][] };
      for (const r of w.__surfaces ?? []) out.push(r);
      const hex = (v: ArrayBuffer | ArrayBufferView): string => {
        const b = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
        return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      };
      const text = (v: unknown): string => {
        try {
          return JSON.stringify(v, (_k, x: unknown) => (x instanceof ArrayBuffer || ArrayBuffer.isView(x) ? `hex:${hex(x as ArrayBufferView)}` : typeof x === 'bigint' ? String(x) : typeof CryptoKey !== 'undefined' && x instanceof CryptoKey ? '[CryptoKey]' : x)) ?? String(v);
        } catch {
          return String(v);
        }
      };
      for (const [name, store] of [
        ['localStorage now', () => localStorage],
        ['sessionStorage now', () => sessionStorage],
      ] as const) {
        try {
          const s = store();
          const all: Record<string, string | null> = {};
          for (let i = 0; i < s.length; i++) {
            const k = s.key(i)!;
            all[k] = s.getItem(k);
          }
          out.push([name, text(all)]);
        } catch {
          out.push([name, '[unavailable]']);
        }
      }
      try {
        out.push(['cookie now', document.cookie]);
      } catch {
        // none
      }
      out.push(['url now', `${location.href} (history ${history.length})`]);
      // The canary's own cookie and URL, taken while they were set (it puts both back at once).
      const c = window as unknown as { __canaryCookie?: string; __canaryUrl?: string };
      if (c.__canaryCookie !== undefined) out.push(['cookie now', c.__canaryCookie]);
      if (c.__canaryUrl !== undefined) out.push(['url now', c.__canaryUrl]);
      out.push(['dom', document.documentElement.outerHTML]);
      out.push(['title', document.title]);
      out.push(['window.name', window.name]);
      const req = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
      try {
        for (const { name } of await indexedDB.databases()) {
          if (!name) continue;
          const db = await req(indexedDB.open(name));
          try {
            for (const store of Array.from(db.objectStoreNames)) {
              const tx = db.transaction(store, 'readonly');
              const keys = await req(tx.objectStore(store).getAllKeys());
              const values = await req(tx.objectStore(store).getAll());
              out.push(['idb now', text({ db: name, store, keys, values })]);
            }
          } finally {
            db.close();
          }
        }
      } catch (e) {
        out.push(['idb now', `[unreadable: ${String(e)}]`]);
      }
      return out;
    });
  } catch {
    return [{ origin: originOf(f.url()), surface: 'frame', text: '[gone]' }];
  }
  const origin = originOf(f.url());
  return got.map(([surface, text]) => ({ origin, surface, text }));
}

/** Every frame of `pages`: what it recorded and what its storage holds now. */
export async function dumpSurfaces(pages: readonly Page[]): Promise<Record_[]> {
  const out: Record_[] = [];
  for (const p of pages) if (!p.isClosed()) for (const f of p.frames()) out.push(...(await dumpFrame(f)));
  return out;
}

export type Chain = 'stellar' | 'evm' | 'near';
/** One form an address may take: its text, and whether letter case counts. */
export type Form = { form: string; value: string; anyCase: boolean };
export type Needle = { chain: Chain; address: string; forms: Form[] };

/** The length of a head or tail fragment: past what the shortened form shows (at most 6 and 4), and 48 bits or more. */
export const FRAGMENT = 12;

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64').replace(/=+$/u, '');
const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

/** An address's own bytes: EVM's 20, NEAR's 32 (its hex), Stellar's 32-byte key (its strkey decoded). */
export function addressBytes(chain: Chain, address: string): Uint8Array {
  if (chain === 'stellar') return Uint8Array.from(StrKey.decodeEd25519PublicKey(address));
  return Uint8Array.from(Buffer.from(address.replace(/^0x/u, ''), 'hex'));
}

/**
 * Every form of `address` the scan looks for:
 * - `full`: the address (a hex one in any letter case, EVM's also without `0x`);
 * - `bytes hex`: its bytes in hex, any case (Stellar's key; for EVM and NEAR the same as `full`);
 * - `base64` / `base64url` of the address's text and of its bytes (unpadded, so padded copies match too);
 * - `short`: the shortened form (core `shortWalletAddress`), any case;
 * - `head` / `tail`: its first and last FRAGMENT characters (after EVM's `0x`), any case for hex.
 * Not found: an address split across fields, cut shorter than FRAGMENT, or inside a larger base64 blob at an offset
 * that isn't a multiple of 3 bytes.
 */
export function needlesFor(chain: Chain, address: string): Needle {
  const hexy = chain !== 'stellar';
  const bare = chain === 'evm' ? address.slice(2) : address;
  const bytes = addressBytes(chain, address);
  const text = new TextEncoder().encode(address);
  const forms: Form[] = [
    { form: 'full', value: bare, anyCase: hexy },
    { form: 'bytes hex', value: Buffer.from(bytes).toString('hex'), anyCase: true },
    { form: 'base64', value: b64(text), anyCase: false },
    { form: 'base64url', value: b64url(text), anyCase: false },
    { form: 'bytes base64', value: b64(bytes), anyCase: false },
    { form: 'bytes base64url', value: b64url(bytes), anyCase: false },
    { form: 'short', value: shortWalletAddress(chain, address), anyCase: true },
    { form: 'head', value: bare.slice(0, FRAGMENT), anyCase: hexy },
    { form: 'tail', value: bare.slice(-FRAGMENT), anyCase: hexy },
  ];
  return { chain, address, forms };
}

export type Hit = { origin: string; surface: string; chain: string; form: string; text: string };
/** Whether a record may carry the shortened form of an address (the only form a rule may allow). */
export type Allow = (r: Record_) => boolean;

/** Every form of every address found in `records`; the shortened form only where `allowShort` doesn't allow it. */
export function findAddresses(records: readonly Record_[], needles: readonly Needle[], allowShort: Allow = () => false): Hit[] {
  const hits: Hit[] = [];
  for (const r of records) {
    const lower = r.text.toLowerCase();
    for (const n of needles) {
      for (const f of n.forms) {
        const found = f.anyCase ? lower.includes(f.value.toLowerCase()) : r.text.includes(f.value);
        if (!found) continue;
        if (f.form === 'short' && allowShort(r)) continue;
        hits.push({ origin: r.origin, surface: r.surface, chain: n.chain, form: f.form, text: r.text.slice(0, 300) });
      }
    }
  }
  return hits;
}

/**
 * The one allowance on a port: an `unconfirmedAddresses` event (received on `pageOrigin`, posted by `vaultOrigin`)
 * whose `data.addresses` is exactly one of `expected` (the same chains, the same addresses) has that one field taken
 * out; everything else in it is still scanned. Any other message, an event with other addresses, and every
 * `unconfirmedAddressesEnd`, are left whole (an address in them is a finding).
 */
export function allowEvents(records: readonly Record_[], o: { pageOrigin: string; vaultOrigin: string; expected: readonly Readonly<Record<string, string>>[] }): Record_[] {
  const same = (a: unknown, b: Readonly<Record<string, string>>) =>
    typeof a === 'object' && a !== null && !Array.isArray(a) && Object.keys(a).length === Object.keys(b).length && Object.entries(b).every(([k, v]) => (a as Record<string, unknown>)[k] === v);
  return records.map((r) => {
    if (!((r.origin === o.pageOrigin && r.surface === 'port-in') || (r.origin === o.vaultOrigin && r.surface === 'port-out'))) return r;
    let m: { event?: unknown; data?: { addresses?: unknown } };
    try {
      m = JSON.parse(r.text) as typeof m;
    } catch {
      return r;
    }
    if (m.event !== 'unconfirmedAddresses' || !m.data || !o.expected.some((e) => same(m.data!.addresses, e))) return r;
    return { ...r, surface: `${r.surface} (allowed event, its addresses taken out)`, text: JSON.stringify({ ...m, data: { ...m.data, addresses: '[as expected]' } }) };
  });
}

/**
 * The surfaces `canary` writes to, in every frame. Not canaried: `title` and `window.name` (the vault's frame is found
 * by its name, so the canary doesn't touch it; both are read on every dump), `frame url` (a navigation; `url now` and
 * `history` are canaried).
 */
export const CANARY_SURFACES = [
  'console',
  'console (node)',
  'storage',
  'localStorage now',
  'sessionStorage now',
  'idb',
  'idb now',
  'broadcast-out',
  'broadcast-in',
  'port-out',
  'port-in',
  'window-in',
  'cookie',
  'cookie now',
  'history',
  'url now',
  'dom',
  'request url',
  'request body',
  'request headers',
] as const;

/**
 * Proves the recorder in `frame`: writes `token` (never an address) through each recorded channel, so the test can
 * check each one caught it (a sweep that recorded nothing would pass on nothing). Two ports: one read with onmessage,
 * one with addEventListener and start() (`port-in` must hold both `${token}-on` and `${token}-listener`). Its own names
 * (`__canary`) stay in storage, an IndexedDB database and a BroadcastChannel nobody else reads; the cookie is written
 * and expired again; the URL gets `#token` and is put back; a `data-canary` attribute stays on the root element. The
 * request goes to `api` (every frame's CSP allows it): GET with the token in the URL, then POST with it in the body
 * and in a header (Content-Language: no preflight).
 */
export async function canary(frame: Frame, token: string, api: string): Promise<void> {
  await frame.evaluate(
    async ([t, base]) => {
      console.log(`canary ${t}`);
      localStorage.setItem('__canary', t);
      sessionStorage.setItem('__canary', t);
      await new Promise<void>((ok, no) => {
        const open = indexedDB.open('__canary', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('c');
        open.onerror = () => no(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('c', 'readwrite');
          tx.objectStore('c').put({ t }, 'k');
          tx.oncomplete = () => (open.result.close(), ok());
          tx.onerror = () => no(tx.error);
        };
      });
      const a = new BroadcastChannel('__canary');
      const b = new BroadcastChannel('__canary');
      const got = new Promise<void>((ok) => b.addEventListener('message', () => ok()));
      a.postMessage(t);
      await got;
      a.close();
      b.close();
      const ch = new MessageChannel();
      const echo = new Promise<void>((ok) => (ch.port2.onmessage = () => ok()));
      ch.port1.postMessage(`${t}-on`);
      await echo;
      ch.port1.close();
      const ch2 = new MessageChannel();
      const echo2 = new Promise<void>((ok) => ch2.port2.addEventListener('message', () => ok()));
      ch2.port2.start();
      ch2.port1.postMessage(`${t}-listener`);
      await echo2;
      ch2.port1.close();
      const self = new Promise<void>((ok) => {
        const on = (e: MessageEvent) => {
          if (e.data === `canary-window ${t}`) {
            window.removeEventListener('message', on);
            ok();
          }
        };
        window.addEventListener('message', on);
      });
      window.postMessage(`canary-window ${t}`, location.origin);
      await self;
      document.cookie = `__canary=${t}; path=/`;
      const cookieNow = document.cookie;
      document.cookie = '__canary=; path=/; max-age=0';
      (window as unknown as { __canaryCookie?: string }).__canaryCookie = cookieNow;
      const before = `${location.pathname}${location.search}${location.hash}`;
      history.replaceState(history.state, '', `${location.pathname}${location.search}#${t}`);
      const urlNow = location.href;
      history.replaceState(history.state, '', before);
      (window as unknown as { __canaryUrl?: string }).__canaryUrl = urlNow;
      document.documentElement.setAttribute('data-canary', t);
      await fetch(`${base}/__e2e/health?canary=${t}`).catch(() => undefined);
      // Content-Language is a header a page may set without a preflight: the token in a request header.
      await fetch(`${base}/__e2e/health`, { method: 'POST', body: `canary ${t}`, headers: { 'content-language': t } }).catch(() => undefined);
    },
    [token, api] as const,
  );
}
