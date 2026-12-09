// D979: a cheap look at a token's shape, nothing verified: only whether a request warms the request-independent views.
import { providerForIssuer } from '@hana-id/oidc';
import { base64UrlDecode } from './bytes.ts';
import { GOOGLE_PROVIDER } from './issuer-keys.ts';

/**
 * D979: whether `jwt` looks like a JWT whose header names a key (`kid`), and whether its unverified `iss` is Google's.
 * Nothing here is trusted: it only decides whether login() and the wallet lookup warm the request-independent views early. Null for
 * anything else (no request reads anything early).
 */
export function jwtShape(jwt: string): { google: boolean } | null {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0]!))) as unknown;
    if (!header || typeof header !== 'object' || typeof (header as { kid?: unknown }).kid !== 'string' || (header as { kid: string }).kid === '') return null;
    let iss: unknown = null;
    try {
      iss = (JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1]!))) as { iss?: unknown } | null)?.iss;
    } catch {
      iss = null;
    }
    return { google: typeof iss === 'string' && providerForIssuer(iss) === GOOGLE_PROVIDER };
  } catch {
    return null;
  }
}
