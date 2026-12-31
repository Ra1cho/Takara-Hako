// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * B-08: V-01 の固定ベクタ（HKDF 32B ゼロ salt を含む）を、各ブラウザエンジンで計算して一致を確かめる。
 * B-08: computes the fixed V-01 vectors (including HKDF with a 32B zero salt) in each browser engine and checks that they match.
 * 計算用のコードは esbuild で束ね、`file://` で開いた本番 HTML（CSP は inline script を許可）に注入する。
 * The computation code is bundled with esbuild and injected into the production HTML opened via `file://` (the CSP allows inline scripts).
 */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { instrument, PROD_URL, ROOT } from './helpers';

const data = JSON.parse(readFileSync(resolve(ROOT, 'test/vectors/boundary_vectors_v1.json'), 'utf-8'));
let bundle = '';

test.beforeAll(async () => {
  const r = await build({
    entryPoints: [resolve(ROOT, 'test/e2e/browser_vectors_entry.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    // regtest のベクタ（B05）も計算するため、テスト用の分岐を有効にする（本番ビルドとは別物）
    // Enable the test-only branches to also compute the regtest vector (B05) (separate from the production build)
    define: { __TH_TEST__: 'true' },
    logLevel: 'error',
  });
  bundle = r.outputFiles[0].text;
});

test('B-08 V-01 ベクタと HKDF ゼロ salt がこのエンジンで一致する', async ({ page }) => {
  const mon = await instrument(page);
  await page.goto(PROD_URL);
  await page.addScriptTag({ content: bundle });

  for (const h of data.hkdf_zero_salt_vectors) {
    const got = await page.evaluate((ikm) => (globalThis as any).__thB08.webCryptoHkdf(ikm), h.ikm_hex);
    expect(got, `HKDF ${h.ikm_hex.slice(0, 8)}`).toBe(h.okm_hex);
  }
  for (const v of data.vectors) {
    const got = await page.evaluate((vec) => (globalThis as any).__thB08.computeVector(vec), v);
    for (const [k, want] of Object.entries(v.expected)) {
      expect((got as any)[k], `${v.id}.${k}`).toEqual(want);
    }
  }
  expect(mon.requests).toEqual([]);
});
