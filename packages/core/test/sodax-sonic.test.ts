// Sodax on Sonic itself (src/sodax-sonic.ts; piece A1 of the Sonic swaps plan): the router wallet derived offline equals
// the router's own answers (test/fixtures/sodax-sonic-chain-reads.json, two providers agreeing), and is never the
// user's hub wallet; the router's reading equals the upgrade watch's record; the Sonic tokens equal their rows on the
// token list, which still await the Tech Lead and so answer nothing, and both equal the chain's answers. Address
// impact: none. Every existing derived address (the frozen vectors, the hub wallets) is pinned unchanged here.
import { describe, expect, it } from 'vitest';
import { keccak_256 } from '@noble/hashes/sha3';
import { chainAddress, extractPrk } from '../src/derivation.ts';
import { listedTokens } from '../src/evm-preview/source.ts';
import { KNOWN_TOKENS, KNOWN_TOKENS_AWAITING_TECH_LEAD, knownToken } from '../src/known-tokens.ts';
import { SODAX, SODAX_NETWORKS, sodaxHubWallet, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { SODAX_SONIC, SODAX_SONIC_ROUTER_READING, SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import { from0xHex } from '../src/bytes.ts';
import { checksumEvmAddress } from '../src/addresses.ts';
import { readText } from './helpers.ts';
import { withRowsAwaiting } from './reviewed-rows.ts';
import { USER as STELLAR_USER } from './stellar-fixtures.ts';
import READS from './fixtures/sodax-sonic-chain-reads.json' with { type: 'json' };

const fromHex = (h: string) => from0xHex(`0x${h}`);
const ROUTER_ANSWERS = Object.entries(READS.walletRouter.getDeployedAddress);

describe('the chain reads the data was taken from', () => {
  it('were read on Sonic mainnet from two providers', () => {
    expect(READS.chainId).toBe(146);
    expect(READS.providers.map((p) => p.operator)).toEqual(['Sonic Labs', 'Allnodes (PublicNode)']);
    expect(ROUTER_ANSWERS.length).toBeGreaterThanOrEqual(5);
  });
});

describe('the router wallet (sodaxSonicRouterWallet)', () => {
  it('is the router the SDK names, the one the readings were taken from', () => {
    expect(SODAX_SONIC.walletRouter.toLowerCase()).toBe(READS.walletRouter.proxy);
    expect(SODAX_SONIC.chainId).toBe(146);
    expect(SODAX_SONIC.intents).toBe(SODAX.intents);
    expect(Object.isFrozen(SODAX_SONIC)).toBe(true);
  });

  it.each(ROUTER_ANSWERS)('for %s equals the router’s own getDeployedAddress answer', (user, answer) => {
    expect(sodaxSonicRouterWallet(user)).toBe(checksumEvmAddress(from0xHex(answer)));
    // Any letter case is the same address.
    expect(sodaxSonicRouterWallet(user.toLowerCase())).toBe(sodaxSonicRouterWallet(user));
  });

  it.each(ROUTER_ANSWERS)('for %s is never the user’s hub wallet on Sonic or any network, nor the user', (user) => {
    const router = sodaxSonicRouterWallet(user);
    expect(router).not.toBe(sodaxHubWallet(146, from0xHex(user)));
    for (const n of SODAX_NETWORKS.filter((x) => x.kind === 'evm')) expect(router, n.id).not.toBe(sodaxHubWalletOf(n.id, user));
    expect(router.toLowerCase()).not.toBe(user.toLowerCase());
  });

  it('refuses anything but 20 bytes', () => {
    expect(() => sodaxSonicRouterWallet('0x1234')).toThrow('EVM address must be 20 bytes');
    expect(() => sodaxSonicRouterWallet(`0x${'11'.repeat(32)}`)).toThrow('EVM address must be 20 bytes');
  });

  it('rests on the router code the upgrade watch records', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    const record = REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === SODAX_SONIC_ROUTER_READING.code);
    expect(record).toEqual({
      kind: 'evm-proxy',
      id: 'sodax-sonic-wallet-router',
      name: 'Sodax Sonic Router',
      network: 'sonic',
      proxy: SODAX_SONIC_ROUTER_READING.proxy,
      proxyCodeHash: READS.walletRouter.proxyCodeHash,
      implementation: SODAX_SONIC_ROUTER_READING.implementation,
      implementationCodeHash: SODAX_SONIC_ROUTER_READING.implementationCodeHash,
      // Sodax's Safe, through the Ownable slot (and owner()); no admin and no beacon: a UUPS proxy.
      owner: READS.walletRouter.ownerSlot,
      eip1967Admin: READS.walletRouter.eip1967Admin,
      eip1967Beacon: READS.walletRouter.eip1967Beacon,
      // Sodax's: a change to it is a note, never a failure.
      trusted: 'sodax',
    });
    expect(READS.walletRouter['owner()']).toBe(READS.walletRouter.ownerSlot);
    expect(SODAX_SONIC_ROUTER_READING).toMatchObject({ proxy: READS.walletRouter.proxy, implementation: READS.walletRouter.implementation, implementationCodeHash: READS.walletRouter.implementationCodeHash });
    expect(SODAX_SONIC_ROUTER_READING.proxy).toBe(SODAX_SONIC.walletRouter.toLowerCase());
    expect(Object.isFrozen(SODAX_SONIC_ROUTER_READING)).toBe(true);
  });
});

describe('the Sonic tokens (SODAX_SONIC_TOKENS) and their rows on the token list', () => {
  const rows = KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146] ?? {};
  const byAddress = new Map(Object.values(READS.tokens).map((t) => [t.address, t]));

  it('are S and wS, USDC, USDT and WETH, or fewer if a review drops one', () => {
    expect(SODAX_SONIC_TOKENS.native).toEqual({ symbol: 'S', decimals: 18 });
    for (const [, t] of Object.entries(SODAX_SONIC_TOKENS.tokens)) expect(['wS', 'USDC', 'USDT', 'WETH']).toContain(t.symbol);
    expect(Object.isFrozen(SODAX_SONIC_TOKENS) && Object.isFrozen(SODAX_SONIC_TOKENS.tokens) && Object.isFrozen(SODAX_SONIC_TOKENS.native)).toBe(true);
  });

  it('each token has exactly one row on the token list, with its symbol and decimals, and the list has no other Sonic row', () => {
    const listed = { ...(KNOWN_TOKENS.evm[146] ?? {}), ...rows };
    expect(Object.keys(listed).sort()).toEqual(Object.keys(SODAX_SONIC_TOKENS.tokens).sort());
    for (const [address, t] of Object.entries(SODAX_SONIC_TOKENS.tokens)) expect({ symbol: listed[address]?.symbol, decimals: listed[address]?.decimals }, address).toEqual(t);
  });

  it('which tokens are upgradeable proxies is recorded: USDC by Circle’s older slots, USDT and WETH by EIP-1967, wS not', () => {
    const slot = (name: string) => `0x${Array.from(keccak_256(new TextEncoder().encode(name)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
    const ZERO = `0x${'0'.repeat(40)}`;
    // USDC: no EIP-1967 implementation, yet a proxy: Circle's FiatTokenProxy, its implementation and admin in the older slots.
    expect(READS.tokens.USDC.eip1967Implementation).toBe(ZERO);
    expect(READS.tokens.USDC.proxy).toMatchObject({
      implementationSlot: slot('org.zeppelinos.proxy.implementation'),
      implementation: '0x229e64252e2901a424600e22c28a722404d92dcc',
      adminSlot: slot('org.zeppelinos.proxy.admin'),
      admin: '0xfa2a429e094a927c4401c80a1be6f9ce6f4896e6',
    });
    expect(READS.tokens.USDT.eip1967Implementation).not.toBe(ZERO);
    expect(READS.tokens.USDT.eip1967Admin).toBe('0x90409d5b57e77ca394167b781cfc79a2a0874be3');
    expect(READS.tokens.WETH.eip1967Implementation).not.toBe(ZERO);
    expect(READS.tokens.wS.eip1967Implementation).toBe(ZERO);
    // USDC's row cites Circle's own page, whose admin can replace the token's code.
    expect(KNOWN_TOKENS.evm[146]?.['0x29219dd400f2Bf60E5a23d13Be72B486D4038894']?.sources).toContain('https://developers.circle.com/stablecoins/usdc-contract-addresses');
  });

  it.each(Object.entries(SODAX_SONIC_TOKENS.tokens))('%s matches the chain’s recorded symbol and decimals, at its EIP-55 address', (address, t) => {
    expect(checksumEvmAddress(from0xHex(address))).toBe(address);
    expect(byAddress.get(address), address).toMatchObject({ symbol: t.symbol, decimals: t.decimals });
  });

  it('carries no hub asset: a Sonic token never matches another network’s output', () => {
    for (const t of [SODAX_SONIC_TOKENS.native, ...Object.values(SODAX_SONIC_TOKENS.tokens)]) expect(Object.hasOwn(t, 'sodaxHubAsset')).toBe(false);
  });

  it('every Sonic row is listed since the Tech Lead’s check (2026-12-22), none awaits, each citing an https page (Sonic Labs’ or Circle’s)', () => {
    const listed = KNOWN_TOKENS.evm[146] ?? {};
    expect(Object.keys(rows)).toEqual([]);
    expect(Object.keys(listed).length).toBe(Object.keys(SODAX_SONIC_TOKENS.tokens).length);
    for (const [address, e] of Object.entries(listed)) {
      expect(e.kind).toBe('token');
      expect(e.read).toBe('2026-12-22');
      expect(Object.hasOwn(e, 'owed'), address).toBe(false);
      for (const s of e.sources) expect(s, address).toMatch(/^https:\/\//u);
      expect(Object.isFrozen(e)).toBe(true);
    }
    // wS, USDT and WETH: Sonic Labs' page; USDC: Circle's. Never Sodax's package (the exception is for Base and Arbitrum USDT).
    const sources = (symbol: string) => Object.values(listed).find((e) => e.symbol === symbol)?.sources ?? [];
    for (const symbol of ['wS', 'USDT', 'WETH']) expect(sources(symbol), symbol).toEqual(['https://docs.soniclabs.com/sonic/build-on-sonic/contract-addresses']);
    expect(sources('USDC')[0]).toBe('https://developers.circle.com/stablecoins/usdc-contract-addresses');
    for (const e of Object.values(listed)) for (const x of e.sources) expect(x).not.toMatch(/@sodax\/types/u);
  });

  it('listed rows answer in any letter case; the same rows held awaiting the Tech Lead answer nothing', () => {
    expect(listedTokens(146).map((a) => a.toLowerCase()).sort()).toEqual(Object.keys(SODAX_SONIC_TOKENS.tokens).map((a) => a.toLowerCase()).sort());
    const held = { ...KNOWN_TOKENS, evm: withRowsAwaiting(KNOWN_TOKENS.evm).listed };
    for (const [address, t] of Object.entries(SODAX_SONIC_TOKENS.tokens)) {
      expect(knownToken({ kind: 'evm', chainId: 146 }, address)?.symbol, address).toBe(t.symbol);
      expect(knownToken({ kind: 'evm', chainId: 146 }, address.toLowerCase())?.symbol, address).toBe(t.symbol);
      expect(knownToken({ kind: 'evm', chainId: 146 }, address, held), address).toBeNull();
    }
  });
});

describe('address impact: none (every existing derived address is unchanged)', () => {
  type Evm = { sHex: string; accounts: { account: number; stellar: { address: string }; evm: { address: string } }[] };
  type Near = { sHex: string; accounts: { account: number; near: { accountId: string } }[] };
  type One = { sHex: string; solana?: { address: string }; sui?: { address: string } };
  const v1 = JSON.parse(readText('vectors/derivation-v1.json')) as { vectors: Evm[] };
  const near = JSON.parse(readText('vectors/derivation-v1-near.json')) as { vectors: Near[] };
  const solana = JSON.parse(readText('vectors/derivation-v1-solana.json')) as { vectors: One[] };
  const sui = JSON.parse(readText('vectors/derivation-v1-sui.json')) as { vectors: One[] };

  it('the frozen EVM, Stellar, NEAR, Solana and Sui vectors still derive to their recorded addresses', () => {
    let n = 0;
    for (const v of v1.vectors)
      for (const a of v.accounts) {
        const prk = extractPrk(fromHex(v.sHex));
        expect(chainAddress(prk, 'evm', a.account)).toBe(a.evm.address);
        expect(chainAddress(prk, 'stellar', a.account)).toBe(a.stellar.address);
        // The router wallet is Sodax's contract wallet, never the user's own address.
        expect(sodaxSonicRouterWallet(a.evm.address).toLowerCase()).not.toBe(a.evm.address.toLowerCase());
        n += 1;
      }
    for (const v of near.vectors) for (const a of v.accounts) expect(chainAddress(extractPrk(fromHex(v.sHex)), 'near', a.account)).toBe(a.near.accountId);
    for (const v of solana.vectors) expect(chainAddress(extractPrk(fromHex(v.sHex)), 'solana')).toBe(v.solana?.address);
    for (const v of sui.vectors) expect(chainAddress(extractPrk(fromHex(v.sHex)), 'sui')).toBe(v.sui?.address);
    expect(n).toBeGreaterThan(5);
  });

  it('the hub wallets keep the factory’s own answers (recorded 2026-11-09 and in the deposit tests)', () => {
    // test/mainnet-demo.test.ts's pins: the factory's getDeployedAddress through rpc.soniclabs.com.
    expect(sodaxHubWalletOf('base', '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826')).toBe('0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B');
    expect(sodaxHubWalletOf('stellar', STELLAR_USER)).toBe('0x00504aAc4AfF32F24E4dD77b6b81d6aF2d936B6E');
  });
});
