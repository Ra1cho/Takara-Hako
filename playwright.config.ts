// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { defineConfig, devices } from '@playwright/test';

/**
 * B 系（ブラウザ E2E、テスト計画 v1.2 6.7）。先に `npm run build` で dist/takara-hako.html を作ること
 * Group B (browser E2E, test plan v1.2 6.7). Run `npm run build` first to create dist/takara-hako.html
 * （`npm run test:e2e` はビルドしてから実行する）。
 * (`npm run test:e2e` builds before running).
 */
/**
 * Playwright 版 Firefox の置き場所の上書き（任意）。一部の Windows 10 では、%LOCALAPPDATA% の下（Temp を除く）に
 * Optional override for the location of Playwright's Firefox. On some Windows 10 machines, a Firefox placed under %LOCALAPPDATA% (excluding Temp)
 * 置いた Firefox が「サイドバイサイド構成が正しくない（mozglue）」で起動しない。同じファイルを D: などへ写すと起動する。
 * fails to start with "side-by-side configuration is incorrect (mozglue)". Copying the same files to D: or similar makes it start.
 * 例: $env:TH_PW_FIREFOX = 'D:\path\to\firefox\firefox.exe'
 * Example: $env:TH_PW_FIREFOX = 'D:\path\to\firefox\firefox.exe'
 */
const firefoxExe = process.env.TH_PW_FIREFOX;

export default defineConfig({
  testDir: 'test/e2e',
  testMatch: /.*\.spec\.ts$/,
  timeout: 120_000,
  fullyParallel: true,
  reporter: [['list'], ['json', { outputFile: 'test/reports/e2e-results.json' }]],
  // 一般公開版はブラウザの言語で日本語・英語を選ぶ（DRAFT 8.3 7.9）。既存の試験は日本語の文言を見るため、
  // The public edition chooses Japanese or English from the browser language (DRAFT 8.3 7.9). Existing tests check Japanese text, so
  // ブラウザの言語を日本語に固定する。英語の試験（public-en.spec.ts）は test.use で en-US にする
  // the browser language is fixed to Japanese. The English tests (public-en.spec.ts) switch to en-US with test.use
  use: { trace: 'off', acceptDownloads: true, locale: 'ja-JP' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'], ...(firefoxExe ? { launchOptions: { executablePath: firefoxExe } } : {}) },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
