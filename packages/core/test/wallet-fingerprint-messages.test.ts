// The instant sign-in messages (src/wallet-fingerprint/messages.ts; D982 piece 3): each layout rebuilt here byte by
// byte with Node's Buffer (an independent writer), the signatures checked both ways, every refusal, and the separation
// from each other and from the contract's session messages. The prefix-free scan against every other versioned text is
// in wallet-fingerprint.test.ts ("domain separation").
import { ed25519 } from '@noble/curves/ed25519';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { stellarAddress } from '../src/addresses.ts';
import { SESSION_MESSAGE_DOMAIN } from '../src/layouts.ts';
import { EARLY_DISCARD_REASONS,
  earlyDiscardReasonParts,
  EARLY_ADDRESSES_DISCARDED_DOMAIN,
  type FingerprintMessageContext,
  WALLET_FINGERPRINT_CONFIRM_DOMAIN,
  WALLET_FINGERPRINT_UNVERIFIED_DOMAIN,
  WALLET_FINGERPRINT_WITHDRAW_DOMAIN,
  WALLET_LOOKUP_DOMAIN,
  earlyAddressesDiscardedMessage,
  verifyEarlyAddressesDiscarded,
  verifyWalletConfirm,
  verifyWalletLookup,
  verifyWalletUnverified,
  verifyWalletWithdraw,
  walletConfirmMessage,
  walletLookupMessage,
  walletUnverifiedMessage,
  walletWithdrawMessage,
} from '../src/wallet-fingerprint/index.ts';

const SK = new Uint8Array(32).fill(9);
const PK = ed25519.getPublicKey(SK);
const C: FingerprintMessageContext = { env: 'sandbox-dev', signer: 'hana-signer.testnet', appId: 'app_demo', scopeId: 's1', sessionPublicKey: PK, issuedAtMs: 1_765_000_000_123 };
const STELLAR = stellarAddress(ed25519.getPublicKey(new Uint8Array(32).fill(3)));
const EVM = '0x52908400098527886E0F7030069857D2E4169EE7';
const NEAR = '98793cd91a3f870fb126f66285808c7e094afcfc4eda8a970f6648cdf0dbd6de';
// A made-up token shape (built from parts so the secret scanner doesn't take this fake for a real token).
const TOKEN = [btoa('{"alg":"RS256"}'), btoa('{"sub":"1"}'), 'c2ln'].join('.');

// ---- an independent writer ----
const b = (s: string): Buffer => Buffer.from(s, 'utf8');
const borsh = (s: string): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(Buffer.byteLength(s, 'utf8'));
  return Buffer.concat([len, b(s)]);
};
const u32 = (n: number): Buffer => {
  const x = Buffer.alloc(4);
  x.writeUInt32LE(n);
  return x;
};
const u64 = (n: number): Buffer => {
  const x = Buffer.alloc(8);
  x.writeBigUInt64LE(BigInt(n));
  return x;
};
const head = (domain: string, c: FingerprintMessageContext = C): Buffer =>
  Buffer.concat([b(domain), Buffer.of(0), borsh(c.env), borsh(c.signer), borsh(c.appId), borsh(c.scopeId), Buffer.from(c.sessionPublicKey), u64(c.issuedAtMs)]);
const hex = (x: Uint8Array): string => Buffer.from(x).toString('hex');

describe('the four layouts, byte by byte', () => {
  it('lookup: the spec\'s layout, ending in SHA-256 of the token', () => {
    const want = Buffer.concat([head(WALLET_LOOKUP_DOMAIN), createHash('sha256').update(TOKEN).digest()]);
    expect(hex(walletLookupMessage(C, TOKEN))).toBe(want.toString('hex'));
    expect(WALLET_LOOKUP_DOMAIN).toBe('hana-id/wallet-lookup/v1');
  });

  it('withdraw: one chain, its address, then the two flags as one byte each', () => {
    for (const [sent, shown] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const want = Buffer.concat([head(WALLET_FINGERPRINT_WITHDRAW_DOMAIN), borsh('evm'), borsh(EVM), Buffer.of(sent ? 1 : 0, shown ? 1 : 0)]);
      expect(hex(walletWithdrawMessage(C, { chain: 'evm', address: EVM, sentToPage: sent, shownInWindow: shown }))).toBe(want.toString('hex'));
    }
  });

  it('confirm: a count, then each chain and address in the fixed order', () => {
    const want = Buffer.concat([head(WALLET_FINGERPRINT_CONFIRM_DOMAIN), u32(3), borsh('stellar'), borsh(STELLAR), borsh('evm'), borsh(EVM), borsh('near'), borsh(NEAR)]);
    expect(
      hex(
        walletConfirmMessage(C, [
          { chain: 'stellar', address: STELLAR },
          { chain: 'evm', address: EVM },
          { chain: 'near', address: NEAR },
        ]),
      ),
    ).toBe(want.toString('hex'));
    const one = Buffer.concat([head(WALLET_FINGERPRINT_CONFIRM_DOMAIN), u32(1), borsh('near'), borsh(NEAR)]);
    expect(hex(walletConfirmMessage(C, [{ chain: 'near', address: NEAR }]))).toBe(one.toString('hex'));
  });

  it('discarded: a count, the chains, then the reason', () => {
    const want = Buffer.concat([head(EARLY_ADDRESSES_DISCARDED_DOMAIN), u32(2), borsh('stellar'), borsh('near'), borsh('path_moved')]);
    expect(hex(earlyAddressesDiscardedMessage(C, { chains: ['stellar', 'near'], reason: 'path_moved' }))).toBe(want.toString('hex'));
  });

  it('unverified: a count, then the chains; nothing else (no address, no salt)', () => {
    expect(WALLET_FINGERPRINT_UNVERIFIED_DOMAIN).toBe('hana-id/wallet-fingerprint-unverified/v1');
    const want = Buffer.concat([head(WALLET_FINGERPRINT_UNVERIFIED_DOMAIN), u32(2), borsh('evm'), borsh('near')]);
    expect(hex(walletUnverifiedMessage(C, ['evm', 'near']))).toBe(want.toString('hex'));
    expect(() => walletUnverifiedMessage(C, ['near', 'evm'])).toThrow(/order/u);
    expect(() => walletUnverifiedMessage(C, [])).toThrow();
    expect(() => walletUnverifiedMessage(C, ['evm', 'evm'])).toThrow(/twice/u);
    expect(() => walletUnverifiedMessage(C, ['bitcoin' as never])).toThrow();
  });

  it('every part of the common head is signed: changing any one changes the message', () => {
    const base = hex(walletLookupMessage(C, TOKEN));
    const variants: FingerprintMessageContext[] = [
      { ...C, env: 'sandbox-test' },
      { ...C, signer: 'other.testnet' },
      { ...C, appId: 'app_other' },
      { ...C, scopeId: 's2' },
      { ...C, sessionPublicKey: ed25519.getPublicKey(new Uint8Array(32).fill(8)) },
      { ...C, issuedAtMs: C.issuedAtMs + 1 },
    ];
    for (const v of variants) expect(hex(walletLookupMessage(v, TOKEN))).not.toBe(base);
    expect(hex(walletLookupMessage(C, `${TOKEN}x`))).not.toBe(base);
  });
});

describe('signatures', () => {
  const sign = (m: Uint8Array): Uint8Array => ed25519.sign(m, SK);

  it('each verifies for its own message only', () => {
    const w = { chain: 'evm' as const, address: EVM, sentToPage: false, shownInWindow: true };
    const conf = [{ chain: 'evm' as const, address: EVM }];
    const d = { chains: ['evm'] as const, reason: 'mismatch' };
    const lookupSig = sign(walletLookupMessage(C, TOKEN));
    const withdrawSig = sign(walletWithdrawMessage(C, w));
    const confirmSig = sign(walletConfirmMessage(C, conf));
    const discardSig = sign(earlyAddressesDiscardedMessage(C, d));
    expect(verifyWalletLookup(C, TOKEN, lookupSig)).toBe(true);
    expect(verifyWalletWithdraw(C, w, withdrawSig)).toBe(true);
    expect(verifyWalletConfirm(C, conf, confirmSig)).toBe(true);
    expect(verifyEarlyAddressesDiscarded(C, d, discardSig)).toBe(true);
    // Crossed: none stands for another.
    expect(verifyWalletLookup(C, TOKEN, withdrawSig)).toBe(false);
    expect(verifyWalletWithdraw(C, w, confirmSig)).toBe(false);
    expect(verifyWalletConfirm(C, conf, discardSig)).toBe(false);
    expect(verifyEarlyAddressesDiscarded(C, d, lookupSig)).toBe(false);
    // Another chain, another address, another flag, another token: refused.
    expect(verifyWalletConfirm(C, [{ chain: 'near', address: NEAR }], confirmSig)).toBe(false);
    expect(verifyWalletWithdraw(C, { ...w, chain: 'stellar', address: STELLAR }, withdrawSig)).toBe(false);
    expect(verifyWalletWithdraw(C, { ...w, shownInWindow: false }, withdrawSig)).toBe(false);
    expect(verifyWalletLookup(C, `${TOKEN}x`, lookupSig)).toBe(false);
    expect(verifyEarlyAddressesDiscarded(C, { ...d, reason: 'timeout' }, discardSig)).toBe(false);
  });

  it('unverified: verifies for its own chains only, and never as a discarded report of the same chains', () => {
    const sig = sign(walletUnverifiedMessage(C, ['evm']));
    expect(verifyWalletUnverified(C, ['evm'], sig)).toBe(true);
    expect(verifyWalletUnverified(C, ['near'], sig)).toBe(false);
    expect(verifyWalletUnverified(C, ['evm', 'near'], sig)).toBe(false);
    expect(verifyWalletUnverified({ ...C, appId: 'app_other' }, ['evm'], sig)).toBe(false);
    expect(verifyEarlyAddressesDiscarded(C, { chains: ['evm'], reason: 'other' }, sig)).toBe(false);
    expect(verifyWalletUnverified(C, ['evm'], sign(earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'other' })))).toBe(false);
    expect(verifyWalletUnverified(C, ['near', 'evm'], sig)).toBe(false);
    expect(verifyWalletUnverified(C, ['evm'], new Uint8Array(63))).toBe(false);
  });

  it('a malformed key, signature or input is false, never a throw', () => {
    const sig = sign(walletLookupMessage(C, TOKEN));
    expect(verifyWalletLookup({ ...C, sessionPublicKey: new Uint8Array(31) }, TOKEN, sig)).toBe(false);
    expect(verifyWalletLookup(C, TOKEN, sig.slice(0, 63))).toBe(false);
    expect(verifyWalletLookup(C, '', sig)).toBe(false);
    expect(verifyWalletConfirm(C, [], sig)).toBe(false);
    expect(verifyWalletWithdraw(C, { chain: 'evm', address: EVM.toLowerCase(), sentToPage: false, shownInWindow: false }, sig)).toBe(false);
    // A non-canonical S (S + L) is refused (zip215 off).
    const L = 2n ** 252n + 27742317777372353535851937790883648493n;
    const s = sig.slice(32);
    let n = 0n;
    for (let i = 31; i >= 0; i--) n = (n << 8n) | BigInt(s[i]!);
    const big = n + L;
    if (big < 2n ** 256n) {
      const out = new Uint8Array(sig);
      for (let i = 0; i < 32; i++) out[32 + i] = Number((big >> BigInt(8 * i)) & 0xffn);
      expect(verifyWalletLookup(C, TOKEN, out)).toBe(false);
    }
  });
});

describe('refusals', () => {
  it('chains: 1 to 3, known, each once, in the order stellar, evm, near', () => {
    expect(() => walletConfirmMessage(C, [])).toThrow();
    expect(() =>
      walletConfirmMessage(C, [
        { chain: 'evm', address: EVM },
        { chain: 'stellar', address: STELLAR },
      ]),
    ).toThrow(/order/u);
    expect(() =>
      walletConfirmMessage(C, [
        { chain: 'evm', address: EVM },
        { chain: 'evm', address: EVM },
      ]),
    ).toThrow(/twice/u);
    expect(() => walletConfirmMessage(C, [{ chain: 'btc' as never, address: EVM }])).toThrow(/Unknown/u);
    expect(() => earlyAddressesDiscardedMessage(C, { chains: ['near', 'evm'], reason: 'mismatch' })).toThrow(/order/u);
    expect(() => earlyAddressesDiscardedMessage(C, { chains: [], reason: 'mismatch' })).toThrow();
  });

  it('addresses only in their canonical form', () => {
    expect(() => walletConfirmMessage(C, [{ chain: 'evm', address: EVM.toLowerCase() }])).toThrow(/canonical/u);
    expect(() => walletWithdrawMessage(C, { chain: 'near', address: NEAR.toUpperCase(), sentToPage: false, shownInWindow: false })).toThrow(/canonical/u);
    expect(() => walletWithdrawMessage(C, { chain: 'stellar', address: EVM, sentToPage: false, shownInWindow: false })).toThrow(/canonical/u);
  });

  it('the head: a 32-byte key, a safe non-negative time, a NEAR signer, non-empty well-formed fields', () => {
    expect(() => walletLookupMessage({ ...C, sessionPublicKey: new Uint8Array(33) }, TOKEN)).toThrow();
    expect(() => walletLookupMessage({ ...C, issuedAtMs: -1 }, TOKEN)).toThrow();
    expect(() => walletLookupMessage({ ...C, issuedAtMs: 1.5 }, TOKEN)).toThrow();
    expect(() => walletLookupMessage({ ...C, signer: 'Not A Signer' }, TOKEN)).toThrow();
    expect(() => walletLookupMessage({ ...C, appId: '' }, TOKEN)).toThrow();
    expect(() => walletLookupMessage({ ...C, scopeId: 'a\uD800' }, TOKEN)).toThrow(/well-formed/u);
    expect(() => walletLookupMessage(C, '')).toThrow();
    expect(() => walletLookupMessage(C, 'x'.repeat(8193))).toThrow();
  });

  it('flags are booleans; a reason is a short code', () => {
    expect(() => walletWithdrawMessage(C, { chain: 'evm', address: EVM, sentToPage: 1 as never, shownInWindow: false })).toThrow();
    expect(() => earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'Mismatch' })).toThrow();
    expect(() => earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'a'.repeat(65) })).toThrow();
    // A closed list (review of PR 246, item 6): a code of the right shape that isn't named is refused; `other` is taken.
    expect(() => earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'please_call_me' })).toThrow(/one of mismatch, path_moved/u);
    expect(() => earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'other' })).not.toThrow();
    // D997: the same seven again for an address the card had offered for copying, and nothing else.
    expect(EARLY_DISCARD_REASONS).toEqual([
      'mismatch', 'path_moved', 'pairing_failed', 'identity_unchecked', 'timeout', 'page_closed', 'other',
      'copy_mismatch', 'copy_path_moved', 'copy_pairing_failed', 'copy_identity_unchecked', 'copy_timeout', 'copy_page_closed', 'copy_other',
    ]);
  });

  it('D997: a reason’s two parts; only a named copy reason is one', () => {
    expect(earlyDiscardReasonParts('path_moved')).toEqual({ copy: false, reason: 'path_moved' });
    expect(earlyDiscardReasonParts('copy_path_moved')).toEqual({ copy: true, reason: 'path_moved' });
    expect(earlyDiscardReasonParts('copy_page_closed')).toEqual({ copy: true, reason: 'page_closed' });
    expect(earlyDiscardReasonParts('copy_anything')).toEqual({ copy: false, reason: 'copy_anything' });
    expect(earlyDiscardReasonParts('copy_copy_other')).toEqual({ copy: false, reason: 'copy_copy_other' });
    expect(() => earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'copy_mismatch' })).not.toThrow();
    expect(() => earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'copy_copy_other' })).toThrow();
    // The message of a copy reason differs from the plain one's (a signature for one is never one for the other).
    expect(Buffer.from(earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'copy_other' })).equals(Buffer.from(earlyAddressesDiscardedMessage(C, { chains: ['evm'], reason: 'other' })))).toBe(false);
  });
});

describe('separation', () => {
  it('each text differs from the contract\'s session message at byte 7, and from each other', () => {
    const texts = [WALLET_LOOKUP_DOMAIN, WALLET_FINGERPRINT_WITHDRAW_DOMAIN, WALLET_FINGERPRINT_CONFIRM_DOMAIN, EARLY_ADDRESSES_DISCARDED_DOMAIN, WALLET_FINGERPRINT_UNVERIFIED_DOMAIN];
    expect(SESSION_MESSAGE_DOMAIN.startsWith('hana-id-')).toBe(true);
    for (const t of texts) {
      expect(t.slice(0, 8)).toBe('hana-id/');
      expect(t[7]).not.toBe(SESSION_MESSAGE_DOMAIN[7]);
    }
    expect(new Set(texts).size).toBe(texts.length);
  });
});
