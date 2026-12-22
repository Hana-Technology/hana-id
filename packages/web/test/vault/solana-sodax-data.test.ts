// The port's `sodaxData` in the vault (the M6 plan, section 2.5): a Sodax deposit's details are refused beside anything
// that isn't a call to Sodax's asset manager on mainnet (4100 solana_other_program, before any popup and before any
// provider is asked). Without the vault's Sodax option (M6g: SubjectRules.sodaxSolana, set only in the staff demo's
// build with every switch on; not set by these rules) nothing reads them: a Solana Sodax deposit is still refused,
// even with its details right, for the session's own wallets, and both Solana entries forced live (a test list; the
// build's own stay waiting). The signer refuses any request carrying details without that option before the key is
// derived. The option's own path is solana-sodax-vault.test.ts and solana-sodax-signer.test.ts.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type PortRequest,
  SOLANA_REFUSALS,
  SOLANA_SDK_MIN,
  type SignMethod,
  base64Encode,
  chainAddress,
  extractPrk,
  parsePortRequest,
  parseSolanaAddress,
  sha256,
  solanaTransaction,
  utf8,
} from '@hana-id/core';
import * as derivation from '@hana-id/core/derivation';
import { MAINNET_DEMO, fixedMainnetDemoPrices } from '@hana-id/core/mainnet-demo';
import { base58 } from '@scure/base';
import * as reviews from '../../../core/src/reviewed-programs.ts';
import { liveSolanaDeposit } from '../../../core/src/solana/sodax-entry.ts';
import { solanaSodaxTransaction } from '../../../core/src/solana/sodax-transaction.ts';
import { NOW_MS, changed, encodeMessage, solSwapFor } from '../../../core/test/solana-sodax-fixtures.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { VaultError } from '../../src/vault/errors.ts';
import { type SignRequest, type SubjectRules, approvalSubject, signRequest } from '../../src/vault/signing.ts';
import { Browser, ENV, type Google, SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK, SOLANA_RPC, SOLANA_RPC_FALLBACK, type Tab, google, login, makeConfig, readyTab, sleepReal } from './harness.ts';
import { tokenSendMessage } from './solana-token-message.ts';

vi.mock('@hana-id/core/derivation', async (importOriginal) => {
  const original = await importOriginal<typeof import('@hana-id/core/derivation')>();
  return { ...original, withChainKey: vi.fn(original.withChainKey) };
});

const OTHER_PROGRAM = { code: 4100, message: SOLANA_REFUSALS.solana_other_program, data: { reason: 'solana_other_program', chain: 'solana' } };
const MAINNET_HASH = sha256(utf8('a mainnet blockhash'));
const DEVNET_HASH = sha256(utf8('a devnet blockhash'));
const RECIPIENT = sha256(utf8('a recipient'));
const hex = (b: Uint8Array): `0x${string}` => `0x${Buffer.from(b).toString('hex')}`;
const MAX_DATA = `0x${'ab'.repeat(8192)}` as const;

/** The build's entries with Solana's two signed and waiting on nothing (a test list; the build's own stay waiting). */
function live(): void {
  const ids = ['sodax-solana-swap', 'sodax-solana-bridge'];
  const date = '2026-12-18';
  const sha = 'ab'.repeat(32);
  const list = reviews.REVIEWED_PROGRAMS.map((e) =>
    ids.includes(e.id) ? { ...e, waitsOn: [], review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256: sha, decision: 'D1', entry: e.id, program: e.program, code: e.code } } : e,
  );
  const notes = Object.fromEntries(list.map((e) => [reviews.reviewNotePath(e, date), sha]));
  const real = reviews.liveReviewedCalls;
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => real(chain, program, list, notes));
}

const u32 = (n: number) => Uint8Array.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24]);
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
/** A plain SOL send's legacy message (one System transfer, the fee payer the sender). */
function plain(from: Uint8Array, blockhash: Uint8Array, lamports = 10_000_000n): Uint8Array {
  const data = [...u32(2), ...u64(lamports)];
  return Uint8Array.from([1, 0, 1, 3, ...from, ...RECIPIENT, ...new Uint8Array(32), ...blockhash, 1, 2, 2, 0, 1, data.length, ...data]);
}
/** A one-signer wire transaction of `msg` (legacy or v0), its signature slot empty. */
const wire = (msg: Uint8Array): string => base64Encode(Uint8Array.from([1, ...new Uint8Array(64), ...msg]));
/** The session's own Sodax SOL → Base USDC swap (core's fixture re-made for it), on `blockhash`. */
function deposit(solana: string, evm: string, blockhash = MAINNET_HASH): { message: ReturnType<typeof solSwapFor>['message']; bytes: Uint8Array; data: Uint8Array } {
  const d = solSwapFor(solana, evm);
  const message = changed(d.message, (t) => (t.recentBlockhash = blockhash));
  return { message, bytes: encodeMessage(message), data: d.data };
}

describe('approvalSubject and signRequest, called directly', () => {
  const prk = () => extractPrk(Uint8Array.from([...sha256(utf8('s1')), ...sha256(utf8('s2')).slice(0, 16)]));
  const SOLANA = chainAddress(prk(), 'solana');
  const ADDRESSES = { stellar: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ', evm: '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23', near: chainAddress(prk(), 'near'), solana: SOLANA };
  const DEVNET: SubjectRules = { rawSign: 'off', testApp: true, solanaTokenSends: true };
  const MAINNET: SubjectRules = { ...DEVNET, solanaMainnet: true, mainnetDemo: { nowMs: NOW_MS, prices: fixedMainnetDemoPrices() } };
  const req = (network: 'devnet' | 'mainnet', msg: Uint8Array, sodaxData?: string): SignRequest => {
    const r = parsePortRequest({ v: 1, id: 'r1', method: 'solana_signTransaction' satisfies SignMethod, params: { network, transaction: wire(msg), ...(sodaxData !== undefined ? { sodaxData } : {}) } });
    if (!r) throw new Error('the port refused the request');
    return r as Extract<PortRequest, { method: SignMethod }>;
  };
  const refusal = (f: () => unknown): unknown => {
    try {
      f();
      return 'no error';
    } catch (e) {
      return e instanceof VaultError ? { code: e.code, message: e.message, data: e.data } : `other: ${(e as Error).message}`;
    }
  };
  afterEach(() => vi.restoreAllMocks());

  it('a plain send or a token send, on either network: signed without details, refused with any', () => {
    const from = parseSolanaAddress(SOLANA);
    const TO = base58.encode(RECIPIENT);
    const cases = [
      ['devnet', plain(from, DEVNET_HASH), DEVNET],
      ['mainnet', plain(from, MAINNET_HASH), MAINNET],
      ['devnet', tokenSendMessage(SOLANA, TO, DEVNET_HASH), DEVNET],
    ] as const;
    for (const [network, msg, rules] of cases) {
      expect(approvalSubject(req(network, msg), ADDRESSES, rules).bytes).toEqual(msg);
      for (const data of ['0x', '0x00', MAX_DATA]) expect(refusal(() => approvalSubject(req(network, msg, data), ADDRESSES, rules)), `${network} ${data.length}`).toEqual(OTHER_PROGRAM);
    }
  });

  it('the session’s own Sodax deposit with its own details, entries live: still refused, as without them', () => {
    live();
    const d = deposit(SOLANA, ADDRESSES.evm);
    // What the rule would read with the option the vault doesn't pass: the swap, whole, and its entry live. So the
    // refusal below is the vault's own (no option given), not a broken fixture.
    const read = solanaSodaxTransaction(d.message, SOLANA, 'mainnet', { sodax: { listing: MAINNET_DEMO, receivers: { wallets: { evm: ADDRESSES.evm, stellar: ADDRESSES.stellar, solana: SOLANA } }, nowMs: NOW_MS, data: d.data } });
    expect(read).toMatchObject({ ok: true, send: 'sodax', deposit: { kind: 'swap' } });
    expect(liveSolanaDeposit('swap')).toBe(true);
    // The vault: the rule as before (no option), its refusal in its own words, with or without the details.
    const today = solanaTransaction(d.message, SOLANA, 'mainnet');
    if (today.ok) throw new Error('a Sodax deposit passed the plain rule');
    const expected = { code: 4100, message: today.message, data: { reason: today.reason, chain: 'solana' } };
    expect(refusal(() => approvalSubject(req('mainnet', d.bytes), ADDRESSES, MAINNET))).toEqual(expected);
    expect(refusal(() => approvalSubject(req('mainnet', d.bytes, hex(d.data)), ADDRESSES, MAINNET))).toEqual(expected);
    // Off mainnet, the same bytes with their details are details beside nothing Sodax's.
    expect(refusal(() => approvalSubject(req('devnet', d.bytes, hex(d.data)), ADDRESSES, DEVNET))).toEqual(OTHER_PROGRAM);
  });

  it('the signer refuses a request carrying details before the key is derived; the same request without them is signed', () => {
    const withChainKey = vi.mocked(derivation.withChainKey);
    const msg = plain(parseSolanaAddress(SOLANA), DEVNET_HASH);
    const subject = approvalSubject(req('devnet', msg), ADDRESSES, DEVNET);
    withChainKey.mockClear();
    // A page that adds details after approval (the subject's bytes unchanged): refused, nothing derived or signed.
    expect(refusal(() => signRequest(prk(), req('devnet', msg, '0x00'), subject))).toMatchObject({ code: 4100, data: { reason: 'invalid_request' } });
    expect(withChainKey).not.toHaveBeenCalled();
    const signed = signRequest(prk(), req('devnet', msg), subject) as { signature: string };
    expect(base58.decode(signed.signature)).toHaveLength(64);
    expect(withChainKey).toHaveBeenCalledTimes(1);
  });
});

describe('through the port, in the staff mainnet demo with everything on', () => {
  const ON: HanaEnv = Object.freeze({
    ...ENV,
    solana: { network: 'devnet' as const, rpc: SOLANA_RPC, rpcFallback: SOLANA_RPC_FALLBACK },
    solanaMainnet: { rpc: SOLANA_MAINNET_RPC, rpcFallback: SOLANA_MAINNET_RPC_FALLBACK },
    solanaMainnetSends: true as const,
  });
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
    vi.restoreAllMocks();
  });

  async function session(): Promise<{ t: Tab; solana: string; evm: string }> {
    const browser = new Browser();
    browser.backend.serverNow = () => NOW_MS;
    browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
    const t = await readyTab(browser, { googleJwk: g.jwk, sdk: SOLANA_SDK_MIN, env: ON, config: makeConfig({ serverTimeMs: NOW_MS }) });
    tabs.push(t);
    const { reply } = await login(t, g, { iat: Math.floor(NOW_MS / 1000), exp: Math.floor(NOW_MS / 1000) + 3600 });
    if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
    for (const p of [SOLANA_RPC, SOLANA_RPC_FALLBACK]) browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(DEVNET_HASH)]));
    for (const p of [SOLANA_MAINNET_RPC, SOLANA_MAINNET_RPC_FALLBACK]) browser.backend.solanaBlockhashes.set(p, new Set([base58.encode(MAINNET_HASH)]));
    const a = (reply.result as { addresses: { solana: string; evm: string } }).addresses;
    return { t, solana: a.solana, evm: a.evm };
  }
  const nothingHappened = async (t: Tab) => {
    await sleepReal(20);
    expect(t.opened.filter((w) => w.url.endsWith('/approve'))).toEqual([]);
    expect(t.browser.backend.solanaCalls).toEqual([]);
    expect(t.browser.backend.calls.filter((c) => c.path === '/v1/mainnet-demo/events')).toEqual([]);
  };

  it('a plain mainnet send with details: 4100 solana_other_program, no window, no provider asked', async () => {
    const s = await session();
    const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(plain(parseSolanaAddress(s.solana), MAINNET_HASH)), sodaxData: '0x' });
    expect(reply.error).toMatchObject(OTHER_PROGRAM);
    expect(reply.result).toBeUndefined();
    await nothingHappened(s.t);
  });

  it('the session’s own Sodax deposit with its details, entries forced live: refused before any window, nothing signed', async () => {
    live();
    const s = await session();
    const d = deposit(s.solana, s.evm);
    const today = solanaTransaction(d.message, s.solana, 'mainnet');
    if (today.ok) throw new Error('a Sodax deposit passed the plain rule');
    for (const params of [{ sodaxData: hex(d.data) }, {}]) {
      const reply = await s.t.request('solana_signTransaction', { network: 'mainnet', transaction: wire(d.bytes), ...params });
      expect(reply.error).toMatchObject({ code: 4100, data: { reason: today.reason, chain: 'solana' } });
      expect(reply.result).toBeUndefined();
    }
    await nothingHappened(s.t);
  });

  it('details the port doesn’t take (uppercase, over 8 KiB) are dropped by the port: no reply, no window', async () => {
    const s = await session();
    const tx = wire(plain(parseSolanaAddress(s.solana), MAINNET_HASH));
    for (const sodaxData of ['0xAB', `${MAX_DATA}ab`]) {
      const reply = Promise.race([s.t.request('solana_signTransaction', { network: 'mainnet', transaction: tx, sodaxData }), sleepReal(80).then(() => 'none')]);
      expect(await reply).toBe('none');
    }
    await nothingHappened(s.t);
  });
});
