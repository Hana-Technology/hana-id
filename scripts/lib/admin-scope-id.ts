// A scope born with the email client: the client's name holds the scope's id ("email:<scope>"), and the contract gives
// the id only as it registers, so scope:register --email-only works it out first. Ids are handed out in order ("s1",
// "s2", … in base 36) and only a registration that succeeds takes one, so the next is the first that isn't registered.
// The contract refuses the client under any other id, and then nothing is registered: a guess that is out of date
// fails safely. This is about the id only; no path and no key is derived here.
import { emailClient } from '../../apps/email-issuer/src/client-proof.ts';
import type { NearRpc } from './near.ts';

type View = Pick<NearRpc, 'view'>;

const scopeAt = async (rpc: View, signer: string, scopeId: string): Promise<{ clients?: unknown } | null> => (await rpc.view<{ clients?: unknown } | null>(signer, 'get_scope', { scope_id: scopeId })) ?? null;

/** The id the contract gives the next scope it registers. A read that fails throws. */
export async function nextScopeId(rpc: View, signer: string): Promise<string> {
  const id = (n: number): string => `s${n.toString(36)}`;
  let free = 1;
  while (await scopeAt(rpc, signer, id(free))) free *= 2;
  let taken = Math.floor(free / 2);
  while (free - taken > 1) {
    const mid = Math.floor((free + taken) / 2);
    if (await scopeAt(rpc, signer, id(mid))) taken = mid;
    else free = mid;
  }
  return id(free);
}

const isEmailClientOf = (scopeId: string, clients: unknown): boolean => Array.isArray(clients) && clients.some((c) => JSON.stringify(c) === JSON.stringify(emailClient(scopeId)));

/** The scope id a registration's `clients` names in its email client, or null when it has none. */
export function namedScopeId(clients: unknown): string | null {
  if (!Array.isArray(clients)) return null;
  for (const c of clients) if (Array.isArray(c) && c[0] === 'email' && typeof c[1] === 'string') return c[1].replace(/^email:/u, '');
  return null;
}

/** The scope is registered with its email client (our registration went through, whatever failed after it). */
export async function bornWithEmail(rpc: View, signer: string, scopeId: string): Promise<boolean> {
  return isEmailClientOf(scopeId, (await scopeAt(rpc, signer, scopeId))?.clients);
}

export const staleScopeLine = (named: string, next: string): string => `This registration names scope ${named}, but the next scope is now ${next}: another scope was registered first. It can't go through, and registers nothing.`;
export const RUN_REGISTER_AGAIN = 'Run scope:register --email-only again: it names the new id.';
