// A stand-in for the Mac mini in verify-mini's tests: an `ssh` that runs the command here with a home folder of the
// test's own, the tools a full check looks for, a lockf, and a repository whose scripts/verify.mjs does what
// `~/verify-mode` says. Nothing here reaches another machine.
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_DIR, readState, type RunState } from '../release-check-runner.mjs';
import { testTempDir } from './temp.ts';

export const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** The checked repository's own verify: writes the record verify writes, or what the mode says instead. */
const FAKE_VERIFY = `
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
const mode = existsSync(join(homedir(), 'verify-mode')) ? readFileSync(join(homedir(), 'verify-mode'), 'utf8').trim() : 'pass';
writeFileSync(join(homedir(), 'verify-env.json'), JSON.stringify(process.env));
writeFileSync(join(homedir(), 'verify-args.json'), JSON.stringify(process.argv.slice(2)));
const near = join(process.cwd(), '..', '.cargo', 'config.toml');
if (existsSync(near)) writeFileSync(join(homedir(), 'cargo-config'), readFileSync(near, 'utf8'));
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const tree = git('rev-parse', 'HEAD^{tree}');
const startedAt = new Date().toISOString();
const logs = mkdtempSync(join(tmpdir(), 'hana-verify-'));
console.log('verify --full at ' + commit.slice(0, 9));
console.log('  start  gitleaks (history, rule self-test)');
writeFileSync(join(logs, 'reviewed-near.log'), mode === 'quiet' ? 'SKIP reviewed NEAR rebuild: cargo-near 0.1.0 is installed\\n' : 'OK: reviewed NEAR rebuild\\n');
const record = (extra = {}) => {
  mkdirSync('.git/hana-verify', { recursive: true });
  writeFileSync('.git/hana-verify/full-' + tree + '.json', JSON.stringify({ kind: 'verify --full', commit, tree, finishedAt: new Date().toISOString(), ms: 5, skipped: [], runs: 1, oldestPassAt: startedAt, flaky: [], earlierFailures: [], ...extra }));
};
const end = (code) => {
  console.log('\\nLogs: ' + logs);
  if (code === 0) console.log('verify: full pass recorded for deploy:env (tree x): /somewhere/else');
  process.exit(code);
};
if (mode === 'hang' || mode === 'hang-then-pass') {
  process.on('SIGTERM', () => (mode === 'hang' ? process.exit(130) : (record(), end(0))));
  writeFileSync(join(homedir(), 'verify-hangs'), '');
  // Its runner killed: it ends too, as nobody would stop it.
  const parent = process.ppid;
  setInterval(() => process.ppid === parent || process.exit(1), 100);
} else {
  if (mode === 'slow') for (let i = 0; i < 20; i++) { console.log('  pass   step ' + i + ' \\u2713 (1.0s)'); await new Promise((r) => setTimeout(r, 100)); }
  if (mode === 'escape') console.log('  pass   \\u001b[2J\\u001b]0;title\\u0007gitleaks');
  if (mode === 'fail') {
    // Two steps fail side by side: verify lets both end, then lists every failure last.
    console.log('  FAIL   Playwright (firefox) (1.0s)');
    console.log('  …      nothing new starts; still running, to their end (15m00s at most): e2e-webkit');
    console.log('  FAIL   Playwright (webkit) (2.0s)');
    console.log('  pass   Playwright (chromium) (3.0s)');
    writeFileSync(join(logs, 'e2e-firefox.log'), 'the failing test\\n');
    writeFileSync(join(logs, 'e2e-webkit.log'), 'another failing test\\n');
    mkdirSync(join(logs, 'e2e-firefox.log.evidence'));
    writeFileSync(join(logs, 'e2e-firefox.log.evidence', '001-a test-trace.zip'), Buffer.from([0, 255, 10, 13, 128]));
    process.on('exit', () => console.log('\\nFAILED: 2 steps\\n  FAIL   Playwright (firefox)\\n           a.spec.ts > one\\n           log: ' + join(logs, 'e2e-firefox.log') + '\\n  FAIL   Playwright (webkit)\\n           b.spec.ts > two\\n           log: ' + join(logs, 'e2e-webkit.log')));
    end(1);
  }
  if (mode === 'fail-with-record') { record(); end(1); }
  if (mode === 'no-record') end(0);
  if (mode === 'old-record') { record({ finishedAt: '2026-01-01T00:00:00.000Z', oldestPassAt: '2026-01-01T00:00:00.000Z' }); end(0); }
  if (mode === 'skipped') { record({ skipped: ['EVM delegate: Foundry not installed'] }); end(0); }
  if (mode === 'resumed') { record({ runs: 2 }); end(0); }
  if (mode === 'flaky') { record({ flaky: ['unit tests: a.test.ts > one'] }); end(0); }
  console.log('  pass   gitleaks (history, rule self-test) (1.0s)');
  record();
  end(0);
}
`;

/** lockf(1)'s contract with the flags the runner uses: 75 when the lock is taken, else the command's exit code. */
const FAKE_LOCKF = `#!/bin/sh
file=$5; shift 5
mkdir "$file.held" 2>/dev/null || { sleep 0.2; exit 75; }
"$@"; rc=$?
rmdir "$file.held"
exit $rc
`;

export interface FakeMini {
  /** Where everything is. */
  base: string;
  /** The laptop: its checkout, its home folder and its \`ssh\`. */
  laptop: string;
  laptopHome: string;
  ssh: string;
  /** The Mini's home folder, and the environment its shell has. */
  home: string;
  env: NodeJS.ProcessEnv;
  mode: (mode: string) => void;
  /** A switch the fake ssh reads: down, gone-at-follow, drop-follow, drop-start, half-result. */
  flag: (name: string, on?: boolean) => void;
  commands: () => string[];
  runs: () => { id: string; dir: string; state: RunState | null }[];
  hold: () => void;
  free: () => void;
}

/** The checked repository, built once for a test file and copied for each test. */
export function checkedRepo(): string {
  const dir = testTempDir('checked-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'core.hooksPath', '/dev/null');
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, 'scripts', 'verify.mjs'), FAKE_VERIFY);
  writeFileSync(join(dir, '.gitignore'), 'node_modules\ntarget\ndist\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'one');
  return dir;
}

export function fakeMini(template: string): FakeMini {
  const base = testTempDir('mini-');
  const [laptop, laptopHome, home, tools, tmp] = ['laptop', 'laptop-home', 'home', 'tools', 'tmp'].map((d) => join(base, d)) as [string, string, string, string, string];
  cpSync(template, laptop, { recursive: true });
  for (const d of [laptopHome, home, tools, tmp]) mkdirSync(d);
  const script = (path: string, text: string) => {
    writeFileSync(path, text);
    chmodSync(path, 0o755);
  };
  for (const t of ['gitleaks', 'forge', 'anvil', 'cast']) script(join(tools, t), '#!/bin/sh\nexit 0\n');
  script(join(tools, 'cargo'), '#!/bin/sh\n[ "$1" = audit ] && [ -e "$HOME/no-cargo-audit" ] && exit 101\nexit 0\n');
  // Its `exec node -e` runs the runner's own script, with the Playwright that `~/playwright.cjs` stands in for.
  script(join(tools, 'pnpm'), '#!/bin/sh\n[ "$4" = node ] && [ -e "$HOME/playwright.cjs" ] && exec node -r "$HOME/playwright.cjs" -e "$6"\nexit 0\n');
  script(join(tools, 'lockf'), FAKE_LOCKF);
  script(join(tools, 'login-shell'), '#!/bin/sh\nexec /bin/sh -c "$2"\n');
  const path = `${tools}:${process.env.PATH ?? ''}`;
  const env = { HOME: home, PATH: path, SHELL: join(tools, 'login-shell'), TMPDIR: tmp, LEFT_OVER: 'from the login shell' };
  const ssh = join(base, 'ssh');
  script(ssh, `#!/bin/sh
for a; do cmd=$a; done
if [ -e "${base}/down" ]; then echo "ssh: connect to host mini port 22: Operation timed out" >&2; exit 255; fi
printf '%s\\n' "$cmd" >> "${base}/commands"
env > "${base}/ssh-env"
printf '%s\\n' "$@" > "${base}/ssh-args"
run() { cd "${home}" && env -i HOME="${home}" PATH="${path}" SHELL="${join(tools, 'login-shell')}" TMPDIR="${tmp}" LEFT_OVER="from the login shell" /bin/sh -c "$cmd"; }
case "$cmd" in
  *" follow "*) if [ -e "${base}/gone-at-follow" ]; then rm "${base}/gone-at-follow"; : > "${base}/down"; exit 255; fi
    if [ -e "${base}/drop-follow" ]; then rm "${base}/drop-follow"; run | head -c 150; exit 255; fi ;;
  *" start "*) if [ -e "${base}/drop-start" ]; then rm "${base}/drop-start"; run; exit 255; fi ;;
  *" result"*) if [ -e "${base}/half-result" ]; then rm "${base}/half-result"; run | head -c 60; exit 255; fi ;;
esac
run
`);
  return {
    base, laptop, laptopHome, ssh, home, env,
    mode: (m) => writeFileSync(join(home, 'verify-mode'), m),
    flag: (name, on = true) => (on ? writeFileSync(join(base, name), '') : rmSync(join(base, name), { force: true })),
    commands: () => (existsSync(join(base, 'commands')) ? readFileSync(join(base, 'commands'), 'utf8').split('\n').filter(Boolean) : []),
    runs: () => {
      const dir = join(home, 'hana-release-check');
      return existsSync(dir) ? readdirSync(dir).map((id) => ({ id, dir: join(dir, id), state: readState(join(dir, id)) })) : [];
    },
    hold: () => mkdirSync(join(home, 'heavy.lock.held')),
    free: () => rmSync(join(home, 'heavy.lock.held'), { recursive: true, force: true }),
  };
}

/** Whether the clone on the fake Mini holds a full-pass record. */
export const cloneRecords = (m: FakeMini): string[] => {
  const dir = join(m.home, REPO_DIR, '.git', 'hana-verify');
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith('full-')) : [];
};
