// Redaction for everything the sign-in helper says: log lines and any error text it passes on. The inbox key, the
// inbox address and the code are replaced in their plain, URL-encoded and JSON-escaped forms, in any letter case, and
// any bearer token is cut whatever it holds. The helper's own lines are fixed words already; this is the second guard.

const MARK = '[redacted]';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** A redactor for the given secrets (each at least 4 characters; shorter ones are ignored). */
export function redactor(secrets: readonly (string | null | undefined)[]): (text: string) => string {
  const forms = new Set<string>();
  for (const s of secrets) {
    if (typeof s !== 'string' || s.length < 4) continue;
    for (const f of [s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1)]) forms.add(f);
  }
  const sorted = [...forms].sort((a, b) => b.length - a.length);
  const pattern = sorted.length > 0 ? new RegExp(sorted.map(escape).join('|'), 'giu') : null;
  return (text: string): string => {
    const t = text.replace(/Bearer\s+\S+/giu, `Bearer ${MARK}`);
    return pattern ? t.replace(pattern, MARK) : t;
  };
}

/**
 * A short, redacted one-line description of a caught error. Any 6-digit run is cut too: an error can come before the
 * helper knows the code (so before the redactor holds it), and nothing in a page error needs one.
 */
export function describeError(e: unknown, redact: (t: string) => string): string {
  const raw = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return redact(raw).replace(/(?<!\d)\d{6}(?!\d)/gu, MARK).replace(/\s+/gu, ' ').slice(0, 200);
}
