// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { defineConfig } from 'vitest/config';

/** B 系の Firefox 版（WebDriver BiDi で標準 Firefox を操作）。G1 には含めない */
/** Firefox version of group B (drives the standard Firefox via WebDriver BiDi). Not included in G1 */
export default defineConfig({
  define: { __TH_TEST__: 'true' },
  test: {
    environment: 'node',
    include: ['test/e2e/firefox/**/*.firefox.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
