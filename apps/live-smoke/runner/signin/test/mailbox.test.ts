import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_SECRET_BYTES, MailboxFileError, mailboxPath, readMailboxSecret } from '../mailbox.ts';
import { DEFAULT_SECRETS as S, secretFile } from './fakes.ts';

const me = process.getuid!();
const refused = async (p: Promise<unknown>, words: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(MailboxFileError);
  expect((e as Error).message).toContain(words);
  expect((e as Error).message).not.toContain(S.apiKey);
  expect((e as Error).message).not.toContain(S.inbox);
};

describe('readMailboxSecret', () => {
  it('reads a 0600 file of this user in a private folder', async () => {
    expect(await readMailboxSecret(await secretFile(S))).toEqual({ provider: 'agentmail', inbox: S.inbox, apiKey: S.apiKey });
  });

  it('the path is .secrets/<env>/live-smoke/mailbox.json', () => {
    expect(mailboxPath('/repo', 'sandbox-dev')).toBe('/repo/.secrets/sandbox-dev/live-smoke/mailbox.json');
  });

  it.each([0o644, 0o640, 0o604, 0o400, 0o700, 0o601])('refuses mode %o', async (mode) => {
    await refused(readMailboxSecret(await secretFile(S, mode)), 'must be mode 0600');
  });

  it('refuses a file of another user', async () => {
    await refused(readMailboxSecret(await secretFile(S), { uid: me + 1, dirUid: me }), 'file must belong to this user');
  });

  it('refuses a folder of another user', async () => {
    await refused(readMailboxSecret(await secretFile(S), { uid: me, dirUid: me + 1 }), 'folder must belong to this user');
  });

  it.each([0o777, 0o770, 0o720, 0o702])('refuses a folder at mode %o (writable by group or others)', async (mode) => {
    const path = await secretFile(S);
    await chmod(dirname(path), mode);
    await refused(readMailboxSecret(path), 'must not be writable by group or others');
    await chmod(dirname(path), 0o700);
  });

  it('refuses a missing folder and a missing file', async () => {
    await refused(readMailboxSecret('/nonexistent-lss/live-smoke/mailbox.json'), 'folder is missing');
    const path = await secretFile(S);
    await refused(readMailboxSecret(join(dirname(path), 'other.json')), 'file is missing');
  });

  it('refuses a symlink to a good file', async () => {
    const real = await secretFile(S);
    const link = join(dirname(real), 'link.json');
    await symlink(real, link);
    await refused(readMailboxSecret(link), 'symlink');
  });

  it('refuses a folder in the file’s place', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lss-signin-'));
    await mkdir(join(dir, 'mailbox.json'), { mode: 0o700 });
    await refused(readMailboxSecret(join(dir, 'mailbox.json')), 'not a regular file');
  });

  it('refuses a FIFO at once, without hanging on it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lss-signin-'));
    const fifo = join(dir, 'mailbox.json');
    execFileSync('mkfifo', ['-m', '600', fifo]);
    const started = Date.now();
    await refused(readMailboxSecret(fifo), 'not a regular file');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('refuses a file over the size cap, and takes one just under it', async () => {
    const pad = (n: number) => JSON.stringify({ provider: 'agentmail', inbox: S.inbox, apiKey: S.apiKey, pad: 'x'.repeat(n) });
    const base = pad(0).length;
    await refused(readMailboxSecret(await secretFile(S, 0o600, pad(MAX_SECRET_BYTES - base + 1))), 'too large');
    expect((await readMailboxSecret(await secretFile(S, 0o600, pad(MAX_SECRET_BYTES - base)))).inbox).toBe(S.inbox);
  });

  it.each([
    ['not JSON', `{"apiKey":"${S.apiKey}"`, 'not valid JSON'],
    ['an array', `["${S.apiKey}"]`, 'JSON object'],
    ['another provider', JSON.stringify({ provider: 'other', inbox: S.inbox, apiKey: S.apiKey }), 'provider'],
    ['no inbox', JSON.stringify({ provider: 'agentmail', apiKey: S.apiKey }), 'inbox address'],
    ['a short key', JSON.stringify({ provider: 'agentmail', inbox: S.inbox, apiKey: 'short' }), 'inbox key'],
    ['a key with a space', JSON.stringify({ provider: 'agentmail', inbox: S.inbox, apiKey: `${S.apiKey} x` }), 'inbox key'],
  ])('refuses %s, quoting nothing of it', async (_name, body, words) => {
    await refused(readMailboxSecret(await secretFile(S, 0o600, body)), words);
  });
});
