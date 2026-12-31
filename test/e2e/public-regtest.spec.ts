// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 一般公開版のテストビルド（dist/takara-hako-public.test.html）で、封印 → 取り出しの一巡を regtest で行う。
 * With the public edition's test build (dist/takara-hako-public.test.html), run one round of seal → open on regtest.
 * ローカルの bitcoind（regtest）＋ RegtestShim を相手にする。bitcoind が見つからなければスキップする（TH_BITCOIN_DIR）。
 * Works against a local bitcoind (regtest) + RegtestShim. Skipped if bitcoind is not found (TH_BITCOIN_DIR).
 */
import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RegtestNode, availableMatrix } from '../harness/regtest/node';
import { RegtestShim } from '../harness/backend/RegtestShim';
import { ROOT } from './helpers';

(globalThis as any).__TH_TEST__ = true;

const TEST_HTML = resolve(ROOT, 'dist/takara-hako-public.test.html');
const spec = availableMatrix().find((n) => n.label === 'N-A') ?? availableMatrix()[0];

test.describe.configure({ mode: 'serial' });
test.skip(!spec || !existsSync(TEST_HTML), 'bitcoind または一般公開版のテストビルドがない');

let node: RegtestNode;
let shim: RegtestShim;
let endpoint = '';

test.beforeAll(async () => {
  node = new RegtestNode(spec!);
  await node.start();
  await node.ensureWallet();
  shim = new RegtestShim(node);
  endpoint = await shim.listen();
});
test.afterAll(async () => {
  await shim?.close();
  await node?.stop();
});

test('PU-R1 一般公開版テストビルドで封印（6 段階）→ 取り出し（3 段階）の一巡（regtest）', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(pathToFileURL(TEST_HTML).href);
  await expect(page.locator('#test-banner')).toBeVisible();
  const BODY = '一般公開版 regtest 一巡';
  await page.fill('#seal-text', BODY);
  await page.locator('#seal-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.selectOption('#seal-network-adv', 'regtest');
  await page.fill('#seal-endpoint', endpoint);
  await page.setChecked('#seal-endpoint-defaults', false);
  await page.fill('#seal-rate', '1');
  await page.click('#btn-generate');
  await expect(page.locator('#nowline b')).toContainText('ステップ 2 / 6');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());
  await page.click('#btn-words-written');
  for (let i = 0; i < 24; i++) await page.fill(`#retype-${i + 1}`, words[i]);
  await page.click('#btn-confirm-words');
  await expect(page.locator('#nowline b')).toContainText('ステップ 3 / 6');
  const address = (await page.textContent('#fund-address'))!.trim();
  expect(address).toMatch(/^bcrt1q/);
  await expect(page.locator('#fund-breakdown')).toContainText('予備');
  const m = /手数料 ([\d,]+) sats ＋ 予備 ([\d,]+) sats/.exec((await page.textContent('#fund-breakdown'))!)!;
  const required = Number(m[1].replace(/,/g, '')) + Number(m[2].replace(/,/g, ''));

  await node.fund(address, required, false);
  await page.click('#btn-check-fund');
  await expect(page.locator('#fund-status')).toContainText('1 回目の承認を待っています', { timeout: 30_000 });
  await node.mine(1);
  await page.click('#btn-check-fund');
  await expect(page.locator('#seal-4')).toBeVisible({ timeout: 30_000 });
  await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  await page.check('#chk-saved');
  await page.click('#btn-broadcast');
  await expect(page.locator('#seal-5')).toBeVisible({ timeout: 30_000 });
  const rootTxid = (await page.locator('#root-txid').textContent())!.trim();
  expect(await node.rpc('getrawmempool')).toContain(rootTxid);
  await node.mine(6);
  await page.click('#btn-check-conf');
  await expect(page.locator('#seal-6')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#nowline b')).toContainText('ステップ 6 / 6');

  await page.click('#mode-open');
  for (let i = 0; i < 24; i++) await page.fill(`#rec-w-${i + 1}`, words[i]);
  await page.locator('#rec-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.selectOption('#rec-network', 'regtest');
  await page.fill('#rec-endpoint', endpoint);
  await page.setChecked('#rec-endpoint-defaults', false);
  await page.click('#btn-recover');
  await expect(page.locator('#open-3')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#rec-text')).toHaveValue(BODY);
});
