import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { repoRoot } from '@hana-id/env';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, ownerUrlProblem, pendingMigrations, readMigrations, redact, type SqlConn, usageMigrate, verifyFullTls } from '../lib/usage-migrate.ts';
import { PGLITE } from './pglite.ts';

const REPO_MIGRATIONS = join(repoRoot, 'apps', 'api', 'migrations-usage');
// A placeholder of the shape Neon gives (not a real endpoint or password).
const URL_OK = 'postgresql://neondb_owner:not-a-real-password@ep-quiet-sky-a1b2c3d4.ap-southeast-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

// Each PGlite test boots its own Postgres from nothing (the migrations are what's under test): the PGlite describes
// take the PGlite budget (./pglite.ts).

const conn = (db: PGlite): SqlConn & { close(): Promise<void> } => ({
  exec: async (sql) => void (await db.exec(sql)),
  query: async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows,
  close: async () => undefined,
});

const dirs: string[] = [];
const tmp = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-migrate-'));
  dirs.push(dir);
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('readMigrations', () => {
  it('reads the repo files in order with their sha256', () => {
    const files = readMigrations(REPO_MIGRATIONS);
    expect(files[0]!.name).toBe('0001_ledger.sql');
    expect(files.every((f) => /^[0-9a-f]{64}$/u.test(f.sha256))).toBe(true);
  });

  it('refuses bad names, gaps and repeats', () => {
    expect(() => readMigrations(tmp({ '0001_a.sql': '', '0003_c.sql': '' }))).toThrow(/without gaps/u);
    expect(() => readMigrations(tmp({ '0001_a.sql': '', '0001_b.sql': '' }))).toThrow(/without gaps or repeats/u);
    expect(() => readMigrations(tmp({ '1_a.sql': '' }))).toThrow(/named NNNN/u);
    expect(() => readMigrations(tmp({ '0001_A.sql': '' }))).toThrow(/named NNNN/u);
  });
});

describe('applyMigrations (PGlite)', PGLITE, () => {
  it('applies the ledger once; a second run applies nothing', async () => {
    const db = new PGlite();
    const files = readMigrations(REPO_MIGRATIONS);
    expect(await applyMigrations(conn(db), files)).toEqual(files.map((f) => f.name));
    expect(await applyMigrations(conn(db), files)).toEqual([]);
    expect((await db.query<{ name: string }>('SELECT name FROM hana_migrations.applied')).rows.map((r) => r.name)).toEqual(files.map((f) => f.name));
    expect((await db.query<{ r: string }>("SELECT to_regclass('usage.events')::text AS r")).rows[0]!.r).toBe('usage.events');
    await db.close();
  });

  it('rolls a failing file back whole and records nothing for it', async () => {
    const db = new PGlite();
    const files = readMigrations(tmp({ '0001_ok.sql': 'CREATE TABLE a (x int);', '0002_bad.sql': 'CREATE TABLE b (x int); SELECT nope();' }));
    await expect(applyMigrations(conn(db), files)).rejects.toThrow(/nope/u);
    expect((await db.query("SELECT to_regclass('public.b') AS r")).rows[0]).toEqual({ r: null });
    expect((await db.query<{ name: string }>('SELECT name FROM hana_migrations.applied')).rows.map((r) => r.name)).toEqual(['0001_ok.sql']);
    await db.close();
  });

  it('refuses a file changed after it was applied, and an applied file the repo no longer has', async () => {
    const db = new PGlite();
    await applyMigrations(conn(db), readMigrations(tmp({ '0001_a.sql': 'CREATE TABLE a (x int);' })));
    await expect(pendingMigrations(conn(db), readMigrations(tmp({ '0001_a.sql': 'CREATE TABLE a (x bigint);' })))).rejects.toThrow(/changed after it was applied/u);
    await expect(pendingMigrations(conn(db), readMigrations(tmp({ '0001_b.sql': 'SELECT 1;' })))).rejects.toThrow(/disagree/u);
    await expect(pendingMigrations(conn(db), [])).rejects.toThrow(/disagree/u);
    await db.close();
  });
});

describe('the owner URL', () => {
  it('must be the direct Sydney Neon endpoint with TLS', () => {
    expect(ownerUrlProblem(URL_OK)).toBeNull();
    expect(ownerUrlProblem(URL_OK.replace('ep-quiet-sky-a1b2c3d4.', 'ep-quiet-sky-a1b2c3d4-pooler.'))).toMatch(/direct endpoint/u);
    expect(ownerUrlProblem(URL_OK.replace('ap-southeast-2', 'us-east-1'))).toMatch(/aws-ap-southeast-2/u);
    expect(ownerUrlProblem(URL_OK.replace('sslmode=require', 'sslmode=disable'))).toMatch(/TLS/u);
    expect(ownerUrlProblem(URL_OK.replace('postgresql:', 'mysql:'))).toMatch(/postgresql/u);
    expect(ownerUrlProblem(URL_OK.replace(':not-a-real-password', ''))).toMatch(/password/u);
    expect(ownerUrlProblem('postgresql://u:p@localhost/db?sslmode=require')).toMatch(/Neon/u);
    expect(ownerUrlProblem('nope')).toMatch(/not a URL/u);
  });

  it('redact removes the URL and the password from a message', () => {
    expect(redact(`connect failed for ${URL_OK}`, URL_OK)).toBe('connect failed for <url>');
    expect(redact('password not-a-real-password rejected', URL_OK)).toBe('password <password> rejected');
  });
});

describe('verifyFullTls (the scripts\' node-postgres URLs)', () => {
  const VF = URL_OK.replace('sslmode=require', 'sslmode=verify-full');
  /** Runs `code` in a node process of its own with node-postgres and `url` as `process.argv[1]`; its stdout. */
  const inChild = (code: string, url: string, flags: string[] = []) =>
    execFileSync(process.execPath, [...flags, '--input-type=module', '-e', `import pg from 'pg'; ${code}`, url], { cwd: join(repoRoot, 'scripts'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

  it('says verify-full for require, prefer and verify-ca, and changes nothing else', () => {
    expect(verifyFullTls(URL_OK)).toBe(VF);
    for (const mode of ['prefer', 'verify-ca']) expect(verifyFullTls(URL_OK.replace('sslmode=require', `sslmode=${mode}`))).toBe(VF);
    for (const same of [VF, URL_OK.replace('sslmode=require', 'sslmode=disable'), 'postgresql://u:p@localhost:5432/db', 'not a url']) expect(verifyFullTls(same)).toBe(same);
  });

  it('a repeated sslmode counts by its last value, as pg reads it; a rewrite leaves exactly one, never a weaker one', () => {
    const base = 'postgresql://o:p@ep-x.ap-southeast-2.aws.neon.tech/neondb';
    // disable last: pg connects without TLS, so nothing to say differently; the URL is left exactly as it is.
    expect(verifyFullTls(`${base}?sslmode=require&sslmode=disable`)).toBe(`${base}?sslmode=require&sslmode=disable`);
    // require last (after disable or after verify-full): one sslmode, verify-full.
    for (const first of ['disable', 'verify-full']) {
      const out = new URL(verifyFullTls(`${base}?sslmode=${first}&channel_binding=require&sslmode=require`));
      expect(out.searchParams.getAll('sslmode')).toEqual(['verify-full']);
      expect(out.searchParams.get('channel_binding')).toBe('require');
    }
    // verify-full last: untouched.
    expect(verifyFullTls(`${base}?sslmode=require&sslmode=verify-full`)).toBe(`${base}?sslmode=require&sslmode=verify-full`);
    // What pg itself reads from both orders, before and after (a process each: its TLS settings, never weaker).
    const tls = (url: string) => inChild("const p = new pg.Client({ connectionString: process.argv[1] }).connectionParameters; console.log(JSON.stringify({ ssl: p.ssl }));", url, ['--no-warnings']).trim();
    for (const url of [`${base}?sslmode=disable&sslmode=require`, `${base}?sslmode=require&sslmode=disable`]) expect(tls(verifyFullTls(url))).toBe(tls(url));
    expect(tls(`${base}?sslmode=require&sslmode=disable`)).toBe('{"ssl":false}');
  });

  it('node-postgres reads the same connection from it (a password with escaped characters included)', () => {
    const before = URL_OK.replace('not-a-real-password', 'np%2Fa%40b%3Ac%25d%23e');
    const after = verifyFullTls(before);
    // In a process of its own with warnings off: `require` makes pg print its SSL-mode warning, which isn't a failure.
    const params = (url: string) =>
      JSON.parse(inChild("const p = new pg.Client({ connectionString: process.argv[1] }).connectionParameters; console.log(JSON.stringify({ user: p.user, password: p.password, host: p.host, port: p.port, database: p.database, ssl: p.ssl }));", url, ['--no-warnings'])) as Record<string, unknown>;
    expect(params(after)).toEqual(params(before));
    expect(params(after).password).toBe('np/a@b:c%d#e');
    expect(new URL(after).searchParams.get('channel_binding')).toBe('require');
  });

  it('ends pg\'s sslmode warning (seen in usage-migrate on 2026-12-01): require warns, the rewritten URL doesn\'t', () => {
    // pg warns once a process, so each URL gets a process of its own; the warning is caught there, never printed.
    const warned = (url: string) => inChild("let w = false; process.on('warning', (x) => { if (/SSL modes/u.test(x.message)) w = true; }); new pg.Client({ connectionString: process.argv[1] }); await new Promise((r) => setTimeout(r, 50)); console.log(w);", url, ['--no-warnings']).trim() === 'true';
    expect(warned(URL_OK)).toBe(true);
    expect(warned(verifyFullTls(URL_OK))).toBe(false);
  });

  it('redact removes both forms of the URL: as on file and as handed to pg', () => {
    expect(redact(`connect failed for ${VF}`, URL_OK)).toBe('connect failed for <url>');
    expect(redact(`connect failed for ${URL_OK}`, URL_OK)).toBe('connect failed for <url>');
  });
});

describe('usageMigrate (the command)', PGLITE, () => {
  const run = async (argv: string[], over: { url?: unknown; db?: PGlite; failConnect?: string } = {}) => {
    const lines: string[] = [];
    // Booted only when the command connects: the refusals below never do.
    let db = over.db;
    const result = await usageMigrate(
      argv,
      {
        readNeonSecrets: () => ('url' in over ? { DATABASE_URL_DIRECT: over.url } : { DATABASE_URL_DIRECT: URL_OK }),
        connect: async () => {
          if (over.failConnect) throw new Error(over.failConnect);
          db ??= new PGlite();
          return conn(db);
        },
        migrationsDir: REPO_MIGRATIONS,
        log: (l) => lines.push(l),
      },
      (env) => {
        if (env !== 'sandbox-dev') throw new Error(`No manifest ${env}`);
      },
    );
    if (!db) throw new Error('usageMigrate returned without connecting');
    return { result, lines, db };
  };

  it('lists pending files without --yes and changes nothing; applies with --yes', async () => {
    const dry = await run(['sandbox-dev']);
    expect(dry.result).toEqual([]);
    expect(dry.lines.join('\n')).toMatch(/pending on sandbox-dev: 0001_ledger\.sql, 0002_identity_tokens\.sql, 0003_writer_partitions\.sql, 0004_email_counts\.sql, 0005_link_events\.sql/u);
    expect((await dry.db.query("SELECT to_regclass('usage.events') AS r")).rows[0]).toEqual({ r: null });
    const real = await run(['sandbox-dev', '--yes'], { db: dry.db });
    expect(real.result).toEqual(['0001_ledger.sql', '0002_identity_tokens.sql', '0003_writer_partitions.sql', '0004_email_counts.sql', '0005_link_events.sql', '0006_reports.sql', '0007_retention.sql', '0008_home_logins.sql', '0009_evm_sponsored.sql', '0010_near_relayed.sql', '0011_home_link_cancels.sql', '0012_wallet_fingerprints.sql', '0013_home_link_retires.sql', '0014_platform_report.sql']);
    expect((await run(['sandbox-dev'], { db: dry.db })).lines.join('\n')).toMatch(/up to date/u);
  });

  it('refuses bad arguments, a missing or wrong URL, and never prints the URL', async () => {
    await expect(run([])).rejects.toThrow(/Usage/u);
    await expect(run(['sandbox-dev', '--force'])).rejects.toThrow(/Usage/u);
    await expect(run(['prod'])).rejects.toThrow(/No manifest/u);
    await expect(run(['sandbox-dev'], { url: undefined })).rejects.toThrow(/no DATABASE_URL_DIRECT/u);
    const pooled = URL_OK.replace('a1b2c3d4.', 'a1b2c3d4-pooler.');
    const e = await run(['sandbox-dev'], { url: pooled }).catch((err: Error) => err);
    expect((e as Error).message).toMatch(/not the pooler/u);
    expect((e as Error).message).not.toContain('not-a-real-password');
    const c = await run(['sandbox-dev'], { failConnect: `could not connect to ${URL_OK} (password not-a-real-password)` }).catch((err: Error) => err);
    expect((c as Error).message).not.toContain('not-a-real-password');
    expect((c as Error).message).not.toContain('ep-quiet-sky');
  });
});
