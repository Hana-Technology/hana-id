// The port's `sodaxData` on solana_signTransaction (the M6 plan, section 2.5, and section 5's transport cases): a Sodax
// deposit's details as `0x` and lowercase hex of at most 8 KiB, an optional key with exactly one accepted spelling,
// and the rule that says which messages they may travel beside (solanaSodaxDataAllowed: a call to Sodax's pinned asset
// manager on mainnet, nothing else). Offline only.
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { base64Encode } from '../src/bytes.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { SIGN_MESSAGE_MAX_BYTES, SODAX_DATA_MAX_BYTES, isSodaxDataHex, messageSize, parsePortRequest } from '../src/protocol.ts';
import { SOLANA_MAX_TRANSACTION_BYTES, SOLANA_REFUSALS, type SolanaMessage, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { solanaSodaxDataAllowed, solanaSodaxTransaction } from '../src/solana/sodax-transaction.ts';
import { solanaTransaction } from '../src/solana/token.ts';
import { SODAX_SOLANA, callsSodaxSolana } from '../src/sodax-deposit.ts';
import { PLAIN_LEGACY, PLAIN_V0, USER_ADDRESS } from './solana-fixtures.ts';
import { BUILT_DEPOSITS, EMPTY_DETAILS, NOW_MS, REAL_MESSAGES, SOLANA_WALLETS, SOL_SWAP, changed } from './solana-sodax-fixtures.ts';

const TX = base64Encode(PLAIN_LEGACY());
const req = (params: unknown) => ({ v: 1, id: 'r1', method: 'solana_signTransaction', params });
const parsed = (params: unknown) => parsePortRequest(req(params))?.params ?? null;
const hex = (bytes: Uint8Array): `0x${string}` => `0x${Buffer.from(bytes).toString('hex')}`;
const MAX = hex(new Uint8Array(SODAX_DATA_MAX_BYTES).fill(0xab));

describe('the port: solana_signTransaction with sodaxData', () => {
  it('takes `0x` and lowercase hex of 0 to 8 KiB, and keeps it exactly', () => {
    for (const sodaxData of ['0x', '0x00', hex(SOL_SWAP.data), MAX, `0x${'0123456789abcdef'.repeat(4)}`] as const) {
      expect(parsed({ network: 'mainnet', transaction: TX, sodaxData }), sodaxData.slice(0, 20)).toEqual({ network: 'mainnet', transaction: TX, sodaxData });
      expect(isSodaxDataHex(sodaxData)).toBe(true);
    }
    // The key is the port's on either network: whether it may travel beside the message is the vault's (below).
    expect(parsed({ network: 'devnet', transaction: TX, sodaxData: '0x00' })).toEqual({ network: 'devnet', transaction: TX, sodaxData: '0x00' });
  });

  it('without the key, the parsed request has none: every request without it is as before', () => {
    const p = parsed({ network: 'mainnet', transaction: TX });
    expect(p).toEqual({ network: 'mainnet', transaction: TX });
    expect(Object.keys(p as object)).toEqual(['network', 'transaction']);
  });

  it('refuses one byte over 8 KiB, however it is spelled', () => {
    const over = `${MAX}ab`;
    expect(isSodaxDataHex(over)).toBe(false);
    expect(parsed({ network: 'mainnet', transaction: TX, sodaxData: over })).toBeNull();
    expect(parsed({ network: 'mainnet', transaction: TX, sodaxData: `0x${'00'.repeat(SODAX_DATA_MAX_BYTES * 4)}` })).toBeNull();
  });

  it.each([
    ['uppercase hex of the same bytes', `0x${'AB'.repeat(4)}`],
    ['mixed case', '0xaB'],
    ['one uppercase letter in a long value', `0x${'ab'.repeat(100)}Ab`],
    ['an uppercase prefix', '0Xab'],
    ['no prefix', 'abcd'],
    ['an empty string', ''],
    ['the prefix twice', '0x0xab'],
    ['an odd length', '0xabc'],
    ['a lone nibble', '0xa'],
    ['a letter past f', '0xag'],
    ['a trailing newline', '0xab\n'],
    ['a leading space', ' 0xab'],
    ['a trailing space', '0xab '],
    ['an inner space', '0xab cd'],
    ['a full-width digit', '0x０１'],
    ['base64', base64Encode(SOL_SWAP.data)],
    ['bytes', SOL_SWAP.data],
    ['an array of bytes', Array.from(SOL_SWAP.data)],
    ['a number', 0xab],
    ['a bigint', 0xabn],
    ['null', null],
    ['an object', { hex: '0xab' }],
    ['undefined (a present key must have a value)', undefined],
  ])('refuses %s', (_, sodaxData) => {
    expect(isSodaxDataHex(sodaxData)).toBe(false);
    expect(parsed({ network: 'mainnet', transaction: TX, sodaxData })).toBeNull();
  });

  it('refuses any other spelling of the key, and the key on other methods', () => {
    for (const key of ['sodaxdata', 'SodaxData', 'sodax_data', 'sodax', 'data', 'details']) expect(parsed({ network: 'mainnet', transaction: TX, [key]: '0xab' }), key).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: TX, sodaxData: '0xab' } })).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'solana_signMessage', params: { message: TX, sodaxData: '0xab' } })).toBeNull();
  });

  it('a request with the largest transaction and the largest details fits the sign cap', () => {
    const params = { network: 'mainnet', transaction: base64Encode(new Uint8Array(SOLANA_MAX_TRANSACTION_BYTES)), sodaxData: MAX };
    expect(messageSize(req(params), SIGN_MESSAGE_MAX_BYTES)).toBeLessThan(SIGN_MESSAGE_MAX_BYTES);
    expect(parsed(params)).toEqual(params);
  });

  it('mutation fuzz: a changed character in valid details is either still the one spelling of some bytes or refused', () => {
    const base = hex(SOL_SWAP.data);
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) >>> 0);
    for (let i = 0; i < 2000; i++) {
      const at = next() % base.length;
      const ch = String.fromCharCode(next() % 128);
      const m = base.slice(0, at) + ch + base.slice(at + 1);
      const ok = /^0x(?:[0-9a-f]{2})*$/u.test(m) && m.length <= 2 + 2 * SODAX_DATA_MAX_BYTES;
      expect(parsed({ network: 'mainnet', transaction: TX, sodaxData: m }) !== null, JSON.stringify(m.slice(Math.max(0, at - 2), at + 3))).toBe(ok);
    }
  });
});

const PLAIN: readonly SolanaMessage[] = [decodeSolanaTransaction(PLAIN_LEGACY()).message, decodeSolanaTransaction(PLAIN_V0()).message];
const AM = base58.decode(SODAX_SOLANA.assetManager.program);

describe('which messages details may travel beside (solanaSodaxDataAllowed)', () => {
  it('every built and real deposit on mainnet; none on devnet', () => {
    for (const m of [...BUILT_DEPOSITS.map((d) => d.message), EMPTY_DETAILS.message, ...REAL_MESSAGES]) {
      expect(callsSodaxSolana(m)).toBe(true);
      expect(solanaSodaxDataAllowed(m, 'mainnet')).toBe(true);
      expect(solanaSodaxDataAllowed(m, 'devnet')).toBe(false);
    }
  });

  it('never a plain send, on either network', () => {
    for (const m of PLAIN) {
      expect(callsSodaxSolana(m)).toBe(false);
      for (const network of ['mainnet', 'devnet'] as const) expect(solanaSodaxDataAllowed(m, network)).toBe(false);
    }
  });

  it('not a message that only names the asset manager as an account, nor one whose transfer runs another program', () => {
    // The plain send's recipient made the asset manager's address: named, never run.
    const named = changed(PLAIN[0]!, (t) => (t.accountKeys[1] = AM));
    expect(callsSodaxSolana(named)).toBe(false);
    expect(solanaSodaxDataAllowed(named, 'mainnet')).toBe(false);
    // The deposit's asset manager key one byte off: no instruction runs Sodax's program any more.
    const amIndex = SOL_SWAP.message.accountKeys.findIndex((k) => Buffer.from(k).equals(Buffer.from(AM)));
    const off = changed(SOL_SWAP.message, (t) => {
      const k = Uint8Array.from(AM);
      k[31] = (k[31] as number) ^ 1;
      t.accountKeys[amIndex] = k;
    });
    expect(callsSodaxSolana(off)).toBe(false);
    expect(solanaSodaxDataAllowed(off, 'mainnet')).toBe(false);
  });

  it('agrees with the rule: details beside what it refuses are solana_other_program, whatever the message would be without them', () => {
    const sodax = (data: Uint8Array) => ({ sodax: { listing: MAINNET_DEMO, receivers: { wallets: SOLANA_WALLETS }, nowMs: NOW_MS, data } });
    const refused = { ok: false, reason: 'solana_other_program', message: SOLANA_REFUSALS.solana_other_program };
    for (const m of PLAIN) {
      const me = base58.encode(m.accountKeys[0]!);
      // The plain send alone is signed on either network; with details beside it, never.
      for (const network of ['mainnet', 'devnet'] as const) {
        expect(solanaTransaction(m, me, network).ok).toBe(true);
        expect(solanaSodaxTransaction(m, me, network, sodax(SOL_SWAP.data))).toEqual(refused);
        expect(solanaSodaxTransaction(m, me, network, sodax(new Uint8Array()))).toEqual(refused);
      }
    }
    // A deposit with its own details off mainnet: refused the same way.
    expect(solanaSodaxTransaction(SOL_SWAP.message, USER_ADDRESS, 'devnet', sodax(SOL_SWAP.data))).toEqual(refused);
  });
});
