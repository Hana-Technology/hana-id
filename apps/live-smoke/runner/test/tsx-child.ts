// Run by in-page.test.ts as the runner itself is started (`tsx <file>`, package.json `smoke:live`), so what it sees is
// what a live run hands to the browser. `sources`: every in-page function's source as tsx compiled it, and one that
// breaks the rule. `browser`: the real watcher, wait and snapshot in headless Chromium, on pages answered inside the
// browser (no network). One line of JSON on stdout.
import { chromium, type Page } from '@playwright/test';
import { installWatcher, settled, snapshot } from '../checks/preview.ts';
import * as inPage from '../in-page.ts';

const AUTH = 'https://auth.test.example';
const HOSTS = ['a.test.example', 'b.test.example'];

/** The first live run's mistake: a named function inside a function handed to the browser. */
function namedInside(): string {
  const seen = () => 'seen';
  return seen();
}

/** A window whose slot starts in `first` and turns into `then` after `ms`. */
const windowHtml = (first: string, then: string, inner: string, ms: number) => `<!doctype html><body><script>
setTimeout(() => { document.body.innerHTML = '<div class="preview-slot" data-state="${first}"></div>'; }, 50);
setTimeout(() => { const s = document.querySelector('.preview-slot'); s.dataset.state = '${then}'; s.innerHTML = '${inner}'; }, ${ms});
</script></body>`;

const PAGES: Record<string, string> = {
  // Later than the silent check's wait after the providers' last answer: a wait that ends on it misses the card.
  '/card': windowHtml('loading', 'result', '<section class="preview-card" data-complete="true"><div class="preview-row out" aria-label="row"><span class="tok native"></span></div>nothing moved</section>', 4_000),
  '/line': windowHtml('none', 'not-tried', '<p class="preview-line jp-alert-warning not-tried">line</p>', 600),
  '/quiet': windowHtml('none', 'none', '', 100),
  '/calls': '<!doctype html><body data-state="signed-in"><button data-call="x" data-result="idle"></button></body>',
};

async function inBrowser(): Promise<object> {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const errors: string[] = [];
    context.on('weberror', (e) => errors.push(e.error().message));
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: PAGES[new URL(route.request().url()).pathname] ?? '' }));
    // Every provider asked and answered at once: only the slot can hold the wait.
    const calls = { simulatePosts: () => Object.fromEntries(HOSTS.map((h) => [h, 1])), progress: () => ({ asked: 2, open: 0 }) };
    const look = async (path: string, silent: boolean): Promise<object> => {
      const page: Page = await context.newPage();
      await page.goto(`${AUTH}${path}`);
      const t0 = Date.now();
      await settled(page, calls, HOSTS, silent);
      return { ...(await snapshot(page)), ms: Date.now() - t0 };
    };
    // Before the watcher is installed: what a window without one looks like.
    const unwatched = await look('/quiet', false);
    await installWatcher(context, AUTH);
    const card = await look('/card', false);
    const line = await look('/line', true);
    const quiet = await look('/quiet', true);
    const page = await context.newPage();
    await page.goto('http://localhost:5176/calls');
    await page.waitForFunction(inPage.pageLoaded, undefined, { timeout: 5_000 });
    await page.evaluate(inPage.recordResults, 'x');
    for (const r of ['running', 'signed']) await page.locator('button').evaluate((b, v) => b.setAttribute('data-result', v), r);
    await page.waitForFunction(inPage.callHasResult, 'x', { timeout: 5_000 });
    const results = await page.evaluate(inPage.recordedResults, 'x');
    return { unwatched, card, line, quiet, results, errors, watchedElsewhere: await page.evaluate(inPage.readPreviewWatch) };
  } finally {
    await browser.close();
  }
}

const out = process.argv[2] === 'browser' ? await inBrowser() : { ...Object.fromEntries(Object.entries(inPage).map(([name, f]) => [name, f.toString()])), namedInside: namedInside.toString() };
console.log(JSON.stringify(out));
