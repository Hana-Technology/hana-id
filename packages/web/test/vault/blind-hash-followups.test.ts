// The blind-hash rule's follow-ups in the vault (D1147, amending D1145):
// 1. Solana and Sui messages follow it too: a message whose text (a Solana off-chain message's body, else the whole
//    message) is 32 bytes, or only a 32-byte hash in hex, is refused for every test app before any popup, and for a
//    live app unless its raw signing is `approval`; with it on, the message goes to the popup under its own kind and
//    is signed as before. Their own message rule's refusals come first.
// 2. A Stellar message that is exactly a 32-byte hash in canonical standard base64 (44 characters ending in "=") is
//    caught too; near misses are not.
// 3. With raw signing off, a raw request or a blind hash message is refused before a dormant session wakes: no unlock,
//    no key, no popup. Raw signing's setting is confirmed (fresh) before the wake too.
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  HASH_MESSAGE_OFF_RULE,
  type PortRequest,
  SOLANA_SDK_MIN,
  SUI_SDK_MIN,
  type SignMethod,
  TEST_APP_HASH_RULE,
  base64Decode,
  base64Encode,
  chainAddress,
  encodeSolanaOffchainMessageV1,
  extractPrk,
  isBlindHashRequest,
  isStellarHashMessage,
  parsePortRequest,
  parseSolanaAddress,
  sha256,
  suiAddress,
  suiPersonalMessageSigningDigest,
  toHex,
  utf8,
} from '@hana-id/core';
import { base58 } from '@scure/base';
import type { HanaEnv } from '../../src/hana-env.ts';
import { type SignRequest, approvalSubject } from '../../src/vault/signing.ts';
import { VaultError } from '../../src/vault/errors.ts';
import { Browser, ENV, type Google, HOUR, SOLANA_RPC, SOLANA_RPC_FALLBACK, SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK, type Tab, answer, apiError, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { PASSPHRASE, payment, stellarMessageSignedBy, stellarTx, stellarTxSignedBy } from './chains.ts';
import { POLICY_FRESH_MS } from '../../src/vault/vault.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const LIVE = 'pk_live_1111111111111111111111';
const HASH = sha256(utf8('a hash a verifier ties to an action'));
const HASH_HEX = toHex(HASH);
const HASH_B64 = base64Encode(HASH);
const READABLE_32 = 'Sign in to Partner App, please.!';
const hex0x = (b: Uint8Array): `0x${string}` => `0x${toHex(b)}`;
const m64 = (bytes: Uint8Array) => ({ message: base64Encode(bytes) });

const SOLANA_ENV: HanaEnv = Object.freeze({ ...ENV, solana: { network: 'devnet' as const, rpc: SOLANA_RPC, rpcFallback: SOLANA_RPC_FALLBACK } });
const SUI_ENV: HanaEnv = Object.freeze({ ...ENV, sui: { network: 'testnet' as const, graphql: SUI_GRAPHQL, graphqlFallback: SUI_GRAPHQL_FALLBACK } });

interface Session {
  t: Tab;
  a: { stellar: string; evm: string; solana?: string; sui?: string };
}

type Chain = 'solana' | 'sui' | 'stellar';
async function session(chain: Chain, o: { live?: 'off' | 'approval'; idle?: true } = {}): Promise<Session> {
  const browser = new Browser();
  if (o.live || o.idle) browser.backend.serverNow = () => browser.timers.now;
  const settings = { ...(o.live ? { rawSign: o.live } : {}), ...(o.idle ? { idleTtlMs: 12 * HOUR } : {}) };
  const config = makeConfig({ ...(o.live ? { publishableKey: LIVE } : {}), settings });
  const chainOpts = chain === 'solana' ? { env: SOLANA_ENV, sdk: SOLANA_SDK_MIN } : chain === 'sui' ? { env: SUI_ENV, sdk: SUI_SDK_MIN } : {};
  const t = await readyTab(browser, { googleJwk: g.jwk, config, ...chainOpts });
  tabs.push(t);
  const { reply } = await login(t, g);
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  return { t, a: (reply.result as { addresses: Session['a'] }).addresses };
}

const pending = (t: Tab): number => (t.vault as unknown as { approvals: { pending: number } }).approvals.pending;
const approveWindows = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));
const appReads = (s: Session) => s.t.browser.backend.count('/v1/app');
const unlocks = (s: Session) => s.t.browser.backend.count('/v1/vault/unlock');
const prkOf = (t: Tab): Uint8Array | undefined => (t.vault as unknown as { session: { prk: Uint8Array } | null }).session?.prk;
const dormantOf = (t: Tab) => (t.vault as unknown as { dormant: unknown }).dormant;

async function nothingShown(s: Session): Promise<void> {
  await sleepReal(20);
  expect(s.t.launcher.label).toBeNull();
  expect(approveWindows(s.t)).toHaveLength(0);
  expect(pending(s.t)).toBe(0);
}

async function approved(s: Session, method: string, params: unknown) {
  const reply = s.t.request(method, params);
  await waitLauncher(s.t, 'Review in Journear Passport');
  const popup = openApproval(s.t);
  const m = await popup.next('hana:approve-request');
  answer(s.t, popup, m, true);
  const r = await reply;
  popup.closed = true;
  return { m, reply: r };
}

const solanaVerifies = (r: { address: string; signature: string }, bytes: Uint8Array, address: string) =>
  r.address === address && ed25519.verify(base58.decode(r.signature), bytes, parseSolanaAddress(address));
const suiVerifies = (r: { address: string; signature: string }, bytes: Uint8Array, address: string) => {
  const serialized = base64Decode(r.signature);
  const pk = serialized.subarray(65);
  return r.address === address && serialized[0] === 0 && suiAddress(pk) === address && ed25519.verify(serialized.subarray(1, 65), suiPersonalMessageSigningDigest(bytes), pk);
};

/** The Solana and Sui message texts the rule catches (each is all of the message, or a Solana off-chain body). */
const HASH_TEXTS: [string, string][] = [
  ['32 readable characters', READABLE_32],
  ['the hash’s hex with 0x', `0x${HASH_HEX}`],
  ['the hash’s hex in upper case without 0x, a newline after it', `${HASH_HEX.toUpperCase()}\n`],
  ['the hash in base58', base58.encode(HASH)],
  ['a bare Solana address (32 bytes in base58)', base58.encode(new Uint8Array(32).fill(0xff))],
];
const solanaHashes = (me: string): [string, Uint8Array][] => [
  ...HASH_TEXTS.map(([n, text]): [string, Uint8Array] => [n, utf8(text)]),
  ['an off-chain message whose body is the hash’s hex', encodeSolanaOffchainMessageV1([parseSolanaAddress(me)], HASH_HEX)],
  ['an off-chain message whose body is 32 readable characters', encodeSolanaOffchainMessageV1([parseSolanaAddress(me)], READABLE_32)],
];
const suiHashes = (): [string, Uint8Array][] => HASH_TEXTS.map(([n, text]) => [n, utf8(text)]);

describe('Solana messages (solana_signMessage)', () => {
  it('a test app: every blind hash is refused at once (the approved words), with no popup and no API read, even with raw signing on', async () => {
    const s = await session('solana');
    const reads = appReads(s);
    for (const [name, bytes] of solanaHashes(s.a.solana as string)) {
      const reply = await s.t.request('solana_signMessage', m64(bytes));
      expect(reply.error, name).toEqual({ code: 4100, message: TEST_APP_HASH_RULE, data: { reason: 'hash_message_not_allowed_for_test_apps' } });
    }
    expect(appReads(s)).toBe(reads);
    await nothingShown(s);
  });

  it('a live app with raw signing off: refused (hash_message_off), with no popup', async () => {
    const s = await session('solana', { live: 'off' });
    for (const [name, bytes] of solanaHashes(s.a.solana as string)) {
      const reply = await s.t.request('solana_signMessage', m64(bytes));
      expect(reply.error, name).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } });
    }
    await nothingShown(s);
  });

  it('a live app with raw signing `approval`: the popup gets a solana_message, and the signature is over the very bytes', async () => {
    const s = await session('solana', { live: 'approval' });
    for (const [name, bytes] of solanaHashes(s.a.solana as string)) {
      const { m, reply } = await approved(s, 'solana_signMessage', m64(bytes));
      expect(m.kind, name).toBe('solana_message');
      expect(Buffer.from(m.bytes as Uint8Array).equals(Buffer.from(bytes)), name).toBe(true);
      expect(solanaVerifies(reply.result as { address: string; signature: string }, bytes, s.a.solana as string), name).toBe(true);
    }
  });

  it('a message that isn’t a hash still signs for a test app (31 and 33 characters, a sentence holding a hash)', async () => {
    const s = await session('solana');
    for (const text of [READABLE_32.slice(0, 31), `${READABLE_32}!`, `Sign this: 0x${HASH_HEX}`]) {
      const { m, reply } = await approved(s, 'solana_signMessage', m64(utf8(text)));
      expect(m.kind).toBe('solana_message');
      expect(solanaVerifies(reply.result as { address: string; signature: string }, utf8(text), s.a.solana as string)).toBe(true);
    }
  });
});

describe('Sui messages (sui_signPersonalMessage)', () => {
  it('a test app: every blind hash is refused at once (the approved words), with no popup and no API read', async () => {
    const s = await session('sui');
    const reads = appReads(s);
    for (const [name, bytes] of suiHashes()) {
      const reply = await s.t.request('sui_signPersonalMessage', m64(bytes));
      expect(reply.error, name).toEqual({ code: 4100, message: TEST_APP_HASH_RULE, data: { reason: 'hash_message_not_allowed_for_test_apps' } });
    }
    expect(appReads(s)).toBe(reads);
    await nothingShown(s);
  });

  it('a live app with raw signing off: refused (hash_message_off), with no popup', async () => {
    const s = await session('sui', { live: 'off' });
    for (const [name, bytes] of suiHashes()) {
      const reply = await s.t.request('sui_signPersonalMessage', m64(bytes));
      expect(reply.error, name).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } });
    }
    await nothingShown(s);
  });

  it('a live app with raw signing `approval`: the popup gets a sui_message, signed under the personal-message intent', async () => {
    const s = await session('sui', { live: 'approval' });
    for (const [name, bytes] of suiHashes()) {
      const { m, reply } = await approved(s, 'sui_signPersonalMessage', m64(bytes));
      expect(m.kind, name).toBe('sui_message');
      expect(suiVerifies(reply.result as { address: string; signature: string }, bytes, s.a.sui as string), name).toBe(true);
    }
  });

  it('a message that isn’t a hash still signs for a test app', async () => {
    const s = await session('sui');
    const { m, reply } = await approved(s, 'sui_signPersonalMessage', m64(utf8(`${READABLE_32}!`)));
    expect(m.kind).toBe('sui_message');
    expect(suiVerifies(reply.result as { address: string; signature: string }, utf8(`${READABLE_32}!`), s.a.sui as string)).toBe(true);
  });
});

// The rule itself, called directly.
const prk = () => extractPrk(Uint8Array.from([...sha256(utf8('b1')), ...sha256(utf8('b2')).slice(0, 16)]));
const ADDRESSES = { stellar: chainAddress(prk(), 'stellar'), evm: chainAddress(prk(), 'evm'), near: chainAddress(prk(), 'near'), solana: chainAddress(prk(), 'solana'), sui: chainAddress(prk(), 'sui') };
const req = (method: SignMethod, params: unknown): SignRequest => {
  const r = parsePortRequest({ v: 1, id: 'r1', method, params });
  if (!r) throw new Error(`bad request ${method}`);
  return r as Extract<PortRequest, { method: SignMethod }>;
};
const refusal = (f: () => unknown): Record<string, unknown> | undefined => {
  try {
    f();
  } catch (e) {
    if (e instanceof VaultError) return { code: e.code, message: e.message, ...(e.data as object) };
    throw e;
  }
  return undefined;
};
const TEST = { rawSign: 'off' as const, testApp: true };
const TEST_ON = { rawSign: 'approval' as const, testApp: true };
const LIVE_OFF = { rawSign: 'off' as const, testApp: false };
const LIVE_ON = { rawSign: 'approval' as const, testApp: false };
const TEST_REFUSAL = { code: 4100, message: TEST_APP_HASH_RULE, reason: 'hash_message_not_allowed_for_test_apps' };
const OFF_REFUSAL = { code: 4100, message: HASH_MESSAGE_OFF_RULE, reason: 'hash_message_off' };

describe('approvalSubject: Solana and Sui', () => {
  const solana = (bytes: Uint8Array) => req('solana_signMessage', m64(bytes));
  const sui = (bytes: Uint8Array) => req('sui_signPersonalMessage', m64(bytes));

  it('each blind hash: the test app’s refusal (raw signing on or off), the live app’s with it off, a subject with it on', () => {
    const cases: [string, SignRequest, string][] = [
      ...solanaHashes(ADDRESSES.solana).map(([n, b]): [string, SignRequest, string] => [`Solana, ${n}`, solana(b), 'solana_message']),
      ...suiHashes().map(([n, b]): [string, SignRequest, string] => [`Sui, ${n}`, sui(b), 'sui_message']),
    ];
    for (const [name, r, kind] of cases) {
      expect(isBlindHashRequest(r), name).toBe(true);
      for (const rules of [TEST, TEST_ON]) expect(refusal(() => approvalSubject(r, ADDRESSES, rules)), name).toEqual(TEST_REFUSAL);
      expect(refusal(() => approvalSubject(r, ADDRESSES, LIVE_OFF)), name).toEqual(OFF_REFUSAL);
      expect(approvalSubject(r, ADDRESSES, LIVE_ON).kind, name).toBe(kind);
    }
  });

  it('their own message rule refuses first: 32 bytes that aren’t text, a reserved 32-character text, an off-chain hash others must sign', () => {
    const other = new Uint8Array(32).fill(7);
    const reserved = utf8('hana-id/a-reserved-domain-32-ch!');
    expect(reserved).toHaveLength(32);
    const cases: [SignRequest, string][] = [
      [solana(HASH), 'solana_message_not_text'],
      [sui(HASH), 'sui_message_not_text'],
      [solana(reserved), 'solana_message_reserved'],
      [sui(reserved), 'sui_message_reserved'],
      [solana(encodeSolanaOffchainMessageV1([parseSolanaAddress(ADDRESSES.solana), other], HASH_HEX)), 'solana_offchain_other_signers'],
    ];
    for (const [r, reason] of cases) for (const rules of [TEST, LIVE_OFF, LIVE_ON]) expect(refusal(() => approvalSubject(r, ADDRESSES, rules))).toMatchObject({ reason });
  });

  it('messages that aren’t hashes are untouched for a test app: 31 and 33 characters, a sentence holding a hash, an off-chain body of 33', () => {
    const texts = [READABLE_32.slice(0, 31), `${READABLE_32}!`, `Sign this: 0x${HASH_HEX}`, `0x${HASH_HEX}0`];
    for (const text of texts) {
      expect(approvalSubject(solana(utf8(text)), ADDRESSES, TEST).kind, text).toBe('solana_message');
      expect(approvalSubject(sui(utf8(text)), ADDRESSES, TEST).kind, text).toBe('sui_message');
    }
    expect(approvalSubject(solana(encodeSolanaOffchainMessageV1([parseSolanaAddress(ADDRESSES.solana)], `${READABLE_32}!`)), ADDRESSES, TEST).kind).toBe('solana_message');
  });
});

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Base64 near misses: none is caught (each is a readable Stellar message for a test app). */
const B64_NEAR_MISSES: [string, string][] = [
  ['43 characters (the padding dropped)', HASH_B64.slice(0, 43)],
  ['45 characters (one more "=")', `${HASH_B64}=`],
  ['the URL-safe alphabet', base64Encode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 0xfb : i === 1 ? 0xff : i))).replace(/\+/g, '-').replace(/\//g, '_')],
  ['the URL-safe alphabet with no padding', base64Encode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 0xfb : i === 1 ? 0xff : i))).replace(/\+/g, '-').replace(/\//g, '_').slice(0, 43)],
  ['31 bytes ("==")', base64Encode(HASH.subarray(0, 31))],
  ['33 bytes (no padding, 44 characters)', base64Encode(Uint8Array.from([...HASH, 1]))],
  ['a non-canonical last character (its unused bits set: it decodes to the same 32 bytes)', `${HASH_B64.slice(0, 42)}${B64[B64.indexOf(HASH_B64[42] as string) | 1]}=`],
  ['a padding character inside', `${HASH_B64.slice(0, 20)}=${HASH_B64.slice(21)}`],
  ['a space before', ` ${HASH_B64}`],
  ['a newline after', `${HASH_B64}\n`],
  ['a space inside', `${HASH_B64.slice(0, 22)} ${HASH_B64.slice(22)}`],
];

describe('Stellar: a 32-byte hash in canonical base64', () => {
  it('the fixtures are what they say', () => {
    expect(HASH_B64).toHaveLength(44);
    expect(HASH_B64.endsWith('=')).toBe(true);
    expect(base64Decode(HASH_B64)).toHaveLength(32);
    const urlSafe = B64_NEAR_MISSES[2]![1];
    expect(urlSafe).toHaveLength(44);
    expect(/[-_]/.test(urlSafe)).toBe(true);
    expect(B64_NEAR_MISSES[4]![1]).toHaveLength(44);
    expect(B64_NEAR_MISSES[5]![1]).toHaveLength(44);
    expect(B64_NEAR_MISSES[6]![1]).not.toBe(HASH_B64);
  });

  it('caught, for any 32 bytes (every last character a canonical encoding can end in)', () => {
    for (let i = 0; i < 64; i++) {
      const bytes = sha256(utf8(`hash ${i}`));
      bytes[31] = i;
      expect(isStellarHashMessage(utf8(base64Encode(bytes))), base64Encode(bytes)).toBe(true);
    }
  });

  it('as a request: the test app’s refusal, the live app’s with raw signing off, a subject with it on; the text, or its bytes', () => {
    for (const message of [HASH_B64, utf8(HASH_B64)]) {
      const r = req('stellar_signMessage', { message });
      expect(refusal(() => approvalSubject(r, ADDRESSES, TEST))).toEqual(TEST_REFUSAL);
      expect(refusal(() => approvalSubject(r, ADDRESSES, LIVE_OFF))).toEqual(OFF_REFUSAL);
      expect(approvalSubject(r, ADDRESSES, LIVE_ON).kind).toBe('stellar_message');
    }
  });

  it.each(B64_NEAR_MISSES)('near miss, not caught: %s', (_, text) => {
    expect(isStellarHashMessage(utf8(text))).toBe(false);
    expect(approvalSubject(req('stellar_signMessage', { message: text }), ADDRESSES, TEST).kind).toBe('stellar_message');
  });

  it('only Stellar reads base64: the same text as personal_sign, or as a Solana or Sui message, is not a hash (44 bytes)', () => {
    expect(approvalSubject(req('personal_sign', [hex0x(utf8(HASH_B64)), ADDRESSES.evm]), ADDRESSES, TEST).kind).toBe('personal_sign');
    expect(approvalSubject(req('solana_signMessage', m64(utf8(HASH_B64))), ADDRESSES, TEST).kind).toBe('solana_message');
    expect(approvalSubject(req('sui_signPersonalMessage', m64(utf8(HASH_B64))), ADDRESSES, TEST).kind).toBe('sui_message');
  });

  it('in the vault: a test app is refused with no popup; a live app with raw signing on signs SEP-53 over the text', async () => {
    const t = await session('stellar');
    expect((await t.t.request('stellar_signMessage', { message: HASH_B64 })).error).toEqual({ code: 4100, message: TEST_APP_HASH_RULE, data: { reason: 'hash_message_not_allowed_for_test_apps' } });
    await nothingShown(t);
    const s = await session('stellar', { live: 'approval' });
    const { m, reply } = await approved(s, 'stellar_signMessage', { message: HASH_B64 });
    expect(m.kind).toBe('stellar_message');
    expect(stellarMessageSignedBy(HASH_B64, (reply.result as { signedMessage: string }).signedMessage, s.a.stellar)).toBe(true);
  });
});

describe('raw signing off: refused before a dormant session wakes', () => {
  const IDLE = 2 * HOUR;
  /** Logged in, then idle past the in-memory limit: the key is gone and the session is dormant. */
  async function dormant(chain: Chain, rawSign: 'off' | 'approval'): Promise<Session> {
    const s = await session(chain, { live: rawSign, idle: true });
    s.t.browser.timers.advance(IDLE);
    expect(prkOf(s.t)).toBeUndefined();
    expect(dormantOf(s.t)).not.toBeNull();
    return s;
  }
  /** The request was refused with no unlock asked, no key in memory and nothing shown; the session is still dormant. */
  async function noWake(s: Session, before: number): Promise<void> {
    expect(unlocks(s)).toBe(before);
    expect(prkOf(s.t)).toBeUndefined();
    expect(dormantOf(s.t)).not.toBeNull();
    await nothingShown(s);
  }

  it('a raw request and every blind hash (EVM, Stellar, its base64, Solana, Sui) from a live app with raw signing off: no unlock, no key, no popup', async () => {
    const s = await dormant('stellar', 'off');
    const before = unlocks(s);
    const raw = await s.t.request('hana_signRaw', { chain: 'evm', digest: HASH });
    expect(raw.error).toEqual({ code: 4100, message: 'Raw signing is off for this app', data: { reason: 'raw_sign_off' } });
    for (const [method, params] of [
      ['personal_sign', [hex0x(HASH), s.a.evm]],
      ['stellar_signMessage', { message: HASH }],
      ['stellar_signMessage', { message: HASH_B64 }],
    ] as const) {
      expect((await s.t.request(method, params)).error, `${method} ${JSON.stringify(params)}`).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } });
    }
    await noWake(s, before);
    // The same session still wakes for a request that needs no raw signing.
    const { reply } = await approved(s, 'stellar_signMessage', { message: 'not a hash at all' });
    expect(reply.error).toBeUndefined();
    expect(unlocks(s)).toBe(before + 1);
  });

  it('Solana and Sui blind hashes, the same', async () => {
    for (const chain of ['solana', 'sui'] as const) {
      const s = await dormant(chain, 'off');
      const before = unlocks(s);
      const method = chain === 'solana' ? 'solana_signMessage' : 'sui_signPersonalMessage';
      expect((await s.t.request(method, m64(utf8(`0x${HASH_HEX}`)))).error, chain).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } });
      await noWake(s, before);
    }
  });

  it('on as the tab last knew it but switched off since: the setting is re-read first, and the refusal still comes before any wake', async () => {
    const s = await dormant('stellar', 'approval');
    s.t.browser.backend.rawSign = 'off';
    const before = unlocks(s);
    const reads = appReads(s);
    expect((await s.t.request('personal_sign', [hex0x(HASH), s.a.evm])).error).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } });
    expect(appReads(s)).toBe(reads + 1);
    expect((await s.t.request('hana_signRaw', { chain: 'evm', digest: HASH })).error?.data).toEqual({ reason: 'raw_sign_off' });
    await noWake(s, before);
  });

  it('a re-read that fails refuses before any wake too (fails closed)', async () => {
    const s = await dormant('stellar', 'approval');
    s.t.browser.backend.overrides.set('/v1/app', () => apiError(503, 'config_unavailable'));
    const before = unlocks(s);
    const reply = await s.t.request('personal_sign', [hex0x(HASH), s.a.evm]);
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'raw_sign_unconfirmed' } });
    await noWake(s, before);
  });

  it('confirmed on before the wake, switched off while it wakes: sign() re-reads the setting once the check is 10 s old, and refuses', async () => {
    const s = await dormant('stellar', 'approval');
    const before = unlocks(s);
    const reads = appReads(s);
    // The unlock (the wake) takes the clock past POLICY_FRESH_MS, and raw signing is switched off meanwhile.
    s.t.browser.backend.overrides.set('/v1/vault/unlock', () => {
      s.t.browser.backend.overrides.delete('/v1/vault/unlock');
      s.t.browser.backend.rawSign = 'off';
      s.t.browser.timers.now += POLICY_FRESH_MS;
      return undefined;
    });
    const reply = await s.t.request('stellar_signMessage', { message: HASH_B64 });
    expect(reply.error).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } });
    // It woke (refuseEarly's read said on), then sign() read again and found it off: two reads, no window.
    expect(unlocks(s)).toBe(before + 1);
    expect(appReads(s)).toBe(reads + 2);
    await nothingShown(s);
  });

  it('a request that needs no raw signing skips the pre-wake read: with GET /v1/app failing and the setting stale, a transaction still wakes and signs', async () => {
    const s = await dormant('stellar', 'approval');
    s.t.browser.backend.overrides.set('/v1/app', () => apiError(503, 'config_unavailable'));
    const before = unlocks(s);
    const reads = appReads(s);
    const xdr = stellarTx(s.a.stellar, [payment()]);
    const { reply } = await approved(s, 'stellar_signTransaction', { xdr, networkPassphrase: PASSPHRASE });
    expect(reply.error).toBeUndefined();
    expect(stellarTxSignedBy((reply.result as { signedTxXdr: string }).signedTxXdr, s.a.stellar)).toBe(true);
    expect(unlocks(s)).toBe(before + 1);
    expect(appReads(s)).toBe(reads);
  });

  it('with raw signing on (confirmed), a blind hash wakes the session as before, reads the setting once, and is signed after approval', async () => {
    const s = await dormant('stellar', 'approval');
    const before = unlocks(s);
    const reads = appReads(s);
    const { m, reply } = await approved(s, 'stellar_signMessage', { message: HASH_B64 });
    expect(m.kind).toBe('stellar_message');
    expect(stellarMessageSignedBy(HASH_B64, (reply.result as { signedMessage: string }).signedMessage, s.a.stellar)).toBe(true);
    expect(unlocks(s)).toBe(before + 1);
    // One read, before the wake; sign() reuses it while it is fresh.
    expect(appReads(s)).toBe(reads + 1);
  });
});
