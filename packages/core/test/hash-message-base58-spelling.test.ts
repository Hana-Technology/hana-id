// isBase58HashText's spelling check (D1147's base58 follow-up): the text must spell its 32 bytes back exactly. The
// real decoder (@scure/base) is strict, so every text it accepts already does; here a lenient decoder stands in (one
// that, say, ignores a stray leading "1"), and the check still refuses what it decodes from a non-canonical spelling.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@scure/base', async (importOriginal) => {
  const real = await importOriginal<typeof import('@scure/base')>();
  const lenient = { ...real.base58, decode: (t: string) => real.base58.decode(t.startsWith('1') && t.length > 32 ? t.replace(/^1+/u, '') : t) };
  return { ...real, base58: lenient };
});

const { isBase58HashText } = await import('../src/decode/message.ts');
const { base58 } = await import('@scure/base');

describe('isBase58HashText: the text must spell its bytes back', () => {
  const value = new Uint8Array(32).fill(0xff);
  const canonical = base58.encode(value);

  it('the canonical spelling is a hash', () => {
    expect(canonical.startsWith('1')).toBe(false);
    expect(isBase58HashText(canonical)).toBe(true);
  });

  it('a spelling a lenient decoder reads as the same 32 bytes, but that doesn’t spell them, is not', () => {
    expect(base58.decode(`11${canonical}`)).toHaveLength(32);
    expect(isBase58HashText(`11${canonical}`)).toBe(false);
  });
});
