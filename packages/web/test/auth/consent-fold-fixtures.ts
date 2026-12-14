// D1054 (simpler approvals, piece 5): the automatic-approvals window's policies, one of each kind the piece 5 design
// drew (plain, named by the app, red, multi, Stellar, Stellar red with an EVM network), plus core's pilot-like policy and
// its plain twin. Used by the unit tests (consent-fold.test.ts, the golden file) and by the e2e specs
// (apps/e2e/tests/consent-fold*.spec.ts), so both see the same windows. Plain JSON, as a partner's settings hold it.
import { parseFunctionSignature } from '@hana-id/core/decode';
import { Keypair, Networks, StrKey } from '@stellar/stellar-base';
import { policyJson } from '../../../core/test/policy-fixtures.ts';

export const SODAX = '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3';
export const OTHER = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
export const IMPOSTOR = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
export const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
export const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
export const EXTRA = '0x1111111111111111111111111111111111111111';

const sel = (signature: string, addressArgs: 'self-or-listed' | 'any' = 'self-or-listed') => ({ selector: parseFunctionSignature(signature).selector, signature, addressArgs });
const contractId = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as never);
const account = (n: number) => Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(n) as never).publicKey();
export const STELLAR_POOL = contractId(1);
export const STELLAR_TOKEN = contractId(2);
export const STELLAR_ROUTER = contractId(5);
export const STELLAR_EXTRA = account(4);
export const STELLAR_ASSET = `USDC:${account(3)}`;

const base = { v: 1, maxConsentMs: 12 * 3_600_000, limits: { perDayCount: 50 } };
const baseChain = { maxValueWei: '1000000000000000', maxValueWeiPerDay: '10000000000000000', maxFeeWei: '500000000000000' };

/** The policies, by name (the design's fixtures, then core's). */
export const CONSENT_POLICIES: Readonly<Record<string, Record<string, unknown>>> = Object.freeze({
  plain: { ...base, label: 'Deposits', evm: { chains: [{ chainId: 8453, ...baseChain, contracts: [{ address: SODAX, name: 'Asset manager', selectors: [sel('deposit(uint256)')] }] }] } },
  'plain-partner-named': { ...base, label: 'Game moves', evm: { chains: [{ chainId: 84532, ...baseChain, contracts: [{ address: OTHER, name: 'Example game', selectors: [sel('move(uint256)'), sel('claim()')] }] }] } },
  red: { ...base, label: 'Payments', evm: { chains: [{ chainId: 8453, ...baseChain, contracts: [{ address: OTHER, name: 'Example club', selectors: [sel('vote(address)', 'any')] }] }] } },
  multi: {
    ...base,
    label: 'Swaps and deposits on Example',
    evm: {
      chains: [
        {
          chainId: 8453,
          ...baseChain,
          contracts: [
            { address: SODAX, name: 'Whatever the partner says', selectors: [sel('deposit(uint256)')] },
            { address: USDC, name: 'USDC', selectors: [sel('approve(address,uint256)')] },
            { address: OTHER, name: 'Example vault', selectors: [sel('deposit(uint256)'), sel('withdraw(address,uint256)'), sel('vote(address,uint256)', 'any')] },
            { address: IMPOSTOR, name: 'Sodax Asset Manager', selectors: [sel('deposit(uint256)')] },
          ],
          typedData: [{ verifyingContract: PERMIT2, primaryType: 'PermitSingle' }],
          addresses: [EXTRA],
        },
        { chainId: 999_999, maxValueWei: '1000', maxValueWeiPerDay: '3000', maxFeeWei: '1000', contracts: [{ address: OTHER, name: 'Example vault', selectors: [sel('deposit(uint256)')] }] },
      ],
    },
  },
  stellar: {
    ...base,
    label: 'Swaps on Example',
    stellar: {
      networkPassphrases: [Networks.TESTNET],
      maxFeeStroops: '100000',
      contracts: [
        { id: STELLAR_POOL, name: 'Example pool', functions: [{ name: 'swap' }, { name: 'deposit', addressArgs: 'self-or-listed' }] },
        { id: STELLAR_TOKEN, name: 'USDC', functions: [{ name: 'transfer' }, { name: 'approve' }] },
      ],
      changeTrustAssets: [STELLAR_ASSET],
      addresses: [STELLAR_EXTRA],
    },
  },
  'stellar-red-and-evm': {
    ...base,
    label: 'Swaps on Example',
    stellar: { networkPassphrases: [Networks.TESTNET, Networks.PUBLIC], maxFeeStroops: '100000', contracts: [{ id: STELLAR_ROUTER, name: 'Router', functions: [{ name: 'route', addressArgs: 'any' }] }] },
    evm: { chains: [{ chainId: 8453, ...baseChain, contracts: [{ address: SODAX, name: 'Asset manager', selectors: [sel('deposit(uint256)')] }] }] },
  },
  'core pilot policy (red)': policyJson() as unknown as Record<string, unknown>,
  'core pilot policy (plain)': JSON.parse(JSON.stringify(policyJson()).replace(/"addressArgs":"any"/gu, '"addressArgs":"self-or-listed"')) as Record<string, unknown>,
});

/** Whether the window shows a red line for each policy ("can send to anyone" or a look-alike name). */
export const CONSENT_RED: Readonly<Record<string, boolean>> = Object.freeze({
  plain: false,
  'plain-partner-named': false,
  red: true,
  multi: true,
  stellar: false,
  'stellar-red-and-evm': true,
  'core pilot policy (red)': true,
  'core pilot policy (plain)': false,
});
