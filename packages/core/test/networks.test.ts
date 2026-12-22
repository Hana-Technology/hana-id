// Test apps and mainnet chains (docs/decisions.md D39): the allowlist of test EVM chains, the Stellar mainnet
// passphrase, and which sign requests name a mainnet.
import { describe, expect, it } from 'vitest';
import {
  EVM_NATIVE_DECIMALS,
  STELLAR_MAINNET_PASSPHRASE,
  KNOWN_EVM_MAINNETS,
  TEST_EVM_CHAINS,
  evmChainInfo,
  evmNativeUnits,
  isTestEvmChain,
  isTestPublishableKey,
  isBlindHashRequest,
  isTestStellarNetwork,
  mainnetOfRequest,
  parsePortRequest,
} from '../src/index.ts';

const TESTNET = 'Test SDF Network ; September 2015';
const EVM = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';

const req = (method: string, params: unknown) => {
  const r = parsePortRequest({ v: 1, id: 'r1', method, params });
  if (!r) throw new Error(`bad request ${method}`);
  return r as Parameters<typeof mainnetOfRequest>[0];
};
const tx = (chainId: number) => ({ type: '0x2', chainId: `0x${chainId.toString(16)}`, nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1', to: EVM, value: '0x0', data: '0x' });
const typed = (domain: Record<string, unknown>) =>
  JSON.stringify({
    types: { EIP712Domain: [{ name: 'name', type: 'string' }, ...(domain.chainId === undefined ? [] : [{ name: 'chainId', type: 'uint256' }])], Mail: [{ name: 'text', type: 'string' }] },
    primaryType: 'Mail',
    domain,
    message: { text: 'hi' },
  });

describe('test apps and mainnet chains (D39)', () => {
  it('allows exactly the listed EVM testnets and local chains', () => {
    for (const id of [11155111, 17000, 560048, 84532, 421614, 11155420, 14601, 97, 80002, 43113, 31337, 1337]) expect(isTestEvmChain(id)).toBe(true);
    expect(Object.keys(TEST_EVM_CHAINS)).toHaveLength(12);
    // Mainnets, and chains nobody listed, are refused alike.
    for (const id of [1, 8453, 42161, 10, 146, 56, 137, 43114, 999_999, 0, -1, 1.5, Number.NaN]) expect(isTestEvmChain(id)).toBe(false);
    // Inherited object keys are not chains.
    expect(isTestEvmChain('constructor' as unknown as number)).toBe(false);
  });

  it('refuses only the Stellar public network', () => {
    expect(STELLAR_MAINNET_PASSPHRASE).toBe('Public Global Stellar Network ; September 2015');
    expect(isTestStellarNetwork(STELLAR_MAINNET_PASSPHRASE)).toBe(false);
    expect(isTestStellarNetwork(TESTNET)).toBe(true);
    expect(isTestStellarNetwork('Test SDF Future Network ; October 2022')).toBe(true);
  });

  it('tells test keys apart', () => {
    expect(isTestPublishableKey('pk_test_abc')).toBe(true);
    expect(isTestPublishableKey('pk_live_abc')).toBe(false);
  });

  it('names the mainnet a sign request is for, and null for test networks and requests with no network', () => {
    const xdr = 'AAAA';
    expect(mainnetOfRequest(req('stellar_signTransaction', { xdr, networkPassphrase: STELLAR_MAINNET_PASSPHRASE }))).toEqual({ chain: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE });
    expect(mainnetOfRequest(req('stellar_signTransaction', { xdr, networkPassphrase: TESTNET }))).toBeNull();
    expect(mainnetOfRequest(req('stellar_signAuthEntry', { preimageXdr: xdr, networkPassphrase: STELLAR_MAINNET_PASSPHRASE }))).toEqual({ chain: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE });
    expect(mainnetOfRequest(req('stellar_signAuthEntry', { preimageXdr: xdr, networkPassphrase: TESTNET }))).toBeNull();
    expect(mainnetOfRequest(req('eth_signTransaction', { tx: tx(1) }))).toEqual({ chain: 'evm', chainId: 1 });
    expect(mainnetOfRequest(req('eth_signTransaction', { tx: tx(8453) }))).toEqual({ chain: 'evm', chainId: 8453 });
    expect(mainnetOfRequest(req('eth_signTransaction', { tx: tx(84532) }))).toBeNull();
    expect(mainnetOfRequest(req('eth_signTypedData_v4', [EVM, typed({ name: 'X', chainId: 1 })]))).toEqual({ chain: 'evm', chainId: 1 });
    expect(mainnetOfRequest(req('eth_signTypedData_v4', [EVM, typed({ name: 'X', chainId: 11155111 })]))).toBeNull();
    // No chain in the domain: the signature names no network (D35), so it is not refused.
    expect(mainnetOfRequest(req('eth_signTypedData_v4', [EVM, typed({ name: 'X' })]))).toBeNull();
    expect(mainnetOfRequest(req('personal_sign', ['0x68656c6c6f', EVM]))).toBeNull();
    expect(mainnetOfRequest(req('stellar_signMessage', { message: 'hello' }))).toBeNull();
    expect(mainnetOfRequest(req('hana_signRaw', { chain: 'evm', digest: new Uint8Array(32) }))).toBeNull();
  });
});

describe('chain names and native coins, from Hana’s own tables', () => {
  it('names networks plainly: test chains "(test network)" once, mainnets "(mainnet)", never the number (D853); each with its native coin', () => {
    expect(evmChainInfo(11155111)).toEqual({ label: 'Sepolia (test network)', name: 'Sepolia', testnet: true, nativeSymbol: 'ETH' });
    expect(evmChainInfo(84532)).toEqual({ label: 'Base Sepolia (test network)', name: 'Base Sepolia', testnet: true, nativeSymbol: 'ETH' });
    expect(evmChainInfo(97)).toEqual({ label: 'BNB Smart Chain (test network)', name: 'BNB Smart Chain', testnet: true, nativeSymbol: 'tBNB' });
    expect(evmChainInfo(31337)).toEqual({ label: 'Local test network', name: 'the local test network', testnet: true, nativeSymbol: 'ETH' });
    expect(evmChainInfo(8453)).toEqual({ label: 'Base (mainnet)', name: 'Base', testnet: false, nativeSymbol: 'ETH' });
    // Never doubled where the name says it already.
    expect(evmChainInfo(10)?.label).toBe('OP Mainnet');
    expect(evmChainInfo(137)).toEqual({ label: 'Polygon (mainnet)', name: 'Polygon', testnet: false, nativeSymbol: 'POL' });
    for (const id of [...Object.keys(TEST_EVM_CHAINS), ...Object.keys(KNOWN_EVM_MAINNETS)]) expect(evmChainInfo(Number(id))?.label).not.toMatch(/testnet|\d{3,}/iu);
    expect(evmChainInfo(43113)?.nativeSymbol).toBe('AVAX');
  });

  it('names Sonic testnet (14601) as a test network and Sonic (146) as a mainnet, both with the coin S; a test app may sign for 14601, never 146', () => {
    expect(evmChainInfo(14601)).toEqual({ label: 'Sonic (test network)', name: 'Sonic', testnet: true, nativeSymbol: 'S' });
    expect(evmChainInfo(146)).toEqual({ label: 'Sonic (mainnet)', name: 'Sonic', testnet: false, nativeSymbol: 'S' });
    expect(TEST_EVM_CHAINS[14601]).toBe('Sonic testnet');
    expect(KNOWN_EVM_MAINNETS[146]).toBe('Sonic');
    expect(Object.hasOwn(TEST_EVM_CHAINS, 146)).toBe(false);
    expect(Object.hasOwn(KNOWN_EVM_MAINNETS, 14601)).toBe(false);
    // S counts in 18 decimals of wei, gas in gwei, as on Ethereum.
    for (const id of [14601, 146]) expect(evmNativeUnits(id)).toEqual({ smallest: 'wei', decimals: EVM_NATIVE_DECIMALS, gasPrice: { name: 'gwei', decimals: 9 } });
    expect(isTestEvmChain(14601)).toBe(true);
    expect(isTestEvmChain(146)).toBe(false);
    expect(mainnetOfRequest(req('eth_signTransaction', { tx: tx(14601) }))).toBeNull();
    expect(mainnetOfRequest(req('eth_signTypedData_v4', [EVM, typed({ name: 'X', chainId: 14601 })]))).toBeNull();
    expect(mainnetOfRequest(req('eth_signTransaction', { tx: tx(146) }))).toEqual({ chain: 'evm', chainId: 146 });
    expect(mainnetOfRequest(req('eth_signTypedData_v4', [EVM, typed({ name: 'X', chainId: 146 })]))).toEqual({ chain: 'evm', chainId: 146 });
  });

  it('leaves the retired Sonic Blaze testnet (57054) unnamed and off the test list: a test app refuses it like any unknown chain', () => {
    expect(evmChainInfo(57054)).toBeNull();
    expect(isTestEvmChain(57054)).toBe(false);
    expect(mainnetOfRequest(req('eth_signTransaction', { tx: tx(57054) }))).toEqual({ chain: 'evm', chainId: 57054 });
    expect(mainnetOfRequest(req('eth_signTypedData_v4', [EVM, typed({ name: 'X', chainId: 57054 })]))).toEqual({ chain: 'evm', chainId: 57054 });
  });

  it('names the six other EVM chains Sodax lists, each with its own coin, as a mainnet (checked against each chain’s docs and chainlist.org)', () => {
    const six: readonly [number, string, string][] = [
      [999, 'HyperEVM', 'HYPE'],
      [1890, 'LightLink', 'ETH'],
      [151, 'Redbelly Network', 'RBNT'],
      [8217, 'Kaia', 'KAIA'],
      [295, 'Hedera', 'HBAR'],
      [4663, 'Robinhood Chain', 'ETH'],
    ];
    for (const [id, name, nativeSymbol] of six) {
      expect(KNOWN_EVM_MAINNETS[id], String(id)).toBe(name);
      expect(evmChainInfo(id)).toEqual({ label: `${name} (mainnet)`, name, testnet: false, nativeSymbol });
      // Naming a chain allows nothing: a test app still refuses it, and every request on it names a mainnet.
      expect(isTestEvmChain(id)).toBe(false);
      expect(mainnetOfRequest(req('eth_signTransaction', { tx: tx(id) }))).toEqual({ chain: 'evm', chainId: id });
      expect(mainnetOfRequest(req('eth_signTypedData_v4', [EVM, typed({ name: 'X', chainId: id })]))).toEqual({ chain: 'evm', chainId: id });
    }
    expect(Object.keys(KNOWN_EVM_MAINNETS)).toHaveLength(14);
    // Their test networks stay unnamed and refused: none is on the test list.
    for (const id of [998, 1891, 153, 1001, 296, 46630]) {
      expect(evmChainInfo(id), String(id)).toBeNull();
      expect(isTestEvmChain(id)).toBe(false);
    }
    expect(Object.keys(TEST_EVM_CHAINS)).toHaveLength(12);
  });

  it('leaves Monad (143) unnamed: @sodax/types 2.4.0 lists it, Journear doesn’t support it, so it is handled as any unknown chain; its relay’s hash message is refused by the blind hash rule', () => {
    const UNKNOWN = 987_654_321;
    expect(Object.hasOwn(KNOWN_EVM_MAINNETS, 143)).toBe(false);
    expect(evmChainInfo(143)).toBeNull();
    expect(evmChainInfo(UNKNOWN)).toBeNull();
    expect(evmNativeUnits(143)).toEqual(evmNativeUnits(UNKNOWN));
    // A test app refuses it, as any chain off the test list.
    expect(isTestEvmChain(143)).toBe(false);
    for (const id of [143, UNKNOWN]) {
      expect(mainnetOfRequest(req('eth_signTransaction', { tx: tx(id) }))).toEqual({ chain: 'evm', chainId: id });
      expect(mainnetOfRequest(req('eth_signTypedData_v4', [EVM, typed({ name: 'X', chainId: id })]))).toEqual({ chain: 'evm', chainId: id });
    }
    // A personal_sign over a 32-byte hash, which is how @sodax/sdk 2.4.0 has a wallet authorise a hub-wallet action
    // (withdraw, borrow) paid out on Monad, an MPC-relay chain. A message names no network, so mainnetOfRequest still
    // answers null; the request is refused by the blind hash rule instead (the raw rule's kind: every test app, and a
    // live app without raw signing on; the vault's refusal is in packages/web/test/vault/blind-hash.test.ts).
    const hash = `0x${'ab'.repeat(32)}`;
    expect(mainnetOfRequest(req('personal_sign', [hash, EVM]))).toBeNull();
    expect(isBlindHashRequest(req('personal_sign', [hash, EVM]))).toBe(true);
    // eth_sign stays a method Journear doesn't have.
    expect(parsePortRequest({ v: 1, id: 'r1', method: 'eth_sign', params: [EVM, hash] })).toBeNull();
    // Its test network (10143) is unnamed and refused too.
    expect(evmChainInfo(10143)).toBeNull();
    expect(isTestEvmChain(10143)).toBe(false);
  });

  it('the unit a raw native amount is counted in (D922): weibars on Hedera and its test networks, wei everywhere else; 18 decimals on every chain', () => {
    for (const id of [295, 296, 297]) expect(evmNativeUnits(id), String(id)).toEqual({ smallest: 'weibars', decimals: 18, gasPrice: null });
    for (const id of [...Object.keys(TEST_EVM_CHAINS), ...Object.keys(KNOWN_EVM_MAINNETS)].map(Number).filter((id) => id !== 295)) {
      expect(evmNativeUnits(id), String(id)).toEqual({ smallest: 'wei', decimals: 18, gasPrice: { name: 'gwei', decimals: 9 } });
    }
    // An unknown or malformed id: wei, as before.
    for (const id of [987654321, 0, -1, 1.5, Number.NaN]) expect(evmNativeUnits(id).smallest).toBe('wei');
    expect(EVM_NATIVE_DECIMALS).toBe(18);
    // A unit isn't a name: Hedera's test networks stay unnamed.
    expect(evmChainInfo(296)).toBeNull();
  });

  it('999 is never a test chain: a Wanchain test network still runs on it, but the same signature is good on HyperEVM', () => {
    expect(Object.hasOwn(TEST_EVM_CHAINS, 999)).toBe(false);
    expect(isTestEvmChain(999)).toBe(false);
    expect(evmChainInfo(999)?.label).toBe('HyperEVM (mainnet)');
  });

  it('every listed chain has a label, and an unknown or malformed id has none', () => {
    for (const id of [...Object.keys(TEST_EVM_CHAINS), ...Object.keys(KNOWN_EVM_MAINNETS)]) expect(evmChainInfo(Number(id))?.label).toBeTruthy();
    for (const id of [0, 999_999, -1, 1.5, Number.NaN]) expect(evmChainInfo(id)).toBeNull();
    // No chain is both a testnet and a mainnet, and naming a mainnet allows nothing.
    for (const id of Object.keys(KNOWN_EVM_MAINNETS)) expect(isTestEvmChain(Number(id))).toBe(false);
  });
});
