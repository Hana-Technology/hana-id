// The supply-chain checks of the sweep's "before mainnet" items: the publish workflow's shape and gate (OPER-4, D452),
// the sandbox binary's pin (OPER-8, D453) and the dependency advisory check (OPER-9, D454). They run in `pnpm -r test`
// whether CI is switched on or not (D387, D857); scripts/test/workflows.test.ts holds the zero-cost rules.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';

type Finding = { id: string; name: string; version: string; title: string; where: string };
type Allow = Record<string, { where: string[]; reviewBy: string; reason: string }>;
interface DepAudit {
  CARGO_LOCKS: string[];
  NPM: string;
  parsePnpm(report: unknown): Finding[];
  parseCargo(report: unknown, lock: string): Finding[];
  triage(findings: Finding[], allow: Allow, today: string): { allowed: Finding[]; failing: (Finding & { why: string })[] };
  allowListProblems(allow: unknown): string[];
}
interface PublishGate {
  PUBLISH_ENVIRONMENT: string;
  RELEASE_TAG_RULE: string;
  REQUIRED_TAG_RULES: string[];
  publishGate(o: { repoToken?: string; ref?: string; environment: unknown; branchPolicies: unknown; rulesets?: unknown }): { ready: boolean; version?: string; error?: string; notice?: string };
  tagRulesetProblems(rulesets: unknown): string[];
}
const script = (name: string) => pathToFileURL(join(repoRoot, 'scripts', name)).href;
const { allowListProblems, CARGO_LOCKS, NPM, parseCargo, parsePnpm, triage } = (await import(script('dep-audit.mjs'))) as DepAudit;
const { NEAR_SANDBOX } = (await import(script('verify.mjs'))) as { NEAR_SANDBOX: { crate: string; version: string } };
const { PUBLISH_ENVIRONMENT, RELEASE_TAG_RULE, REQUIRED_TAG_RULES, publishGate, tagRulesetProblems } = (await import(script('publish-gate.mjs'))) as PublishGate;

const workflow = (name: string) => readFileSync(join(repoRoot, '.github', 'workflows', name), 'utf8');

function jobOf(yml: string, id: string): string {
  const start = yml.indexOf(`\n  ${id}:\n`);
  expect(start, id).toBeGreaterThan(0);
  const next = yml.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/u);
  return next < 0 ? yml.slice(start) : yml.slice(start, start + 1 + next);
}

describe('publish-sdk.yml (OPER-4)', () => {
  const yml = workflow('publish-sdk.yml');
  const publish = jobOf(yml, 'publish');
  const build = jobOf(yml, 'build');
  const gate = jobOf(yml, 'gate');

  it('publishes only in a job on the protected environment, gated to sdk-v tags at the job level, with no token', () => {
    expect(publish).toContain(`environment: ${PUBLISH_ENVIRONMENT}`);
    expect(publish).toContain("if: needs.gate.outputs.ready == 'true' && needs.build.result == 'success' && startsWith(github.ref, 'refs/tags/sdk-v')");
    expect(publish).not.toContain('secrets.');
    expect(build).not.toContain('secrets.');
  });

  it('keeps install, tests and OIDC apart: the job with id-token installs and runs nothing of the repo', () => {
    expect(publish).toContain('id-token: write');
    expect(publish).not.toMatch(/pnpm|actions\/checkout/u);
    expect(build).not.toContain('id-token');
    expect(gate).not.toContain('id-token');
    expect(build).toContain('pnpm install --frozen-lockfile');
    expect(yml.split('\njobs:\n')[0]).toContain('contents: read');
  });

  it('the gate job has no environment, so its NPM_TOKEN can only be a repository or organisation one', () => {
    expect(gate).not.toContain('environment:');
    expect(gate).toContain('REPO_NPM_TOKEN: ${{ secrets.NPM_TOKEN }}');
    expect(gate).toContain('node scripts/publish-gate.mjs');
    expect(gate).toContain(`environments/${PUBLISH_ENVIRONMENT}`);
  });

  it('pins every action to a commit', () => {
    for (const m of yml.matchAll(/uses: (\S+)/gu)) expect(m[1], m[1]).toMatch(/@[0-9a-f]{40}$/u);
  });
});

describe('publishGate', () => {
  const tag = 'refs/tags/sdk-v0.10.0';
  const reviewers = [{ type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'lead' } }] }];
  const environment = { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }, protection_rules: reviewers, can_admins_bypass: false };
  const tagsOnly = { branch_policies: [{ name: RELEASE_TAG_RULE, type: 'tag' }] };
  const ruleset = {
    name: 'SDK release tags',
    target: 'tag',
    enforcement: 'active',
    conditions: { ref_name: { include: ['refs/tags/sdk-v*'], exclude: [] } },
    rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }],
    current_user_can_bypass: 'never',
  };
  const rulesets = [ruleset];
  const gate = (o: Partial<Parameters<typeof publishGate>[0]>) => publishGate({ ref: tag, environment, branchPolicies: tagsOnly, rulesets, ...o });

  it('is ready on an sdk-v tag with the environment limited to the sdk-v* tags, a required reviewer, the tag ruleset and no repository token, with the tag\'s version', () => {
    expect(RELEASE_TAG_RULE).toBe('sdk-v*');
    expect(REQUIRED_TAG_RULES).toEqual(['creation', 'update', 'deletion']);
    expect(gate({})).toEqual({ ready: true, version: '0.10.0' });
    expect(gate({ ref: 'refs/tags/sdk-v1.0.0-rc.2' })).toEqual({ ready: true, version: '1.0.0-rc.2' });
    // A bypass list, when the token can see it, may hold only the admin role or organisation admins.
    expect(gate({ rulesets: [{ ...ruleset, bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }, { actor_id: 1, actor_type: 'OrganizationAdmin' }] }] })).toEqual({ ready: true, version: '0.10.0' });
    // The rules may be split across rulesets, and ~ALL covers the release tags.
    const split = [
      { ...ruleset, rules: [{ type: 'creation' }] },
      { ...ruleset, name: 'all tags', conditions: { ref_name: { include: ['~ALL'], exclude: [] } }, rules: [{ type: 'update' }, { type: 'deletion' }] },
    ];
    expect(gate({ rulesets: split })).toEqual({ ready: true, version: '0.10.0' });
  });

  it('fails without a required reviewer on the environment', () => {
    for (const protection_rules of [undefined, [], [{ type: 'wait_timer', wait_timer: 5 }], [{ type: 'required_reviewers', reviewers: [] }]]) {
      const out = gate({ environment: { ...environment, protection_rules } });
      expect(out.ready, JSON.stringify(protection_rules)).toBe(false);
      expect(out.error, JSON.stringify(protection_rules)).toContain('must have a required reviewer');
    }
  });

  it('fails while administrators can bypass the environment\'s rules, or when GitHub does not say', () => {
    for (const can_admins_bypass of [true, undefined, null]) {
      const out = gate({ environment: { ...environment, can_admins_bypass } });
      expect(out.ready, String(can_admins_bypass)).toBe(false);
      expect(out.error, String(can_admins_bypass)).toContain('must not let administrators bypass its protection rules');
    }
  });

  it('fails unless an active tag ruleset covering sdk-v* restricts creation, update and deletion to admins', () => {
    const bad: [unknown, string][] = [
      [null, 'could not be read'],
      [[], 'no active tag ruleset covers refs/tags/sdk-v*'],
      [[{ ...ruleset, enforcement: 'evaluate' }], 'no active tag ruleset'],
      [[{ ...ruleset, enforcement: 'disabled' }], 'no active tag ruleset'],
      [[{ ...ruleset, target: 'branch' }], 'no active tag ruleset'],
      [[{ ...ruleset, conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } } }], 'no active tag ruleset'],
      [[{ ...ruleset, conditions: { ref_name: { include: ['~ALL'], exclude: ['refs/tags/sdk-v*'] } } }], 'no active tag ruleset'],
      [[{ ...ruleset, conditions: undefined }], 'no active tag ruleset'],
      [[{ ...ruleset, rules: [{ type: 'creation' }, { type: 'deletion' }] }], 'lacks the rule(s) update'],
      [[{ ...ruleset, rules: [] }], 'lacks the rule(s) creation, update, deletion'],
      [[{ ...ruleset, bypass_actors: [{ actor_id: 2, actor_type: 'RepositoryRole' }] }], 'lets someone other than admins bypass it'],
      [[{ ...ruleset, bypass_actors: [{ actor_id: 99, actor_type: 'Integration' }] }], 'lets someone other than admins bypass it'],
      [[{ ...ruleset, current_user_can_bypass: 'always' }], "lets this workflow's token bypass it"],
    ];
    for (const [r, why] of bad) {
      const out = gate({ rulesets: r });
      expect(out.ready, JSON.stringify(r)).toBe(false);
      expect(out.error, JSON.stringify(r)).toContain('Release tags must be protected by a tag ruleset');
      expect(out.error, JSON.stringify(r)).toContain(why);
      expect(tagRulesetProblems(r).join('; '), JSON.stringify(r)).toContain(why);
    }
  });

  it('skips with a notice while the environment is not set up (or unreadable): nothing is published', () => {
    const out = publishGate({ ref: tag, environment: null, branchPolicies: null });
    expect(out.ready).toBe(false);
    expect(out.error).toBeUndefined();
    expect(out.notice).toContain('not set up');
  });

  it('fails the run on a repository or organisation NPM_TOKEN, whatever else holds', () => {
    const out = gate({ repoToken: 'set' });
    expect(out.ready).toBe(false);
    expect(out.error).toContain('repository or organisation secret');
  });

  it('fails on anything but an sdk-v<x.y.z> tag', () => {
    for (const ref of ['refs/heads/main', 'refs/heads/develop', 'refs/heads/sdk-v1.0.0', 'refs/tags/v1.0.0', 'refs/tags/sdk-v1.0', 'refs/tags/sdk-vlatest', undefined]) {
      const out = gate({ ref });
      expect(out.ready, String(ref)).toBe(false);
      expect(out.error, String(ref)).toContain('Publish from an SDK tag only');
    }
  });

  it('fails unless the environment allows exactly the tag rule sdk-v*', () => {
    const bad: [unknown, unknown][] = [
      [{ ...environment, deployment_branch_policy: null }, tagsOnly],
      [{ ...environment, deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } }, tagsOnly],
      [environment, { branch_policies: [] }],
      [environment, { branch_policies: [{ name: 'main', type: 'branch' }] }],
      [environment, { branch_policies: [{ name: 'sdk-v*', type: 'branch' }] }],
      [environment, { branch_policies: [{ name: 'sdk-v*' }] }],
      [environment, { branch_policies: [{ name: 'sdk-v*', type: 'tag' }, { name: 'develop', type: 'branch' }] }],
      [environment, { branch_policies: [{ name: '*', type: 'tag' }] }],
      [environment, null],
    ];
    for (const [env, branchPolicies] of bad) expect(gate({ environment: env, branchPolicies }).error, JSON.stringify([env, branchPolicies])).toContain('the tag rule sdk-v* only');
  });
});

describe('ci.yml supply chain', () => {
  const yml = workflow('ci.yml');

  it('installs the sandbox binary checksum-verified, for the version the locked crate uses (OPER-8)', () => {
    const e2e = jobOf(yml, 'e2e');
    expect(e2e).toMatch(/NEAR_SANDBOX_SHA256: [0-9a-f]{64}\n/u);
    expect(e2e).toContain('sha256sum -c -');
    expect(e2e).toContain('NEAR_SANDBOX_BIN_PATH=');
    expect(e2e.indexOf('NEAR_SANDBOX_BIN_PATH=')).toBeLessThan(e2e.indexOf('run: cargo test --locked'));
    // A near-sandbox bump changes the binary it would fetch: re-pin NEAR_SANDBOX_VERSION and its hash with it.
    const lock = readFileSync(join(repoRoot, 'contracts', 'integration-tests', 'Cargo.lock'), 'utf8');
    const crate = /name = "near-sandbox"\nversion = "([^"]+)"/u.exec(lock)?.[1];
    expect(e2e).toContain(`NEAR_SANDBOX_CRATE: ${crate}\n`);
    // verify runs only a pinned binary (OPER-8): the same release CI pins, for the same locked crate.
    expect(NEAR_SANDBOX.crate).toBe(crate);
    expect(e2e).toContain(`NEAR_SANDBOX_VERSION: ${NEAR_SANDBOX.version}\n`);
  });

  it('checks dependency advisories on every event, cargo-audit checksum-verified (OPER-9)', () => {
    const audit = jobOf(yml, 'audit');
    expect(audit).not.toContain('needs.changes');
    expect(audit).not.toContain('if:');
    expect(audit).toMatch(/CARGO_AUDIT_SHA256: [0-9a-f]{64}\n/u);
    expect(audit).toContain('sha256sum -c -');
    expect(audit).toContain('run: node scripts/dep-audit.mjs');
  });
});

describe('dep-audit (OPER-9)', () => {
  const finding = (id: string, where = NPM) => ({ id, name: 'x', version: '1', title: 't', where });
  const allow = { 'GHSA-a': { where: [NPM], reviewBy: '2026-12-31', reason: 'a reason long enough to read' } };

  it('reads pnpm and cargo reports', () => {
    expect(parsePnpm({ advisories: { 1: { github_advisory_id: 'GHSA-a', module_name: 'x', title: 't', findings: [{ version: '1' }, { version: '1' }, { version: '2' }] } } })).toEqual([
      { id: 'GHSA-a', name: 'x', version: '1, 2', title: 't', where: NPM },
    ]);
    const lock = CARGO_LOCKS[0]!;
    expect(parseCargo({ vulnerabilities: { list: [{ advisory: { id: 'RUSTSEC-1', title: 't' }, package: { name: 'x', version: '1' } }] } }, lock)).toEqual([{ id: 'RUSTSEC-1', name: 'x', version: '1', title: 't', where: lock }]);
  });

  it('a report it cannot read is an error, never a pass', () => {
    expect(() => parsePnpm({ error: { code: 'ERR' } })).toThrow(/no report/u);
    expect(() => parseCargo({}, CARGO_LOCKS[0]!)).toThrow(/no report/u);
  });

  it('fails what is not triaged, triaged elsewhere, or past its review date', () => {
    const today = '2026-11-09';
    expect(triage([finding('GHSA-a')], allow, today)).toMatchObject({ allowed: [{ id: 'GHSA-a' }], failing: [] });
    expect(triage([finding('GHSA-b')], allow, today).failing).toMatchObject([{ id: 'GHSA-b', why: 'not triaged' }]);
    expect(triage([finding('GHSA-a', CARGO_LOCKS[0]!)], allow, today).failing).toMatchObject([{ why: 'not triaged' }]);
    expect(triage([finding('__proto__')], allow, today).failing).toMatchObject([{ why: 'not triaged' }]);
    expect(triage([finding('GHSA-a')], allow, '2026-12-31').allowed).toHaveLength(1);
    expect(triage([finding('GHSA-a')], allow, '2027-01-01').failing).toMatchObject([{ why: 'triage expired on 2026-12-31' }]);
  });

  it('the allow list is well formed: a reason, a date and a place for every entry', () => {
    const file = JSON.parse(readFileSync(join(repoRoot, 'scripts', 'dep-audit-allow.json'), 'utf8'));
    expect(allowListProblems(file)).toEqual([]);
    expect(allowListProblems({ x: { where: [NPM], reviewBy: 'soon', reason: 'short' } })).toEqual(['x: needs a reason', 'x: reviewBy must be YYYY-MM-DD']);
    expect(allowListProblems({ x: { where: ['nowhere'], reviewBy: '2026-12-31', reason: 'a reason long enough to read' } })).toEqual(['x: where must name "npm" or a Cargo.lock']);
  });

  it('covers every Cargo.lock of the contracts', () => {
    expect(CARGO_LOCKS).toEqual(['contracts/hana-signer/Cargo.lock', 'contracts/integration-tests/Cargo.lock', 'contracts/mock-mpc/Cargo.lock', 'contracts/webauthn-probe/Cargo.lock', 'contracts/hana-guestbook/Cargo.lock', 'contracts/hana-stamps/Cargo.lock']);
  });
});
