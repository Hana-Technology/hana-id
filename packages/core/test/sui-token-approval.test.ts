// Sui phase 3a: a token send through the port, the popup's decode (`send: 'token'`, never a plain send's `transfer`),
// its summary in the existing words (listed: "25 USDC" and the real-token line naming the type; unlisted: units and the
// unlisted line; a copy of a listed name: Stellar's copy warning), the fee "Up to" the gas budget, its "What changes"
// row, and that no auto-approve policy covers it.
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_KIND,
  type ApprovalSubject,
  DecodeError,
  NEVER_AUTO_APPROVED_KINDS,
  type PortRequest,
  SUI_TRANSACTION_REFUSALS,
  approvalChain,
  approvalContent,
  base64Encode,
  decodeApprovalRequest,
  knownSuiToken,
  suiImitatedSymbol,
  matchAutoApprovePolicy,
  parsePortRequest,
  summarizeApproval,
  summaryString,
  validateAutoApprovePolicy,
} from './entries.ts';
import { policyJson } from './policy-fixtures.ts';
import { OTHER_ADDRESS, PLAIN, RECIPIENT, USER_ADDRESS } from './sui-fixtures.ts';
import { COIN_A, COIN_B, COPY_USDC, RESERVED_DIGEST, TESTNET_USDC, UNLISTED, VALID_DURING, librarySend, tokenSend, validDuring } from './sui-token-fixtures.ts';

type SuiRequest = Extract<PortRequest, { method: 'sui_signTransaction' }>;
const subjectOf = (bytes: Uint8Array, address = USER_ADDRESS): ApprovalSubject => {
  const r = parsePortRequest({ v: 1, id: 'r1', method: 'sui_signTransaction', params: { network: 'testnet', transaction: base64Encode(bytes) } }) as SuiRequest;
  return { kind: APPROVAL_KIND[r.method], chain: approvalChain(r), address, ...approvalContent(r) };
};
const codeOf = (f: () => unknown): string => {
  try {
    f();
    return 'no error';
  } catch (e) {
    return e instanceof DecodeError ? `${e.code}: ${e.message}` : `other: ${(e as Error).message}`;
  }
};
const P = 'Partner';
const say = (t: Parameters<typeof summaryString>[0]) => summaryString(t, P);
const summary = async (o: Parameters<typeof tokenSend>[0] = {}) => summarizeApproval(decodeApprovalRequest(subjectOf(await tokenSend(o))), { address: USER_ADDRESS });

describe('what the popup decodes', () => {
  it('a token send: send "token", the token, amount, recipient and coins from the bytes; no plain send’s transfer', async () => {
    const d = decodeApprovalRequest(subjectOf(await tokenSend({ coins: [COIN_A, COIN_B] })));
    expect(d).toMatchObject({ kind: 'sui_tx', send: 'token', network: 'testnet', tokenSend: { from: USER_ADDRESS, to: RECIPIENT, coinType: TESTNET_USDC, amount: 25_000_000n } });
    expect(d.kind === 'sui_tx' && d.send === 'token' && d.tokenSend.coins.map((c) => c.objectId)).toEqual([COIN_A.objectId, COIN_B.objectId]);
    expect('transfer' in d).toBe(false);
  });

  it('a plain SUI send is still send "sui", with no tokenSend', async () => {
    const d = decodeApprovalRequest(subjectOf(await PLAIN()));
    expect(d).toMatchObject({ kind: 'sui_tx', send: 'sui', transfer: { mist: 1_500_000_000n } });
    expect('tokenSend' in d).toBe(false);
  });

  it.each([
    ['the library’s split-and-transfer shape', () => librarySend({ coins: [{ ...COIN_A, balance: 30_000_000n }] }), 'sui_token_no_type'],
    ['a token in the address balance', () => librarySend({ coins: [], addressBalance: 40_000_000n }), 'sui_token_address_balance'],
    ['SUI as the token', () => tokenSend({ coinType: '0x2::sui::SUI' }), 'sui_token_is_sui'],
    ['a coin as the recipient', () => tokenSend({ to: COIN_A.objectId }), 'sui_token_bad_recipient'],
    ['0 units', () => tokenSend({ amount: 0n }), 'sui_token_zero_amount'],
    ['to oneself', () => tokenSend({ to: USER_ADDRESS }), 'sui_token_send_to_self'],
    ['a coin that is a coin reservation', () => tokenSend({ coins: [COIN_A, { objectId: COIN_B.objectId, version: '0', digest: RESERVED_DIGEST }] }), 'sui_token_address_balance'],
    ['an empty payment with no epoch bounds', () => tokenSend({ payment: [], expiration: validDuring(null, null) }), 'sui_no_gas_payment'],
  ] as const)('refuses %s, in the rule’s words', async (_, build, reason) => {
    const b = await build();
    expect(codeOf(() => decodeApprovalRequest(subjectOf(b)))).toBe(`unsupported: ${SUI_TRANSACTION_REFUSALS[reason]}`);
  });

  it('the user’s token send is refused when shown as someone else’s', async () => {
    const b = await tokenSend();
    expect(codeOf(() => decodeApprovalRequest(subjectOf(b, OTHER_ADDRESS)))).toBe(`unsupported: ${SUI_TRANSACTION_REFUSALS.sui_other_sender}`);
  });
});

describe('the summary and the card (existing words)', () => {
  it('a listed token: "25 USDC" to the recipient, the real-token line with the type, "Up to" the budget, the card row', async () => {
    const s = await summary();
    expect(say(s.headline)).toBe(`Partner wants to send 25 USDC to ${RECIPIENT}`);
    expect(s.lines.map(say)).toEqual([`This is the real USDC token (${TESTNET_USDC}).`]);
    expect(say(s.fee!)).toBe('Up to 0.005 SUI');
    expect(say(s.network!)).toBe('Sui (test network)');
    expect(s.warnings).toEqual([]);
    expect(s.explainable).toBe(true);
    expect(s.movements).toEqual([{ direction: 'out', chain: 'sui', token: { kind: 'listed', symbol: 'USDC', id: TESTNET_USDC }, amount: '25', unit: 'USDC', counterparty: RECIPIENT, basis: 'exact' }]);
  });

  it('a fraction is shown as every amount is; the fee from the address balance reads the same', async () => {
    const s = await summary({ amount: 1_500_000n, payment: [], expiration: VALID_DURING() });
    expect(say(s.headline)).toBe(`Partner wants to send 1.5 USDC to ${RECIPIENT}`);
    expect(say(s.fee!)).toBe('Up to 0.005 SUI');
  });

  it('an unlisted token: units only (decimals only from the list), the unlisted line with the type, an "unlisted" row, no warning', async () => {
    const s = await summary({ coinType: UNLISTED });
    expect(say(s.headline)).toBe(`Partner wants to send 25,000,000 units of an unlisted token to ${RECIPIENT}`);
    expect(s.lines.map(say)).toEqual([`Journear doesn’t know this token (${UNLISTED}), so it can’t tell what 25,000,000 units are worth. Check the amount in Partner first.`]);
    expect(s.warnings).toEqual([]);
    expect(s.movements).toEqual([{ direction: 'out', chain: 'sui', token: { kind: 'unlisted', id: UNLISTED }, amount: '25,000,000', unit: 'units', counterparty: RECIPIENT, basis: 'exact' }]);
    const one = await summary({ coinType: UNLISTED, amount: 1n });
    expect(say(one.headline)).toBe(`Partner wants to send 1 unit of an unlisted token to ${RECIPIENT}`);
  });

  it('a copy of USDC (another package’s usdc::USDC, USDC1, USDc): unlisted, with Stellar’s copy warning naming the type', async () => {
    for (const t of [COPY_USDC, `${COPY_USDC.slice(0, 66)}::usdc::USDC1`, `${COPY_USDC.slice(0, 66)}::usdc::USDc`]) {
      const s = await summary({ coinType: t });
      expect(say(s.headline), t).toContain('units of an unlisted token');
      expect(s.warnings, t).toEqual([expect.objectContaining({ level: 'warning', code: 'token_lookalike' })]);
      expect(say(s.warnings[0]!.text), t).toBe(`This is not the USDC Journear knows (${t}). It may be a copy.`);
    }
    // The listed one gets none.
    expect((await summary()).warnings).toEqual([]);
  });

  it('the copy line reads the module and the struct, `_` taken out and case folded: USDC::Coin, USD_C, _USDC_, usdc::POINTS', async () => {
    const pkg = COPY_USDC.slice(0, 66);
    for (const t of [`${pkg}::USDC::Coin`, `${pkg}::usdc::POINTS`, `${pkg}::token::USD_C`, `${pkg}::token::_USDC_`, `${pkg}::u_s_d_c::Coin`, `${pkg}::token::usd_c2`]) {
      const s = await summary({ coinType: t });
      expect(s.warnings, t).toEqual([expect.objectContaining({ level: 'warning', code: 'token_lookalike' })]);
      expect(say(s.warnings[0]!.text), t).toBe(`This is not the USDC Journear knows (${t}). It may be a copy.`);
    }
    expect(suiImitatedSymbol('testnet', `${pkg}::USDC::Coin`)).toBe('USDC');
    // Neither part has USDC's shape: no line. A type that isn't three parts: none. Mainnet lists USDC since M3c.
    for (const t of [UNLISTED, `${pkg}::usdcx::Coin`, `${pkg}::token::X_USDC`]) expect((await summary({ coinType: t })).warnings, t).toEqual([]);
    expect(suiImitatedSymbol('testnet', 'USDC')).toBeNull();
    expect(suiImitatedSymbol('testnet', `${pkg}::_::__`)).toBeNull();
    // Mainnet lists Circle's USDC since piece M3c (M5b's source), so a mainnet copy of its name is one too.
    expect(suiImitatedSymbol('mainnet', `${pkg}::USDC::Coin`)).toBe('USDC');
  });

  it('knownSuiToken: each network its own, exactly', () => {
    expect(knownSuiToken('testnet', TESTNET_USDC)).toMatchObject({ symbol: 'USDC', decimals: 6 });
    expect(knownSuiToken('mainnet', TESTNET_USDC)).toBeNull();
    expect(knownSuiToken('mainnet', '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC')).toMatchObject({ symbol: 'USDC', decimals: 6 });
    expect(knownSuiToken('testnet', '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC')).toBeNull();
    expect(knownSuiToken('testnet', COPY_USDC)).toBeNull();
  });
});

describe('auto-approve never covers a token send', () => {
  it('sui_tx stays never auto-approved, and the matcher misses a token send as never_covered', async () => {
    expect(NEVER_AUTO_APPROVED_KINDS.has('sui_tx')).toBe(true);
    const policy = validateAutoApprovePolicy(policyJson());
    if (!policy.ok) throw new Error('policy');
    expect(matchAutoApprovePolicy(policy.policy, subjectOf(await tokenSend()), { usage: null, nowMs: Date.UTC(2026, 11, 16) })).toMatchObject({ ok: false, reason: 'never_covered' });
  });
});
