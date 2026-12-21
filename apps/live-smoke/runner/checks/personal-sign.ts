// The example check: `personal_sign` through the real approval window, approved, must come back signed. No provider
// call at all. The real checks (the preview, the window's reload, close and "Try again") follow its shape.
import type { SmokeCheck } from '../checks.ts';
import { classify } from '../verdicts.ts';
import { approveWindow, callResult, openCallWindow } from './window.ts';

export const personalSignCheck: SmokeCheck = {
  id: 'personal-sign',
  title: 'personal_sign approved in the window comes back signed',
  async run({ page, origins, ledger }) {
    const seen = ledger.mark();
    const popup = await openCallWindow(page, 'personal-sign');
    if (!popup) return classify({ ...evidence(), expectationMet: false, expectation: 'an approval window for personal_sign' });
    await approveWindow(popup);
    const { result, code } = await callResult(page, 'personal-sign');
    return classify({ ...evidence(), expectationMet: result === 'signed', expectation: `data-result "signed", got "${result}"${code ? ` (code ${code})` : ''}` });

    function evidence() {
      return { responses: seen.responses(), failures: seen.failures(), ourHosts: origins.ourHosts, providerHosts: origins.providerHosts };
    }
  },
};
