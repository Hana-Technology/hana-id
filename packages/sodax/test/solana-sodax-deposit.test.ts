// signAndSendSodaxDeposit (the Solana and Sui mainnet plan, piece M6i): a Sodax deposit from Solana built in Sodax's
// raw mode, signed with its details (`sodaxData`) and broadcast; and the kit path's developer message.
//
// The deposits are the ones @sodax/sdk 2.4.0 builds in raw mode (core's sodax-solana-sdk-built.json, rebuilt here
// from the installed SDK when it is there). Two stand-ins answer for the vault: today's (it refuses every Sodax deposit:
// details beside anything but a call to Sodax's asset manager are refused, then the plain and token rule refuses the
// deposit itself) and one for after the vault piece, which reads the deposit whole with core's own reader against the
// details before signing. Each refusal before the window: its reason, no window, no vault request, no RPC call.
//
// The rebuild test needs @sodax/sdk installed: SODAX_SDK_DIR, else ~/Documents/hana-id-sample-partner. Where it isn't,
// that one test is skipped, unless REQUIRE_SODAX_SDK=1 is set, which makes it fail instead:
//
//   REQUIRE_SODAX_SDK=1 pnpm --filter @hana-id/sodax exec vitest run test/solana-sodax-deposit.test.ts
import { readFileSync, existsSync } from 'node:fs';
import { createPrivateKey, sign as edSign } from 'node:crypto';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SODAX_DATA_MAX_BYTES, SOLANA_REFUSALS, base64Decode, base64Encode, decodeSolanaTransaction, encodeSolanaTransaction, isSodaxDataHex, solanaSignedBy, solanaTransaction } from '@hana-id/core';
import { HanaError } from '@hana-id/web';
import { TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import base58 from 'bs58';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { MAINNET_DEMO } from '../../core/src/mainnet-demo.ts';
import { solanaSodaxTransaction } from '../../core/src/solana/sodax-transaction.ts';
import { sodaxHubWallet } from '../../core/src/sodax-deposit.ts';
import { SODAX_DEPOSIT_NEEDS_RAW_MODE, SODAX_DEPOSIT_NOT_ON_DEVNET, type SodaxSolanaDepositSent, type SodaxSolanaProvider, type SodaxSolanaRawDeposit, createSodaxSolanaProvider, registerSodaxSolanaWallet } from '../src/solana.ts';
import { SODAX_PAYLOAD_SHAPE, SODAX_RELAY_NOT_OURS, sodaxDepositNetwork } from '../src/solana-provider.ts';
import { checkSodaxSolanaDeposit } from '../src/solana-sign.ts';
import { FakeNetwork, rejection } from './helpers.ts';
import { BLOCKHASH, FakeHana, FakeSolanaVault, KEY, OTHER_SOLANA, SEED, SIGNED_IN_OTHER, SOLANA, SOLANA_OFF, sodaxDepositIxs, sodaxSendMessageIxs, transfer, v0, windowGate } from './solana-helpers.ts';

const RPC = 'https://solana-rpc.test';
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const NOT_OURS = 'The address is not the Journear Passport account';
const DISPOSED = 'This Journear Passport provider was disposed';
const OFF_WORDS = 'Not logged in, or Solana isn’t on in this Journear Passport environment';
const DEPOSIT_SHAPE = "signAndSendSodaxDeposit takes Sodax's raw-mode result: { tx: { from, data }, relayData: { address, payload } } (data: the transaction, base64)";
const ONE_INSTRUCTION = 'Journear signs only a plain SOL or token send on Solana for now';

// ---- the SDK-built deposits ----

const FIXTURES = fileURLToPath(new URL('../../core/test/fixtures/', import.meta.url));
interface BuiltDeposit {
  name: string;
  built: true;
  reading: 'swap' | 'bridge';
  amount: string;
  tx: { from: string; to: string; value: string; data: string };
  relayData: { address: string; payload: string };
}
interface BuiltFile {
  sdk: string;
  user: string;
  hubWallet: string;
  blockhash: string;
  deposits: BuiltDeposit[];
  nodeAnswers: Record<string, unknown>;
}
const BUILT = JSON.parse(readFileSync(`${FIXTURES}sodax-solana-sdk-built.json`, 'utf8')) as BuiltFile;
const NOW_MS = Date.UTC(2026, 11, 18, 12);
/** The capture's made-up user's own wallets (capture-sodax-solana-sdk.mjs). */
const WALLETS = {
  evm: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826',
  stellar: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
  solana: SOLANA,
  sui: '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3',
} as const;

/** Sodax's raw-mode result as an app holds it (`value` a bigint again). */
const raw = (d: BuiltDeposit): SodaxSolanaRawDeposit => ({ tx: { ...d.tx, value: BigInt(d.tx.value) }, relayData: { ...d.relayData } });
const SOL_SWAP = BUILT.deposits[0]!;
const USDC_BRIDGE = BUILT.deposits[2]!;

/** The SDK's installed copy: SODAX_SDK_DIR, else the sample partner's checkout beside this one. */
const SDK_DIR = process.env.SODAX_SDK_DIR ?? `${homedir()}/Documents/hana-id-sample-partner`;
const SDK_FOUND = existsSync(`${SDK_DIR}/node_modules/@sodax/sdk/dist/index.mjs`);
/** REQUIRE_SODAX_SDK=1: the rebuild must run (it fails, rather than skips, when the SDK isn't there). */
const SDK_REQUIRED = process.env.REQUIRE_SODAX_SDK === '1';

describe('the SDK-built deposits (sodax-solana-sdk-built.json)', () => {
  it('are @sodax/sdk 2.4.0’s, for packages/sodax’s test key, to its own hub wallet, unsigned, with mixed-case details', () => {
    expect(BUILT.sdk).toBe('2.4.0');
    expect([BUILT.user, BUILT.hubWallet]).toEqual([SOLANA, sodaxHubWallet(1, KEY.publicKey.toBytes())]);
    expect(BUILT.deposits.map((d) => d.name)).toEqual(['Solana SOL → Base USDC', 'Solana USDC → Base ETH', 'Solana USDC → Base USDC', 'Solana USDC → Arbitrum USDC', 'Solana USDC → Stellar USDC', 'Solana USDC → Sui USDC']);
    for (const d of BUILT.deposits) {
      expect([d.tx.from, d.tx.to, d.relayData.address], d.name).toEqual([SOLANA, 'AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH', BUILT.hubWallet]);
      const tx = decodeSolanaTransaction(base64Decode(d.tx.data));
      expect(tx.signatures.every((s) => s.every((b) => b === 0)), d.name).toBe(true);
      expect(isSodaxDataHex(d.relayData.payload.toLowerCase()), d.name).toBe(true);
    }
    // The SDK's details carry checksummed EVM addresses: not the port's one spelling until lowercased.
    expect(BUILT.deposits.filter((d) => !isSodaxDataHex(d.relayData.payload)).map((d) => d.name)).toEqual(BUILT.deposits.filter((d) => /Base|Arbitrum/u.test(d.name)).map((d) => d.name));
  });

  it('core’s reader reads each whole against its details, as the vault will (swap or bridge, the amount)', () => {
    for (const d of BUILT.deposits) {
      const { message } = decodeSolanaTransaction(base64Decode(d.tx.data));
      const data = Uint8Array.from(Buffer.from(d.relayData.payload.slice(2), 'hex'));
      const r = solanaSodaxTransaction(message, SOLANA, 'mainnet', { sodax: { listing: MAINNET_DEMO, receivers: { wallets: WALLETS }, nowMs: NOW_MS, data } });
      expect(r.ok && r.send === 'sodax' ? [r.deposit.kind, r.deposit.amount.toString()] : r, d.name).toEqual([d.reading, d.amount]);
    }
  });

  it.skipIf(!SDK_FOUND && !SDK_REQUIRED)('the installed SDK builds them again, byte for byte (offline, from the recorded node answers)', async () => {
    expect(SDK_FOUND, `REQUIRE_SODAX_SDK=1 but no @sodax/sdk in ${SDK_DIR}/node_modules (set SODAX_SDK_DIR)`).toBe(true);
    const capture = (await import(`${FIXTURES}capture-sodax-solana-sdk.mjs`)) as { buildSodaxSolanaDeposits: (dir: string, read: (m: string, p: unknown) => Promise<unknown>) => Promise<BuiltFile> };
    const replay = async (method: string, params: unknown) => {
      const k = `${method} ${JSON.stringify(params)}`;
      if (!Object.hasOwn(BUILT.nodeAnswers, k)) throw new Error(`no recorded answer for ${k}`);
      return BUILT.nodeAnswers[k];
    };
    const again = await capture.buildSodaxSolanaDeposits(SDK_DIR, replay);
    expect(again.sdk).toBe(BUILT.sdk);
    expect(again.deposits).toEqual(BUILT.deposits);
  });
});

// ---- the vault's stand-ins ----

/** An Ed25519 signature by SEED's key (the user's), as the vault's signer makes it. */
function signAsUser(messageBytes: Uint8Array): Uint8Array {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(SEED)]), format: 'der', type: 'pkcs8' });
  return new Uint8Array(edSign(null, messageBytes, key));
}

/**
 * The vault's Solana requests with `sodaxData`. `today`: as vault/signing.ts decides them now (details beside anything
 * but a call to Sodax's asset manager on mainnet are refused, then the plain and token rule, which refuses a deposit).
 * `read`: as after the vault piece, the deposit read whole by core's reader against the details, then signed.
 */
class DepositVault extends FakeSolanaVault {
  mode: 'today' | 'read' = 'today';
  /** What the vault answers instead of signing, to test the checks after the window. */
  answer: ((messageBytes: Uint8Array) => unknown) | null = null;

  constructor() {
    super();
    this.mainnetAllowed = true;
    const plain = this.request;
    this.request = async (method: string, params?: unknown): Promise<unknown> => {
      const p = params as { network: 'devnet' | 'mainnet'; transaction: string; sodaxData?: string };
      if (method !== 'solana_signTransaction' || p.sodaxData === undefined) return plain(method, params);
      this.calls.push({ method, params: p as unknown as Record<string, unknown> });
      if (this.gate) await this.gate;
      // The port's spelling (core protocol.ts), as the vault's parser refuses anything else.
      if (!isSodaxDataHex(p.sodaxData)) throw new HanaError(4100, 'The request is malformed', { reason: 'invalid_request' });
      let decoded: ReturnType<typeof decodeSolanaTransaction>;
      try {
        decoded = decodeSolanaTransaction(base64Decode(p.transaction));
      } catch (e) {
        throw new HanaError(-32602, e instanceof Error ? e.message : 'malformed');
      }
      const data = Uint8Array.from(Buffer.from(p.sodaxData.slice(2), 'hex'));
      if (this.mode === 'today') {
        const r = solanaSodaxTransaction(decoded.message, SOLANA, p.network, { sodax: { listing: MAINNET_DEMO, receivers: 'shown', nowMs: NOW_MS, data } });
        if (!r.ok && r.reason === 'solana_other_program') throw new HanaError(4100, r.message, { reason: r.reason, chain: 'solana' });
        const checked = solanaTransaction(decoded.message, SOLANA, p.network);
        if (!checked.ok) throw new HanaError(4100, checked.message, { reason: checked.reason, chain: 'solana' });
        throw new Error('today’s vault never signs a request with details');
      }
      const r = solanaSodaxTransaction(decoded.message, SOLANA, p.network, { sodax: { listing: MAINNET_DEMO, receivers: { wallets: WALLETS }, nowMs: NOW_MS, data } });
      if (!r.ok) throw new HanaError(4100, r.message, { reason: r.reason, chain: 'solana' });
      if (r.send !== 'sodax') throw new HanaError(4100, SOLANA_REFUSALS.solana_other_program, { reason: 'solana_other_program', chain: 'solana' });
      if (this.reject) throw new HanaError(4001, 'User rejected');
      if (this.answer) return this.answer(decoded.messageBytes);
      const sig = signAsUser(decoded.messageBytes);
      return { signature: base58.encode(sig), signedTransaction: base64Encode(encodeSolanaTransaction([sig], decoded.messageBytes)) };
    };
  }
}

class ProviderHana extends FakeHana {
  readonly tickets: { cancel: ReturnType<typeof vi.fn> }[] = [];
  readonly prepareApproval = vi.fn(() => {
    const ticket = { cancel: vi.fn() };
    this.tickets.push(ticket);
    return ticket;
  });
  constructor(readonly depositVault = new DepositVault()) {
    super(depositVault);
  }
}

let net: FakeNetwork;
let holds: Record<string, Promise<void>>;

beforeEach(() => {
  net = new FakeNetwork();
  holds = {};
  net.rpc.set(RPC, {
    getGenesisHash: MAINNET_GENESIS,
    sendTransaction: (params: unknown) => base58.encode(decodeSolanaTransaction(base64Decode((params as [string])[0])).signatures[0]!),
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { method } = JSON.parse(String(init.body)) as { method: string };
    if (holds[method] !== undefined) await holds[method];
    return net.fetch(url, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(network: 'mainnet' | 'devnet' = 'mainnet', hana = new ProviderHana()) {
  const provider = createSodaxSolanaProvider(hana.client as never, { network, rpcUrl: RPC });
  return { hana, vault: hana.depositVault, provider };
}

async function refusal(p: Promise<unknown>): Promise<HanaError> {
  const e = await rejection(p);
  expect(e).toBeInstanceOf(HanaError);
  return e as HanaError;
}

const rpcMethods = () => net.rpcCalls(RPC).map((c) => c.rpc);
const signRequests = (vault: FakeSolanaVault) => vault.seen('solana_signTransaction').map((c) => c.params);

describe('signAndSendSodaxDeposit: the request', () => {
  it('is a member of the provider, typed for Sodax’s raw-mode result', () => {
    expectTypeOf<SodaxSolanaProvider['signAndSendSodaxDeposit']>().parameters.toEqualTypeOf<[SodaxSolanaRawDeposit]>();
    expectTypeOf<SodaxSolanaProvider['signAndSendSodaxDeposit']>().returns.toEqualTypeOf<Promise<SodaxSolanaDepositSent>>();
    expect(typeof setup().provider.signAndSendSodaxDeposit).toBe('function');
  });

  it('asks the vault for mainnet with the transaction as built and the details lowercased (the port’s one spelling)', async () => {
    const { provider, vault, hana } = setup();
    await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
    expect(signRequests(vault)).toEqual([{ network: 'mainnet', transaction: SOL_SWAP.tx.data, sodaxData: SOL_SWAP.relayData.payload.toLowerCase() }]);
    expect(hana.prepareApproval).toHaveBeenCalledTimes(1);
  });

  it('today: every built deposit ends in the vault’s refusal; the window is let go; nothing is broadcast', async () => {
    for (const d of BUILT.deposits) {
      const { provider, vault, hana } = setup();
      const e = await refusal(provider.signAndSendSodaxDeposit(raw(d)));
      expect([e.code, e.message, (e.data as { reason: string }).reason], d.name).toEqual([4100, ONE_INSTRUCTION, 'solana_not_one_instruction']);
      expect(signRequests(vault), d.name).toHaveLength(1);
      expect(hana.tickets[0]!.cancel, d.name).toHaveBeenCalledTimes(1);
    }
    expect(net.rpcCalls(RPC, 'sendTransaction')).toEqual([]);
  });

  it('once the vault reads deposits: signed by the user, broadcast, the signature and the relay data as given', async () => {
    for (const d of BUILT.deposits) {
      const { provider, vault, hana } = setup();
      vault.mode = 'read';
      const sent = await provider.signAndSendSodaxDeposit(raw(d));
      const { messageBytes } = decodeSolanaTransaction(base64Decode(d.tx.data));
      const broadcast = net.rpcCalls(RPC, 'sendTransaction').at(-1)!;
      expect(solanaSignedBy(base64Decode((broadcast.params as [string])[0]), messageBytes, SOLANA), d.name).toBe(sent.signature);
      expect(sent, d.name).toEqual({ signature: sent.signature, relayData: d.relayData });
      expect(Object.isFrozen(sent) && Object.isFrozen(sent.relayData), d.name).toBe(true);
      expect(hana.tickets[0]!.cancel, d.name).not.toHaveBeenCalled();
    }
    expect(rpcMethods().filter((m) => m !== 'sendTransaction')).toEqual(Array(BUILT.deposits.length).fill('getGenesisHash'));
  });

  it('details that aren’t this deposit’s: the vault refuses (the hash it carries), nothing broadcast', async () => {
    const { provider, vault } = setup();
    vault.mode = 'read';
    const e = await refusal(provider.signAndSendSodaxDeposit({ ...raw(SOL_SWAP), relayData: { ...USDC_BRIDGE.relayData } }));
    expect((e.data as { reason: string }).reason).toBe('solana_other_program');
    expect(net.rpcCalls(RPC, 'sendTransaction')).toEqual([]);
  });

  it('the user rejects in the window: 4001, the window let go, nothing broadcast', async () => {
    const { provider, vault, hana } = setup();
    vault.mode = 'read';
    vault.reject = true;
    expect((await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)))).code).toBe(4001);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
    expect(net.rpcCalls(RPC, 'sendTransaction')).toEqual([]);
  });
});

describe('signAndSendSodaxDeposit: refused before the window', () => {
  const expectNothingAsked = (hana: ProviderHana, vault: FakeSolanaVault) => {
    expect(hana.prepareApproval).not.toHaveBeenCalled();
    expect(vault.calls).toEqual([]);
    expect(net.calls).toEqual([]);
  };

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['no tx', { relayData: SOL_SWAP.relayData }],
    ['no relayData', { tx: SOL_SWAP.tx }],
    ['tx.from not a string', { tx: { ...SOL_SWAP.tx, from: 1 }, relayData: SOL_SWAP.relayData }],
    ['tx.data empty', { tx: { ...SOL_SWAP.tx, data: '' }, relayData: SOL_SWAP.relayData }],
    ['tx.data not base64', { tx: { ...SOL_SWAP.tx, data: '%%%' }, relayData: SOL_SWAP.relayData }],
    ['tx.data over 1232 bytes', { tx: { ...SOL_SWAP.tx, data: base64Encode(new Uint8Array(1233)) }, relayData: SOL_SWAP.relayData }],
    ['relayData.payload not a string', { tx: SOL_SWAP.tx, relayData: { address: SOL_SWAP.relayData.address, payload: 7 } }],
    ['relayData.address missing', { tx: SOL_SWAP.tx, relayData: { payload: SOL_SWAP.relayData.payload } }],
  ])('a shape that isn’t Sodax’s raw result (%s): -32602', async (_, deposit) => {
    const { provider, vault, hana } = setup();
    const e = await refusal(provider.signAndSendSodaxDeposit(deposit as never));
    expect([e.code, e.message]).toEqual([-32602, DEPOSIT_SHAPE]);
    expectNothingAsked(hana, vault);
  });

  it.each([
    ['no 0x', SOL_SWAP.relayData.payload.slice(2)],
    ['0X', `0X${SOL_SWAP.relayData.payload.slice(2)}`],
    ['an odd length', `${SOL_SWAP.relayData.payload}0`],
    ['not hex', `${SOL_SWAP.relayData.payload.slice(0, -2)}zz`],
    ['a space', ` ${SOL_SWAP.relayData.payload}`],
    ['one byte over 8 KiB', `0x${'ab'.repeat(SODAX_DATA_MAX_BYTES + 1)}`],
  ])('details the port can’t carry (%s): -32602', async (_, payload) => {
    const { provider, vault, hana } = setup();
    const e = await refusal(provider.signAndSendSodaxDeposit({ ...raw(SOL_SWAP), relayData: { address: SOL_SWAP.relayData.address, payload } }));
    expect([e.code, e.message]).toEqual([-32602, SODAX_PAYLOAD_SHAPE]);
    expect(SODAX_PAYLOAD_SHAPE).toBe('relayData.payload must be 0x and hex of at most 8192 bytes');
    expectNothingAsked(hana, vault);
  });

  it.each([
    ['exactly 8 KiB, uppercase', `0x${'AB'.repeat(SODAX_DATA_MAX_BYTES)}`],
    ['empty (0x): present, never dropped', '0x'],
  ])('details at the edges go to the vault in the port’s spelling (%s)', async (_, payload) => {
    const { provider, vault } = setup();
    await refusal(provider.signAndSendSodaxDeposit({ ...raw(SOL_SWAP), relayData: { address: SOL_SWAP.relayData.address, payload } }));
    expect(signRequests(vault).map((p) => p.sodaxData)).toEqual([payload.toLowerCase()]);
    expect(isSodaxDataHex(signRequests(vault)[0]!.sodaxData)).toBe(true);
  });

  it('relay data naming another hub wallet: -32602 before the window, nothing asked', async () => {
    for (const address of ['0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B', sodaxHubWallet(1, Uint8Array.from(base58.decode(OTHER_SOLANA))), sodaxHubWallet(21, KEY.publicKey.toBytes()), '0x', 'not an address']) {
      net.calls.length = 0;
      const { provider, vault, hana } = setup();
      const e = await refusal(provider.signAndSendSodaxDeposit({ ...raw(SOL_SWAP), relayData: { address, payload: SOL_SWAP.relayData.payload } }));
      expect([e.code, e.message], address).toEqual([-32602, SODAX_RELAY_NOT_OURS]);
      expectNothingAsked(hana, vault);
    }
    expect(SODAX_RELAY_NOT_OURS).toBe("relayData.address is not this account's Sodax hub wallet");
  });

  it('the user’s own hub wallet in any case is taken (the SDK gives it checksummed)', async () => {
    for (const address of [BUILT.hubWallet, BUILT.hubWallet.toLowerCase(), `0x${BUILT.hubWallet.slice(2).toUpperCase()}`]) {
      const { provider, vault } = setup();
      await refusal(provider.signAndSendSodaxDeposit({ ...raw(SOL_SWAP), relayData: { address, payload: SOL_SWAP.relayData.payload } }));
      expect(signRequests(vault), address).toHaveLength(1);
    }
  });

  it('a devnet provider: -32602 naming mainnet, nothing asked', async () => {
    const { provider, vault, hana } = setup('devnet');
    const e = await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
    expect([e.code, e.message]).toEqual([-32602, sodaxDepositNetwork('devnet')]);
    expect(e.message).toBe("signAndSendSodaxDeposit is for Solana mainnet, where Sodax is; this provider is for devnet");
    expectNothingAsked(hana, vault);
  });

  it('a deposit built for another account: 4100, nothing asked', async () => {
    const { provider, vault, hana } = setup();
    const e = await refusal(provider.signAndSendSodaxDeposit({ ...raw(SOL_SWAP), tx: { ...raw(SOL_SWAP).tx, from: OTHER_SOLANA } }));
    expect([e.code, e.message]).toEqual([4100, NOT_OURS]);
    expectNothingAsked(hana, vault);
  });

  it('logged out or Solana off: 4100 in hana.solana’s words, nothing asked', async () => {
    for (const addresses of [null, SOLANA_OFF]) {
      net.calls.length = 0;
      const hana = new ProviderHana();
      hana.set(addresses);
      const { provider, vault } = setup('mainnet', hana);
      const e = await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
      expect([e.code, e.message]).toEqual([4100, OFF_WORDS]);
      expectNothingAsked(hana, vault);
    }
  });

  it('details beside anything but a call to Sodax’s asset manager: the vault’s refusal, early (and the vault agrees)', async () => {
    const asBuilt = (ixs: Parameters<typeof v0>[0]) => base64Encode(v0(ixs).serialize());
    for (const [name, data] of [
      ['a plain SOL send', asBuilt([transfer()])],
      ['a message to the hub (the connection’s send_message)', asBuilt(sodaxSendMessageIxs())],
    ] as const) {
      const { provider, vault, hana } = setup();
      const deposit = { ...raw(SOL_SWAP), tx: { ...raw(SOL_SWAP).tx, data } };
      const e = await refusal(provider.signAndSendSodaxDeposit(deposit));
      expect([e.code, e.message, (e.data as { reason: string }).reason], name).toEqual([4100, SOLANA_REFUSALS.solana_other_program, 'solana_other_program']);
      expectNothingAsked(hana, vault);
      const late = await rejection(vault.request('solana_signTransaction', { network: 'mainnet', transaction: data, sodaxData: SOL_SWAP.relayData.payload.toLowerCase() }));
      expect((late.data as { reason: string }).reason, name).toBe('solana_other_program');
    }
  });

  it('the deposit check itself: details travel only beside Sodax’s asset manager on mainnet (as core’s rule and the vault)', () => {
    const bytes = base64Decode(SOL_SWAP.tx.data);
    expect(() => checkSodaxSolanaDeposit(bytes, 'mainnet')).not.toThrow();
    expect(() => checkSodaxSolanaDeposit(bytes, 'devnet')).toThrow(SOLANA_REFUSALS.solana_other_program);
    expect(() => checkSodaxSolanaDeposit(v0([transfer()]).serialize(), 'mainnet')).toThrow(SOLANA_REFUSALS.solana_other_program);
    expect(() => checkSodaxSolanaDeposit(Uint8Array.of(1, 2, 3), 'mainnet')).not.toThrow();
  });

  it('dispose() first: 4900, nothing asked', async () => {
    const { provider, vault, hana } = setup();
    provider.dispose();
    const e = await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
    expect([e.code, e.message]).toEqual([4900, DISPOSED]);
    expectNothingAsked(hana, vault);
  });
});

describe('signAndSendSodaxDeposit: after the window opens', () => {
  it('bytes that don’t decode go to the vault, which refuses them; nothing is broadcast', async () => {
    const { provider, vault } = setup();
    const e = await refusal(provider.signAndSendSodaxDeposit({ ...raw(SOL_SWAP), tx: { ...raw(SOL_SWAP).tx, data: base64Encode(Uint8Array.of(1, 2, 3)) } }));
    expect(e.code).toBe(-32602);
    expect(signRequests(vault)).toHaveLength(1);
    expect(net.rpcCalls(RPC, 'sendTransaction')).toEqual([]);
  });

  it('an rpcUrl of another network: refused before the vault, the window let go', async () => {
    net.rpc.set(RPC, { getGenesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' });
    const { provider, vault, hana } = setup();
    const e = await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
    expect([e.code, e.message]).toEqual([-32603, 'rpcUrl is not a Solana mainnet node']);
    expect(vault.calls).toEqual([]);
    expect(hana.tickets[0]!.cancel).toHaveBeenCalledTimes(1);
  });

  it('a vault answer that isn’t the message asked for, or isn’t the user’s signature: 4100, nothing broadcast', async () => {
    const other = Uint8Array.from(decodeSolanaTransaction(v0(sodaxDepositIxs()).serialize()).messageBytes);
    const answers: Record<string, (m: Uint8Array) => unknown> = {
      'another message': () => {
        const sig = signAsUser(other);
        return { signature: base58.encode(sig), signedTransaction: base64Encode(encodeSolanaTransaction([sig], other)) };
      },
      'a signature by nobody': (m) => {
        const sig = new Uint8Array(64).fill(1);
        return { signature: base58.encode(sig), signedTransaction: base64Encode(encodeSolanaTransaction([sig], m)) };
      },
      'another signature named': (m) => {
        const sig = signAsUser(m);
        return { signature: base58.encode(new Uint8Array(64).fill(2)), signedTransaction: base64Encode(encodeSolanaTransaction([sig], m)) };
      },
    };
    for (const [name, answer] of Object.entries(answers)) {
      const { provider, vault, hana } = setup();
      vault.mode = 'read';
      vault.answer = answer;
      const e = await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
      expect([e.code, e.message], name).toEqual([4100, NOT_OURS]);
      expect(hana.tickets[0]!.cancel, name).toHaveBeenCalledTimes(1);
    }
    expect(net.rpcCalls(RPC, 'sendTransaction')).toEqual([]);
  });

  it('dispose(), a sign-out or another user while the window is open: refused once answered, nothing broadcast', { retry: 0 }, async () => {
    for (const [name, act] of [
      ['dispose', (p: SodaxSolanaProvider) => p.dispose()],
      ['sign-out', (_: SodaxSolanaProvider, h: ProviderHana) => h.set(null)],
      ['another user', (_: SodaxSolanaProvider, h: ProviderHana) => h.set(SIGNED_IN_OTHER)],
    ] as const) {
      const { provider, vault, hana } = setup();
      vault.mode = 'read';
      const window = windowGate(vault);
      const p = refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
      await vi.waitFor(() => expect(vault.calls).toHaveLength(1));
      act(provider, hana);
      window.answer();
      const e = await p;
      expect(e.code, name).toBe(name === 'dispose' ? 4900 : 4100);
    }
    expect(net.rpcCalls(RPC, 'sendTransaction')).toEqual([]);
  });

  it('the node refuses the broadcast: its code and message, naming the signature it may still land under', async () => {
    net.rpc.set(RPC, { getGenesisHash: MAINNET_GENESIS, sendTransaction: () => {
        throw { code: -32002, message: 'Transaction simulation failed' };
      },
    });
    const { provider, vault } = setup();
    vault.mode = 'read';
    const e = await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
    const { messageBytes } = decodeSolanaTransaction(base64Decode(SOL_SWAP.tx.data));
    expect(e.code).toBe(-32603);
    expect((e.data as { signature: string }).signature).toBe(base58.encode(signAsUser(messageBytes)));
  });

  it('a node answering another signature: -32603, naming ours', async () => {
    net.rpc.set(RPC, { getGenesisHash: MAINNET_GENESIS, sendTransaction: () => base58.encode(new Uint8Array(64).fill(3)) });
    const { provider, vault } = setup();
    vault.mode = 'read';
    const e = await refusal(provider.signAndSendSodaxDeposit(raw(SOL_SWAP)));
    expect([e.code, e.message]).toEqual([-32603, 'Solana RPC returned another signature']);
  });
});

describe('the kit path (buildV0Txn, a wallet’s signTransaction): a deposit is refused, naming the raw-mode member', () => {
  const instructions = () =>
    sodaxDepositIxs().map((ix) => ({ programId: ix.programId.toBase58(), keys: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })), data: Uint8Array.from(ix.data) }));

  it('the words name signAndSendSodaxDeposit and raw mode; the reason is the rule’s', () => {
    expect(SODAX_DEPOSIT_NEEDS_RAW_MODE).toBe(
      "A Sodax deposit on Solana needs its details (relayData.payload), which this path can't carry: build it with Sodax's raw mode (raw: true) and sign it with createSodaxSolanaProvider(hana, { network: 'mainnet', rpcUrl }).signAndSendSodaxDeposit({ tx, relayData })",
    );
  });

  it('on devnet the words say deposits are mainnet’s only, without pointing at mainnet', () => {
    expect(SODAX_DEPOSIT_NOT_ON_DEVNET).toBe("Sodax deposits aren't signed on Solana devnet: Sodax isn't on devnet, and Journear signs its deposits only on Solana mainnet, through Sodax's raw mode");
    expect(SODAX_DEPOSIT_NOT_ON_DEVNET).not.toMatch(/network: 'mainnet'|createSodaxSolanaProvider/u);
  });

  it('buildV0Txn on either network (mainnet’s words name the member, devnet’s don’t), before the network and the window', async () => {
    for (const network of ['mainnet', 'devnet'] as const) {
      const { provider, vault, hana } = setup(network);
      const e = await refusal(provider.buildV0Txn(instructions()));
      const words = network === 'mainnet' ? SODAX_DEPOSIT_NEEDS_RAW_MODE : SODAX_DEPOSIT_NOT_ON_DEVNET;
      expect([e.code, e.message, (e.data as { reason: string }).reason], network).toEqual([4100, words, 'solana_not_one_instruction']);
      expect([hana.prepareApproval.mock.calls.length, vault.calls.length], network).toEqual([0, 0]);
    }
    expect(net.calls).toEqual([]);
  });

  it('signAndSendTransaction with every SDK-built deposit (the details left behind)', async () => {
    for (const d of BUILT.deposits) {
      const { provider, vault } = setup();
      const e = await refusal(provider.signAndSendTransaction({ from: SOLANA, to: d.tx.to, value: BigInt(d.tx.value), data: d.tx.data }));
      expect([e.message, (e.data as { reason: string }).reason], d.name).toEqual([SODAX_DEPOSIT_NEEDS_RAW_MODE, 'solana_not_one_instruction']);
      expect(vault.calls, d.name).toEqual([]);
    }
  });

  it('a message to the hub (send_message) isn’t a deposit: the rule’s own words', async () => {
    const ixs = sodaxSendMessageIxs().map((ix) => ({ programId: ix.programId.toBase58(), keys: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })), data: Uint8Array.from(ix.data) }));
    const e = await refusal(setup().provider.buildV0Txn(ixs));
    expect([e.message, (e.data as { reason: string }).reason]).toEqual([ONE_INSTRUCTION, 'solana_not_one_instruction']);
  });

  it('a wallet-list entry’s solana:signTransaction gives the same words, before any window', async () => {
    vi.stubGlobal('window', new EventTarget());
    const hana = new ProviderHana();
    hana.setDemo(true);
    const { wallet } = registerSodaxSolanaWallet(hana.client, { network: 'mainnet' });
    const bytes = new VersionedTransaction(new TransactionMessage({ payerKey: KEY.publicKey, recentBlockhash: BLOCKHASH, instructions: sodaxDepositIxs() }).compileToV0Message()).serialize();
    const account = wallet.accounts[0] ?? (await wallet.features['standard:connect'].connect()).accounts[0]!;
    const e = await rejection(wallet.features['solana:signTransaction'].signTransaction({ account, transaction: bytes, chain: 'solana:mainnet' }));
    expect(e.message).toBe(SODAX_DEPOSIT_NEEDS_RAW_MODE);
    expect(hana.vault.calls).toEqual([]);
  });
});
