// vitest's defaults (this package needs nothing else), plus one retry for a failing test under `pnpm verify` only
// (D985, scripts/vitest-retry.mjs): nothing otherwise.
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../scripts/vitest-retry.mjs';

export default defineConfig({ test: { ...verifyRetry() } });
