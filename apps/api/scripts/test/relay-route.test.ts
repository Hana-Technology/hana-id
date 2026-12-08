// D984: the login relay's fixed route and id header are named twice, by the API (origins.ts, login-relay.ts; the Worker
// doesn't import core's root) and by core (relay.ts, which the vault and the auth pages use). They must agree, or the
// pages would call a route the API doesn't answer.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Read as text, as relayed-tokens.test.ts does: these modules don't load here (workerd, or core's DOM types).
const src = (name: string): string => readFileSync(join(import.meta.dirname, '..', '..', 'src', name), 'utf8');
const core = readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'core', 'src', 'relay.ts'), 'utf8');
const constant = (source: string, name: string): string | undefined => new RegExp(`export const ${name} = '([^']*)';`, 'u').exec(source)?.[1];

describe('the login relay route, as the API and core name it', () => {
  it('the fixed path and the id header agree', () => {
    expect(constant(core, 'LOGIN_RELAY_PATH')).toBe('/v1/login-relay');
    expect(constant(core, 'RELAY_ID_HEADER')).toBe('x-hana-relay-id');
    expect(constant(src('login-relay.ts'), 'LOGIN_RELAY_ENDPOINT')).toBe(constant(core, 'LOGIN_RELAY_PATH'));
    expect(constant(src('origins.ts'), 'RELAY_ID_HEADER')).toBe(constant(core, 'RELAY_ID_HEADER'));
  });
});
