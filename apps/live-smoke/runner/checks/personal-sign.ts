// The example check: `personal_sign` through the real approval window, approved, must come back signed. No provider
// call at all. The real checks (the preview, the window's reload, close and "Try again") follow its shape.
import type { Page } from '@playwright/test';
import type { SmokeCheck } from '../checks.ts';
import { classify, type Verdict } from '../verdicts.ts';
import { approveShown, approveWindow, callResultOrNone, clearWindows, closeLeftOver, openCallWindow } from './window.ts';

export const personalSignCheck: SmokeCheck = {
  id: 'personal-sign',
  title: 'personal_sign approved in the window comes back signed',
  async run({ page, origins, ledger }) {
    await clearWindows(page);
    const seen = ledger.mark();
    const verdict = (expectationMet: boolean, expectation: string): Verdict =>
      classify({ responses: seen.responses(), failures: seen.failures(), ourHosts: origins.ourHosts, providerHosts: origins.providerHosts, expectationMet, expectation });
    let popup: Page | null = null;
    try {
      popup = await openCallWindow(page, 'personal-sign');
      if (!popup) return verdict(false, 'an approval window for personal_sign');
      if (!(await approveShown(popup))) return verdict(false, 'the approval window showing personal_sign with its Approve button');
      if (!(await approveWindow(popup))) return verdict(false, 'the Approve button pressable');
      const { result, code } = await callResultOrNone(page, 'personal-sign');
      return verdict(result === 'signed', `data-result "signed", got "${result}"${code ? ` (code ${code})` : ''}`);
    } finally {
      await closeLeftOver(page, popup);
    }
  },
};
