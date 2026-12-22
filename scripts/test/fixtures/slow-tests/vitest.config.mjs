// A small suite whose tests wait a known part of their limits (scripts/test/vitest-slow.test.ts runs it), with the
// reporters every package's config gets.
import { defineConfig } from 'vitest/config';
import { verifyRetry } from '../../../vitest-retry.mjs';

export default defineConfig({ test: { ...verifyRetry(), include: ['*.check.mjs'], maxWorkers: 2 } });
