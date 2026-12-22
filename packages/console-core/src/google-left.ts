// Whether an at-once change to a scope leaves its apps a Google sign-in. An app needs one even if its users only see
// email: without it GET /v1/app answers `409 no_google_client` and nobody can sign in. The partner console warns with
// this before removing a client or turning shared login off (a warning, never a block). Pure; its own subpath so the
// console's SPA takes it without the rest of console-core.

/** The warning, wherever such a change is about to be made. */
export const STOPS_ALL_SIGN_IN = 'This stops all sign-in, email too.';

export interface GoogleRoutes {
  allowShared: boolean;
  clients: readonly { provider: string; aud: string }[];
}

/** The two at-once changes that can take Google away. */
export type GoogleRemoval = { method: 'disable_shared_login' } | { method: 'remove_client'; provider: string; aud: string };

/** Whether a Google client of the scope's own, or shared login, is left once `change` is made. */
export function googleLeft(scope: GoogleRoutes, change: GoogleRemoval): boolean {
  if (scope.allowShared && change.method !== 'disable_shared_login') return true;
  return scope.clients.some((c) => c.provider === 'google' && !(change.method === 'remove_client' && change.provider === 'google' && c.aud === change.aud));
}
