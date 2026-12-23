// The page's own script (public/app.js) on a stand-in document: the commit shown at the Tag press reaches the question.
import { afterEach, expect, it, vi } from 'vitest';

const OLD = 'b'.repeat(40);
const NOW = 'a'.repeat(40);
const idle = { token: 't', run: null, busy: null, elsewhere: false, next: { resume: null, checks: false }, coopPass: null, sdk: { version: '0.9.0', commit: OLD, problem: null, folder: null, files: [], builtFrom: null } };
const asking = { ...idle, busy: 'sandbox-dev', run: { id: 'r1', token: 'k', env: 'sandbox-dev', kind: 'sdk-tag', startedAt: '2026-12-18T03:00:00Z', lines: [], done: false, stoppable: true, question: { id: 'q1', code: 'c', env: 'sandbox-dev', push: { tag: 'sdk-v0.9.0', commit: NOW } } } };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Loads the page idle, presses Tag, and gives the Release box once the question is there. */
async function pressTag(postStatus: number): Promise<string> {
  vi.useFakeTimers({ toFake: ['setInterval'] });
  const IDS = ['env', 'env-name', 'landed', 'contract', 'run', 'run-title', 'history', 'deploy', 'release', 'release-panel'];
  const els = new Map(IDS.map((id) => [id, { innerHTML: '', textContent: '', hidden: false, querySelectorAll: () => [], addEventListener: () => undefined }]));
  let click: ((ev: unknown) => void) | undefined;
  vi.stubGlobal('location', { search: '?env=sandbox-dev' });
  vi.stubGlobal('document', {
    hidden: false,
    activeElement: null,
    getElementById: (id: string) => els.get(id) ?? null,
    querySelector: () => null,
    addEventListener: (type: string, f: (ev: unknown) => void) => {
      if (type === 'click') click = f;
    },
  });
  let deploy: object = idle;
  vi.stubGlobal('fetch', async (path: string, init?: { method?: string }) => {
    const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
    if (init?.method === 'POST') {
      expect(path).toBe('/api/release/sdk-tag');
      deploy = asking;
      return reply(postStatus, postStatus < 400 ? { ok: true } : { error: 'busy' });
    }
    if (path === '/api/envs') return reply(200, { envs: ['sandbox-dev'] });
    if (path.startsWith('/api/deploy?')) return reply(200, deploy);
    return reply(500, { error: 'not here' });
  });
  const release = () => els.get('release')!.innerHTML;
  await import('../public/app.js');
  await vi.waitFor(() => expect(release()).toContain('would go on'));
  click!({ target: { closest: () => ({ dataset: { act: 'sdk-tag' } }) } });
  await vi.waitFor(() => expect(release()).toContain('Waiting for you'));
  return release();
}

it('the question says the commit changed since the press', async () => {
  const html = await pressTag(200);
  expect(html).toContain('The commit changed.');
  expect(html).toContain(`It was <code title="${OLD}">`);
  expect(html).toContain(`<p class="commit"><code title="${NOW}">`);
});

it("a press that started no run is not compared with another page's run", async () => {
  expect(await pressTag(409)).not.toContain('The commit changed.');
});
