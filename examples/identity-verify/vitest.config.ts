import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';

export default defineConfig({ test: { ...verifyRetry(), include: ['test/**/*.test.ts'], environment: 'node' } });
