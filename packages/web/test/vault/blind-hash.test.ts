// The stricter rule for blind message signatures in the vault: a personal_sign or stellar_signMessage whose message is
// a blind hash (32 bytes, or text that is only a 32-byte hash in hex) follows the raw-signing rule. Every test app is
// refused (the real-money demo on or off) before any popup, with no API read; a live app is refused unless its raw
// signing is `approval`, re-read before the request as raw signing is; with it on, the request goes to the approval
// popup, is never auto-approved, and the signature is personal_sign's (or SEP-53's) of the very bytes.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  HASH_MESSAGE_OFF_RULE,
  type PortRequest,
  type SignMethod,
  TEST_APP_HASH_RULE,
  base64Decode,
  base64Encode,
  chainAddress,
  extractPrk,
  parsePortRequest,
  personalSign,
  sha256,
  toHex,
  utf8,
} from '@hana-id/core';
import { withChainKey } from '@hana-id/core/derivation';
import { fixedMainnetDemoPrices } from '@hana-id/core/mainnet-demo';
import { sep53MessageHash, signStellarMessage, verifyStellarSignature } from '@hana-id/core/signers/stellar';
import { POLICY_FRESH_MS } from '../../src/vault/vault.ts';
import { type SignRequest, approvalSubject, signRequest } from '../../src/vault/signing.ts';
import { VaultError } from '../../src/vault/errors.ts';
import { Browser, type Google, type Tab, answer, apiError, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { personalSigner, stellarMessageSignedBy } from './chains.ts';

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
const READABLE_32 = 'Sign in to Partner App, please.!';
const hex0x = (b: Uint8Array): `0x${string}` => `0x${toHex(b)}`;

interface Session {
  t: Tab;
  stellar: string;
  evm: string;
}

async function session(o: { config?: Parameters<typeof makeConfig>[0]; demo?: boolean; serverClock?: boolean } = {}): Promise<Session> {
  const browser = new Browser();
  if (o.serverClock) browser.backend.serverNow = () => browser.timers.now;
  if (o.demo) browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, config: makeConfig(o.config ?? {}) });
  tabs.push(t);
  const { reply } = await login(t, g);
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const a = (reply.result as { addresses: { stellar: string; evm: string } }).addresses;
  return { t, ...a };
}

const live = (rawSign: 'off' | 'approval') => ({ config: { publishableKey: LIVE, settings: { rawSign } }, serverClock: true });
const pending = (t: Tab): number => (t.vault as unknown as { approvals: { pending: number } }).approvals.pending;
const approveWindows = (t: Tab) => t.opened.filter((w) => w.url.endsWith('/approve'));
const appReads = (s: Session) => s.t.browser.backend.count('/v1/app');

/** Nothing was shown and nothing waits: no launcher, no approval window, no request queued. */
async function nothingShown(s: Session): Promise<void> {
  await sleepReal(20);
  expect(s.t.launcher.label).toBeNull();
  expect(approveWindows(s.t)).toHaveLength(0);
  expect(pending(s.t)).toBe(0);
}

/** Sends each request in turn, shows it in one approval popup and answers Approve; the popup's messages and the replies. */
async function approveEach(s: Session, requests: readonly (readonly [string, unknown])[]) {
  let popup: ReturnType<typeof openApproval> | null = null;
  const out: { m: Record<string, unknown>; reply: Awaited<ReturnType<Tab['request']>> }[] = [];
  for (const [i, [method, params]] of requests.entries()) {
    const reply = s.t.request(method, params);
    if (!popup) {
      await waitLauncher(s.t, 'Review in Journear Passport');
      popup = openApproval(s.t);
    }
    const m = await popup.next('hana:approve-request', i);
    answer(s.t, popup, m, true);
    out.push({ m, reply: await reply });
  }
  return out;
}

/** Every blind hash form the rule catches, as a request on the port. */
const HASH_REQUESTS = (s: Session): [string, string, unknown][] => [
  ['personal_sign, 32 bytes', 'personal_sign', [hex0x(HASH), s.evm]],
  ['personal_sign, 32 bytes in upper-case hex', 'personal_sign', [`0x${HASH_HEX.toUpperCase()}`, s.evm]],
  ['personal_sign, 32 readable characters', 'personal_sign', [hex0x(utf8(READABLE_32)), s.evm]],
  ['personal_sign, the hash’s hex as UTF-8 text with 0x', 'personal_sign', [hex0x(utf8(`0x${HASH_HEX}`)), s.evm]],
  ['personal_sign, the hash’s hex as text without 0x, upper case, a newline after it', 'personal_sign', [hex0x(utf8(`${HASH_HEX.toUpperCase()}\n`)), s.evm]],
  ['stellar_signMessage, 32 bytes', 'stellar_signMessage', { message: HASH }],
  ['stellar_signMessage, a 32-character string', 'stellar_signMessage', { message: READABLE_32 }],
  ['stellar_signMessage, the hash’s hex as a string', 'stellar_signMessage', { message: `0x${HASH_HEX}`, address: s.stellar }],
];

/** Readable messages that aren't hashes: 31 and 33 bytes, and a sentence that holds a hash. */
const NOT_HASHES = ['Sign in to Partner App, please.', 'Sign in to Partner App, please.!!', `Sign this: 0x${HASH_HEX}`];

describe('a test app (pk_test_)', () => {
  it('is refused every blind hash at once (4100, the approved words), with no popup, no API read and nothing queued, even with raw signing on', async () => {
    const s = await session({ config: { settings: { rawSign: 'approval' } } });
    const reads = appReads(s);
    for (const [name, method, params] of HASH_REQUESTS(s)) {
      const reply = await s.t.request(method, params);
      expect(reply.error, name).toEqual({ code: 4100, message: TEST_APP_HASH_RULE, data: { reason: 'hash_message_not_allowed_for_test_apps' } });
    }
    expect(appReads(s)).toBe(reads);
    await nothingShown(s);
  });

  it('is refused with the real-money demo on, too', async () => {
    const s = await session({ demo: true });
    for (const [name, method, params] of HASH_REQUESTS(s)) {
      const reply = await s.t.request(method, params);
      expect(reply.error, name).toEqual({ code: 4100, message: TEST_APP_HASH_RULE, data: { reason: 'hash_message_not_allowed_for_test_apps' } });
    }
    await nothingShown(s);
  });

  it('still signs readable messages that aren’t hashes, EVM and Stellar (no regression)', async () => {
    const s = await session();
    const requests = NOT_HASHES.flatMap((text) => [['personal_sign', [hex0x(utf8(text)), s.evm]], ['stellar_signMessage', { message: text }]] as const);
    const done = await approveEach(s, requests);
    for (const [i, { m, reply }] of done.entries()) {
      const text = NOT_HASHES[Math.floor(i / 2)] as string;
      if (i % 2 === 0) {
        expect(m.kind).toBe('personal_sign');
        expect(personalSigner(hex0x(utf8(text)), reply.result as string)).toBe(s.evm);
      } else {
        expect(m.kind).toBe('stellar_message');
        expect(stellarMessageSignedBy(text, (reply.result as { signedMessage: string }).signedMessage, s.stellar)).toBe(true);
      }
    }
  });
});

describe('a live app (pk_live_)', () => {
  it('with raw signing off (the default): every blind hash is 4100 hash_message_off, with no popup', async () => {
    const s = await session(live('off'));
    for (const [name, method, params] of HASH_REQUESTS(s)) {
      const reply = await s.t.request(method, params);
      expect(reply.error, name).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } });
    }
    await nothingShown(s);
  });

  it('with raw signing off: a message that isn’t a hash still goes to the popup and is signed', async () => {
    const s = await session(live('off'));
    const [one] = await approveEach(s, [['personal_sign', [hex0x(utf8(NOT_HASHES[0] as string)), s.evm]]]);
    expect(personalSigner(hex0x(utf8(NOT_HASHES[0] as string)), one?.reply.result as string)).toBe(s.evm);
  });

  it('with raw signing `approval`: the popup gets the message’s own kind, and the signature is personal_sign’s (SEP-53’s) of the very bytes', async () => {
    const s = await session(live('approval'));
    const asText = hex0x(utf8(`0x${HASH_HEX}`));
    const done = await approveEach(s, [
      ['personal_sign', [hex0x(HASH), s.evm]],
      ['personal_sign', [asText, s.evm]],
      ['stellar_signMessage', { message: HASH }],
      ['stellar_signMessage', { message: READABLE_32 }],
    ]);
    expect(done.map((d) => d.m.kind)).toEqual(['personal_sign', 'personal_sign', 'stellar_message', 'stellar_message']);
    expect(Buffer.from(done[0]!.m.bytes as Uint8Array).equals(Buffer.from(HASH))).toBe(true);
    expect(personalSigner(hex0x(HASH), done[0]!.reply.result as string)).toBe(s.evm);
    expect(personalSigner(asText, done[1]!.reply.result as string)).toBe(s.evm);
    const stellarSig = (i: number) => (done[i]!.reply.result as { signedMessage: string }).signedMessage;
    expect(stellarMessageSignedBy(READABLE_32, stellarSig(3), s.stellar)).toBe(true);
    expect(verifyStellarSignature(s.stellar, sep53MessageHash(HASH), base64Decode(stellarSig(2)))).toBe(true);
  });

  it("'off' takes effect in an open tab: a blind hash re-reads GET /v1/app once the last check is 10 s old, as raw signing does", async () => {
    const s = await session(live('approval'));
    s.t.browser.backend.rawSign = 'off';
    s.t.browser.timers.advance(POLICY_FRESH_MS);
    const before = appReads(s);
    const reply = await s.t.request('personal_sign', [hex0x(HASH), s.evm]);
    expect(reply.error).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, data: { reason: 'hash_message_off' } });
    expect(appReads(s)).toBe(before + 1);
    await nothingShown(s);
    // It stays off in this tab even if the API serves 'approval' again (enabling waits for a reload), for Stellar too.
    s.t.browser.backend.rawSign = 'approval';
    s.t.browser.timers.advance(POLICY_FRESH_MS);
    expect((await s.t.request('stellar_signMessage', { message: HASH })).error?.data).toEqual({ reason: 'hash_message_off' });
  });

  it('a check younger than 10 s is reused; a message that isn’t a hash never reads the setting', async () => {
    const s = await session(live('approval'));
    const before = appReads(s);
    await approveEach(s, [
      ['personal_sign', [hex0x(HASH), s.evm]],
      ['personal_sign', [hex0x(utf8(NOT_HASHES[0] as string)), s.evm]],
    ]);
    expect(appReads(s)).toBe(before);
  });

  it('refuses when the re-read fails (fails closed, as raw signing)', async () => {
    const s = await session(live('approval'));
    s.t.browser.backend.overrides.set('/v1/app', () => apiError(503, 'config_unavailable'));
    s.t.browser.timers.advance(POLICY_FRESH_MS);
    const reply = await s.t.request('personal_sign', [hex0x(HASH), s.evm]);
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'raw_sign_unconfirmed' } });
    await nothingShown(s);
  });
});

// The rule itself, called directly (vault/signing.ts): every chain kind that reaches message signing.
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
const TEST_DEMO = { rawSign: 'approval' as const, testApp: true, mainnetDemo: { nowMs: Date.UTC(2026, 11, 17), prices: fixedMainnetDemoPrices() } };
const LIVE_OFF = { rawSign: 'off' as const, testApp: false };
const LIVE_ON = { rawSign: 'approval' as const, testApp: false };

describe('approvalSubject: the rule over every message kind', () => {
  const personal = (bytes: Uint8Array) => req('personal_sign', [hex0x(bytes), ADDRESSES.evm]);
  const stellar = (message: string | Uint8Array) => req('stellar_signMessage', { message });

  it('EVM and Stellar blind hashes: the test app’s refusal (demo on or off), the live app’s with raw signing off, a subject with it on', () => {
    for (const r of [personal(HASH), personal(utf8(`0x${HASH_HEX}`)), stellar(HASH), stellar(HASH_HEX)]) {
      for (const rules of [TEST, TEST_DEMO]) expect(refusal(() => approvalSubject(r, ADDRESSES, rules))).toEqual({ code: 4100, message: TEST_APP_HASH_RULE, reason: 'hash_message_not_allowed_for_test_apps' });
      expect(refusal(() => approvalSubject(r, ADDRESSES, LIVE_OFF))).toEqual({ code: 4100, message: HASH_MESSAGE_OFF_RULE, reason: 'hash_message_off' });
      expect(approvalSubject(r, ADDRESSES, LIVE_ON).kind).toBe(r.method === 'personal_sign' ? 'personal_sign' : 'stellar_message');
    }
  });

  it('the test app’s refusal comes before the address check (as raw signing’s): nothing about the request is told', () => {
    const other = req('personal_sign', [hex0x(HASH), '0x0000000000000000000000000000000000000001']);
    expect(refusal(() => approvalSubject(other, ADDRESSES, TEST))).toMatchObject({ reason: 'hash_message_not_allowed_for_test_apps' });
  });

  it('31 and 33 bytes, and other unreadable bytes, are untouched for a test app', () => {
    for (const n of [31, 33, 48]) {
      const bytes = new Uint8Array(n).fill(0xab);
      expect(approvalSubject(personal(bytes), ADDRESSES, TEST).kind).toBe('personal_sign');
      expect(approvalSubject(stellar(bytes), ADDRESSES, TEST).kind).toBe('stellar_message');
    }
  });

  it('NEAR (NEP-413) messages are untouched; Solana and Sui follow the rule too (D1147: blind-hash-followups.test.ts)', () => {
    const nonce = base64Encode(new Uint8Array(32).fill(5));
    for (const text of [READABLE_32, `0x${HASH_HEX}`]) {
      expect(approvalSubject(req('near_signMessage', { message: text, recipient: 'app.example', nonce }), ADDRESSES, TEST).kind).toBe('near_message');
      expect(refusal(() => approvalSubject(req('solana_signMessage', { message: base64Encode(utf8(text)) }), ADDRESSES, TEST))).toMatchObject({ reason: 'hash_message_not_allowed_for_test_apps' });
      expect(refusal(() => approvalSubject(req('sui_signPersonalMessage', { message: base64Encode(utf8(text)) }), ADDRESSES, TEST))).toMatchObject({ reason: 'hash_message_not_allowed_for_test_apps' });
    }
    // 32 bytes that aren't text: Solana and Sui refuse them by their own rule (text only), which comes first.
    expect(refusal(() => approvalSubject(req('solana_signMessage', { message: base64Encode(HASH) }), ADDRESSES, TEST))).toMatchObject({ reason: 'solana_message_not_text' });
    expect(refusal(() => approvalSubject(req('sui_signPersonalMessage', { message: base64Encode(HASH) }), ADDRESSES, TEST))).toMatchObject({ reason: 'sui_message_not_text' });
  });

  it('typed data holding a hash is untouched (it is not a message)', () => {
    const typed = JSON.stringify({ types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }], M: [{ name: 'h', type: 'bytes32' }] }, primaryType: 'M', domain: { name: 'X', chainId: 84532 }, message: { h: `0x${HASH_HEX}` } });
    expect(approvalSubject(req('eth_signTypedData_v4', [ADDRESSES.evm, typed]), ADDRESSES, TEST).kind).toBe('eip712');
  });

  it('with raw signing on, the signature itself is unchanged: personal_sign’s of the bytes, SEP-53’s of the bytes', () => {
    const r = personal(HASH);
    const subject = approvalSubject(r, ADDRESSES, LIVE_ON);
    const expected = withChainKey(prk(), 'evm', 0, (d) => personalSign(d, HASH));
    expect(signRequest(prk(), r, subject)).toBe(expected);
    const st = stellar(HASH);
    const signed = signRequest(prk(), st, approvalSubject(st, ADDRESSES, LIVE_ON)) as { signedMessage: string; signerAddress: string };
    expect(signed).toEqual(withChainKey(prk(), 'stellar', 0, (seed) => signStellarMessage(seed, HASH)));
    expect(verifyStellarSignature(ADDRESSES.stellar, sep53MessageHash(HASH), base64Decode(signed.signedMessage))).toBe(true);
  });
});
