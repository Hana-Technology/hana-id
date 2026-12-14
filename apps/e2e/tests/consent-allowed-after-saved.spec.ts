// D1064: the automatic-approvals consent window says "Allowed" only once the vault has recorded the consent with the
// API and stored it. When the record fails, it says the consent screen's own "Not allowed. Automatic approvals
// weren't turned on." and the app gets the same refusal as before (api_unavailable, granted: false). A real popup,
// the real vault; the API's register is failed (or held) by the test. With HANA_SHOTS_DIR set, the failure screen is
// saved at the popup's size (420 px) and at 320 px.
import { type Page } from '@playwright/test';
import { API_URL } from '../src/stack.ts';
import { approve, clickLauncher, errorOf, expect, fontsLoaded, login, newApp, okValue, openPartner, runAction, test } from './fixtures.ts';

const POLICY = {
  v: 1,
  label: 'Deposits',
  maxConsentMs: 3_600_000,
  limits: { perDayCount: 3 },
  evm: {
    chains: [
      {
        chainId: 8453,
        maxValueWei: '1000',
        maxValueWeiPerDay: '3000',
        maxFeeWei: '1000',
        contracts: [{ address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD', name: 'Example vault', selectors: [{ selector: '0xb6b55f25', signature: 'deposit(uint256)', addressArgs: 'self-or-listed' }] }],
      },
    ],
  },
};
const REGISTER = `${API_URL}/v1/vault/consents`;

async function consentWindow(page: Page): Promise<Page> {
  await openPartner(page, await newApp({ settings: { autoApprovePolicy: POLICY } }));
  await login(page);
  await runAction(page, 'consent', 'requestAutoApprove');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.getByRole('heading', { name: 'Allow automatic approvals?' })).toBeVisible();
  return popup;
}

/** Every h1 the approval window draws (a screen shown for an instant counts too). */
async function recordHeadings(page: Page): Promise<string[]> {
  const seen: string[] = [];
  page.context().on('console', (m) => {
    const t = m.text();
    if (t.startsWith('hana-e2e-consent-h1:')) seen.push(t.slice('hana-e2e-consent-h1:'.length));
  });
  await page.context().addInitScript(() => {
    if (location.pathname !== '/approve') return;
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes) {
          if (!(n instanceof Element)) continue;
          for (const h of [...(n.matches('h1') ? [n] : []), ...n.querySelectorAll('h1')]) console.log(`hana-e2e-consent-h1:${h.textContent ?? ''}`);
        }
    }).observe(document, { subtree: true, childList: true });
  });
  return seen;
}

test.describe('the consent window says "Allowed" only once the consent is saved (D1064)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only: the behaviour is the vault’s and the page’s own (unit and joined tests)');

  test('the save fails: "Not allowed. Automatic approvals weren’t turned on.", never "Allowed"; the app gets granted: false', async ({ page }) => {
    const headings = await recordHeadings(page);
    let registers = 0;
    await page.context().route(REGISTER, (route) => {
      registers += 1;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'config_unavailable', code: 'config_unavailable', requestId: 'e2e' }) });
    });
    const popup = await consentWindow(page);
    await approve(popup, 'Allow');
    await expect(popup.getByRole('heading', { name: 'Not allowed', exact: true })).toBeVisible();
    await expect(popup.getByText('Automatic approvals weren’t turned on.', { exact: true })).toBeVisible();
    const e = await errorOf(page, 'consent');
    expect(e.code).toBe('api_unavailable');
    expect(e.reason).toBe('consent_not_recorded');
    expect(registers).toBe(1);
    expect(headings).not.toContain('Allowed');
    const dir = process.env.HANA_SHOTS_DIR;
    if (dir) {
      await fontsLoaded(popup);
      for (const [label, size] of [
        ['420', { width: 420, height: 680 }],
        ['320', { width: 320, height: 640 }],
      ] as const) {
        await popup.setViewportSize(size);
        await popup.screenshot({ path: `${dir}/consent-not-allowed-${label}.png`, fullPage: true, animations: 'disabled' });
      }
    }
  });

  test('the save is slow: "Still checking" after 3 s, then "Allowed" once it is saved; the app gets granted: true', async ({ page }) => {
    const headings = await recordHeadings(page);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.context().route(REGISTER, async (route) => {
      await held;
      await route.continue();
    });
    const popup = await consentWindow(page);
    await approve(popup, 'Allow');
    await expect(popup.getByRole('heading', { name: 'Still checking', exact: true })).toBeVisible({ timeout: 10_000 });
    expect(headings).not.toContain('Allowed');
    release();
    await expect(popup.getByRole('heading', { name: 'Allowed', exact: true })).toBeVisible();
    expect(await okValue(page, 'consent')).toMatchObject({ granted: true });
    expect(headings).not.toContain('Not allowed');
  });
});
