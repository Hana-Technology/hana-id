// D967 (extended by the Tech Lead on 2026-12-04): the one wallet-address-shape rule, shared by Journear's pages (web
// `app-name.ts`, whose own tests in home-page.test.ts hold the rule's full cases; its timing test is here, below) and
// the app-name rule applied when an app is named or renamed (`appNameProblem`), so a partner is told at save time
// instead of users seeing "Unnamed app".
import { describe, expect, it } from 'vitest';
import { hasAddressShape } from '../src/address-shape.ts';
import { WALLET_ADDRESS_NAME_PROBLEM, appNameProblem, normalisePartnerAppName } from '../src/names.ts';
import * as root from '../src/index.ts';
import { perCallCosts } from './cpu-cost.ts';

const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const STELLAR = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';

describe('the wallet-address shape (address-shape.ts)', () => {
  it('is the same function the root entry exports, and its subpath has no imports (the pages take it alone)', async () => {
    expect(root.hasAddressShape).toBe(hasAddressShape);
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/address-shape.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/^\s*import\b/mu);
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { exports: Record<string, string> };
    expect(pkg.exports['./address-shape']).toBe('./src/address-shape.ts');
  });

  it('C (2026-12-04): an EVM address written whole with its zeros swapped for Han, Thai or Myanmar zeros is refused again', () => {
    for (const zero of ['〇', '๐', '၀', '໐', '០', '༠']) {
      const swapped = EVM.slice(2).replaceAll('0', zero);
      expect(swapped).not.toContain('0');
      expect(hasAddressShape(swapped), `zero ${zero}`).toBe(true);
      expect(hasAddressShape(`Pay ${swapped}`), `zero ${zero} in a name`).toBe(true);
    }
  });

  it('C: names in the scripts written without spaces still pass, digits of their own included', () => {
    for (const name of [
      'ร้านกาแฟของคุณสมชายและครอบครัวที่เชียงใหม่ตั้งแต่ปี๒๕๖๕',
      'สมุดบัญชีออนไลน์สำหรับร้านค้าเล็กๆ ๑๒๓',
      '東京都渋谷区のおいしいラーメン屋さんの公式アプリケーションです二〇二五年版',
      '北京市朝阳区第一〇〇号咖啡馆会员积分钱包应用程序',
      '서울특별시강남구최고의커피숍멤버십포인트지갑애플리케이션입니다',
      'မြန်မာနိုင်ငံ၏အကောင်းဆုံးငွေပေးချေမှုအက်ပလီကေးရှင်း၂၀၂၅',
      'ລາວເງິນດິຈິຕອນສຳລັບທຸກຄົນ',
      'ហាងកាហ្វេល្អបំផុតនៅភ្នំពេញ២០២៥',
      'བོད་ཀྱི་དངུལ་ཁང་',
    ]) {
      expect(hasAddressShape(name), name).toBe(false);
    }
  });

  it('C: 40 digits of those scripts in a row is a run like any other', () => {
    expect(hasAddressShape('๑'.repeat(40))).toBe(true);
    expect(hasAddressShape('๑'.repeat(39))).toBe(false);
    expect(hasAddressShape(`ร้าน${'๑'.repeat(39)}`)).toBe(false);
  });

  // Moved here from web's home-page.test.ts with the function (PR 207), 2026-12-07; measured as in names.test.ts
  // (D924, D956), its measure and why in cpu-cost.ts. Sixteen times the characters costs about 16 times the work for a
  // linear rule and 256 for a quadratic one; the bound, 64, sits between them (growth as the length to the power 1.5),
  // a factor of 4 from each. Before, four times the characters against a bound of 10 (linear 4, quadratic 16) left a
  // loaded machine a factor of 2.5, and it failed by chance. Each hostile text is a near miss (every rule scans far
  // and fails), and is also held against a plain name of the same length. Its timings are its subject: a limit of its
  // own, 30 s.
  it('no rule is slow: on hostile 20,000-character text each grows with the length, not its square (no backtracking blow-up)', { timeout: 30_000 }, () => {
    const fill = (unit: string, length: number): string => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
    const hostile = [
      `${'f'.repeat(38)}g `, // 38 hex and a letter that isn't: the hex run and the 40-run both scan and stop
      `${'f'.repeat(18)}ж${'f'.repeat(19)}g `, // the same, joined across a Cyrillic letter
      `${'M'.repeat(30)} ${'M'.repeat(25)}1 `, // 55 capitals once joined, then a digit no Stellar address uses
      `g${'z'.repeat(38)}ก`, // a whole Stellar address's start, cut at 39 by a Thai letter
      `${'ж'.repeat(39)} `, // 39 Cyrillic letters, then a space
      `${'f́'.repeat(38)}g `, // marks to take out, then the hex near miss
      `${'ա'.repeat(39)}ก`, // 39 Armenian letters, then a Thai letter (a space for the 40-run)
      `${'ก'.repeat(30)}${'ꓮ'.repeat(39)}東`, // Thai, 39 Lisu letters, Han
      `G${'7'.repeat(37)}z `, // a Stellar address in capitals (7 is a base-32 digit), cut at 38 by a small letter
      '·,|–+ ', // separators alone
      'กิขี', // Thai letters and marks
      `${'M'.repeat(39)} ${'2'.repeat(16)}0 `, // a muxed account's start, broken at 56
    ];
    const plain = fill('Coffee Club Rewards and Loyalty for Small Shops Downtown ', 20_000);
    for (const unit of hostile) {
      const long = fill(unit, 20_000);
      const short = long.slice(0, 1_250);
      expect(hasAddressShape(long), unit).toBe(false);
      const [l, s, p] = perCallCosts([() => hasAddressShape(long), () => hasAddressShape(short), () => hasAddressShape(plain)]) as [number, number, number];
      expect(l / s, `${unit}: 20,000 vs 1,250 characters`).toBeLessThan(64);
      expect(l / p, `${unit}: against a plain name`).toBeLessThan(200);
    }
  });
});

describe('appNameProblem refuses a name shaped like a wallet address (D967, at save time)', () => {
  it('refuses EVM and Stellar addresses, whole or in groups, and 40 letters and digits without a space', () => {
    for (const name of [
      EVM,
      EVM.slice(2),
      `Pay ${EVM}`,
      '2c75 36e3 605d 9c16 a7a3 d7b1 898e 5293 96a6 5c23',
      '2c75-36e3-605d-9c16-a7a3-d7b1-898e-5293-96a6-5c23',
      STELLAR,
      STELLAR.toLowerCase(),
      'GA7Q YNF7 SOWQ 3GLR 2BGM ZEHX AVIR ZA4K VWLT JJFC 7MGX UA74 P7UJ VSGZ',
      'x'.repeat(40),
      EVM.slice(2).replaceAll('0', '〇'),
    ]) {
      expect(appNameProblem(name), name).toBe(WALLET_ADDRESS_NAME_PROBLEM);
      // What the API, the console and the CLI apply (a name over 64 characters is refused for its length first).
      if ([...name].length <= 64) expect(normalisePartnerAppName(name)).toEqual({ ok: false, problem: WALLET_ADDRESS_NAME_PROBLEM });
    }
  });

  it('says why in plain words, and what to do instead', () => {
    expect(WALLET_ADDRESS_NAME_PROBLEM).toBe("The name can't look like a wallet address. Add spaces or choose another name.");
  });

  it('accepts ordinary names, long ones and numbers among them', () => {
    for (const name of ['Acme Swap', 'Acme Swap 2025', 'Café Bead Exchange', 'Order 1234 5678', 'The Very Long But Ordinary Name Of A Wallet App', '0x Protocol Demo', 'ร้านกาแฟ ๒๕๖๕', '北京一〇〇号咖啡']) {
      expect(appNameProblem(name), name).toBeNull();
    }
  });

  it('a web address is still reported as one (its own message comes first)', () => {
    expect(appNameProblem(`${'a'.repeat(40)}.example`)).toMatch(/web address/u);
  });
});
