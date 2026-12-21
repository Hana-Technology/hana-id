// A suite of one test that catches a refused fetch (scripts/test/vitest-network.test.ts runs it): the guard's
// afterEach must still fail it.
import { defineConfig } from 'vitest/config';
import { NETWORK_GUARD } from '../../../vitest-network.mjs';

export default defineConfig({ test: { setupFiles: [NETWORK_GUARD], include: ['swallowed.check.mjs'] } });
