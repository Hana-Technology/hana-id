// The playbook pages and the pending upgrades page as the browser runs public/app.js (boot.ts), over the Worker's own
// playbook routes (src/playbooks.ts) and the preview's made-up pending upgrade. Found on sandbox-dev on 2026-12-01: the
// header of "The watchdog is partly blind or mute" read "Alert kinds: ,[object HTMLElement], ,[object HTMLElement], …",
// because `h()` flattened its children one level only and these pages handed it nested arrays of elements. A browser
// stringifies an element as "[object HTMLElement]", happy-dom as its markup: `asText` refuses both.
import { PLAYBOOKS } from '@hana-id/playbooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPlaybookRoute, listPlaybooksRoute } from '../src/playbooks.ts';
import { type Answer, type Call, boot, closeWindow } from './boot.ts';
import { pendingUpgrades } from './preview-data.ts';

afterEach(closeWindow);

/** No element turned into text: neither a browser's "[object …]" nor happy-dom's markup. */
const asText = (text: string) => {
  expect(text).not.toContain('[object');
  expect(text).not.toMatch(/<\/[a-z][a-z0-9]*>/u); // a closing tag (the playbooks' own `<env>` placeholders have none)
};

/** The admin Worker's playbook routes, as JSON. */
const playbookApi = async (c: Call): Promise<unknown> => {
  const url = new URL(c.path, 'https://admin.test');
  const m = /^\/api\/playbooks\/([^/]+)$/u.exec(url.pathname);
  const res = m ? getPlaybookRoute(decodeURIComponent(m[1]!)) : listPlaybooksRoute(url);
  return res.json();
};

/** boot() answers synchronously: the routes' answers are read first. */
async function bootPlaybooks(path: string) {
  const one = /^\/security\/playbooks\/(.+)$/u.exec(path);
  const body = await playbookApi({ method: 'GET', path: one ? `/api/playbooks/${one[1]}` : '/api/playbooks', headers: {} });
  return boot(path, (c: Call): Answer => (c.path.startsWith('/api/playbooks') ? { body } : { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } }));
}

describe('a playbook page', () => {
  it('names its alert kinds as text in the header, each a code, comma separated, never "[object …]"', async () => {
    const page = await bootPlaybooks('/security/playbooks/watchdog-degraded');
    await vi.waitFor(() => expect(page.text()).toContain('The watchdog is partly blind or mute'));
    const meta = page.main().querySelector('.page-head .meta')!;
    const kinds = meta.querySelector('.alert-kinds')!;
    expect(kinds.textContent).toBe('Alert kinds: rpc_failing, jwks_failing, heartbeat_failing, channel_not_configured');
    expect([...kinds.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['rpc_failing', 'jwks_failing', 'heartbeat_failing', 'channel_not_configured']);
    asText(page.text());
  });

  // One test per playbook, not one loop over all of them: the loop booted a window per playbook inside a single
  // 5 s test, so it timed out on a loaded machine and grew slower with every playbook added (seen 2026-12-09).
  it.each(PLAYBOOKS.map((p) => [p.id, p] as const))(
    'playbook %s shows exactly its alert kinds, and its page never says "[object"',
    async (_id, p) => {
      const page = await bootPlaybooks(`/security/playbooks/${p.id}`);
      await vi.waitFor(() => expect(page.main().querySelector('h1')?.textContent).toBe(p.title));
      const kinds = page.main().querySelector('.page-head .alert-kinds');
      if (p.alertKinds?.length) expect(kinds?.textContent, p.id).toBe(`Alert kinds: ${p.alertKinds.join(', ')}`);
      else expect(kinds, p.id).toBeNull();
      asText(page.text());
    },
  );
});

describe('the playbook list', () => {
  it('lists each playbook’s alert kinds as text in its own column', async () => {
    const page = await bootPlaybooks('/security/playbooks');
    await vi.waitFor(() => expect(page.main().querySelectorAll('tbody tr').length).toBe(PLAYBOOKS.length));
    const row = [...page.main().querySelectorAll('tbody tr')].find((r) => r.textContent?.includes('The watchdog is partly blind or mute'))!;
    const cells = row.querySelectorAll('td');
    expect(cells[cells.length - 1]!.textContent).toBe('rpc_failing, jwks_failing, heartbeat_failing, channel_not_configured');
    asText(page.text());
  });
});

describe('pending upgrades', () => {
  it('a published release shows its build and diff commands as text', async () => {
    const page = boot('/security/upgrades', (c: Call): Answer => (c.path === '/api/governance/pending-upgrades' ? { body: pendingUpgrades } : { status: 404, body: {} }));
    await vi.waitFor(() => expect(page.text()).toContain('Contract upgrade'));
    expect(page.text()).toContain('What changed since the last release:');
    const commands = [...page.main().querySelectorAll('.command pre code')].map((c) => c.textContent);
    expect(commands).toEqual([pendingUpgrades.pendingUpgrades.upgrade.release.buildCommand, pendingUpgrades.pendingUpgrades.upgrade.release.diffCommand]);
    asText(page.text());
  });

  it('the first published release (no diff command) shows its build command and says there is nothing to compare with', async () => {
    const p = pendingUpgrades.pendingUpgrades;
    const first = { pendingUpgrades: { ...p, upgrade: { ...p.upgrade, release: { ...p.upgrade.release, diffCommand: undefined } } } };
    const page = boot('/security/upgrades', (c: Call): Answer => (c.path === '/api/governance/pending-upgrades' ? { body: first } : { status: 404, body: {} }));
    await vi.waitFor(() => expect(page.text()).toContain('Contract upgrade'));
    expect([...page.main().querySelectorAll('.command pre code')].map((c) => c.textContent)).toEqual([p.upgrade.release.buildCommand]);
    expect(page.main().querySelector('p.muted')?.textContent).toBe('The first published release: no earlier release to compare with.');
    expect(page.text()).not.toContain('What changed since the last release:');
    asText(page.text());
  });
});

describe('h()', () => {
  it('flattens nested children to any depth and never turns an element into text', () => {
    const page = boot('/security/playbooks', () => ({ status: 404, body: {} }), { expose: ['h'] });
    const h = page.exposed.h as (tag: string, attrs: Record<string, unknown>, ...children: unknown[]) => HTMLElement;
    const el = h('p', {}, 'a', [['b', h('code', {}, 'c')], [[['d']]]], null, false);
    expect(el.textContent).toBe('abcd');
    expect(el.querySelectorAll('code')).toHaveLength(1);
  });
});
