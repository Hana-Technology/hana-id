// Piece 6-4 (docs/passkey-spec.md 6.3 E; D1028 question 6): how often this browser offers a passkey wallet its backup
// added later. At most once every 7 days, never again after "Don't ask again" (shown from the second time). The record is
// kept in the auth origin's localStorage under one key, for this browser (not per wallet): when the offer was last
// shown, how many times, and the choice. It holds no key, id, address or wallet name. Read by the sign-in window's
// passkey step (to close at once when the offer isn't due) and by the email step's follow-up mode (which shows it).

/** Piece 6-4 (D1028 question 6): the offer is shown at most once every 7 days per browser. */
export const BACKUP_OFFER_EVERY_MS = 7 * 24 * 3_600_000;
/** Piece 6-4: where this browser keeps when it last showed the offer, how often, and "Don't ask again" (authOrigin's localStorage). */
export const BACKUP_OFFER_KEY = 'hana.bk';

/** What this browser remembers of the offer: when it was last shown, how many times, and whether it may ask again. */
export interface BackupSeen {
  at: number;
  n: number;
  never: boolean;
}

/** The stored record, or none (unreadable or malformed counts as never shown: the offer is the safe side). */
export function readBackupSeen(storage: Storage | null): BackupSeen | null {
  try {
    const raw = storage?.getItem(BACKUP_OFFER_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as unknown;
    if (typeof v !== 'object' || v === null) return null;
    const o = v as Record<string, unknown>;
    if (!Number.isSafeInteger(o.at) || !Number.isSafeInteger(o.n) || (o.n as number) < 0 || typeof o.never !== 'boolean') return null;
    return { at: o.at as number, n: o.n as number, never: o.never };
  } catch {
    return null;
  }
}

/** Whether the offer may be shown now: never after "Don't ask again", at most once every BACKUP_OFFER_EVERY_MS. */
export function backupOfferDue(seen: BackupSeen | null, nowMs: number): boolean {
  if (!seen) return true;
  if (seen.never) return false;
  return nowMs - seen.at >= BACKUP_OFFER_EVERY_MS || nowMs < seen.at;
}
