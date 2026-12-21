// The test inbox's secret: `.secrets/<env>/live-smoke/mailbox.json`, a JSON object
// `{ "provider": "agentmail", "inbox": "<address>", "apiKey": "<key>" }`. The key reads that one inbox's messages and
// nothing else. Read at run time, through one file handle (no symlink followed, and non-blocking so a FIFO can't hang
// the run; the checked file is the read one), and refused unless it is a regular file of this user at mode 0600 in a
// folder of this user that no one else can write to. No error ever holds the file's contents.
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface MailboxSecret {
  provider: 'agentmail';
  inbox: string;
  apiKey: string;
}

/** Where an env's inbox secret lives, from the repo root. */
export const mailboxPath = (repoRoot: string, env: string): string => join(repoRoot, '.secrets', env, 'live-smoke', 'mailbox.json');

export class MailboxFileError extends Error {
  override readonly name = 'MailboxFileError';
}

export const MAX_SECRET_BYTES = 4096;
const ADDRESS = /^[^\s@<>"]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/iu;

/** Test seams: the user the file and its folder must belong to (default: this process's). */
export interface ReadOptions {
  uid?: number;
  dirUid?: number;
}

/** Reads and checks the secret. Throws a MailboxFileError whose message names the problem, never a value. */
export async function readMailboxSecret(path: string, opts: ReadOptions = {}): Promise<MailboxSecret> {
  const uid = opts.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  const dirUid = opts.dirUid ?? uid;
  let dir;
  try {
    dir = await lstat(dirname(path));
  } catch {
    throw new MailboxFileError('the inbox secret file’s folder is missing');
  }
  if (!dir.isDirectory()) throw new MailboxFileError('the inbox secret file’s folder is not a folder');
  if (dirUid !== undefined && dir.uid !== dirUid) throw new MailboxFileError('the inbox secret file’s folder must belong to this user');
  if ((dir.mode & 0o022) !== 0) throw new MailboxFileError('the inbox secret file’s folder must not be writable by group or others');

  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new MailboxFileError('the inbox secret file is missing');
    if (code === 'ELOOP' || code === 'EMLINK') throw new MailboxFileError('the inbox secret file is a symlink; it must be a regular file');
    throw new MailboxFileError(`the inbox secret file can't be opened (${code ?? 'error'})`);
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new MailboxFileError('the inbox secret path is not a regular file');
    const mode = st.mode & 0o777;
    if (mode !== 0o600) throw new MailboxFileError(`the inbox secret file must be mode 0600 (it is ${mode.toString(8).padStart(4, '0')})`);
    if (uid !== undefined && st.uid !== uid) throw new MailboxFileError('the inbox secret file must belong to this user');
    if (st.size > MAX_SECRET_BYTES) throw new MailboxFileError('the inbox secret file is too large');
    const raw = await handle.readFile({ encoding: 'utf8' });
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new MailboxFileError('the inbox secret file is not valid JSON');
    }
    return checkSecret(parsed);
  } finally {
    await handle.close();
  }
}

function checkSecret(v: unknown): MailboxSecret {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new MailboxFileError('the inbox secret file must hold a JSON object');
  const o = v as Record<string, unknown>;
  if (o.provider !== 'agentmail') throw new MailboxFileError('the inbox secret file must name provider "agentmail"');
  if (typeof o.inbox !== 'string' || !ADDRESS.test(o.inbox)) throw new MailboxFileError('the inbox secret file must hold the inbox address');
  if (typeof o.apiKey !== 'string' || o.apiKey.length < 16 || /\s/u.test(o.apiKey)) throw new MailboxFileError('the inbox secret file must hold the inbox key');
  return { provider: 'agentmail', inbox: o.inbox, apiKey: o.apiKey };
}
