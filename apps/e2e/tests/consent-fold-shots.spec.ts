// The shorter automatic-approvals window (D1058), saved for the Tech Lead with the switch on: every policy of the
// piece 5 design (plain, named by the app, red, multi, Stellar, Stellar red with an EVM network) at the real popup's
// size (420 × 680, the whole page) and at 320 px, "More details" closed and open, with "Reject" first off and on; and
// the window with the switch off, for comparison. Runs only with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/consent-fold-shots.spec.ts
//
// What the window does is checked in tests/consent-fold.spec.ts and packages/web's consent-fold.test.ts.
import { type Page } from '@playwright/test';
import { routeSimplerConsent } from '../src/browser-routes.ts';
import { CONSENT_POLICIES } from '../../../packages/web/test/auth/consent-fold-fixtures.ts';
import { clickLauncher, closeAnswered, expect, fontsLoaded, login, newApp, okValue, openPartner, runAction, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = { '420': { width: 420, height: 680 }, '320': { width: 320, height: 680 } } as const;
const NAMES = ['plain', 'plain-partner-named', 'red', 'multi', 'stellar', 'stellar-red-and-evm'] as const;

async function save(popup: Page, name: string, withFold: boolean): Promise<void> {
  for (const open of withFold ? [false, true] : [false]) {
    if (open) await popup.locator('details.request-details > summary.details-toggle').click();
    for (const [size, viewport] of Object.entries(SIZES)) {
      await popup.setViewportSize(viewport);
      await fontsLoaded(popup);
      // No sideways scroll at either width (measured).
      expect(await popup.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} ${size}`).toBe(true);
      await popup.screenshot({ path: `${SHOTS}/${name}-${size}${withFold ? (open ? '-open' : '-closed') : ''}.png`, fullPage: true, animations: 'disabled' });
    }
    if (open) await popup.locator('details.request-details > summary.details-toggle').click();
  }
  // The first screen as a person meets it (no scroll).
  await popup.setViewportSize(SIZES['420']);
  await popup.screenshot({ path: `${SHOTS}/${name}-420-first-screen.png`, animations: 'disabled' });
}

for (const [mode, label] of [
  ['on', 'switch on'],
  ['on-reject-first', 'switch on, "Reject" first on'],
  ['off', 'switch off (today)'],
] as const) {
  for (const name of NAMES) {
    test(`the automatic-approvals window, ${label}: ${name}, at 420 and 320 px`, async ({ page, browserName }) => {
      test.skip(!SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
      test.setTimeout(120_000);
      if (mode !== 'off') await routeSimplerConsent(page.context(), { rejectFirst: mode === 'on-reject-first' });
      await openPartner(page, await newApp({ settings: { autoApprovePolicy: CONSENT_POLICIES[name] as never } }));
      await login(page);
      await runAction(page, 'consent', 'requestAutoApprove');
      const popup = await clickLauncher(page, 'Review in Journear Passport');
      await expect(popup.locator('div.actions.decide')).toBeVisible();
      await expect(popup.locator('details.request-details')).toHaveCount(mode === 'off' ? 0 : 1);
      await save(popup, `${name}-${mode}`, mode !== 'off');
      await popup.getByRole('button', { name: 'Don’t allow', exact: true }).click();
      expect(await okValue(page, 'consent')).toEqual({ granted: false });
      await closeAnswered(popup);
    });
  }
}
