// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * B-01・B-09（テスト計画 v1.2 6.7）。テストビルド（regtest を選べる）を `file://` で開き、
 * B-01 and B-09 (test plan v1.2 6.7). Opens the test build (where regtest can be selected) via `file://` and
 * ローカルの bitcoind（regtest）＋ RegtestShim（http://127.0.0.1:<port>/api）を相手に画面を操作する。
 * drives the UI against a local bitcoind (regtest) + RegtestShim (http://127.0.0.1:<port>/api).
 * bitcoind が見つからなければスキップする（TH_BITCOIN_DIR）。
 * Skipped if bitcoind is not found (TH_BITCOIN_DIR).
 */
import { test, expect, Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RegtestNode, availableMatrix } from '../harness/regtest/node';
import { RegtestShim } from '../harness/backend/RegtestShim';
import { ROOT } from './helpers';

// Node 側（RegtestShim）で bcrt アドレスを扱うため、テスト用の分岐を有効にする（vitest の define と同じ）
// Enable the test-only branches so that bcrt addresses can be handled on the Node side (RegtestShim) (same as vitest's define)
(globalThis as any).__TH_TEST__ = true;

const TEST_URL = pathToFileURL(resolve(ROOT, 'dist/takara-hako.test.html')).href;
const spec = availableMatrix().find((n) => n.label === 'N-A') ?? availableMatrix()[0];

test.describe.configure({ mode: 'serial' });
test.skip(!spec || !existsSync(resolve(ROOT, 'dist/takara-hako.test.html')), 'bitcoind またはテストビルドがない');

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

async function useRegtest(page: Page, prefix: 'seal' | 'rec') {
  if (prefix === 'rec') await page.locator('#rec-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.fill(`#${prefix}-endpoint`, endpoint);
  await page.setChecked(`#${prefix}-endpoint-defaults`, false);
  await page.selectOption(`#${prefix}-network`, 'regtest');
}

/** 画面で封印を最後まで進め、24 単語・Root TXID・ファンディングアドレスを返す */
/** Carry sealing through to the end in the UI and return the 24 words, Root TXID and funding address */
async function sealInUi(page: Page, body: string) {
  await page.goto(TEST_URL);
  await expect(page.locator('#test-banner')).toBeVisible();
  await page.fill('#seal-text', body);
  await useRegtest(page, 'seal');
  await page.fill('#seal-rate', '1');
  await page.click('#btn-generate');
  await expect(page.locator('#words-box .w')).toHaveCount(24);
  const words = (await page.locator('#words-box .w').allTextContents()).join(' ');
  await page.fill('#words-retype', words);
  await page.click('#btn-confirm-words');
  await expect(page.locator('#step-fund')).toBeVisible();
  const address = (await page.textContent('#fund-address'))!.trim();
  expect(address).toMatch(/^bcrt1q/);
  const required = Number(/必要入金額 (\d+) sats/.exec((await page.textContent('#quote'))!)![1]);

  // 未承認の入金は数えない → 1 承認後に署名できる
  // Unconfirmed funding is not counted → can sign after 1 confirmation
  await node.fund(address, required, false);
  await page.click('#btn-check-fund');
  await expect(page.locator('#fund-status')).toContainText('入金不足', { timeout: 30_000 });
  await node.mine(1);
  await page.click('#btn-check-fund');
  await expect(page.locator('#step-backup')).toBeVisible();

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  const thtxs = readFileSync(await dl.path(), 'utf-8');
  await page.check('#chk-saved');
  await page.click('#btn-broadcast');
  await expect(page.locator('#broadcast-status')).toContainText('送信完了');
  const rootTxid = (await page.textContent('#root-txid'))!.trim();
  return { words, rootTxid, address, thtxs };
}

test('B-01 file:// のテストビルドで封印 → 復元の一巡（regtest）', async ({ page }) => {
  const BODY = 'B-01 regtest 一巡';
  const s = await sealInUi(page, BODY);
  expect(await node.rpc('getrawmempool')).toContain(s.rootTxid);

  await page.click('#btn-confirmations');
  await expect(page.locator('#done-status')).toContainText('承認数 0');
  await node.mine(6);
  await page.click('#btn-confirmations');
  await expect(page.locator('#done-status')).toContainText('封印完了（6 承認）');
  const h = Number(/最初の承認ブロック高 (\d+)/.exec((await page.textContent('#done-status'))!)![1]);

  expect(h).toBeGreaterThan(0);
  // 封印証明書（PDF）
  // Seal certificate (PDF)
  const [pdfDl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-certificate')]);
  expect(readFileSync(await pdfDl.path()).subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');

  // 24 単語のみで復元
  // Recover with the 24 words alone
  await page.fill('#rec-words', s.words);
  await useRegtest(page, 'rec');
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('復元に成功しました（regtest');
  await expect(page.locator('#rec-text')).toHaveText(BODY);
});

test('B-09 ページ上限に到達した画面の選択肢（続ける・中止）', async ({ page }) => {
  test.setTimeout(600_000);
  const BODY = 'B-09 ページ上限';
  const s = await sealInUi(page, BODY);
  await node.mine(1);
  // 封印の後に確認済みの入金を 1,050 件（既定の 40 ページ ≒ 1,000 件を超える量。ページングは 1 ページ 25 件以上のときだけ続く）
  // After sealing, 1,050 confirmed deposits (more than the default 40 pages ≈ 1,000; paging continues only while a page has 25 or more)
  for (let i = 0; i < 1050; i++) {
    await node.rpc('sendtoaddress', [s.address, 0.00001], 'miner');
    if (i % 20 === 19) await node.mine(1);
  }
  await node.mine(1);
  {
    const recover = async () => {
      await page.fill('#rec-words', s.words);
      await useRegtest(page, 'rec');
      await page.click('#btn-recover');
      await expect(page.locator('#rec-pagelimit')).toBeVisible();
      await expect(page.locator('#rec-status')).toContainText('ページ上限に達しました（regtest: 40 ページ');
    };

    // ① 中止
    // ① Stop
    await recover();
    await page.click('#btn-pl-abort');
    await expect(page.locator('#rec-pagelimit')).toBeHidden();
    await expect(page.locator('#rec-status')).toHaveText('中止しました。');

    // ② さらに 40 ページ続ける
    // ② Continue for another 40 pages
    await recover();
    await page.click('#btn-pl-continue');
    await expect(page.locator('#rec-status')).toContainText('復元に成功しました');
    await expect(page.locator('#rec-text')).toHaveText(BODY);
  }
});
