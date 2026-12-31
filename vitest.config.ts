// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __TH_TEST__: 'true',
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 30000,
  },
});
