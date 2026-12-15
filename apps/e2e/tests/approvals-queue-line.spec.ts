// The line for queued requests (simpler approvals piece 7, D1056), in a real browser, switched on together with
// "Reject" first on red windows: the e2e auth origin is routed to the queue-line env's pages (src/browser-routes.ts
// routeQueueLine; src/stack.ts QUEUE_LINE_ENV is REJECT_FIRST_ENV with only `queueLine` on), so the whole flow runs as
// usual: the partner page asks three times in one go, the vault opens this window and sends them one by one, and the
// partner gets a result for each. The line is the header's last row ("2 more after this.", "New request. 1 more after
// this.", "New request."); nothing moves when the guard lets go; the screen between two requests says "Loading the
// request…", not "Go back to"; and with the switch off (E2E_ENV's own pages, every other spec) the window is as before.
import { type Page } from '@playwright/test';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { routeQueueLine } from '../src/browser-routes.ts';
import { EVM_CHAIN_ID } from '../src/stack.ts';
import { animationsDone, approve, clickLauncher, errorCode, expect, login, newApp, okValue, openPartner, peek, reject, runAction, test } from './fixtures.ts';

// Never retried (D985): the guard's timing on a queued window, where a pass on a second try is a regression.
test.describe.configure({ retries: 0 });

const RECIPIENT = '0x000000000000000000000000000000000000dEaD';
const UNLISTED = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x3333333333333333333333333333333333333333';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const evmTx = (over: { to?: string; value?: bigint; data?: string; nonce?: number } = {}) => ({
  type: '0x2',
  chainId: `0x${EVM_CHAIN_ID.toString(16)}`,
  nonce: `0x${(over.nonce ?? 0).toString(16)}`,
  gas: '0x186a0',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x1',
  to: over.to ?? RECIPIENT,
  value: `0x${(over.value ?? 10n ** 16n).toString(16)}`,
  data: over.data ?? '0x',
});
/** A permission with no limit on a token Journear hasn't listed: a red window. */
const unlimited = () => evmTx({ to: UNLISTED, value: 0n, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n), nonce: 1 });

const line = (popup: Page) => popup.locator('header.app > p.queue-line');
const pill = (popup: Page) => popup.locator('header.app > p.queue-pill');
const approving = (popup: Page) => popup.locator('div.actions.decide button.primary');

/** Signed in on a test app, with this context's auth origin on the switch-on pages unless `off`. */
async function signedIn(page: Page, o: { off?: boolean } = {}): Promise<void> {
  if (!o.off) await routeQueueLine(page.context());
  await openPartner(page, await newApp());
  await login(page);
}

/**
 * Records, in the window, the text of every answered screen that is drawn from now on: the screen between two requests
 * is on show for a few milliseconds only, so it is caught as it is put on the page.
 */
async function watchAnswered(popup: Page): Promise<void> {
  await popup.evaluate(() => {
    const seen: string[] = [];
    (window as any).__answered = seen;
    new MutationObserver(() => {
      const s = document.querySelector('section.answered [role="status"]');
      const t = s?.textContent ?? null;
      if (t !== null && seen.at(-1) !== t) seen.push(t);
    }).observe(document.getElementById('app') ?? document.body, { childList: true, subtree: true });
  });
}
const answeredSeen = (popup: Page) => popup.evaluate(() => (window as any).__answered as string[]);

/** The approving button's box, rounded. */
const box = async (popup: Page) => {
  await animationsDone(popup);
  const b = await approving(popup).boundingBox();
  return b && { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
};

test.describe('switched on (with "Reject" first on red windows)', () => {
  test('three requests in one go: "2 more after this.", then "New request. 1 more after this." on a red window, then "New request."; results in order', async ({ page }) => {
    await signedIn(page);
    await runAction(page, 'one', 'ethSignTx', evmTx());
    await runAction(page, 'two', 'ethSignTx', unlimited());
    await runAction(page, 'three', 'ethSignTx', evmTx({ nonce: 2 }));
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await popup.setViewportSize({ width: 420, height: 680 });

    // Window 1: "1 of 3", the line as the header's last row.
    await expect(pill(popup)).toHaveText('Request 1 of 3');
    await expect(line(popup)).toHaveText('2 more after this.');
    expect(await line(popup).evaluate((el) => el.parentElement?.lastElementChild === el && !el.closest('.request, .decide-group'))).toBe(true);
    await watchAnswered(popup);
    await approve(popup);
    expect(await okValue(page, 'one')).toMatchObject({ valid: true });

    // Window 2: a red window, "New request." in bold, "Reject" filled; the approving button held off again.
    await expect(line(popup)).toHaveText('New request. 1 more after this.');
    await expect(line(popup).locator('strong')).toHaveText('New request.');
    await expect(pill(popup)).toHaveText('Request 2 of 3');
    await expect(popup.locator('.danger-box')).toBeVisible();
    await expect(popup.locator('div.actions.decide')).toHaveAttribute('data-form', 'red');
    await expect(popup.getByRole('button', { name: 'Approve anyway', exact: true })).toBeDisabled();
    // A click in its first second does nothing.
    await approving(popup).click({ force: true });
    expect(await peek(page, 'two')).toEqual({ state: 'pending' });
    // Nothing moves when the guard lets go: the approving button's box, the line, the header.
    const held = { button: await box(popup), header: await popup.locator('header.app').boundingBox() };
    await popup.waitForTimeout(1_100);
    await popup.mouse.move(5, 5);
    await popup.mouse.move(40, 40, { steps: 3 });
    await expect(approving(popup)).toBeEnabled();
    expect(await box(popup)).toEqual(held.button);
    expect(await popup.locator('header.app').boundingBox()).toEqual(held.header);
    await reject(popup);
    expect(await errorCode(page, 'two')).toBe(4001);

    // Window 3: "New request." alone; the guard again.
    await expect(line(popup)).toHaveText('New request.');
    await expect(pill(popup)).toHaveText('Request 3 of 3');
    await expect(approving(popup)).toBeDisabled();
    await approve(popup);
    expect(await okValue(page, 'three')).toMatchObject({ valid: true });
    await expect(popup.getByText('Go back to E2E Partner.')).toBeVisible();

    // The screens between: "Loading the request…", never "Go back to"; the last as today.
    const seen = await answeredSeen(popup);
    expect(seen).toEqual(['ApprovedLoading the request…', 'RejectedNothing was sent or approved.Loading the request…', 'ApprovedGo back to E2E Partner.If it needs another approval, it’ll appear here.']);
  });

  test('two requests one after the other: no line on the first; "2 of 2" and "New request." on the second', async ({ page }) => {
    await signedIn(page);
    await runAction(page, 'first', 'ethSignTx', evmTx());
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await expect(approving(popup)).toBeVisible();
    await expect(line(popup)).toHaveCount(0);
    await expect(pill(popup)).toHaveCount(0);
    await approve(popup);
    await okValue(page, 'first');
    // Nothing was waiting: today's words after Approve.
    await expect(popup.getByText('Go back to E2E Partner.')).toBeVisible();

    await runAction(page, 'second', 'ethSignTx', evmTx({ nonce: 1 }));
    await expect(line(popup)).toHaveText('New request.');
    await expect(pill(popup)).toHaveText('Request 2 of 2');
    await reject(popup);
    expect(await errorCode(page, 'second')).toBe(4001);
  });
});

test('switched off (the e2e env; every env but sandbox-dev, D1070): a queue as before, no line, today’s words between', async ({ page }) => {
  await signedIn(page, { off: true });
  await runAction(page, 'one', 'ethSignTx', evmTx());
  await runAction(page, 'two', 'ethSignTx', evmTx({ nonce: 1 }));
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(pill(popup)).toHaveText('Request 1 of 2');
  await expect(popup.locator('p.queue-line')).toHaveCount(0);
  await watchAnswered(popup);
  await approve(popup);
  await okValue(page, 'one');
  await expect(pill(popup)).toHaveText('Request 2 of 2');
  await expect(popup.locator('p.queue-line')).toHaveCount(0);
  expect(await answeredSeen(popup)).toEqual(['ApprovedGo back to E2E Partner.If it needs another approval, it’ll appear here.']);
  await reject(popup);
  expect(await errorCode(page, 'two')).toBe(4001);
});
