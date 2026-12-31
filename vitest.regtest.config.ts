// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { defineConfig } from 'vitest/config';

/** R 系（regtest）。bitcoind を起動するため G1 とは分け、ファイルも順番に 1 つずつ実行する */
/** Group R (regtest). It starts bitcoind, so it is kept separate from G1, and files are also run one at a time in order */
export default defineConfig({
  define: {
    __TH_TEST__: 'true',
  },
  test: {
    environment: 'node',
    include: ['test/regtest/**/*.regtest.ts'],
    testTimeout: 300_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
