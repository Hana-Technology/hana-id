// vitest's defaults, plus one retry for a failing test under `pnpm verify` only (D985, scripts/vitest-retry.mjs).
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';
import { NETWORK_GUARD } from '../../scripts/vitest-network.mjs';

export default defineConfig({ test: { ...verifyRetry(), setupFiles: [NETWORK_GUARD] } });
