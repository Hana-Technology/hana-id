// Instant sign-in step 2 (D992): this browser's own saved copy. After a full sign-in finished, the vault keeps the
// SHORT forms of the wallet's addresses (what Journear's card draws: `0x3623…fE72`) in its record store, beside the
// root pins, and the next full sign-in of the same identity from this browser on this partner site shows them with the
// card, marked "Still loading", until the key arrives. Nothing here is on the sign-in's path: every failure means "no
// copy", and the sign-in goes on as it does without one.
//
// What an entry is (record.ts `SavedLinesRecord`, key `own|<signer>|<appId>|<scopeId>|<identity key>`):
//
//   in the clear   v, t, savedAtMs, salt, iv
//   sealed (ct)    { pathPrint, printSalt, lines: [{ chain, short, print }] }
//     short        core's `shortWalletAddress` of the address the key derived (never the address itself)
//     print        SHA-256(domain, printSalt, chain, 0, full address): tells "exactly this address" from "the same
//                  short form" without the address being stored
//     pathPrint    SHA-256(domain, printSalt, "path", 0, wallet path): the path the key was derived for, as a hash
//                  (a path names a `sub`; the vault only ever needs to know whether it is the same path)
//
//   key  = HKDF-SHA-256(ikm = the signed-in identity's `sub`, salt, info "hana-id/vault/saved-lines/v1") → AES-GCM-256
//   aad  = the entry's kind and version, the signer, the app, the scope, the identity key, the partner page's origin,
//          the derivation version, the hash of the pinned network key, and savedAtMs
//
// So the entry is found and opened only with the `sub` of a token the vault has just checked itself (login.ts reads it
// only after `verify.first`), and one moved to another identity, app, scope, site, signer, derivation version or
// network key, or whose date was changed, does not open and is deleted.
//
// SECURITY (docs/security.md "This browser's saved copy"):
// - The seal is NOT a secret-key protection: a Google account's `sub` is not secret. It keeps the entry out of plain
//   sight and makes "only after that identity's token was checked" structural. The entry is NOT authenticated and
//   cannot be before the key exists: anything that can write the vault origin's storage in this browser profile can
//   plant one. What a wrong one can do is bounded elsewhere: shown only shortened, marked "Still loading", never
//   copyable, never sent to the partner's page, only from the sign-in's `chain` step until the key, compared exactly
//   with the key (and with the on-chain check when it answers), and replaced by the key's own.
// - No full address, no path, no `sub`, no token and no key material is stored or logged. No value here is derived
//   from the wallet key. Address impact: none.
//
// The choices marked "decision n" are the design's recommended ones, confirmed by the Tech Lead on 2026-12-09
// (D992, which lists every choice and where it is made): the age, the count, the chains and forgetting at a sign-out
// are one constant each here; what is kept, what opens it and that it never leaves Journear's own drawing are how this
// file, early-signin.ts and early-addresses.ts are shaped.
import { type Bytes, EARLY_CHAINS, type EarlyChain, type EarlyLine, type IdentityRef, bytesEqual, concatBytes, fromHex, identityKeyHex, isCanonicalAddress, isEarlyLines, randomBytes, sha256, shortWalletAddress, toHex, utf8 } from '@hana-id/core';
import { type RecordStore, SAVED_LINES_KEY_PREFIX, type SavedLinesRecord, savedLinesKey, savedLinesPrefix } from './record.ts';

/** The entry format. A later build that raises it drops every older entry (they no longer parse). */
export const SAVED_COPY_VERSION = 1;
/** Which chains are kept and shown: all the wallet has (Stellar, Ethereum-style, NEAR). */
export const SAVED_COPY_CHAINS: readonly EarlyChain[] = EARLY_CHAINS;
/** Decision 5: how long an entry is kept after the last full sign-in that wrote it. Older: deleted unread. */
export const SAVED_COPY_MAX_AGE_MS = 90 * 24 * 3_600_000;
/** Decision 5: how many identities' entries one app keeps in one browser on one partner site (the oldest goes). */
export const SAVED_COPY_MAX_IDENTITIES = 5;
/** Decision 4: a sign-out forgets every saved copy of the app in this browser (a session that merely ran out keeps them). */
export const SAVED_COPY_FORGET_ON_SIGN_OUT = true;
/** An entry dated further ahead of the vault's clock than this was not written by this vault: dropped. */
export const SAVED_COPY_CLOCK_LEEWAY_MS = 10 * 60_000;

const KEY_INFO = 'hana-id/vault/saved-lines/v1';
const AAD_DOMAIN = 'hana-id/vault/saved-lines';
const PRINT_DOMAIN = 'hana-id/vault/saved-lines/print/v1';
const SALT_BYTES = 16;
const IV_BYTES = 12;
const PRINT_SALT_BYTES = 32;
/** The sealed part is about 400 bytes; anything much larger was not written here. */
const MAX_SEALED_BYTES = 2_048;
const HEX64 = /^[0-9a-f]{64}$/u;

/** What an entry is bound to (its seal's additional data). */
export interface SavedCopyBinding {
  signer: string;
  appId: string;
  scopeId: string;
  /** The signed-in identity's key (64 hex): the entry's store key too. */
  identityKey: string;
  /** The partner page's origin (the vault's parent). */
  parentOrigin: string;
  derivationVersion: number;
  /** SHA-256 of the pinned network key. */
  ckdKeyHash: Uint8Array;
}

/**
 * An opened entry. It holds short forms and hashes only: there is no way to get a full address, a path or a `sub` out
 * of it, so nothing built on it can copy one, send one to the partner's page or sign from one.
 */
export interface SavedCopy {
  /** 1 to 3 lines, distinct chains in the fixed order, each a shortened form. Frozen. */
  readonly lines: readonly EarlyLine[];
  /** Whether the entry was written for exactly this wallet path. */
  forPath(path: string): boolean;
  /**
   * Whether `address` is exactly the address this entry was written from for `chain`: its short form is the line's and
   * its salted hash the stored one. False for a chain without a line, and for anything not canonical.
   */
  matches(chain: EarlyChain, address: string): boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The clear part's keys: exactly these, so nothing else can ride along in an entry. */
const CLEAR_KEYS: readonly string[] = ['v', 't', 'savedAtMs', 'salt', 'iv', 'ct'];

/** The stored value's clear part, or null when its shape is wrong (a missing, extra or oversized field included). */
export function parseSavedLines(v: unknown): SavedLinesRecord | null {
  if (!isObj(v) || v.v !== SAVED_COPY_VERSION || v.t !== 'saved-lines') return null;
  const keys = Object.keys(v);
  if (keys.length !== CLEAR_KEYS.length || !keys.every((k) => CLEAR_KEYS.includes(k))) return null;
  if (!Number.isSafeInteger(v.savedAtMs) || (v.savedAtMs as number) < 0) return null;
  const { salt, iv, ct } = v;
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES || !(iv instanceof Uint8Array) || iv.length !== IV_BYTES) return null;
  if (!(ct instanceof Uint8Array) || ct.length === 0 || ct.length > MAX_SEALED_BYTES) return null;
  // Each is its whole buffer: a small view over a large one would carry the rest of the buffer along in the store.
  if (![salt, iv, ct].every((b) => b.byteOffset === 0 && b.buffer.byteLength === b.length)) return null;
  return { v: SAVED_COPY_VERSION, t: 'saved-lines', savedAtMs: v.savedAtMs as number, salt, iv, ct };
}

/** Whether an entry written at `savedAtMs` may still be read at `nowMs` (decision 5; never one dated ahead). */
export const savedCopyFresh = (savedAtMs: number, nowMs: number): boolean => nowMs - savedAtMs <= SAVED_COPY_MAX_AGE_MS && savedAtMs - nowMs <= SAVED_COPY_CLOCK_LEEWAY_MS;

const aadOf = (b: SavedCopyBinding, savedAtMs: number): Bytes =>
  utf8(JSON.stringify([AAD_DOMAIN, SAVED_COPY_VERSION, b.signer, b.appId, b.scopeId, b.identityKey, b.parentOrigin, b.derivationVersion, toHex(b.ckdKeyHash), savedAtMs]));

/** The sealing key, from the identity's `sub` (its copy here is zeroed; the key is not extractable). */
async function sealKey(sub: string, salt: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  if (sub.length === 0) throw new Error('No identity');
  const ikm = utf8(sub);
  try {
    const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
    return await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: Uint8Array.from(salt), info: utf8(KEY_INFO) }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
  } finally {
    ikm.fill(0);
  }
}

const printOf = (printSalt: Uint8Array, what: 'path' | EarlyChain, value: string): Bytes => sha256(concatBytes(utf8(PRINT_DOMAIN), printSalt, utf8(what), Uint8Array.of(0), utf8(value)));

interface SealedLine {
  chain: EarlyChain;
  short: string;
  print: string;
}

/**
 * Seals a new entry for the addresses the key derived on `path`, or null when none of them is in its canonical form
 * (nothing is written). `sub` is the signed-in identity's, `binding.identityKey` its key.
 */
export async function sealSavedCopy(
  sub: string,
  binding: SavedCopyBinding,
  wallet: { path: string; addresses: Readonly<Partial<Record<EarlyChain, string>>> },
  nowMs: number,
): Promise<SavedLinesRecord | null> {
  const printSalt = randomBytes(PRINT_SALT_BYTES);
  const lines: SealedLine[] = [];
  for (const chain of EARLY_CHAINS) {
    const address = wallet.addresses[chain];
    if (!SAVED_COPY_CHAINS.includes(chain) || !isCanonicalAddress(chain, address)) continue;
    lines.push({ chain, short: shortWalletAddress(chain, address), print: toHex(printOf(printSalt, chain, address)) });
  }
  if (lines.length === 0) return null;
  const savedAtMs = Math.floor(nowMs);
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const plain = utf8(JSON.stringify({ pathPrint: toHex(printOf(printSalt, 'path', wallet.path)), printSalt: toHex(printSalt), lines }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadOf(binding, savedAtMs) }, await sealKey(sub, salt, 'encrypt'), plain));
  return { v: SAVED_COPY_VERSION, t: 'saved-lines', savedAtMs, salt, iv, ct };
}

/**
 * Opens a stored value with the signed-in identity's `sub`, or null: a shape that isn't an entry's, an entry older
 * than SAVED_COPY_MAX_AGE_MS (not even unsealed) or dated ahead, one that doesn't open under this `sub` and binding, or
 * one whose content isn't exactly lines and hashes. Never throws.
 */
export async function openSavedCopy(sub: string, binding: SavedCopyBinding, stored: unknown, nowMs: number): Promise<SavedCopy | null> {
  try {
    const r = parseSavedLines(stored);
    if (!r || !savedCopyFresh(r.savedAtMs, nowMs)) return null;
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Uint8Array.from(r.iv), additionalData: aadOf(binding, r.savedAtMs) }, await sealKey(sub, r.salt, 'decrypt'), Uint8Array.from(r.ct));
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
    if (!isObj(parsed) || Object.keys(parsed).length !== 3) return null;
    const { pathPrint, printSalt, lines } = parsed;
    if (typeof pathPrint !== 'string' || !HEX64.test(pathPrint) || typeof printSalt !== 'string' || !HEX64.test(printSalt) || !Array.isArray(lines)) return null;
    const sealed: SealedLine[] = [];
    for (const l of lines as unknown[]) {
      if (!isObj(l) || Object.keys(l).length !== 3 || typeof l.print !== 'string' || !HEX64.test(l.print)) return null;
      sealed.push({ chain: l.chain as EarlyChain, short: l.short as string, print: l.print });
    }
    const shown: EarlyLine[] = sealed.map((l) => ({ chain: l.chain, short: l.short }));
    // 1 to 3 distinct chains in the fixed order, each exactly a shortened form: nothing longer can ever be drawn.
    if (!isEarlyLines(shown, 1) || !shown.every((l) => SAVED_COPY_CHAINS.includes(l.chain))) return null;
    const saltBytes = fromHex(printSalt);
    const pathBytes = fromHex(pathPrint);
    const prints = new Map<EarlyChain, { short: string; print: Bytes }>(sealed.map((l) => [l.chain, { short: l.short, print: fromHex(l.print) }]));
    return Object.freeze({
      lines: Object.freeze(shown.map((l) => Object.freeze({ chain: l.chain, short: l.short }))),
      forPath: (path: string) => typeof path === 'string' && bytesEqual(printOf(saltBytes, 'path', path), pathBytes),
      matches: (chain: EarlyChain, address: string) => {
        const line = prints.get(chain);
        if (!line || !isCanonicalAddress(chain, address)) return false;
        return shortWalletAddress(chain, address) === line.short && bytesEqual(printOf(saltBytes, chain, address), line.print);
      },
    });
  } catch {
    return null;
  }
}

/** The vault's side of the store (vault.ts wires it). */
export interface SavedCopyHost {
  /** The vault's record store, or null (an app that keeps nothing on the device, or storage that could not be opened). */
  store(): RecordStore | null;
  /** Whether entries may be read and written now: the app keeps the wallet across reloads and storage works. */
  enabled(): boolean;
  signer: string;
  appId: string;
  scopeId: string;
  /** The partner page's origin, once the handshake pinned it. */
  parentOrigin(): string | null;
  derivationVersion: number;
  ckdKeyHash(): Uint8Array;
  /** The vault's server-corrected clock (ms). */
  now(): number;
}

/**
 * The saved copies of one app in this browser on this partner site. Every method may reject on a storage failure: the
 * callers treat that as "no copy" (a read), "not saved" (a write) or try once more (a sign-out's forgetting).
 */
export class SavedCopies {
  constructor(private readonly host: SavedCopyHost) {}

  private bindingOf(who: IdentityRef): SavedCopyBinding | null {
    const parentOrigin = this.host.parentOrigin();
    if (parentOrigin === null) return null;
    const { signer, appId, scopeId, derivationVersion } = this.host;
    return { signer, appId, scopeId, identityKey: identityKeyHex(scopeId, who.provider, who.sub), parentOrigin, derivationVersion, ckdKeyHash: this.host.ckdKeyHash() };
  }

  private keyOf(b: SavedCopyBinding): string {
    return savedLinesKey(b.signer, b.appId, b.scopeId, b.identityKey);
  }

  /**
   * The copy of `who` (an identity whose token the vault has just checked), or null. A stored value that is too old,
   * malformed or doesn't open for this identity, app, scope, site, signer and derivation is deleted (only that very
   * value: one another tab wrote meanwhile stays).
   */
  async read(who: IdentityRef): Promise<SavedCopy | null> {
    const store = this.host.store();
    const binding = this.bindingOf(who);
    if (!store || !binding || !this.host.enabled()) return null;
    const key = this.keyOf(binding);
    const stored = await store.get(key);
    if (stored === undefined || stored === null) return null;
    const copy = await openSavedCopy(who.sub, binding, stored, this.host.now());
    if (copy) return copy;
    const seen = parseSavedLines(stored);
    await store.deleteIf(key, (now) => (seen === null ? parseSavedLines(now) === null : sameEntry(now, seen))).catch(() => undefined);
    return null;
  }

  /**
   * Writes the copy of `who` from the addresses the key derived on `path` (after a full sign-in finished), then tidies:
   * expired entries of any app and malformed ones of this app go, and this app keeps at most
   * SAVED_COPY_MAX_IDENTITIES (the oldest go).
   * `live` is asked again just before the write: false (the session ended, a sign-out) writes nothing. True when
   * written.
   */
  async write(who: IdentityRef, path: string, addresses: Readonly<Partial<Record<EarlyChain, string>>>, live: () => boolean = () => true): Promise<boolean> {
    const store = this.host.store();
    const binding = this.bindingOf(who);
    if (!store || !binding || !this.host.enabled()) return false;
    const record = await sealSavedCopy(who.sub, binding, { path, addresses }, this.host.now());
    if (!record || !live()) return false;
    const key = this.keyOf(binding);
    await store.put(key, record);
    await this.tidy(store, key).catch(() => undefined);
    return true;
  }

  /** Deletes the copy of `who` (it disagreed with the key or with the on-chain check). */
  async drop(who: IdentityRef): Promise<void> {
    const store = this.host.store();
    const binding = this.bindingOf(who);
    if (!store || !binding) return;
    await store.delete(this.keyOf(binding));
  }

  /** Whether this browser holds any entry of this app on this site (nothing is opened). False without a store. */
  async any(): Promise<boolean> {
    const store = this.host.store();
    if (!store) return false;
    return (await store.list(savedLinesPrefix(this.host.signer, this.host.appId, this.host.scopeId))).length > 0;
  }

  /** Forgets every saved copy of this app in this browser on this site (a sign-out; decision 4). */
  async forgetAll(): Promise<void> {
    const store = this.host.store();
    if (!store) return;
    await store.deleteAll(savedLinesPrefix(this.host.signer, this.host.appId, this.host.scopeId));
  }

  /**
   * D996: forgets this app's saved copies written up to `ms` (a late "this device was signed out": the copies of the
   * session that was given up at `ms`, never one a later sign-in saved). One written in that very millisecond goes
   * too (a sign-in takes seconds: it cannot be a later one's). An entry that is not one goes too. Each only as it was
   * read (one written meanwhile stays).
   */
  async forgetUpTo(ms: number): Promise<void> {
    const store = this.host.store();
    if (!store) return;
    for (const { key, value } of await store.list(savedLinesPrefix(this.host.signer, this.host.appId, this.host.scopeId))) {
      const r = parseSavedLines(value);
      if (r && r.savedAtMs > ms) continue;
      await store.deleteIf(key, (v) => (r ? sameEntry(v, r) : parseSavedLines(v) === null));
    }
  }

  /**
   * Deletes the entries nothing may read any more: those older than SAVED_COPY_MAX_AGE_MS (or dated ahead), of any app
   * on this site, and malformed ones under this app's keys. Run when the vault opens its store, whether or not instant
   * sign-in is on, so "90 days" is when an entry is deleted (the next time the vault runs here after it), not only
   * when it stops being shown. Never caps the count (a write does). Never rejects for one entry's failure.
   */
  async sweep(): Promise<void> {
    const store = this.host.store();
    if (!store) return;
    await this.tidy(store, null, false);
  }

  /** `keep`: the entry just written (never deleted here; null: none). `cap`: also keep at most SAVED_COPY_MAX_IDENTITIES of this app. */
  private async tidy(store: RecordStore, keep: string | null, cap = true): Promise<void> {
    const now = this.host.now();
    const mine = savedLinesPrefix(this.host.signer, this.host.appId, this.host.scopeId);
    const kept: { key: string; savedAtMs: number }[] = [];
    for (const { key, value } of await store.list(SAVED_LINES_KEY_PREFIX)) {
      const r = parseSavedLines(value);
      // Only that very value goes (one another tab wrote meanwhile stays), and never the one just written.
      if (!r) {
        // Not an entry at all: only under this app's own keys (nothing else of the store is ever touched).
        if (key.startsWith(mine) && key !== keep) await store.deleteIf(key, (v) => parseSavedLines(v) === null).catch(() => undefined);
        continue;
      }
      if (!savedCopyFresh(r.savedAtMs, now)) {
        if (key !== keep) await store.deleteIf(key, (v) => sameEntry(v, r)).catch(() => undefined);
        continue;
      }
      if (key.startsWith(mine) && key !== keep) kept.push({ key, savedAtMs: r.savedAtMs });
    }
    if (!cap) return;
    // The one just written always stays; of the others, the newest SAVED_COPY_MAX_IDENTITIES - 1.
    kept.sort((a, b) => b.savedAtMs - a.savedAtMs);
    for (const old of kept.slice(Math.max(0, SAVED_COPY_MAX_IDENTITIES - 1))) await store.delete(old.key).catch(() => undefined);
  }
}

/** Whether `stored` is still the very entry `seen` was read as (the same nonce and date). */
function sameEntry(stored: unknown, seen: SavedLinesRecord): boolean {
  const now = parseSavedLines(stored);
  return now !== null && now.savedAtMs === seen.savedAtMs && bytesEqual(now.iv, seen.iv);
}
