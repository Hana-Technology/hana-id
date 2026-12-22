// Redaction for everything the sign-in helper says: the lines it logs and the line it returns. Each secret (the inbox
// key, the inbox address and its local part, the code) is matched character by character in any letter case, each
// character as itself, percent-encoded or as an HTML character reference, with any whitespace or escaped line break
// between characters (a key split across a line). Any bearer token is cut whatever it holds. The helper's own lines
// are fixed words already; this is the second guard.

const MARK = '[redacted]';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const NAMED: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

/** One character in every form it can take in text: itself, `%HH`, `&#D;`, `&#xH;`, its named reference. */
function charPattern(ch: string): string {
  const cp = ch.codePointAt(0)!;
  const alts = [escape(ch), `&#0*${cp};`, `&#x0*${cp.toString(16)};`];
  for (const b of new TextEncoder().encode(ch)) alts.push(`%${b.toString(16).padStart(2, '0')}`);
  if (NAMED[ch]) alts.push(escape(NAMED[ch]));
  return `(?:${alts.join('|')})`;
}

/** Between two characters: nothing, whitespace, or an escaped line break (`\n` as two characters). */
const GAP = String.raw`(?:\s|\\[nrt])*`;

/** A redactor for the given secrets (each at least 4 characters; shorter ones are ignored). */
export function redactor(secrets: readonly (string | null | undefined)[]): (text: string) => string {
  const uniq = [...new Set(secrets.filter((s): s is string => typeof s === 'string' && s.length >= 4))].sort((a, b) => b.length - a.length);
  const pattern = uniq.length > 0 ? new RegExp(uniq.map((s) => [...s].map(charPattern).join(GAP)).join('|'), 'giu') : null;
  return (text: string): string => {
    const t = text.replace(/Bearer\s+\S+/giu, `Bearer ${MARK}`);
    return pattern ? t.replace(pattern, MARK) : t;
  };
}

/**
 * A caught error as one line. Any 6-digit run is cut here already: an error can come before the helper knows the
 * code, and nothing in a page error needs one. The caller redacts the rest and cuts the length after redaction.
 */
export function describeError(e: unknown): string {
  const raw = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return raw.replace(/(?<!\d)\d{6}(?!\d)/gu, MARK).replace(/\s+/gu, ' ');
}
