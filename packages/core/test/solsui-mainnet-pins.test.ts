// Solana and Sui mainnet, piece M2a (D1137, D1163): core now names both mainnets (their identities, for the network
// checks to ask for), but nothing can ask for, approve or sign a mainnet Solana or Sui transaction. Each gate the M2
// plan's section 2 lists in core is pinned here by behaviour, so a later piece that opens one has to change this file
// on purpose. The signers' rules are also pinned by their source lines: a tripwire, not a proof, beside the behaviour.
// M3c changed gate 6 on purpose (the signers and rules take a required network); M3d gates 2 and 5 for Solana, and
// M3e the same two gates for Sui.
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

/** Solana mainnet USDC (M3c's list; MAINNET_DEMO.solana's). */
const MAINNET_SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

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

describe('what M3d and M3e open, and what stays shut (M2 plan, section 2; M3 plan, section 1.6)', () => {
  // M3d changed gates 2 and 5 on purpose for Solana, M3e for Sui: the port, the approval context's guard and
  // mainnetOfRequest take each chain's `mainnet` together (one without the others would let a mainnet send through as a
  // test one, or refuse it where the vault expects to value it). The vault, not core, decides who may sign one.
  it('gate 2: Solana’s port names are devnet and mainnet, exactly; Sui’s testnet and mainnet, exactly', () => {
    expect(isSolanaNetwork('devnet')).toBe(true);
    expect(isSolanaNetwork('mainnet')).toBe(true);
    expect(isSuiNetwork('testnet')).toBe(true);
    expect(isSuiNetwork('mainnet')).toBe(true);
    for (const n of MAINNET_NAMES) {
      if (n !== 'mainnet') expect(isSolanaNetwork(n)).toBe(false);
      if (n !== 'testnet' && n !== 'mainnet') expect(isSuiNetwork(n)).toBe(false);
    }
    expect(isSuiNetwork('devnet')).toBe(false);
    for (const v of ['toString', '__proto__', 'constructor', null, 1, ['mainnet'], { mainnet: true }]) {
      expect(isSolanaNetwork(v)).toBe(false);
      expect(isSuiNetwork(v)).toBe(false);
    }
  });

  it('gate 2: a port request naming Solana or Sui mainnet parses; any other spelling is refused as a bad request', () => {
    expect(port('solana_signTransaction', 'devnet')).not.toBeNull();
    expect(port('solana_signTransaction', 'mainnet')).not.toBeNull();
    expect(port('sui_signTransaction', 'testnet')).not.toBeNull();
    expect(port('sui_signTransaction', 'mainnet')).not.toBeNull();
    for (const n of MAINNET_NAMES) {
      if (n !== 'mainnet') expect(port('solana_signTransaction', n)).toBeNull();
      if (n !== 'testnet' && n !== 'mainnet') expect(port('sui_signTransaction', n)).toBeNull();
    }
    expect(port('sui_signTransaction', 'devnet')).toBeNull();
  });

  it('gate 2: an approval context naming Solana or Sui mainnet is taken, in the digest’s context and in the window’s message', () => {
    expect(approvalContextString('solana', { solanaNetwork: 'mainnet' })).toBe('solana:mainnet');
    expect(approvalContextString('sui', { suiNetwork: 'mainnet' })).toBe('sui:mainnet');
    for (const [method, chain, address, key, opened] of [
      ['solana_signTransaction', 'solana', SOLANA_USER, 'solanaNetwork', ['devnet', 'mainnet']],
      ['sui_signTransaction', 'sui', SUI_USER, 'suiNetwork', ['testnet', 'mainnet']],
    ] as const) {
      for (const network of opened) {
        const req = port(method, network) as Extract<PortRequest, { method: typeof method }>;
        const { bytes, context } = approvalContent(req);
        expect(context).toEqual({ [key]: network });
        const msg = { v: 1, t: 'hana:approve-request', id: newRequestId(), appName: 'Partner', parentOrigin: 'https://partner.example', kind: `${chain}_tx`, chain, address, bytes, context, position: 1, queued: 1 };
        expect(parseWindowMessage(msg, ['hana:approve-request'])).not.toBeNull();
        for (const n of MAINNET_NAMES) if (!(opened as readonly string[]).includes(n)) expect(parseWindowMessage({ ...msg, context: { [key]: n } }, ['hana:approve-request'])).toBeNull();
        expect(parseWindowMessage({ ...msg, context: { [key]: chain === 'solana' ? 'testnet' : 'devnet' } }, ['hana:approve-request'])).toBeNull();
      }
    }
  });

  it('gates 2 and 5 move together: for every name, the port, the context guard and mainnetOfRequest agree (both chains)', () => {
    for (const [method, chain, key, isNetwork] of [
      ['solana_signTransaction', 'solana', 'solanaNetwork', isSolanaNetwork],
      ['sui_signTransaction', 'sui', 'suiNetwork', isSuiNetwork],
    ] as const) {
      for (const n of [...MAINNET_NAMES, 'devnet']) {
        const req = port(method, n);
        const guard = isNetwork(n);
        expect(req !== null).toBe(guard);
        let context = true;
        try {
          approvalContextString(chain, { [key]: n } as never);
        } catch {
          context = false;
        }
        expect(context).toBe(guard);
        // Only mainnet is mainnet's: a request the port takes is named mainnet's exactly when it says `mainnet`.
        if (req) expect(mainnetOfRequest(req as never)).toEqual(n === 'mainnet' ? { chain, network: 'mainnet' } : null);
      }
    }
  });

  it('gate 3: the chains’ SDK version gates are unchanged, and no mainnet gate exists yet (M3 and M4 add them)', async () => {
    expect(SOLANA_SDK_MIN).toBe('0.9.0');
    expect(SUI_SDK_MIN).toBe('0.9.0');
    const core = await import('./entries.ts');
    expect(Object.keys(core).filter((k) => /MAINNET_SDK_MIN/u.test(k))).toEqual([]);
  });

  it('gate 5: mainnetOfRequest names Solana mainnet (M3d) and Sui mainnet (M3e), the demo’s route; devnet and testnet are null', () => {
    expect(mainnetOfRequest(port('solana_signTransaction', 'devnet') as never)).toBeNull();
    expect(mainnetOfRequest(port('solana_signTransaction', 'mainnet') as never)).toEqual({ chain: 'solana', network: 'mainnet' });
    expect(mainnetOfRequest(port('sui_signTransaction', 'testnet') as never)).toBeNull();
    expect(mainnetOfRequest(port('sui_signTransaction', 'mainnet') as never)).toEqual({ chain: 'sui', network: 'mainnet' });
    expect(mainnetOfRequest(parsePortRequest({ v: 1, id: 'm', method: 'sui_signPersonalMessage', params: { message: base64Encode(new TextEncoder().encode('mainnet')) } }) as never)).toBeNull();
    // A message names no network: still null, whatever it says.
    expect(mainnetOfRequest(parsePortRequest({ v: 1, id: 'm', method: 'solana_signMessage', params: { message: base64Encode(new TextEncoder().encode('mainnet')) } }) as never)).toBeNull();
  });

  // Gate 6, rewritten on purpose in M3c (the M3 plan's section 1.5; D1172): the signers and the rules take a
  // required network, which the vault passes from the approved subject, and a mint or coin type only the other
  // network lists is refused offline. Still no gate by itself: the port (gate 2) and the vault's provider checks are.
  it('gate 6, by behaviour: the network is required, and the Solana signer is still no network gate', () => {
    const plain = messageOf(PLAIN_LEGACY());
    // The same plain SOL bytes sign under either name, to the same signature: a message names no network, so nobody
    // may mistake the argument for a binding.
    const onDevnet = signSolanaTransfer(USER_SEED, plain, 'devnet');
    expect(signSolanaTransfer(USER_SEED, plain, 'mainnet')).toEqual(onDevnet);
    // No network, or one the rules don't know: a type error, and a throw at run time (never a default).
    // @ts-expect-error the network is required
    expect(() => signSolanaTransfer(USER_SEED, plain)).toThrow(TypeError);
    for (const n of ['mainnet-beta', 'testnet', '', 'toString', null]) expect(() => signSolanaTransfer(USER_SEED, plain, n as never)).toThrow(TypeError);
    // A token send signs only under the network whose list names its mint (solana_other_network otherwise).
    const mainnetUsdc = messageOf(TOKEN_SEND_LEGACY({ mint: new PublicKey(MAINNET_SOLANA_USDC) }));
    const devnetUsdc = messageOf(TOKEN_SEND_LEGACY());
    expect(() => signSolanaTransfer(USER_SEED, mainnetUsdc, 'mainnet')).not.toThrow();
    expect(() => signSolanaTransfer(USER_SEED, mainnetUsdc, 'devnet')).toThrow('This token is on another Solana network');
    expect(() => signSolanaTransfer(USER_SEED, devnetUsdc, 'devnet')).not.toThrow();
    expect(() => signSolanaTransfer(USER_SEED, devnetUsdc, 'mainnet')).toThrow('This token is on another Solana network');
    // Sui: an expiry naming a chain must name the given network's; required too.
    const d = plainData();
    const testnetExpiry = serialize({ V1: { ...d.V1, expiration: VALID_DURING() } });
    const mainnetExpiry = serialize({ V1: { ...d.V1, expiration: VALID_DURING(SUI_MAINNET_CHAIN_IDENTIFIER) } });
    expect(() => signSuiTransfer(SUI_SEED, testnetExpiry, 'testnet')).not.toThrow();
    expect(() => signSuiTransfer(SUI_SEED, mainnetExpiry, 'testnet')).toThrow(/Sui testnet/u);
    expect(() => signSuiTransfer(SUI_SEED, mainnetExpiry, 'mainnet')).not.toThrow();
    expect(() => signSuiTransfer(SUI_SEED, testnetExpiry, 'mainnet')).toThrow('This is for another Sui network');
    // @ts-expect-error the network is required
    expect(() => signSuiTransfer(SUI_SEED, testnetExpiry)).toThrow(TypeError);
    for (const n of ['devnet', 'Mainnet', '', null]) expect(() => signSuiTransfer(SUI_SEED, testnetExpiry, n as never)).toThrow(TypeError);
  });

  it('gate 6, tripwire: no default network in the rules or signers, and the vault signs with the approved subject’s', () => {
    const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    // No default network left anywhere a rule, signer or preview source takes one: neither a parameter default
    // (`network: X = 'devnet'`) nor a fallback (`network === undefined ? 'devnet'`, `network ?? 'devnet'`).
    for (const f of ['solana/token.ts', 'solana/sign.ts', 'solana/sodax-transaction.ts', 'solana/token-build.ts', 'solana-preview/token-seam.ts', 'solana-preview/source.ts', 'sui/codec.ts', 'sui/token.ts', 'sui/sign.ts', 'sui-preview/source.ts']) {
      expect(src(f), f).not.toMatch(/network(: \w+)? = '(devnet|testnet|mainnet)'|network === undefined \? '|network \?\? '/u);
    }
    expect(src('solana-preview/source.ts')).toContain('readonly network: SolanaCheckNetwork;');
    expect(src('sui-preview/source.ts')).toContain('readonly network: SuiCheckNetwork;');
    // M6f: the opt-in Sodax rule, with the same approved network (no default) and the caller's option (the vault passes none).
    expect(src('solana/sign.ts')).toContain('solanaSodaxTransaction(decodeSolanaMessage(messageBytes), me, network, options)');
    const sui = src('sui/codec.ts');
    expect(sui).toContain('suiCoinReservationId(me, SUI_CHAIN_IDENTIFIER_OF[network])');
    expect(sui).toContain("if (namesChain && exp.chain !== SUI_CHAIN_IDENTIFIER_OF[network]) return suiRefusal('sui_other_network', network);");
    // The vault's two signer calls take the network from the approved subject (checked against the request again).
    const vault = readFileSync(new URL('../../web/src/vault/signing.ts', import.meta.url), 'utf8');
    expect(vault).toContain('const network = approvedSolanaNetwork(subject, request.params.network);');
    expect(vault).toContain('signSolanaTransfer(seed, bytes, network, options)');
    expect(vault).toContain('const network = approvedSuiNetwork(subject, request.params.network);');
    // M5f: the Sodax option goes beside it only as the network check gave it back, and only on mainnet.
    expect(vault).toContain('signSuiTransfer(seed, bytes, network, sodax)');
    expect(vault).toContain("const sodax = network === 'mainnet' && suiSodax ? { sodax: suiSodax } : {};");
    expect(vault.match(/signSolanaTransfer\(/gu)?.length).toBe(1);
    expect(vault.match(/signSuiTransfer\(/gu)?.length).toBe(1);
  });
});
