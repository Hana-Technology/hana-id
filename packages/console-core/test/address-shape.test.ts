// D967 (extended by the Tech Lead on 2026-12-04): the one wallet-address-shape rule, shared by Journear's pages (web
// `app-name.ts`, whose own tests in home-page.test.ts hold the rule's full cases) and the app-name rule applied when an
// app is named or renamed (`appNameProblem`), so a partner is told at save time instead of users seeing "Unnamed app".
import { describe, expect, it } from 'vitest';
import { hasAddressShape } from '../src/address-shape.ts';
import { WALLET_ADDRESS_NAME_PROBLEM, appNameProblem, normalisePartnerAppName } from '../src/names.ts';
import * as root from '../src/index.ts';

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

  it('says why in plain words, and what users would see', () => {
    expect(WALLET_ADDRESS_NAME_PROBLEM).toBe('The name must not look like a wallet address, or have 40 or more letters and digits without a space: Journear would show it to users as "Unnamed app"');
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
