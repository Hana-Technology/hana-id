// The signer's own Sodax router wallet on Sonic (146) as a spender the window names as checked
// (mainnet-demo.ts sonicOwnRouterWalletSpender, summary.ts OwnSpender). Both conditions, each held here:
// - the address is derived from the signer's own address, never from the request: a stranger's router wallet, the
//   router, the intents contract, the signer's hub wallet and a lookalike are never named;
// - the code every router wallet runs is pinned (the upgrade watch's `sodax-sonic-router-wallet` record): without the
//   pin, no checked spender.
// Only on 146, only `approve` and `increaseAllowance`, and only of a token the demo lets the signer approve to it.
// Nothing here touches a network.
import { type Hex, encodeFunctionData, parseAbi, serializeTransaction } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { type OwnSpender, summarizeApproval, summaryString } from '../src/decode/summary.ts';
import {
  MAINNET_DEMO,
  MAINNET_DEMO_WITH_SONIC,
  SODAX_SONIC_OWN_WALLET_NAME,
  assessMainnetDemo,
  fixedMainnetDemoPrices,
  mainnetDemoSonicListing,
  mainnetDemoWithSonic,
  sonicOwnRouterWalletSpender,
  sonicRouterWalletTokens,
} from '../src/mainnet-demo.ts';
import { KNOWN_TOKENS_AWAITING_TECH_LEAD } from '../src/known-tokens.ts';
import { SODAX_SONIC_BRIDGE_READING } from '../src/reviewed-programs.ts';
import { asListed } from './reviewed-rows.ts';
import { sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { SODAX_SONIC, SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';

const USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER = '0x4444444444444444444444444444444444444444';
const USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9';
const WALLETS = { evm: USER, stellar: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57', solana: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB', sui: '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3' } as const;
const NOW = Date.UTC(2026, 11, 21, 12);
/** The Sonic config with every Sonic token off the list awaiting the Tech Lead (as each check will move it). */
const FULL = mainnetDemoWithSonic(mainnetDemoSonicListing({}, asListed(KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146])));
const OWN = sodaxSonicRouterWallet(USER);
/** One character off the user's router wallet. */
const LOOKALIKE = `${OWN.slice(0, -1)}${OWN.endsWith('0') ? '1' : '0'}`.toLowerCase();

const ABI = parseAbi(['function approve(address spender, uint256 amount)', 'function increaseAllowance(address spender, uint256 amount)', 'function transfer(address to, uint256 amount)']);
const call = (functionName: 'approve' | 'increaseAllowance' | 'transfer', who: string, amount = 5_000_000n): Hex => encodeFunctionData({ abi: ABI, functionName, args: [who as Hex, amount] });
const subject = (chainId: number, to: string, data: Hex, address = USER): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas: 600_000n, to: to as Hex, value: 0n, data }).slice(2), 'hex'),
});
const spendText = (s: ApprovalSubject, ownSpender?: OwnSpender | null): string => {
  const summary = summarizeApproval(decodeApprovalRequest(s), { address: s.address, ...(ownSpender ? { ownSpender } : {}) });
  return summary.warnings.map((w) => summaryString(w.text, 'App')).join(' | ');
};

describe('sonicOwnRouterWalletSpender: the address from the signer alone, under the pin', () => {
  it('is the signer’s own router wallet on 146, named with the window’s words, for Sonic’s USDC', () => {
    expect(sonicOwnRouterWalletSpender(USER, FULL)).toEqual({ chainId: 146, address: OWN, name: SODAX_SONIC_OWN_WALLET_NAME, tokens: [USDC] });
    expect(SODAX_SONIC_OWN_WALLET_NAME).toBe('your Sodax wallet on Sonic');
    // Another signer, another wallet: it is never one fixed address.
    expect(sonicOwnRouterWalletSpender(OTHER, FULL)?.address).toBe(sodaxSonicRouterWallet(OTHER));
    expect(sodaxSonicRouterWallet(OTHER)).not.toBe(OWN);
  });

  it('none without a token the demo allows to it: today’s Sonic config (all four await the Tech Lead), or no Sonic', () => {
    expect(sonicRouterWalletTokens(MAINNET_DEMO_WITH_SONIC)).toEqual([]);
    expect(sonicOwnRouterWalletSpender(USER, MAINNET_DEMO_WITH_SONIC)).toBeNull();
    expect(sonicOwnRouterWalletSpender(USER, MAINNET_DEMO)).toBeNull();
  });

  it('none for an address that isn’t 20 bytes', () => {
    expect(sonicOwnRouterWalletSpender('0x1234', FULL)).toBeNull();
  });

  it('allows exactly the tokens the demo’s approval rule lets the signer approve to that wallet', () => {
    const tokens = sonicRouterWalletTokens(FULL);
    for (const token of Object.keys(SODAX_SONIC_TOKENS.tokens)) {
      const r = assessMainnetDemo(subject(146, token, call('approve', OWN, 1_000_000n)), NOW, fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, FULL);
      expect(tokens.some((t) => t.toLowerCase() === token.toLowerCase()), token).toBe(r.ok);
    }
  });

  it('rests on the pinned router-wallet code: the reading’s pin is the upgrade watch’s record', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    const pin = SODAX_SONIC_BRIDGE_READING.routerWallet;
    expect(pin.code).toBe('sodax-sonic-router-wallet');
    expect(SODAX_SONIC_BRIDGE_READING.records).toContain(pin.code);
    expect(REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === pin.code)).toMatchObject({ kind: 'evm-pointed-code', network: 'sonic', holder: SODAX_SONIC.walletRouter.toLowerCase(), slot: '0x0', implementation: pin.implementation, implementationCodeHash: pin.implementationCodeHash, upgradeOpcodes: [] });
  });
});

describe('without the pin', () => {
  afterEach(() => {
    vi.doUnmock('../src/reviewed-programs.ts');
    vi.resetModules();
  });

  for (const [what, change] of [
    ['no router-wallet pin', (r: typeof SODAX_SONIC_BRIDGE_READING) => ({ ...r, routerWallet: undefined })],
    ['its record not among the reading’s records', (r: typeof SODAX_SONIC_BRIDGE_READING) => ({ ...r, records: r.records.filter((x) => x !== 'sodax-sonic-router-wallet') })],
    ['another record named', (r: typeof SODAX_SONIC_BRIDGE_READING) => ({ ...r, routerWallet: { ...r.routerWallet, code: 'sodax-hub-wallet' } })],
    // A record the reading does list (the router's own): still not the router-wallet code.
    ['another of the reading’s own records named', (r: typeof SODAX_SONIC_BRIDGE_READING) => ({ ...r, routerWallet: { ...r.routerWallet, code: 'sodax-sonic-wallet-router' } })],
    ['a pin held by another contract', (r: typeof SODAX_SONIC_BRIDGE_READING) => ({ ...r, routerWallet: { ...r.routerWallet, holder: OTHER } })],
  ] as const) {
    it(`${what}: no checked spender`, async () => {
      vi.resetModules();
      vi.doMock('../src/reviewed-programs.ts', async (importOriginal) => {
        const original = await importOriginal<typeof import('../src/reviewed-programs.ts')>();
        return { ...original, SODAX_SONIC_BRIDGE_READING: change(original.SODAX_SONIC_BRIDGE_READING) };
      });
      const demo = await import('../src/mainnet-demo.ts');
      const full = demo.mainnetDemoWithSonic(demo.mainnetDemoSonicListing({}, asListed(KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146])));
      expect(demo.sonicOwnRouterWalletSpender(USER, full)).toBeNull();
    });
  }
});

describe('once the three USDT rows are off the list awaiting the Tech Lead', () => {
  afterEach(() => {
    vi.doUnmock('../src/known-tokens.ts');
    vi.resetModules();
  });

  it('Sonic’s USDT joins USDC, still exactly as the demo’s approval rule allows', async () => {
    vi.resetModules();
    vi.doMock('../src/known-tokens.ts', async (importOriginal) => {
      const original = await importOriginal<typeof import('../src/known-tokens.ts')>();
      const usdt = new Set(['0x6047828dc181963ba44974801ff68e538da5eaf9', '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2', '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9']);
      const evm = Object.fromEntries(Object.entries(original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm).map(([id, rows]) => [id, Object.fromEntries(Object.entries(rows).filter(([a]) => !usdt.has(a.toLowerCase())))]));
      // The reviewed change moves them onto KNOWN_TOKENS: off the awaiting list alone is a deletion, still refused.
      const { withListed } = await import('./reviewed-rows.ts');
      const moved = Object.fromEntries(Object.entries(original.KNOWN_TOKENS_AWAITING_TECH_LEAD.evm).map(([id, rows]) => [id, Object.fromEntries(Object.entries(rows).filter(([a]) => usdt.has(a.toLowerCase())))]));
      return { ...original, KNOWN_TOKENS_AWAITING_TECH_LEAD: { evm }, KNOWN_TOKENS: { ...original.KNOWN_TOKENS, evm: withListed(original.KNOWN_TOKENS.evm, moved) } };
    });
    const demo = await import('../src/mainnet-demo.ts');
    const full = demo.mainnetDemoWithSonic(demo.mainnetDemoSonicListing({}, asListed(KNOWN_TOKENS_AWAITING_TECH_LEAD.evm[146])));
    const tokens = demo.sonicRouterWalletTokens(full).map((t) => t.toLowerCase());
    expect(tokens.sort()).toEqual([USDC.toLowerCase(), USDT.toLowerCase()].sort());
    for (const token of Object.keys(SODAX_SONIC_TOKENS.tokens)) {
      const r = demo.assessMainnetDemo(subject(146, token, call('approve', OWN, 1_000_000n)), NOW, demo.fixedMainnetDemoPrices(), { wallets: WALLETS }, undefined, undefined, full);
      expect(tokens.includes(token.toLowerCase()), token).toBe(r.ok);
    }
    expect(demo.sonicOwnRouterWalletSpender(USER, full)?.tokens.map((t) => t.toLowerCase()).sort()).toEqual(tokens.sort());
  });
});

describe('the summary with the signer’s own spender', () => {
  const own = sonicOwnRouterWalletSpender(USER, FULL) as OwnSpender;

  it('an approval of Sonic’s USDC to it: named, checked by Journear, never “not checked”', () => {
    const text = spendText(subject(146, USDC, call('approve', OWN)), own);
    expect(text).toContain(`Your Sodax wallet on Sonic (${OWN}, checked by Journear) can take`);
    expect(text).not.toContain('not checked by Journear');
    const more = spendText(subject(146, USDC, call('increaseAllowance', OWN)), own);
    expect(more).toContain(`Your Sodax wallet on Sonic (${OWN}, checked by Journear) can take a further`);
    // The short line mid-sentence keeps the name as it is.
    const s = summarizeApproval(decodeApprovalRequest(subject(146, USDC, call('approve', OWN))), { address: USER, ownSpender: own });
    expect(summaryString(s.warnings.find((w) => w.code === 'spend_permission')!.short ?? [], 'App')).toMatch(new RegExp(`^Lets your Sodax wallet on Sonic \\(${OWN}\\) take up to `, 'u'));
  });

  it('without it (the window’s switch off), the same approval reads as before', () => {
    expect(spendText(subject(146, USDC, call('approve', OWN)))).toContain(`${OWN} (not checked by Journear) can take`);
  });

  it('any other spender reads as before: a stranger’s router wallet, the router, the signer’s hub wallet (for Base), a lookalike, a stranger', () => {
    for (const spender of [sodaxSonicRouterWallet(OTHER), SODAX_SONIC.walletRouter, sodaxHubWalletOf('base', USER), LOOKALIKE, OTHER]) {
      const text = spendText(subject(146, USDC, call('approve', spender)), own);
      expect(text, spender).not.toContain('Sodax wallet on Sonic');
    }
    // The router is a verified contract (its own name); the rest are unchecked addresses, as today.
    expect(spendText(subject(146, USDC, call('approve', SODAX_SONIC.walletRouter)), own)).toContain('Sodax Sonic Router (');
    for (const spender of [sodaxSonicRouterWallet(OTHER), sodaxHubWalletOf('base', USER), LOOKALIKE, OTHER]) expect(spendText(subject(146, USDC, call('approve', spender)), own).toLowerCase(), spender).toContain(`${spender.toLowerCase()} (not checked by journear)`);
  });

  it('the intents contract keeps its own name, as today', () => {
    expect(spendText(subject(146, USDC, call('approve', SODAX_SONIC.intents)), own)).toContain('Sodax Intents (');
  });

  it('a token the demo doesn’t allow to it, another network, another signer: as before', () => {
    // Sonic's USDT (not a router-wallet token today).
    expect(spendText(subject(146, USDT, call('approve', OWN)), own)).toContain(`${OWN} (not checked by Journear)`);
    // The same address on Base (8453), with the same spender passed: not named there.
    expect(spendText(subject(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', call('approve', OWN)), own)).toContain(`${OWN} (not checked by Journear)`);
    // A spender worked out for another signer never names this signer's wallet.
    expect(spendText(subject(146, USDC, call('approve', OWN)), sonicOwnRouterWalletSpender(OTHER, FULL))).toContain(`${OWN} (not checked by Journear)`);
  });

  it('on another chain, even for the same token address and spender: as before (the chain check alone decides)', () => {
    // Sonic's USDC address as the token on Base, the own spender (146, that token) passed: never named there.
    expect(spendText(subject(8453, USDC, call('approve', OWN)), own)).toContain(`${OWN} (not checked by Journear)`);
    expect(spendText(subject(8453, USDC, call('increaseAllowance', OWN)), own)).toContain(`${OWN} (not checked by Journear)`);
  });

  it('holds nothing between summaries: the next one without it reads as before', () => {
    expect(spendText(subject(146, USDC, call('approve', OWN)), own)).toContain('checked by Journear) can take');
    expect(spendText(subject(146, USDC, call('approve', OWN)))).toContain(`${OWN} (not checked by Journear)`);
  });

  it('only approvals name it: a transfer to it says nothing of a checked spender', () => {
    const s = summarizeApproval(decodeApprovalRequest(subject(146, USDC, call('transfer', OWN))), { address: USER, ownSpender: own });
    expect(JSON.stringify(s)).not.toContain('Sodax wallet on Sonic');
  });
});
