import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

export default defineConfig({ test: { ...verifyRetry(), setupFiles: [NETWORK_GUARD], include: ['test/**/*.test.ts'], environment: 'node' } });
