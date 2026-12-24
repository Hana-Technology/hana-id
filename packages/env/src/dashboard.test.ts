import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dashboardRules } from './dashboard.ts';
import { accessSessionDurationOf, accessSessionDurationProblem, appChangeDelayProblems, ownerOriginAddsProblem, DASHBOARD_BLOCKS, DEFAULT_ACCESS_SESSION_DURATION, DEFAULT_OPS_EVERY_MINUTES, emailFromProblem, hanaOwnOrigins, loadEnv, manifestPath, manifestSchema, opsEveryMinutesOf, opsEveryMinutesProblem, usersScreenProblem } from './index.ts';

type Raw = Record<string, unknown>;
// Without identityToken: these tests move apiUrl, and the identity issuer must follow it (tested in identity.test.ts).
// Without the dashboard blocks: sandbox-dev has them (M4), and these tests add their own set (`dashboard()` below) or
// none, so they hold whatever the real manifest's blocks say.
// Without the passkey block: sandbox-dev has one (D1068) and its rules (passkey.test.ts) follow the auth origin.
const raw = (): Raw => {
  const m = JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Raw;
  delete m.identityToken;
  delete m.passkey;
  for (const k of DASHBOARD_BLOCKS) delete m[k];
  return m;
};

/** A complete set of dashboard fields on sandbox-dev's workers.dev subdomain. */
const dashboard = (): Raw => ({
  console: {
    workerName: 'hana-id-console-sandbox-dev',
    d1Name: 'hana-id-console-sandbox-dev',
    origin: 'https://hana-id-console-sandbox-dev.tingtc.workers.dev',
    authWorkerName: 'hana-id-console-auth-sandbox-dev',
    authOrigin: 'https://hana-id-console-auth-sandbox-dev.tingtc.workers.dev',
  },
  files: {
    workerName: 'hana-id-files-sandbox-dev',
    origin: 'https://hana-id-files-sandbox-dev.tingtc.workers.dev',
    logosBucket: 'hana-id-logos-sandbox-dev',
    statementsBucket: 'hana-id-statements-sandbox-dev',
    exportsBucket: 'hana-id-exports-sandbox-dev',
  },
  admin: {
    workerName: 'hana-id-admin-sandbox-dev',
    origin: 'https://hana-id-admin-sandbox-dev.tingtc.workers.dev',
    accessTeamDomain: 'hana.cloudflareaccess.com',
    accessAud: 'UNSET',
    staffEmails: ['staff@example.com'],
  },
  usage: { neonRegion: 'aws-ap-southeast-2', writerHyperdrive: 'hana-id-usage-writer-sandbox-dev', adminHyperdrive: 'hana-id-usage-admin-sandbox-dev' },
  email: { from: 'Hana ID <no-reply@mail.example.com>', securityAlias: 'security@example.com' },
  ownerGrantDelayMs: 60_000,
});

const withDashboard = (patch: (d: Raw) => void = () => undefined): Raw => {
  const d = dashboard();
  patch(d);
  return { ...raw(), ...d };
};
const block = (d: Raw, name: string) => d[name] as Raw;
const messages = (m: Raw): string[] => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('ownerOriginAdds', () => {
  it('sandbox-dev sets instant; optional; only the two values', () => {
    expect(loadEnv('sandbox-dev').ownerOriginAdds).toBe('instant');
    const { ownerOriginAdds: _, ...rest } = raw();
    expect(manifestSchema.parse(rest).ownerOriginAdds).toBeUndefined();
    expect(manifestSchema.safeParse({ ...rest, ownerOriginAdds: 'wait' }).success).toBe(true);
    for (const bad of ['passkey', 'Instant', '', true, null, 0]) expect(manifestSchema.safeParse({ ...rest, ownerOriginAdds: bad }).success, String(bad)).toBe(false);
  });

  it('instant is refused on any network but testnet', () => {
    expect(ownerOriginAddsProblem({ network: 'testnet', ownerOriginAdds: 'instant' })).toBeNull();
    expect(ownerOriginAddsProblem({ network: 'mainnet', ownerOriginAdds: 'wait' })).toBeNull();
    expect(ownerOriginAddsProblem({ network: 'mainnet' })).toBeNull();
    for (const network of ['mainnet', 'x']) expect(ownerOriginAddsProblem({ network, ownerOriginAdds: 'instant' })).toMatch(/testnet only/u);
    // The manifest's own check reports it, at its field (the schema admits testnet only today, so the rules are run by themselves).
    const paths: string[] = [];
    dashboardRules({ ...manifestSchema.parse(raw()), network: 'mainnet' } as never, { addIssue: (i: { path: unknown[] }) => paths.push(i.path.join('.')) } as never);
    expect(paths).toContain('ownerOriginAdds');
  });
});

describe('appChangeDelayMs', () => {
  it('is required, sandbox-dev sets 60 s', () => {
    expect(loadEnv('sandbox-dev').appChangeDelayMs).toBe(60_000);
    const { appChangeDelayMs: _, ...rest } = raw();
    expect(manifestSchema.safeParse(rest).success).toBe(false);
  });

  it('is 60 s to 7 days', () => {
    for (const ok of [60_000, 86_400_000, 604_800_000]) expect(manifestSchema.safeParse({ ...raw(), appChangeDelayMs: ok }).success).toBe(true);
    for (const bad of [59_999, 604_800_001, 1.5, -1, '60000']) expect(manifestSchema.safeParse({ ...raw(), appChangeDelayMs: bad }).success).toBe(false);
  });

  it('on a production network: at least 24 h, and the contract timelock no shorter', () => {
    const day = 86_400_000;
    expect(appChangeDelayProblems({ network: 'mainnet', changeDelayMs: day, appChangeDelayMs: day })).toEqual([]);
    expect(appChangeDelayProblems({ network: 'mainnet', changeDelayMs: day, appChangeDelayMs: day - 1 }).map((p) => p.path)).toEqual(['appChangeDelayMs']);
    expect(appChangeDelayProblems({ network: 'mainnet', changeDelayMs: day - 1, appChangeDelayMs: day }).map((p) => p.path)).toEqual(['changeDelayMs']);
    expect(appChangeDelayProblems({ network: 'mainnet', changeDelayMs: 2 * day, appChangeDelayMs: day, ownerGrantDelayMs: 60_000 }).map((p) => p.path)).toEqual(['ownerGrantDelayMs']);
    // testnet envs (sandbox-dev: 60 s each) aren't bound by the production minimum.
    expect(appChangeDelayProblems({ network: 'testnet', changeDelayMs: 0, appChangeDelayMs: 60_000, ownerGrantDelayMs: 60_000 })).toEqual([]);
  });
});

describe('dashboard blocks', () => {
  it('an env without them validates (it runs the API only)', () => {
    const r = manifestSchema.safeParse(raw());
    expect(r.success).toBe(true);
    for (const k of DASHBOARD_BLOCKS) expect(r.data![k]).toBeUndefined();
  });

  it('sandbox-dev sets the complete set (M4), its Access application set by access-setup (D409)', () => {
    const env = loadEnv('sandbox-dev');
    for (const k of DASHBOARD_BLOCKS) expect(env[k], k).toBeDefined();
    expect(env.admin!.accessAud).toMatch(/^[0-9a-f]{64}$/u);
    expect(env.admin!.accessTeamDomain).toMatch(/^[a-z0-9-]+\.cloudflareaccess\.com$/u);
    expect(env.admin!.accessTeamDomain).not.toContain('unset');
    expect(env.ownerGrantDelayMs).toBe(60_000);
  });

  it('accept a complete set', () => {
    expect(messages(withDashboard())).toEqual([]);
  });

  it('are present together or not at all', () => {
    for (const k of DASHBOARD_BLOCKS) {
      const m = withDashboard((d) => delete d[k]);
      expect(messages(m).join('\n')).toContain(`missing: ${k}`);
    }
  });

  it('console.usersScreen is an optional boolean, off when absent (D702); sandbox-dev sets it on', () => {
    expect(messages(withDashboard())).toEqual([]);
    expect(manifestSchema.parse(withDashboard()).console!.usersScreen).toBeUndefined();
    for (const v of [true, false]) expect(messages(withDashboard((d) => (block(d, 'console').usersScreen = v)))).toEqual([]);
    for (const bad of ['1', 1, 'true', null]) expect(messages(withDashboard((d) => (block(d, 'console').usersScreen = bad))).length, String(bad)).toBeGreaterThan(0);
    expect(loadEnv('sandbox-dev').console!.usersScreen).toBe(true);
  });

  it('console.usersScreen: true is refused on any network but testnet, naming the decision it needs (D702)', () => {
    const c = (usersScreen?: boolean) => ({ ...(dashboard().console as Raw), ...(usersScreen === undefined ? {} : { usersScreen }) }) as never;
    expect(usersScreenProblem({ network: 'testnet', console: c(true) })).toBeNull();
    for (const network of ['mainnet', 'staging-net']) {
      expect(usersScreenProblem({ network, console: c(true) })).toMatch(/console\.usersScreen is confirmed for testnet only \(D702\).*needs its own decision/u);
      expect(usersScreenProblem({ network, console: c(false) })).toBeNull();
      expect(usersScreenProblem({ network, console: c() })).toBeNull();
    }
    expect(usersScreenProblem({ network: 'mainnet', console: undefined })).toBeNull();
  });

  it('refuse unknown keys in a block', () => {
    expect(messages(withDashboard((d) => (block(d, 'console').extra = 1))).length).toBeGreaterThan(0);
  });

  it('every dashboard origin is a Hana origin of its own', () => {
    // Not https, a path, an IP, a public suffix: hanaOriginProblem's rules.
    for (const bad of ['http://console.example.com', 'https://console.example.com/', 'https://10.0.0.1', 'https://workers.dev']) {
      expect(messages(withDashboard((d) => (block(d, 'console').origin = bad))).join('\n')).toContain('console.origin');
    }
    // Equal to another dashboard origin, the API's or a batch B page origin.
    const r = raw();
    for (const taken of [new URL(r.apiUrl as string).origin, r.vaultOrigin as string, r.authOrigin as string, (dashboard().files as Raw).origin as string]) {
      expect(messages(withDashboard((d) => (block(d, 'admin').origin = taken))).join('\n')).toMatch(/admin\.origin must be its own origin/u);
    }
    expect(messages(withDashboard((d) => (block(d, 'console').authOrigin = block(d, 'console').origin))).join('\n')).toContain('console.authOrigin must be its own origin');
  });

  it('outside dev envs no dashboard origin shares the vault site (D38)', () => {
    // sandbox-dev's approval-window switches (D1070) and its EVM preview (D1076) are refused under a non-dev name:
    // dropped, as this case is about origins.
    const prod = (patch: (d: Raw) => void) => ({
      ...withDashboard(patch),
      approvalWindow: undefined,
      evm: undefined,
      name: 'staging',
      apiUrl: 'https://api.hanaapi.example',
      vaultOrigin: 'https://vault.hanavault.example',
      authOrigin: 'https://auth.hana.example',
    });
    const set = (d: Raw) => {
      block(d, 'console').origin = 'https://console.hana.example';
      block(d, 'console').authOrigin = 'https://auth.console.hana.example';
      block(d, 'files').origin = 'https://files.hana.example';
      block(d, 'admin').origin = 'https://admin.hana.example';
    };
    expect(messages(prod(set))).toEqual([]);
    expect(messages(prod((d) => { set(d); block(d, 'files').origin = 'https://files.hanavault.example'; })).join('\n')).toContain('different site from vaultOrigin');
  });

  it('names one resource each', () => {
    expect(messages(withDashboard((d) => (block(d, 'console').authWorkerName = block(d, 'console').workerName))).join('\n')).toContain('Worker name hana-id-console-sandbox-dev is also console.workerName');
    expect(messages(withDashboard((d) => (block(d, 'admin').workerName = raw().cloudflare && (raw().cloudflare as Raw).workerName))).join('\n')).toContain('is also cloudflare.workerName');
    expect(messages(withDashboard((d) => (block(d, 'console').d1Name = (raw().cloudflare as Raw).d1Name))).join('\n')).toContain('D1 name');
    expect(messages(withDashboard((d) => (block(d, 'files').exportsBucket = block(d, 'files').logosBucket))).join('\n')).toContain('R2 bucket name');
    expect(messages(withDashboard((d) => (block(d, 'usage').adminHyperdrive = block(d, 'usage').writerHyperdrive))).join('\n')).toContain('Hyperdrive name');
    // The watchdog's Worker too.
    const wd = (raw().watchdog as Raw).cloudflare as Raw;
    expect(messages(withDashboard((d) => (block(d, 'files').workerName = wd.workerName))).join('\n')).toContain('is also watchdog.cloudflare.workerName');
  });

  it('staff list: lowercased, non-empty, distinct', () => {
    expect(messages(withDashboard((d) => (block(d, 'admin').staffEmails = [])))).not.toEqual([]);
    expect(messages(withDashboard((d) => (block(d, 'admin').staffEmails = ['Staff@example.com'])))).not.toEqual([]);
    expect(messages(withDashboard((d) => (block(d, 'admin').staffEmails = ['a@example.com', 'a@example.com']))).join('\n')).toContain('Duplicate staff email');
  });

  it('admin.accessSessionDuration: whole hours 1h to 8h, default 1h, above 1h only in a dev env on testnet (D437)', () => {
    const withSession = (v: string, name?: string) => withDashboard((d) => {
      block(d, 'admin').accessSessionDuration = v;
      if (name) d.name = name;
    });
    for (const ok of ['1h', '2h', '8h']) expect(messages(withSession(ok)), ok).toEqual([]);
    for (const bad of ['0h', '9h', '12h', '24h', '30m', '1h30m', '8', '', 'h', '08h']) expect(messages(withSession(bad)).join('\n'), bad).toContain('admin.accessSessionDuration is a whole number of hours');
    expect(accessSessionDurationOf({})).toBe('1h');
    expect(DEFAULT_ACCESS_SESSION_DURATION).toBe('1h');
    expect(accessSessionDurationOf({ accessSessionDuration: '4h' })).toBe('4h');
    // Production-named envs: 1h only; anything else refused, whatever the field says.
    for (const env of ['staging', 'mainnet', 'testnet']) {
      const out = messages(withSession('8h', env)).join('\n');
      expect(out, env).toContain('admin.accessSessionDuration 8h is refused on');
      expect(out, env).toContain('D437');
    }
    expect(accessSessionDurationProblem({ name: 'staging', network: 'testnet', admin: { accessSessionDuration: '1h' } })).toBeNull();
    expect(accessSessionDurationProblem({ name: 'staging', network: 'testnet', admin: {} })).toBeNull();
    expect(accessSessionDurationProblem({ name: 'local-x', network: 'testnet', admin: { accessSessionDuration: '8h' } })).toBeNull();
    expect(accessSessionDurationProblem({ name: 'sandbox-dev', network: 'testnet', admin: { accessSessionDuration: '8h' } })).toBeNull();
    // A dev name doesn't help off testnet (the network enum refuses it today; this rule outlives that).
    expect(accessSessionDurationProblem({ name: 'sandbox-x', network: 'mainnet', admin: { accessSessionDuration: '8h' } })).toContain('refused');
  });

  it('sandbox-dev’s manifest sets its admin session to 8h (D437)', () => {
    expect(loadEnv('sandbox-dev').admin!.accessSessionDuration).toBe('8h');
  });

  it('Access fields have their shapes', () => {
    expect(messages(withDashboard((d) => (block(d, 'admin').accessAud = 'a'.repeat(64))))).toEqual([]);
    for (const bad of ['A'.repeat(64), 'a'.repeat(63), '']) expect(messages(withDashboard((d) => (block(d, 'admin').accessAud = bad)))).not.toEqual([]);
    for (const bad of ['hana.example.com', 'https://hana.cloudflareaccess.com', '.cloudflareaccess.com']) {
      expect(messages(withDashboard((d) => (block(d, 'admin').accessTeamDomain = bad)))).not.toEqual([]);
    }
  });

  it('admin.opsEveryMinutes: 5 or 15, default 5 (D872)', () => {
    expect(opsEveryMinutesOf({})).toBe(DEFAULT_OPS_EVERY_MINUTES);
    expect(DEFAULT_OPS_EVERY_MINUTES).toBe(5);
    expect(manifestSchema.parse(withDashboard()).admin!.opsEveryMinutes).toBeUndefined();
    const plan = { computeHoursPerMonth: 100, computeUnits: 0.25 };
    for (const v of [5, 15]) expect(messages(withDashboard((d) => ((block(d, 'admin').opsEveryMinutes = v), (block(d, 'usage').neonPlan = plan)))), String(v)).toEqual([]);
    // 15 needs usage.neonPlan (its catch-up reads what the plan's tracking keeps); 5 doesn't.
    expect(messages(withDashboard((d) => (block(d, 'admin').opsEveryMinutes = 15))).join('\n')).toContain('admin.opsEveryMinutes 15 needs usage.neonPlan');
    expect(messages(withDashboard((d) => (block(d, 'admin').opsEveryMinutes = 5)))).toEqual([]);
    for (const bad of [0, 1, 10, 30, 60, '15', 15.5, null]) expect(messages(withDashboard((d) => (block(d, 'admin').opsEveryMinutes = bad))), String(bad)).not.toEqual([]);
  });

  it('admin.opsEveryMinutes 15 is refused outright on any network but testnet: no acknowledgement field (D872)', () => {
    for (const network of ['mainnet', 'staging-net']) {
      expect(opsEveryMinutesProblem({ network, admin: { opsEveryMinutes: 15 } }), network).toContain('testnet only');
      expect(opsEveryMinutesProblem({ network, admin: { opsEveryMinutes: 5 } }), network).toBeNull();
      expect(opsEveryMinutesProblem({ network, admin: {} }), network).toBeNull();
    }
    // Any testnet env may (a staging env too): the Tech Lead's rule is testnet and staging, never production.
    expect(opsEveryMinutesProblem({ network: 'testnet', admin: { opsEveryMinutes: 15 }, usage: { neonPlan: {} } })).toBeNull();
    // The schema runs it (dashboardRules): today the manifest's network is testnet only, so a mainnet manifest fails
    // on its network first; the rule is what refuses 15 once a production network is admitted.
    const mainnet = withDashboard((d) => (block(d, 'admin').opsEveryMinutes = 15));
    mainnet.network = 'mainnet';
    expect(messages(mainnet)).not.toEqual([]);
    const issues: string[] = [];
    const fifteen = (d: Raw) => ((block(d, 'admin').opsEveryMinutes = 15), (block(d, 'usage').neonPlan = { computeHoursPerMonth: 100, computeUnits: 0.25 }));
    dashboardRules(manifestSchema.parse(withDashboard(fifteen)) as never, { addIssue: (i: { message?: string }) => issues.push(String(i.message)) } as never);
    expect(issues).toEqual([]);
    const parsed = { ...manifestSchema.parse(withDashboard(fifteen)), network: 'mainnet' };
    dashboardRules(parsed as never, { addIssue: (i: { message?: string }) => issues.push(String(i.message)) } as never);
    expect(issues.join('\n')).toContain('admin.opsEveryMinutes 15 is for testnet only');
    // An unknown acknowledgement field is refused too (the block is strict).
    expect(messages(withDashboard((d) => (block(d, 'admin').opsEveryMinutesAcknowledged = true)))).not.toEqual([]);
  });

  it('sandbox-dev’s manifest sets the 15-minute ops interval and its Neon free plan (D872)', () => {
    const env = loadEnv('sandbox-dev');
    expect(env.admin!.opsEveryMinutes).toBe(15);
    expect(env.usage!.neonPlan).toEqual({ computeHoursPerMonth: 100, computeUnits: 0.25 });
  });

  it('usage.neonPlan: optional; whole compute-hours, a compute size in quarter units (D872)', () => {
    expect(manifestSchema.parse(withDashboard()).usage!.neonPlan).toBeUndefined();
    const plan = (v: unknown) => messages(withDashboard((d) => (block(d, 'usage').neonPlan = v)));
    expect(plan({ computeHoursPerMonth: 100, computeUnits: 0.25 })).toEqual([]);
    expect(plan({ computeHoursPerMonth: 300, computeUnits: 2 })).toEqual([]);
    for (const bad of [{ computeHoursPerMonth: 0, computeUnits: 0.25 }, { computeHoursPerMonth: 100.5, computeUnits: 0.25 }, { computeHoursPerMonth: 100, computeUnits: 0 }, { computeHoursPerMonth: 100, computeUnits: 0.3 }, { computeHoursPerMonth: 100 }, { computeHoursPerMonth: 100, computeUnits: 0.25, extra: 1 }]) {
      expect(plan(bad), JSON.stringify(bad)).not.toEqual([]);
    }
  });

  it('the ledger is in Sydney (D73)', () => {
    expect(messages(withDashboard((d) => (block(d, 'usage').neonRegion = 'aws-us-east-1')))).not.toEqual([]);
  });

  it('ownerGrantDelayMs has the appChangeDelayMs bounds', () => {
    expect(messages(withDashboard((d) => (d.ownerGrantDelayMs = 59_999)))).not.toEqual([]);
    expect(messages(withDashboard((d) => (d.ownerGrantDelayMs = 86_400_000)))).toEqual([]);
  });
});

describe('email.from', () => {
  it('accepts a display name with an address, or a bare address', () => {
    expect(emailFromProblem('Hana ID <no-reply@mail.example.com>')).toBeNull();
    expect(emailFromProblem('no-reply@mail.example.com')).toBeNull();
  });

  it('refuses header injection, quotes, several addresses and bad addresses', () => {
    for (const bad of ['Hana <a@b.com>\r\nBcc: x@y.com', 'Hana <a@b.com>, c@d.com', '"Hana" <a@b.com>', 'Hana <not-an-address>', 'Hana <A@b.com>', '<>', '']) {
      expect(emailFromProblem(bad), bad).not.toBeNull();
    }
    expect(messages(withDashboard((d) => (block(d, 'email').from = 'x\ny')))).not.toEqual([]);
  });
});

describe('hanaOwnOrigins (REFUSED_ORIGINS)', () => {
  it('lists the API, page and dashboard origins once each, sorted', () => {
    const bare = manifestSchema.parse(raw());
    expect(hanaOwnOrigins(bare)).toEqual([new URL(bare.apiUrl).origin, bare.vaultOrigin, bare.authOrigin].sort());
    const full = manifestSchema.parse(withDashboard());
    const list = hanaOwnOrigins(full);
    expect(list).toHaveLength(7);
    expect(list).toEqual([...list].sort());
    expect(list).toContain(full.console!.authOrigin);
    expect(list).toContain(full.files!.origin);
    // sandbox-dev's own seven.
    const env = loadEnv('sandbox-dev');
    expect(hanaOwnOrigins(env)).toEqual(
      [new URL(env.apiUrl).origin, env.vaultOrigin, env.authOrigin, env.console!.origin, env.console!.authOrigin, env.files!.origin, env.admin!.origin].sort(),
    );
  });
});
