// The page's views (D1086): a verdict first, details on demand, every value escaped.
import { describe, expect, it } from 'vitest';
import { answerFits, buildUnderWay, clock, duration, esc, memberShort, renderContract, renderDeploy, renderHistory, renderLanded, renderRun, runSectionTitle, short, upgradeLegs } from '../public/render.js';

const EVIL = '<img src=x onerror=alert(1)>"\'&';
const C = 'c8ff3d79263eba24ea8dbc9bda3382f6966fff92';

const piece = (name: string, build: string | null, problem: string | null = null) => ({ name, group: 'api', url: 'https://x', build, problem, is: { head: false, develop: build === C.slice(0, 12), tag: true } });
const landed = (over: object = {}) => ({ env: 'sandbox-dev', readAt: '2026-12-16T06:00:00Z', here: { head: 'a'.repeat(40), branch: 'feat/x', dirty: false }, develop: C, lastTag: { name: 'sandbox-dev-2026-12-16', commit: C, at: '2026-12-16T03:00:00Z' }, pieces: [piece('api', C.slice(0, 12)), piece('vault worker', C.slice(0, 12))], viaWrangler: ['admin worker', 'watchdog worker'], state: 'same', commit: C.slice(0, 12), developAhead: 0, failures: [], ...over });

/** No tag the views did not write and no attribute broken out of: the value only ever appears escaped. */
const noInjection = (html: string) => {
  expect(html).not.toContain('<img');
  expect(html).not.toContain(EVIL);
  expect(html).not.toContain('"\'');
  expect(html).toContain(esc(EVIL));
};

describe('helpers', () => {
  it('escapes everything that could open markup', () => {
    expect(esc(EVIL)).toBe('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;');
    expect(esc(null)).toBe('');
  });
  it('short hashes and durations', () => {
    expect(short(C)).toBe('c8ff3d79');
    expect(short('c8ff3d79263e-dirty')).toBe('c8ff3d79-dirty');
    expect(short('HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE')).toBe('HFWu…apE');
    expect([duration(12_000), duration(252_000), duration(7_380_000), duration(7 * 86_400_000 - 3_600_000)]).toEqual(['12 s', '4 min 12 s', '2 h 3 min', '6 d 23 h']);
  });
});

describe('renderLanded', () => {
  it('one build: the verdict, and develop being ahead', () => {
    expect(renderLanded(landed())).toContain('All 2 on <code>c8ff3d79</code>');
    expect(renderLanded(landed())).toContain('Up to date');
    expect(renderLanded(landed({ developAhead: 3 }))).toContain('3 new on develop');
  });
  it('mixed and unread say so; failures show only then', () => {
    const mixed = renderLanded(landed({ state: 'mixed', commit: null, pieces: [piece('api', C.slice(0, 12)), piece('vault worker', 'f'.repeat(12))], failures: ['the pieces run different commits'] }));
    expect(mixed).toContain('Mixed: 2 builds live');
    expect(mixed).toContain('the pieces run different commits');
    expect(renderLanded(landed({ state: 'unread', commit: null, pieces: [piece('api', null, 'HTTP 503'), piece('vault worker', C.slice(0, 12))] }))).toContain("1 of 2 can't be read");
  });
  it('the wrangler button and its reads', () => {
    expect(renderLanded(landed())).toContain('Read admin worker, watchdog worker and databases');
    expect(renderLanded(landed(), null, { busy: true })).toContain('disabled>Reading…');
    const w = { pieces: [{ name: 'admin worker', build: C.slice(0, 12), problem: null }], databases: [{ name: 'api database', db: 'd', pending: ['0042_x.sql'], problem: null }, { name: 'watchdog database', db: 'w', pending: [], problem: null }] };
    const html = renderLanded(landed(), w);
    expect(html).toContain('1 waiting: 0042_x.sql');
    expect(html).toContain('Up to date');
  });
  it('escapes values from the network and git', () => {
    noInjection(renderLanded(landed({ state: 'unread', here: { head: 'a', branch: EVIL, dirty: true }, pieces: [piece(EVIL, null, EVIL)], failures: [EVIL], lastTag: { name: EVIL, commit: EVIL, at: '' } }), { pieces: [{ name: EVIL, build: null, problem: EVIL }], databases: [{ name: EVIL, db: EVIL, pending: [EVIL], problem: null }] }, { error: EVIL }));
    expect(renderLanded({ error: EVIL })).toContain('&lt;img');
  });
});

const run = (over: object = {}) => ({ id: '20261216T060000Z-deploy-all-3f2a1b', command: 'deploy:all', env: 'sandbox-dev', head: C, flags: [], startedAt: '2026-12-16T06:00:00Z', durationMs: 252_000, status: 'running', legs: [{ key: 'install', label: 'Install', state: 'done' }, { key: 'workers', label: 'Workers', state: 'now', note: '2 of 10' }], workers: [{ id: 'files', state: 'done', ms: 2000 }, { id: 'api', state: 'now' }], steps: [{ id: 'files', kind: 'deploy', state: 'done', ms: 2000 }, { id: 'api', kind: 'deploy', state: 'now', title: 'Deploy the API' }], current: { id: 'api', title: 'Deploy the API' }, waiting: null, failedAt: null, why: null, resume: null, deployed: [], partly: null, rollback: null, tag: null, ...over });

describe('renderRun', () => {
  it('nothing recorded: says where runs come from', () => {
    expect(renderRun({ latest: null, history: [] })).toContain('No deploy recorded on this machine yet');
  });
  it('running: the legs, the Worker being deployed, what is happening now, the wait for the terminal', () => {
    const html = renderRun({ latest: run({ waiting: 'confirm' }), history: [] });
    expect(html).toContain('Deploying <code>c8ff3d79</code>');
    expect(html).toContain('2 of 10');
    expect(html).toContain('Now: Deploy the API');
    expect(html).toContain('deploying…');
    expect(html).toContain('Waiting for you in the terminal');
  });
  it('failed: what stopped, what is live, the resume command with Copy, and Show log', () => {
    const html = renderRun({ latest: run({ status: 'fail', failedAt: 'api', why: 'exit 1', resume: 'corepack pnpm deploy:env sandbox-dev --from api', deployed: ['files'], partly: 'api', rollback: '732c8273cdac', steps: [{ id: 'files', kind: 'deploy', state: 'done', ms: 2000 }, { id: 'api', kind: 'deploy', state: 'fail', log: '02-api.log' }] }), history: [] });
    expect(html).toContain('Stopped at api');
    expect(html).toContain('What stopped</dt><dd>exit 1');
    expect(html).toContain('files on <code>c8ff3d79</code>; api maybe partly; the rest as before (<code>732c8273cdac</code>)');
    expect(html).toContain('data-act="copy" data-text="corepack pnpm deploy:env sandbox-dev --from api"');
    expect(html).toContain('data-act="log" data-run="20261216T060000Z-deploy-all-3f2a1b" data-log="02-api.log"');
  });
  it('a shown log and every recorded value escaped', () => {
    const html = renderRun({ latest: run({ status: 'fail', why: EVIL, resume: EVIL, failedAt: EVIL, deployed: [EVIL], current: null, steps: [{ id: EVIL, kind: 'deploy', state: 'fail', why: EVIL, log: EVIL }] }), history: [] }, { log: { key: 'x', lines: [EVIL] } });
    noInjection(html);
    expect(html).toContain('<pre class="log">&lt;img');
  });
  it('a lost run says how it ended', () => {
    expect(renderRun({ latest: run({ status: 'lost' }), history: [] })).toContain('the run ended without recording its end');
  });
});

const BLOCK = Date.parse('2026-12-16T06:00:00Z');
const NEW = 'Gf8V8qkzZf5ahN3xBwqTbqGBk3VpuWqz4jUvxdmKsBM1';
const contract = (over: object = {}) => ({ env: 'sandbox-dev', signer: 's', dao: 'dao', members: ['a', 'b', 'c'], readAt: '', blockMs: BLOCK, problem: null, live: { codeHash: 'HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE', layout: 7, codeBytes: 1 }, delayMs: 60_000, pending: null, build: null, next: [], proposals: [], findings: [], source: null, ...over });
const prop = (approvals: string[]) => ({ id: 5, what: 'propose_upgrade on s', proposer: 'a', approvals, rejections: [], needed: 2, openUntilMs: BLOCK + 7 * 86_400_000 - 3_600_000, upgradeTo: NEW });

describe('renderContract', () => {
  it('settled', () => {
    const html = renderContract(contract(), BLOCK);
    expect(html).toContain('No upgrade under way');
    expect(html).toContain('Layout v7');
    expect(html).toContain('No open council proposals.');
  });
  it('a proposal with one vote: the count, who voted, the legs, the next command with Copy', () => {
    const c = contract({ build: { codeHash: NEW, from: 'proposal' }, proposals: [prop(['a'])], next: ['Next: a second council member approves proposal 5:', '  corepack pnpm contract:approve sandbox-dev --proposal 5 --member <b or c>'] });
    const html = renderContract(c, BLOCK);
    expect(html).toContain('Upgrade #5: 1 of 2 approvals');
    expect(html).toContain('Needs another person');
    expect(html).toContain('data-text="corepack pnpm contract:approve sandbox-dev --proposal 5 --member &lt;b or c&gt;"');
    expect(html).toContain('open 6 d 23 h');
    expect(upgradeLegs(c, BLOCK).map((l: { state: string }) => l.state)).toEqual(['done', 'done', 'done', 'now', 'todo', 'todo', 'todo']);
  });
  it('a pending upgrade counts down to the execute', () => {
    const c = contract({ build: { codeHash: NEW, from: 'pending' }, pending: { codeHash: NEW, proposedAtMs: BLOCK - 10_000, executableAtMs: BLOCK + 50_000, readyAtMs: BLOCK + 55_000 } });
    expect(renderContract(c, BLOCK)).toContain('Approved: execute in 55 s');
    expect(renderContract(c, BLOCK + 60_000)).toContain('Approved: execute now');
    expect(upgradeLegs(c, BLOCK).find((l: { key: string }) => l.key === 'Wait')!.state).toBe('now');
    expect(upgradeLegs(c, BLOCK + 60_000).find((l: { key: string }) => l.key === 'Execute')!.state).toBe('now');
  });
  it('executed: verify next; a blocked next deploy is said', () => {
    const html = renderContract(contract({ build: { codeHash: 'x', from: 'executed' }, source: { line: 'changed, NOT VERIFIED', blocked: true, why: 'An earlier release put the contract upgrade off.\nWhat to run:\n  - first: <contract:prepare>', needsCargo: false, at: 'origin/develop' } }), BLOCK);
    expect(html).toContain('Upgraded: verify next');
    // One line each (PR 530's review, N1), escaped.
    expect(html).toContain('The next deploy:all on origin/develop would refuse: An earlier release put the contract upgrade off.<br>What to run:<br>  - first: &lt;contract:prepare&gt;</p>');
    const cargo = renderContract(contract({ source: { line: 'needs a cargo check (runs at deploy)', blocked: false, why: null, needsCargo: true, at: 'origin/develop' } }), BLOCK);
    expect(cargo).toContain('needs a contract upgrade: needs a cargo check (runs at deploy).');
    expect(cargo).not.toContain('would refuse');
  });
  it('escapes chain values', () => {
    noInjection(renderContract(contract({ dao: EVIL, members: [EVIL], findings: [EVIL], next: [EVIL, `  corepack ${EVIL}`], proposals: [{ ...prop([EVIL]), what: EVIL, proposer: EVIL, rejections: [EVIL] }], live: { codeHash: EVIL, layout: EVIL, codeBytes: 1 }, source: { line: EVIL, blocked: true, why: `${EVIL}\n${EVIL}`, needsCargo: true, at: EVIL } }), BLOCK));
    expect(renderContract({ error: EVIL }, BLOCK)).toContain('&lt;img');
  });
  it('Build and Check: offered with the console\'s buttons only, off while anything runs; Check first after an Execute', () => {
    expect(renderContract(contract(), BLOCK)).not.toContain('data-act="contract"');
    expect(renderContract(contract(), BLOCK, { actions: null })).not.toContain('data-act="contract"');
    const on = renderContract(contract(), BLOCK, { actions: { off: false } });
    expect(on).toContain('<button type="button" class="jp-btn jp-btn-primary" data-act="contract" data-step="build">Build</button>');
    expect(on).toContain('<button type="button" class="jp-btn jp-btn-secondary" data-act="contract" data-step="check">Check</button>');
    expect(on).toContain('No keys');
    const off = renderContract(contract(), BLOCK, { actions: { off: true } });
    expect(off).toContain('data-step="build" disabled>Build');
    expect(off).toContain('data-step="check" disabled>Check');
    const executed = renderContract(contract({ build: { codeHash: 'x', from: 'executed' } }), BLOCK, { actions: { off: false } });
    expect(executed).toContain('jp-btn-primary" data-act="contract" data-step="check"');
    expect(executed).toContain('jp-btn-secondary" data-act="contract" data-step="build"');
    expect(renderContract(contract(), BLOCK, { actions: { off: true, elsewhere: true } })).toContain('A contract step is running in a terminal.');
    expect(on).toContain("Don't switch branches while it builds.");
    // Not offered when the env has no contract to read.
    expect(renderContract(contract({ problem: 'not a council env' }), BLOCK, { actions: { off: false } })).not.toContain('data-act="contract"');
  });
  it('Build while an upgrade is under way asks first, the env name typed (review, L7)', () => {
    for (const from of ['proposal', 'pending']) {
      const c = contract({ build: { codeHash: NEW, from } });
      expect(buildUnderWay(c), from).toBe(true);
      expect(renderContract(c, BLOCK, { actions: { off: false } })).toContain('data-step="build"');
      const ask = renderContract(c, BLOCK, { actions: { off: false, confirming: true } });
      expect(ask).toContain('An upgrade is under way. Build again? It replaces the build the council is voting on. Type <code>sandbox-dev</code> to build.');
      expect(ask).toContain('data-act="build-confirm" disabled>Build');
      expect(ask).toContain('data-act="build-cancel"');
      expect(ask).toContain('data-env="sandbox-dev"');
      expect(ask).not.toContain('data-step="build"');
    }
    for (const build of [null, { codeHash: NEW, from: 'prepared' }, { codeHash: NEW, from: 'executed' }]) {
      const c = contract({ build });
      expect(buildUnderWay(c)).toBe(false);
      expect(renderContract(c, BLOCK, { actions: { off: false, confirming: true } })).not.toContain('build-confirm');
    }
    noInjection(renderContract(contract({ env: EVIL, build: { codeHash: NEW, from: 'pending' }, pending: { codeHash: NEW, proposedAtMs: BLOCK, executableAtMs: BLOCK, readyAtMs: BLOCK } }), BLOCK, { actions: { off: false, confirming: true } }));
  });
});

describe('renderHistory', () => {
  it('runs and tags, newest first as given', () => {
    const html = renderHistory({ latest: null, history: [{ at: '2026-12-16T06:00:00Z', run: run({ status: 'pass' }), tag: { name: 'sandbox-dev-2026-12-16', prs: 10 } }, { at: '2026-12-15T06:00:00Z', run: null, tag: { name: 'sandbox-dev-2026-12-15', prs: 1 } }, { at: '2026-12-14T06:00:00Z', run: run({ status: 'fail', failedAt: 'api' }), tag: null }] });
    expect(html).toContain('deploy:all · sandbox-dev-2026-12-16 · 10 PRs');
    expect(html).toContain('tag · sandbox-dev-2026-12-15 · 1 PR<');
    expect(html).toContain('Failed</span> <span class="muted">at api');
  });
  it('empty, and escaped', () => {
    expect(renderHistory({ latest: null, history: [] })).toContain('No deploys here yet.');
    noInjection(renderHistory({ latest: null, history: [{ at: EVIL, run: run({ command: EVIL, status: EVIL, failedAt: EVIL }), tag: { name: EVIL, prs: EVIL } }] }));
  });
});

// ---- deploy:migrate, deploy:prepare and the contract upgrade's steps (D1093) ----

const CODE = 'HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE';
const leg = (key: string, label: string, state: string, note?: string) => ({ key, label, state, ...(note ? { note } : {}) });
const upgrade = (over: object = {}) => ({
  key: `proposal:7:${CODE}`,
  codeHash: CODE,
  proposal: 7,
  layout: 6,
  startedAt: '2026-12-14T06:00:00Z',
  lastAt: '2026-12-16T06:00:00Z',
  status: 'pass',
  running: false,
  waiting: null,
  legs: [leg('contract:prepare', 'Prepare', 'done'), leg('contract:propose', 'Propose', 'done', '#7'), leg('contract:approve-1', 'Approve', 'done', 'hana-council-a.testnet'), leg('contract:approve-2', 'Approve', 'todo'), leg('contract:execute', 'Execute', 'todo'), leg('contract:verify', 'Verify', 'todo')],
  steps: [
    { id: 'p', command: 'contract:prepare', status: 'pass', startedAt: '2026-12-14T06:00:00Z', durationMs: 60_000, member: null, why: null, waiting: null, current: null, legs: [] },
    { id: 'a', command: 'contract:approve', status: 'pass', startedAt: '2026-12-16T06:00:00Z', durationMs: 9_000, member: 'hana-council-a.testnet', why: 'approved by hana-council-a.testnet; one more approval is needed', waiting: null, current: null, legs: [] },
  ],
  ...over,
});

describe('the Deploy view: deploy:migrate, deploy:prepare and a contract upgrade (D1093)', () => {
  const migrate = (over: object = {}) => run({ command: 'deploy:migrate', legs: [leg('waiting', 'Still waiting', 'done', '5 of 5'), leg('confirm', 'Confirm', 'done'), leg('apply', 'Apply', 'fail', '1 of 2')], workers: [], steps: [{ id: 'apply-ledger', kind: 'apply', state: 'done', ms: 2000 }, { id: 'apply-api', kind: 'apply', state: 'fail', why: 'exit 1' }], current: null, ...over });

  it('a deploy:migrate that stopped: its legs, what changed (by database), no Workers', () => {
    const html = renderRun({ latest: migrate({ status: 'fail', failedAt: 'apply-api', why: 'wrangler d1 migrations apply failed (exit 1)', deployed: ['apply-ledger'], partly: 'apply-api' }), upgrades: [], history: [] });
    expect(html).toContain('Stopped at apply-api');
    expect(html).toContain('Still waiting');
    expect(html).toContain('1 of 2');
    expect(html).toContain('Changed</dt><dd>ledger; api maybe partly. The restore commands are in the terminal.');
    expect(html).not.toContain('class="pieces"');
  });

  it('deploy:migrate and deploy:prepare in their own words', () => {
    expect(renderRun({ latest: migrate({ status: 'running' }), history: [] })).toContain('Changing the databases');
    expect(renderRun({ latest: migrate({ status: 'pass', deployed: ['apply-api'] }), history: [] })).toContain('Database changes applied');
    expect(renderRun({ latest: migrate({ status: 'pass', deployed: [] }), history: [] })).toContain('No database change waiting');
    expect(renderRun({ latest: run({ command: 'deploy:prepare', status: 'pass', steps: [], legs: [] }), history: [] })).toContain('Prepared, nothing changed');
  });

  it('the newest upgrade under the last deploy: its title, build, last step, and every leg with who', () => {
    const html = renderRun({ latest: run({ status: 'pass' }), upgrades: [upgrade()], history: [] });
    expect(html).toContain('Contract upgrade');
    expect(html).toContain('Upgrade #7');
    expect(html).toContain('code <code title="HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE">HFWu…apE</code> · layout v6 · Last: Approve by hana-council-a.testnet');
    expect(html).toContain('Propose</span><small>#7</small>');
    expect(html).toContain('Approve</span><small>hana-council-a.testnet</small>');
    expect(html).toContain('Steps run on this machine');
  });

  it('an upgrade alone (no deploy yet); one whose step waits for the env name; one that was refused says why', () => {
    expect(renderRun({ latest: null, upgrades: [upgrade()], history: [] })).toContain('Upgrade #7');
    const live = renderRun({ latest: null, upgrades: [upgrade({ running: true, status: 'running', waiting: 'env-name', steps: [{ ...upgrade().steps[1], status: 'running', waiting: 'env-name' }] })], history: [] });
    expect(live).toContain('Waiting for you in the terminal: type the env name.');
    expect(live).toContain('Now: Approve by hana-council-a.testnet');
    const refused = renderRun({ latest: null, upgrades: [upgrade({ status: 'refused', steps: [{ ...upgrade().steps[1], status: 'refused', why: 'there is no terminal to ask on' }] })], history: [] });
    expect(refused).toContain('there is no terminal to ask on');
    expect(renderRun({ latest: null, upgrades: [upgrade({ proposal: null })], history: [] })).toContain('Upgrade to <code>HFWu…apE</code>');
  });

  it('escapes every recorded value of an upgrade', () => {
    noInjection(renderRun({ latest: null, upgrades: [upgrade({ codeHash: EVIL, proposal: EVIL, layout: EVIL, legs: [leg(EVIL, EVIL, 'done', EVIL)], steps: [{ ...upgrade().steps[1], command: EVIL, member: EVIL, why: EVIL, status: 'fail' }], status: 'fail' })], history: [] }));
  });
});

describe('the Deploy section\'s title: what runs now, by name (the review, 6)', () => {
  const ended = run({ status: 'pass' });
  const live = upgrade({ running: true, status: 'running', steps: [{ id: 'a', command: 'contract:approve', status: 'running', startedAt: '2026-12-16T06:00:00Z', durationMs: 1, member: 'hana-council-b.testnet', why: null, waiting: 'env-name', current: null, legs: [] }] });
  it('a deploy runs: "Deploy in progress"; a prepare or migrate by its name', () => {
    expect(runSectionTitle({ latest: run(), upgrades: [] })).toBe('Deploy in progress');
    expect(runSectionTitle({ latest: run({ command: 'deploy:env' }), upgrades: [live] })).toBe('Deploy in progress');
    expect(runSectionTitle({ latest: run({ command: 'deploy:migrate' }), upgrades: [] })).toBe('Running: deploy:migrate');
  });
  it('only a contract step runs: its name, never "Deploy in progress"', () => {
    expect(runSectionTitle({ latest: ended, upgrades: [live] })).toBe('Running: contract:approve');
    expect(runSectionTitle({ latest: null, upgrades: [live] })).toBe('Running: contract:approve');
  });
  it('nothing runs (or the page has not read yet): "Last deploy"', () => {
    expect(runSectionTitle({ latest: ended, upgrades: [upgrade()] })).toBe('Last deploy');
    expect(runSectionTitle(null)).toBe('Last deploy');
    expect(runSectionTitle({ error: 'x' })).toBe('Last deploy');
  });
});

describe('the History view: an upgrade is one row with its legs (D1093)', () => {
  it('the upgrade row: its proposal, build, every leg, status and how long it took', () => {
    const u = upgrade();
    const html = renderHistory({ latest: null, upgrades: [u], history: [{ at: u.lastAt, run: null, tag: null, upgrade: u }, { at: '2026-12-15T06:00:00Z', run: run({ command: 'deploy:migrate', status: 'pass' }), tag: null }] });
    expect(html).toContain('contract upgrade #7 · <code title="HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE">HFWu…apE</code>');
    expect(html).toContain('✓ Prepare · ✓ Propose (#7) · ✓ Approve (hana-council-a.testnet) · ○ Approve · ○ Execute · ○ Verify');
    expect(html).toContain('2 d');
    expect(html).toContain('deploy:migrate');
    expect(html).toContain('Runs and contract steps from this machine');
  });
  it('escaped', () => {
    noInjection(renderHistory({ latest: null, history: [{ at: EVIL, run: null, tag: null, upgrade: upgrade({ codeHash: EVIL, proposal: EVIL, status: EVIL, legs: [leg(EVIL, EVIL, EVIL, EVIL)] }) }] }));
  });
});

describe('renderRun: a strict stop and the console\'s own run', () => {
  it('a strict stop says what was found and that it is finished in the terminal, with the command', () => {
    const html = renderRun({ latest: run({ status: 'fail', failedAt: 'api', why: 'the check before the upload stopped this step (strict mode). Nothing was uploaded for hana-id-api-sandbox-dev.', stop: { worker: 'hana-id-api-sandbox-dev', reason: 'a gradual rollout is in progress: 2 versions share its traffic (60%, 40%)' }, resume: 'corepack pnpm deploy:env sandbox-dev --from api' }), upgrades: [], history: [] });
    expect(html).toContain('Nothing was uploaded for hana-id-api-sandbox-dev. a gradual rollout is in progress');
    expect(html).toContain('Finish in your terminal, where wrangler asks:<div class="cmd"><code>corepack pnpm deploy:env sandbox-dev --from api</code>');
    noInjection(renderRun({ latest: run({ status: 'fail', why: 'x', stop: { worker: EVIL, reason: EVIL }, resume: EVIL }), upgrades: [], history: [] }));
  });
  it("the console's own run is not \"waiting in the terminal\": its question is in the Deploy box", () => {
    const r = { latest: run({ waiting: 'confirm' }), upgrades: [], history: [] };
    expect(renderRun(r)).toContain('Waiting for you in the terminal');
    expect(renderRun(r, { here: '20261216T060000Z-deploy-all-3f2a1b' })).not.toContain('Waiting for you');
  });
});

describe('renderDeploy', () => {
  const crun = (over: object = {}) => ({ id: 'r1', token: 't1', env: 'sandbox-dev', kind: 'deploy', from: null, startedAt: '2026-12-17T06:00:00Z', lines: ['════ sandbox-dev: ready to deploy?', 'line two'], question: null, done: false, exit: null, error: null, recordId: null, ...over });
  const state = (over: object = {}) => ({ token: 'a', run: null, busy: null, elsewhere: false, next: { resume: null, checks: false }, ...over });

  it('idle: Deploy, and Resume and the checks only when offered', () => {
    const html = renderDeploy(state(), { env: 'sandbox-dev' });
    expect(html).toContain('data-act="start" data-kind="deploy">Deploy</button>');
    expect(html).not.toContain('Resume from');
    expect(html).not.toContain('Run the checks again');
    expect(html).toContain('The same steps as <code>pnpm deploy:all sandbox-dev</code>. If wrangler has a question, the step stops and you finish it in your terminal.');
    const more = renderDeploy(state({ next: { resume: 'pages', checks: true } }));
    expect(more).toContain('data-kind="resume" data-from="pages">Resume from pages</button>');
    expect(more).toContain('data-kind="checks">Run the checks again</button>');
  });

  it('busy here or in a terminal: the buttons are off and it says why', () => {
    expect(renderDeploy(state({ elsewhere: true }))).toContain('A deploy is running in a terminal.');
    expect(renderDeploy(state({ elsewhere: true }))).toContain('data-kind="deploy" disabled>');
    expect(renderDeploy(state({ busy: 'sandbox-x' }))).toContain('The console is busy on sandbox-x.');
  });

  it("a run's question: the code and the env name, the button off until the answer fits, and Stop", () => {
    const html = renderDeploy(state({ run: crun({ question: { id: 'q1', code: 'sandbox-dev-7f3a2c', env: 'sandbox-dev' } }) }));
    expect(html).toContain('Read the plan below, then type <code>sandbox-dev-7f3a2c</code> or <code>sandbox-dev</code> to deploy.');
    expect(html).toContain('data-question="q1" data-code="sandbox-dev-7f3a2c" data-env="sandbox-dev"');
    expect(html).toContain('data-act="confirm" disabled>Deploy</button>');
    expect(html).toContain('data-act="stop-run">Stop</button>');
    expect(html).toContain('<pre class="log" id="deploy-lines">════ sandbox-dev: ready to deploy?\nline two</pre>');
    // deploy:env's question (a resume, the checks): the env name only.
    const env = renderDeploy(state({ run: crun({ kind: 'resume', from: 'pages', question: { id: 'q2', code: null, env: 'sandbox-dev' } }) }));
    expect(env).toContain('Resuming from pages');
    expect(env).toContain('Type <code>sandbox-dev</code> to go on.');
    expect(env).toContain('>Go on</button>');
    expect(answerFits(' sandbox-dev-7f3a2c ', 'sandbox-dev-7f3a2c', 'sandbox-dev')).toBe(true);
    expect(answerFits('sandbox-dev', 'sandbox-dev-7f3a2c', 'sandbox-dev')).toBe(true);
    expect(answerFits('sandbox-dev-7f3a2d', 'sandbox-dev-7f3a2c', 'sandbox-dev')).toBe(false);
    expect(answerFits('', '', 'sandbox-dev')).toBe(false);
    expect(answerFits('sandbox', '', 'sandbox-dev')).toBe(false);
  });

  it('after a run: how it ended, and its output folded', () => {
    expect(renderDeploy(state({ run: crun({ done: true, exit: 0, token: null }) }))).toContain('Finished.');
    const failed = renderDeploy(state({ run: crun({ done: true, exit: 1, token: null }) }));
    expect(failed).toContain('Stopped. What happened is under Last deploy.');
    expect(failed).toContain('<details><summary>Output of the last run here</summary>');
  });

  it('escapes everything', () => {
    noInjection(renderDeploy(state({ busy: EVIL, next: { resume: EVIL, checks: true }, run: crun({ done: true, exit: 1, error: EVIL, lines: [EVIL] }) }), { env: EVIL, error: EVIL }));
    noInjection(renderDeploy(state({ run: crun({ from: EVIL, kind: 'resume', lines: [EVIL], question: { id: EVIL, code: EVIL, env: EVIL } }) }), { error: EVIL }));
    expect(renderDeploy({ error: EVIL })).toContain('&lt;img');
  });
});

describe('Propose, Approve and Execute on the page', () => {
  const A = 'hana-id-council-a-dev1.testnet';
  const B = 'hana-id-council-b-dev1.testnet';
  const Cm = 'hana-id-council-c-dev1.testnet';
  const council = (over: object = {}) => contract({ members: [A, B, Cm], ...over });
  const on = { off: false, sign: true, unsure: false };
  const p = (approvals: string[]) => ({ ...prop(approvals), proposer: A });

  it('the short member name', () => {
    expect(memberShort(A)).toBe('council-a');
    expect(memberShort('someone.testnet')).toBe('someone.testnet');
  });

  it('a build not proposed yet: Propose, one button per council member', () => {
    const html = renderContract(council({ build: { codeHash: NEW, from: 'prepared' } }), BLOCK, { actions: on });
    for (const [m, short] of [[A, 'council-a'], [B, 'council-b'], [Cm, 'council-c']]) expect(html).toContain(`data-act="sign" data-step="propose" data-member="${m}">Propose as ${short}</button>`);
  });

  it('a proposal: Approve as each member who has not voted, the proposal number from the chain; one more needed is said', () => {
    const html = renderContract(council({ build: { codeHash: NEW, from: 'proposal' }, proposals: [p([B])] }), BLOCK, { actions: on });
    expect(html).toContain(`data-act="sign" data-step="approve" data-member="${A}" data-proposal="5">Approve as council-a</button>`);
    expect(html).toContain(`data-member="${Cm}" data-proposal="5">Approve as council-c</button>`);
    expect(html).not.toContain('Approve as council-b');
    expect(html).toContain('Needs one more approval.');
    expect(renderContract(council({ build: { codeHash: NEW, from: 'proposal' }, proposals: [p([])] }), BLOCK, { actions: on })).not.toContain('Needs one more approval.');
  });

  it('approved: Execute off until the chain\'s clock passes the wait, then on; never pressed for you', () => {
    const c = council({ build: { codeHash: NEW, from: 'pending' }, pending: { codeHash: NEW, proposedAtMs: BLOCK - 5_000, executableAtMs: BLOCK + 55_000, readyAtMs: BLOCK + 60_000 } });
    const waiting = renderContract(c, BLOCK, { actions: on });
    expect(waiting).toContain(`Execute from ${clock(BLOCK + 60_000)} (chain time).`);
    expect(waiting).toContain('data-act="sign" data-step="execute" disabled>Execute</button>');
    const ready = renderContract(c, BLOCK + 60_000, { actions: on });
    expect(ready).toContain('Ready to execute.');
    expect(ready).toContain('data-act="sign" data-step="execute">Execute</button>');
  });

  it('without --sign: no signing button, the line that says how to turn it on', () => {
    const html = renderContract(council({ build: { codeHash: NEW, from: 'prepared' } }), BLOCK, { actions: { off: false, sign: false } });
    expect(html).not.toContain('data-act="sign"');
    expect(html).toContain('Signing is off. Start with <code>--sign</code>.');
  });

  it('while an unclear send is checked, or anything runs: every signing button is off', () => {
    const html = renderContract(council({ build: { codeHash: NEW, from: 'proposal' }, proposals: [p([])] }), BLOCK, { actions: { ...on, unsure: true } });
    expect(html).toContain('Not sure yet. Checking…');
    expect(html.match(/data-act="sign"[^>]*disabled/gu)).toHaveLength(3);
    expect(renderContract(council({ build: { codeHash: NEW, from: 'prepared' } }), BLOCK, { actions: { ...on, off: true } }).match(/data-act="sign"[^>]*disabled/gu)).toHaveLength(3);
  });

  const run = (over: object = {}) => ({ id: 'r1', token: 't1', env: 'sandbox-dev', kind: 'contract-approve', from: null, startedAt: '2026-12-17T06:00:00Z', lines: [], question: null, done: false, exit: null, error: null, recordId: null, input: { member: B, proposal: 5 }, send: null, ...over });
  const dstate = (over: object = {}) => ({ token: 'a', run: null, busy: null, elsewhere: false, sign: true, unsure: false, next: { resume: null, checks: false }, ...over });
  const sign = { code: 'sandbox-dev-3fa9c1', signedBy: B, key: 'ed25519:6E8sCci9badyRkXb3JoRpBj5p8C6Tw41ELDZoiihKEtp', keyFile: `.secrets/sandbox-dev/council/${B}.json`, to: 'dao', call: 'act_proposal', args: '{"id":5,"action":"VoteApprove","memo":null}', deposit: '0.0000 NEAR', gas: '200 Tgas' };

  it('the question: What is signed, then the code to type, Send off until the code fits; the env name is not an answer', () => {
    const html = renderDeploy(dstate({ run: run({ question: { id: 'q1', code: sign.code, env: 'sandbox-dev', sign } }) }));
    expect(html).toContain('<strong>What is signed</strong>');
    for (const k of ['Signed by', 'Key', 'To', 'Call', 'Arguments', 'Deposit', 'Gas']) expect(html).toContain(`<dt>${k}</dt>`);
    expect(html).toContain(sign.keyFile);
    expect(html).toContain('Signs one transaction. Type <code>sandbox-dev-3fa9c1</code> to send.');
    expect(html).toContain('data-code="sandbox-dev-3fa9c1" data-env="">');
    expect(html).toContain('data-act="confirm" disabled>Send</button>');
    expect(html).toContain('Approve as council-b');
    expect(answerFits('sandbox-dev', sign.code, '')).toBe(false);
    expect(answerFits(sign.code, sign.code, '')).toBe(true);
    noInjection(renderDeploy(dstate({ run: run({ input: { member: EVIL, proposal: 1 }, question: { id: EVIL, code: EVIL, env: EVIL, sign: Object.fromEntries(Object.keys(sign).map((k) => [k, EVIL])) } }) })));
  });

  it('after a send: Sent. / Not sent. / Not sure yet; Try again only when the env is not waiting on a check', () => {
    const done = (over: object, st: object = {}) => renderDeploy(dstate({ run: run({ done: true, token: null, ...over }), ...st }));
    expect(done({ exit: 0, send: 'sent' })).toContain('Approve as council-b: Sent.');
    expect(done({ exit: 0, send: 'sent' })).not.toContain('Try again');
    const failed = done({ exit: 1, send: 'not-sent', lines: ['REFUSED: proposal #5 has expired'] });
    expect(failed).toContain('Approve as council-b: Not sent. proposal #5 has expired');
    expect(failed).toContain(`data-act="sign" data-step="approve" data-member="${B}" data-proposal="5">Try again</button>`);
    const unsure = done({ exit: 1, send: 'unsure' }, { unsure: true });
    expect(unsure).toContain('Not sure yet. Checking…');
    expect(unsure).not.toContain('Try again');
    expect(done({ exit: 1, send: 'not-sent' }, { sign: false })).not.toContain('Try again');
    // Sent, though the step then failed (a proposal that read back wrong): the transaction is on chain, no Try again.
    expect(done({ exit: 1, send: 'sent', lines: ['REFUSED: x'] })).not.toContain('Try again');
    expect(done({ kind: 'contract-execute', input: {}, exit: 1, send: 'not-sent' })).toContain('data-act="sign" data-step="execute">Try again</button>');
  });
});
