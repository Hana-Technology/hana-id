// The protocol half of the Sui deposit (piece M5f of the Solana and Sui mainnet plan, section 2.5):
// - `hana:approve-takes { own: 2 }`, the window's word that it takes the wide `ownAddresses`;
// - isOwnAddresses: `{evm, stellar}` with optional `sui` and `solana`; a Sui transaction only with `sui === address`;
// - sodaxOwnAddresses: given only `{evm, stellar}` exactly today's answer; given the wide wallets, the wide form only
//   for a request that needs it (signed on Sui, or paying out on Sui or Solana), read with the full-checking entry;
// - the Sodax option's `sui_sodax_changed`: another package given Sodax's own objects is Sodax after an upgrade.
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { base64Decode } from '../src/bytes.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { isOwnAddresses, isWideOwnAddresses, ownAddressesOf, parseWindowMessage } from '../src/protocol.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { sodaxOwnAddresses } from '../src/sodax-own-addresses.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, decodeSuiTransactionData } from '../src/sui/codec.ts';
import { SUI_TRANSACTION_REFUSALS, suiSendTransaction, suiTransaction } from '../src/sui/token.ts';
import BUILT from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { NOW, OTHER_EVM, SDK_FIXTURES, WALLETS, swapFixture, subjectOf } from './sodax-subjects.ts';

const SUI_USER = BUILT.user;
const OTHER_SUI = '0x20a755d3216663a3ba2c0148d98ede2fe55a8f4d0273d2edcbe4149bf88b1f08';
const SOLANA = SDK_FIXTURES.solanaUser;
const BUILT_WALLETS = { evm: BUILT.evmUser, stellar: BUILT.stellarUser } as const;
const nowMs = (Number(BUILT.deadline) - 600) * 1000;
const bytesOf = (name: string) => base64Decode(BUILT.transactions.find((t) => t.name === name)!.transactionData);
const suiSubject = (bytes: Uint8Array, address = SUI_USER, network = 'mainnet'): ApprovalSubject => ({ kind: 'sui_tx', chain: 'sui', address, context: { suiNetwork: network }, bytes }) as ApprovalSubject;
const BRIDGE = suiSubject(bytesOf('Sui USDC → Base USDC (split)'));
const SWAP = suiSubject(bytesOf('Sui SUI → Base USDC'));
const opts = { listing: REVIEWED_SODAX_LISTING, nowMs };

describe('hana:approve-takes', () => {
  it('is exactly { own: 2 } or (M6g, a window that also takes a Solana deposit’s details) { own: 3 }', () => {
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-takes', own: 2 }, ['hana:approve-takes'])).toEqual({ v: 1, t: 'hana:approve-takes', own: 2 });
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-takes', own: 3 }, ['hana:approve-takes'])).toEqual({ v: 1, t: 'hana:approve-takes', own: 3 });
    for (const bad of [{ v: 1, t: 'hana:approve-takes' }, { v: 1, t: 'hana:approve-takes', own: 1 }, { v: 1, t: 'hana:approve-takes', own: 4 }, { v: 1, t: 'hana:approve-takes', own: '3' }, { v: 1, t: 'hana:approve-takes', own: '2' }, { v: 1, t: 'hana:approve-takes', own: 2.5 }, { v: 1, t: 'hana:approve-takes', own: 2, sui: true }]) {
      expect(parseWindowMessage(bad, ['hana:approve-takes'])).toBeNull();
    }
    // An older vault lists no such type: the message is dropped there, and its hello is read as today.
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-takes', own: 2 }, ['hana:approve-hello', 'hana:approve-result'])).toBeNull();
    // A hello is still exactly a hello.
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-hello', own: 2 }, ['hana:approve-hello'])).toBeNull();
  });
});

describe('isOwnAddresses, wide', () => {
  const base = { evm: WALLETS.evm, stellar: WALLETS.stellar };
  it('takes `sui` and `solana` beside the two, on an EVM or Stellar request as before', () => {
    expect(isOwnAddresses(base, 'evm_tx', 'evm', WALLETS.evm)).toBe(true);
    expect(isOwnAddresses({ ...base, sui: SUI_USER }, 'evm_tx', 'evm', WALLETS.evm)).toBe(true);
    expect(isOwnAddresses({ ...base, solana: SOLANA }, 'stellar_tx', 'stellar', WALLETS.stellar)).toBe(true);
    expect(isOwnAddresses({ ...base, sui: SUI_USER, solana: SOLANA }, 'evm_tx', 'evm', WALLETS.evm)).toBe(true);
  });
  it('a Sui transaction only with `sui` equal to the request’s address', () => {
    expect(isOwnAddresses({ ...base, sui: SUI_USER }, 'sui_tx', 'sui', SUI_USER)).toBe(true);
    expect(isOwnAddresses({ ...base, sui: OTHER_SUI }, 'sui_tx', 'sui', SUI_USER)).toBe(false);
    expect(isOwnAddresses(base, 'sui_tx', 'sui', SUI_USER)).toBe(false);
    expect(isOwnAddresses({ ...base, sui: SUI_USER }, 'sui_message', 'sui', SUI_USER)).toBe(false);
  });
  it('refuses another key, a non-canonical Sui address, a non-Solana address, an undefined value', () => {
    for (const v of [
      { ...base, near: 'x' },
      { ...base, sui: SUI_USER.toUpperCase().replace('0X', '0x') },
      { ...base, sui: SUI_USER.slice(0, -2) },
      { ...base, sui: 5 },
      { ...base, solana: WALLETS.evm },
      { ...base, sui: undefined },
    ]) {
      expect(isOwnAddresses(v, 'evm_tx', 'evm', WALLETS.evm), JSON.stringify(v)).toBe(false);
    }
  });
  it('ownAddressesOf copies the wide form; isWideOwnAddresses tells the two apart', () => {
    const own = { ...base, sui: SUI_USER };
    expect(ownAddressesOf({ kind: 'sui_tx', chain: 'sui', address: SUI_USER, ownAddresses: own })).toEqual(own);
    expect(isWideOwnAddresses(own)).toBe(true);
    expect(isWideOwnAddresses(base)).toBe(false);
    expect(isWideOwnAddresses({ ...base, solana: SOLANA })).toBe(true);
  });
  it('the request validator takes a Sui request with its wide form, and refuses a wrong one whole', () => {
    const msg = (ownAddresses: unknown) => ({ v: 1, t: 'hana:approve-request', id: 'ab'.repeat(16), appName: 'App', parentOrigin: 'https://app.example', kind: 'sui_tx', chain: 'sui', address: SUI_USER, bytes: BRIDGE.bytes, context: { suiNetwork: 'mainnet' }, position: 1, queued: 1, ownAddresses });
    expect(parseWindowMessage(msg({ ...base, sui: SUI_USER }), ['hana:approve-request'])).not.toBeNull();
    expect(parseWindowMessage(msg({ ...base, sui: OTHER_SUI }), ['hana:approve-request'])).toBeNull();
    expect(parseWindowMessage(msg(base), ['hana:approve-request'])).toBeNull();
  });
});

describe('sodaxOwnAddresses, wide', () => {
  it('a Sui-signed bridge and swap: the wide form with `sui`, only given the user’s Sui address', () => {
    const wallets = { ...BUILT_WALLETS, sui: SUI_USER, solana: SOLANA };
    expect(sodaxOwnAddresses(BRIDGE, wallets, opts)).toEqual({ ...BUILT_WALLETS, sui: SUI_USER });
    expect(sodaxOwnAddresses(SWAP, wallets, opts)).toEqual({ ...BUILT_WALLETS, sui: SUI_USER });
    expect(sodaxOwnAddresses(BRIDGE, BUILT_WALLETS, opts)).toBeNull();
    expect(sodaxOwnAddresses(BRIDGE, { ...BUILT_WALLETS, sui: OTHER_SUI }, opts)).toBeNull();
    // Another user's EVM address as the payout's: not the user's own.
    expect(sodaxOwnAddresses(BRIDGE, { ...wallets, evm: OTHER_EVM }, opts)).toBeNull();
  });
  it('never for a Sui deposit said to be testnet, or a whole coin (no amount in the bytes)', () => {
    const wallets = { ...BUILT_WALLETS, sui: SUI_USER };
    expect(sodaxOwnAddresses(suiSubject(BRIDGE.bytes, SUI_USER, 'testnet'), wallets, opts)).toBeNull();
    expect(sodaxOwnAddresses(suiSubject(bytesOf('Sui USDC → Base USDC (whole coin)')), wallets, opts)).toBeNull();
  });
  it('an EVM payout on Sui or Solana: the wide form with that network’s key only; given `{evm, stellar}`, today’s null', () => {
    const toSui = subjectOf(SDK_FIXTURES.solsuiSwaps.find((c) => c.name === 'Base USDC → Sui USDC' && (c.fee === undefined || c.fee === 'none'))!);
    const toSolana = subjectOf(SDK_FIXTURES.solsuiSwaps.find((c) => c.name === 'Base USDC → Solana USDC' && (c.fee === undefined || c.fee === 'none'))!);
    const wide = { ...WALLETS, sui: SDK_FIXTURES.suiUser, solana: SOLANA };
    const o = { listing: REVIEWED_SODAX_LISTING, nowMs: NOW };
    expect(sodaxOwnAddresses(toSui, wide, o)).toEqual({ ...WALLETS, sui: SDK_FIXTURES.suiUser });
    expect(sodaxOwnAddresses(toSolana, wide, o)).toEqual({ ...WALLETS, solana: SOLANA });
    expect(sodaxOwnAddresses(toSui, WALLETS, o)).toBeNull();
    expect(sodaxOwnAddresses(toSolana, WALLETS, o)).toBeNull();
  });
  it('an EVM swap paying out on Stellar: exactly `{evm, stellar}` with the wide wallets too (never the wide form)', () => {
    const s = subjectOf(swapFixture('Base USDC → Stellar USDC'));
    const narrow = sodaxOwnAddresses(s, WALLETS, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW });
    const wide = sodaxOwnAddresses(s, { ...WALLETS, sui: SDK_FIXTURES.suiUser, solana: SOLANA }, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW });
    expect(wide).toEqual(narrow);
    if (wide) expect(isWideOwnAddresses(wide)).toBe(false);
  });
  it('every Sodax fixture: the narrow answer is today’s (the wide wallets add keys only where a payout or the signer is on Sui or Solana)', () => {
    const o = { listing: REVIEWED_SODAX_LISTING, nowMs: NOW };
    for (const c of [...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges, ...SDK_FIXTURES.solsuiSwaps, ...SDK_FIXTURES.solsuiBridges]) {
      const s = subjectOf(c);
      const narrow = sodaxOwnAddresses(s, WALLETS, o);
      const wide = sodaxOwnAddresses(s, { ...WALLETS, sui: SDK_FIXTURES.suiUser, solana: SOLANA }, o);
      if (narrow) expect(wide, c.name).toEqual(narrow);
      if (wide && !isWideOwnAddresses(wide)) expect(narrow, c.name).toEqual(wide);
    }
  });
});

describe('the Sodax option: a package other than the reviewed one, given Sodax’s own objects', () => {
  const tx = decodeSuiTransactionData(BRIDGE.bytes);
  const call = tx.commands.at(-1) as Extract<(typeof tx.commands)[number], { kind: 'MoveCall' }>;
  const upgraded = { ...tx, commands: [...tx.commands.slice(0, -1), { ...call, package: `0x${'5d'.repeat(32)}` }] } as typeof tx;
  const sodax = { chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER, listing: MAINNET_DEMO, receivers: { wallets: { ...BUILT_WALLETS, sui: SUI_USER } }, nowMs };

  it('is `sui_sodax_changed` in the Tech Lead’s words, under the option on mainnet only', () => {
    const r = suiTransaction(upgraded, SUI_USER, 'mainnet', { sodax });
    expect(r).toEqual({ ok: false, reason: 'sui_sodax_changed', message: 'Sodax changed this program since Journear checked it.' });
    expect(SUI_TRANSACTION_REFUSALS.sui_sodax_changed).toBe(r.ok ? '' : r.message);
    // Without the option, or said to be testnet: today's rule, unchanged.
    expect(suiTransaction(upgraded, SUI_USER, 'mainnet')).toEqual(suiSendTransaction(upgraded, SUI_USER, 'mainnet'));
    expect(suiTransaction(upgraded, SUI_USER, 'testnet', { sodax })).toEqual(suiSendTransaction(upgraded, SUI_USER, 'testnet'));
    expect(suiTransaction(upgraded, SUI_USER, 'mainnet', { sodax: { ...sodax, chainIdentifier: 'another' } })).toEqual(suiSendTransaction(upgraded, SUI_USER, 'mainnet'));
  });
  it('a call into another package that passes neither object is today’s refusal', () => {
    const inputs = tx.inputs.map((i) => (i.kind === 'SharedObject' ? { ...i, objectId: `0x${'77'.repeat(32)}` } : i));
    const other = { ...upgraded, inputs } as typeof tx;
    expect(suiTransaction(other, SUI_USER, 'mainnet', { sodax })).toEqual(suiSendTransaction(other, SUI_USER, 'mainnet'));
  });
});
