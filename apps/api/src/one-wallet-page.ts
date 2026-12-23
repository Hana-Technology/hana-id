// One wallet per person: which rows of the wallet directory still have to go to the email issuer. One text for the
// hourly job, which sends them (one-wallet-job.ts), and for the staff command that may not turn the check on while old
// ones are left (scripts/lib/admin-one-wallet.ts). Plain text without imports, so both can load it.

/** SQL expressions (a parameter or a quoted value) for the last row sent, and for the time the rows must be older than. */
export interface DuePlace {
  at: string;
  scopeId: string;
  identityKey: string;
  before: string;
}

/**
 * The directory's sign-ins after the place, by the time each began to open a wallet (`at`): when it was first seen, or
 * for a link that had to wait, when it took effect. A waiting link's row says `pending` until somebody signs in again,
 * so its own time decides, not its status. A row without a `sub` can't be sent: nobody has signed in with it.
 */
export const dueSignIns = (p: DuePlace): string => `SELECT scope_id, identity_key, provider, sub, first_seen_at, at FROM (
  SELECT scope_id, identity_key, provider, sub, first_seen_at, MAX(first_seen_at, COALESCE(effective_at, 0)) AS at FROM end_user_identities
   WHERE (first_seen_at >= ${p.at} OR effective_at >= ${p.at}) AND provider IN ('google', 'email') AND sub IS NOT NULL AND (status = 'active' OR (status = 'pending' AND effective_at IS NOT NULL)))
 WHERE at < ${p.before} AND (at, scope_id, identity_key) > (${p.at}, ${p.scopeId}, ${p.identityKey})`;
