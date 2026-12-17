// Solana and Sui mainnet, piece M2a (D1137, D1163): core now names both mainnets (their identities, for the network
// checks to ask for), but nothing can ask for, approve or sign a mainnet Solana or Sui transaction. Each gate the M2
// plan's section 2 lists in core is pinned here by behaviour, so a later piece that opens one has to change this file
// on purpose. The signers' rules are also pinned by their source lines: a tripwire, not a proof, beside the behaviour.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  SOLANA_DEVNET_GENESIS_HASH,
  SOLANA_GENESIS_HASH_OF,
  SOLANA_MAINNET_GENESIS_HASH,
  SOLANA_SDK_MIN,
  SUI_CHAIN_IDENTIFIER_OF,
  SUI_MAINNET_CHAIN_IDENTIFIER,
  SUI_SDK_MIN,
  SUI_TESTNET_CHAIN_IDENTIFIER,
  type PortRequest,
  approvalContent,
  approvalContextString,
  base64Encode,
  isSolanaCheckNetwork,
  isSolanaNetwork,
  isSuiCheckNetwork,
  isSuiNetwork,
  mainnetOfRequest,
  newRequestId,
  parsePortRequest,
  parseWindowMessage,
  signSolanaTransfer,
  signSuiTransfer,
} from './entries.ts';
import { PublicKey } from '@solana/web3.js';
import { TOKEN_SEND_LEGACY } from './solana-token-fixtures.ts';
import { PLAIN_LEGACY, USER_ADDRESS as SOLANA_USER, USER_SEED, messageOf } from './solana-fixtures.ts';
import { PLAIN_BYTES as SUI_PLAIN, USER_ADDRESS as SUI_USER, USER_SEED as SUI_SEED, VALID_DURING, plainData, serialize } from './sui-fixtures.ts';

const MAINNET_NAMES = ['mainnet', 'mainnet-beta', 'Mainnet', 'MAINNET', ' mainnet', 'testnet', 'devnet ', ''];
const port = (method: 'solana_signTransaction' | 'sui_signTransaction', network: unknown) =>
  parsePortRequest({ v: 1, id: 'a', method, params: { network, transaction: base64Encode(method === 'solana_signTransaction' ? PLAIN_LEGACY() : SUI_PLAIN()) } });

describe('the mainnet identities core names', () => {
  it('Solana mainnet-beta’s genesis hash and Sui mainnet’s chain identifier, beside the test networks’, in frozen maps', () => {
    expect(SOLANA_MAINNET_GENESIS_HASH).toBe('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d');
    expect(SUI_MAINNET_CHAIN_IDENTIFIER).toBe('4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S');
    expect(SOLANA_GENESIS_HASH_OF).toEqual({ devnet: SOLANA_DEVNET_GENESIS_HASH, mainnet: SOLANA_MAINNET_GENESIS_HASH });
    expect(SUI_CHAIN_IDENTIFIER_OF).toEqual({ testnet: SUI_TESTNET_CHAIN_IDENTIFIER, mainnet: SUI_MAINNET_CHAIN_IDENTIFIER });
    expect(Object.isFrozen(SOLANA_GENESIS_HASH_OF) && Object.isFrozen(SUI_CHAIN_IDENTIFIER_OF)).toBe(true);
    expect(SOLANA_MAINNET_GENESIS_HASH).not.toBe(SOLANA_DEVNET_GENESIS_HASH);
    expect(SUI_MAINNET_CHAIN_IDENTIFIER).not.toBe(SUI_TESTNET_CHAIN_IDENTIFIER);
  });

  it('the check-network names are exactly the map’s own keys', () => {
    expect(['devnet', 'mainnet'].every(isSolanaCheckNetwork)).toBe(true);
    expect(['testnet', 'mainnet'].every(isSuiCheckNetwork)).toBe(true);
    for (const v of ['mainnet-beta', 'testnet', 'Mainnet', '', 'toString', '__proto__', 'constructor', null, 1]) expect(isSolanaCheckNetwork(v)).toBe(false);
    for (const v of ['devnet', 'Mainnet', '', 'toString', '__proto__', 'constructor', null, 1]) expect(isSuiCheckNetwork(v)).toBe(false);
  });
});

describe('nothing switches on (M2 plan, section 2)', () => {
  it('gate 2: the port’s network names are still devnet and testnet only', () => {
    expect(isSolanaNetwork('devnet')).toBe(true);
    expect(isSuiNetwork('testnet')).toBe(true);
    for (const n of MAINNET_NAMES) {
      expect(isSolanaNetwork(n)).toBe(false);
      if (n !== 'testnet') expect(isSuiNetwork(n)).toBe(false);
    }
    expect(isSuiNetwork('devnet')).toBe(false);
  });

  it('gate 2: a port request naming any mainnet is refused as a bad request', () => {
    expect(port('solana_signTransaction', 'devnet')).not.toBeNull();
    expect(port('sui_signTransaction', 'testnet')).not.toBeNull();
    for (const n of MAINNET_NAMES) {
      expect(port('solana_signTransaction', n)).toBeNull();
      if (n !== 'testnet') expect(port('sui_signTransaction', n)).toBeNull();
    }
    expect(port('sui_signTransaction', 'devnet')).toBeNull();
  });

  it('gate 2: an approval context naming mainnet is refused, in the digest’s context and in the window’s message', () => {
    expect(() => approvalContextString('solana', { solanaNetwork: 'mainnet' } as never)).toThrow();
    expect(() => approvalContextString('sui', { suiNetwork: 'mainnet' } as never)).toThrow();
    for (const [method, chain, address, key, test] of [
      ['solana_signTransaction', 'solana', SOLANA_USER, 'solanaNetwork', 'devnet'],
      ['sui_signTransaction', 'sui', SUI_USER, 'suiNetwork', 'testnet'],
    ] as const) {
      const req = port(method, test) as Extract<PortRequest, { method: typeof method }>;
      const { bytes, context } = approvalContent(req);
      expect(context).toEqual({ [key]: test });
      const msg = { v: 1, t: 'hana:approve-request', id: newRequestId(), appName: 'Partner', parentOrigin: 'https://partner.example', kind: `${chain}_tx`, chain, address, bytes, context, position: 1, queued: 1 };
      expect(parseWindowMessage(msg, ['hana:approve-request'])).not.toBeNull();
      for (const n of MAINNET_NAMES) if (n !== test) expect(parseWindowMessage({ ...msg, context: { [key]: n } }, ['hana:approve-request'])).toBeNull();
      expect(parseWindowMessage({ ...msg, context: { [key]: chain === 'solana' ? 'testnet' : 'devnet' } }, ['hana:approve-request'])).toBeNull();
    }
  });

  it('gate 3: the chains’ SDK version gates are unchanged, and no mainnet gate exists yet (M3 and M4 add them)', async () => {
    expect(SOLANA_SDK_MIN).toBe('0.9.0');
    expect(SUI_SDK_MIN).toBe('0.9.0');
    const core = await import('./entries.ts');
    expect(Object.keys(core).filter((k) => /MAINNET_SDK_MIN/u.test(k))).toEqual([]);
  });

  it('gate 5: mainnetOfRequest still returns null for both methods (no mainnet demo route for Solana or Sui until M3)', () => {
    expect(mainnetOfRequest(port('solana_signTransaction', 'devnet') as never)).toBeNull();
    expect(mainnetOfRequest(port('sui_signTransaction', 'testnet') as never)).toBeNull();
  });

  it('gate 6, by behaviour: Sui’s signer refuses what names mainnet; Solana’s has nothing to read a network from', () => {
    // Solana: a message names no network, so the signer has nothing to refuse by: its 'devnet' only picks the token
    // list (a mint devnet doesn't list, mainnet's USDC included, reads as unlisted and still signs). Solana's network
    // gates are the port (gate 2) and the vault's provider check before any popup; this pins that the signer is no gate.
    expect(() => signSolanaTransfer(USER_SEED, messageOf(PLAIN_LEGACY()))).not.toThrow();
    expect(() => signSolanaTransfer(USER_SEED, messageOf(TOKEN_SEND_LEGACY({ mint: new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') })))).not.toThrow();
    // Sui: an expiry naming mainnet's chain is refused (sui_other_network); testnet's signs.
    const d = plainData();
    expect(() => signSuiTransfer(SUI_SEED, serialize({ V1: { ...d.V1, expiration: VALID_DURING() } }))).not.toThrow();
    expect(() => signSuiTransfer(SUI_SEED, serialize({ V1: { ...d.V1, expiration: VALID_DURING(SUI_MAINNET_CHAIN_IDENTIFIER) } }))).toThrow(/network/u);
  });

  it('gate 6, tripwire: the signers’ own rule lines still name the test networks only', () => {
    // signSolanaTransfer re-checks its message on devnet's rule, and suiTransaction ties reservations and expiries to
    // testnet (a mainnet one is sui_other_network): M3 changes these, on purpose, with this pin.
    const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    expect(src('solana/sign.ts')).toContain("solanaTransaction(decodeSolanaMessage(messageBytes), me, 'devnet')");
    const sui = src('sui/codec.ts');
    expect(sui).toContain("if (ref.objectId !== suiCoinReservationId(me, SUI_TESTNET_CHAIN_IDENTIFIER)) return refuse(ref.objectId === suiCoinReservationId(me, SUI_MAINNET_CHAIN_IDENTIFIER) ? 'sui_other_network' : 'sui_other_inputs');");
    expect(sui).toContain("if (namesChain && exp.chain !== SUI_TESTNET_CHAIN_IDENTIFIER) return refuse('sui_other_network');");
  });
});
