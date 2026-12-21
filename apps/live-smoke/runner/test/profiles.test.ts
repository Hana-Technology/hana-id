import { lstatSync, mkdirSync, mkdtempSync, symlinkSync, chmodSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lastRunStamp, mainCheckoutRoot, privateDir, profileDir, profilesRoot, removeProfiles, REPO_ROOT } from '../profiles.ts';

const mode = (p: string) => lstatSync(p).mode & 0o777;
const tmp = () => mkdtempSync(join(tmpdir(), 'lsr-prof-'));

describe('kept profiles and the private folder', () => {
  it('every level the runner makes is 0700', () => {
    const live = join(tmp(), 'live-smoke');
    const dir = profileDir(join(live, 'profiles'), 'chromium');
    expect(dir).toBe(join(live, 'profiles', 'chromium'));
    for (const p of [live, join(live, 'profiles'), dir]) expect(mode(p), p).toBe(0o700);
  });
  it('an existing folder open to others is set back to 0700', () => {
    const d = join(tmp(), 'open');
    mkdirSync(d, { mode: 0o755 });
    chmodSync(d, 0o755);
    privateDir(d);
    expect(mode(d)).toBe(0o700);
  });
  it('refuses a symlink (not followed: its target keeps its mode) and a file', () => {
    const base = tmp();
    const target = join(base, 'target');
    mkdirSync(target, { mode: 0o755 });
    chmodSync(target, 0o755);
    const link = join(base, 'link');
    symlinkSync(target, link);
    expect(() => privateDir(link)).toThrow(/not a link/u);
    expect(mode(target)).toBe(0o755);
    const file = join(base, 'file');
    writeFileSync(file, '');
    expect(() => privateDir(file)).toThrow();
  });
  it('refuses a folder of another user', () => {
    const d = join(tmp(), 'theirs');
    mkdirSync(d);
    expect(() => privateDir(d, lstatSync(d).uid + 1)).toThrow(/another user/u);
  });
  it('--reset-profiles removes the folder, refuses a symlink, and says when there was none', () => {
    const base = tmp();
    const root = join(base, 'profiles');
    profileDir(root, 'chromium');
    expect(removeProfiles(root)).toBe(true);
    expect(existsSync(root)).toBe(false);
    expect(removeProfiles(root)).toBe(false);
    const target = join(base, 'elsewhere');
    mkdirSync(target);
    symlinkSync(target, root);
    expect(() => removeProfiles(root)).toThrow(/not a link/u);
    expect(existsSync(target)).toBe(true);
  });
  it('one place per machine: the main checkout\'s .secrets/<env>/live-smoke/', () => {
    const main = mainCheckoutRoot();
    expect(existsSync(join(main, '.git'))).toBe(true);
    expect(lstatSync(join(main, '.git')).isDirectory()).toBe(true);
    expect(lastRunStamp('sandbox-dev', '/r')).toBe('/r/.secrets/sandbox-dev/live-smoke/last-run.json');
    expect(profilesRoot('sandbox-dev', '/r')).toBe('/r/.secrets/sandbox-dev/live-smoke/profiles');
    expect(REPO_ROOT.length).toBeGreaterThan(0);
  });
});
