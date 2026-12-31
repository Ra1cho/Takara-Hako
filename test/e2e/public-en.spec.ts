// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 一般公開版の英語の画面（DRAFT 8.3 7.9）の E2E。バックエンドは FakeEsplora（実網には出ない）。
 * E2E for the English UI of the public edition (DRAFT 8.3 7.9). The backend is FakeEsplora (never goes to a real network).
 * - 初期言語の判定（ブラウザの言語・?lang=）と、切り替えボタン
 * - Detection of the initial language (browser language, ?lang=) and the switch button
 * - 英語の画面で封印の通し（ステージ 1→6）と取り出し 1→3。各ステージで、見えている文字に日本語が残っていないこと
 * - A full seal run in the English UI (stages 1→6) and Open 1→3. At each stage, no Japanese remains in the visible text
 * - 封印の途中で言語を切り替えても、入力内容・ステージ・24 単語が保たれること
 * - Switching the language in the middle of sealing keeps the inputs, the stage and the 24 words
 * - 24 単語の印刷と、エラー文（A5）が英語で出ること
 * - Printing the 24 words and error messages (A5) appear in English
 * 既存の public.spec.ts は日本語（playwright.config.ts の locale: 'ja-JP'）のまま。
 * The existing public.spec.ts stays in Japanese (locale: 'ja-JP' in playwright.config.ts).
 */
import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FakeEsplora } from '../harness/backend/FakeEsplora';
import { FAKE_BASE, instrument, ROOT, spkHexForAddress, storageSnapshot } from './helpers';

const PUBLIC_URL = pathToFileURL(resolve(ROOT, 'dist/takara-hako-public.html')).href;

test.use({ locale: 'en-US' });

/** 見えている文字のうち、日本語を含むもの（言語の切り替えボタンの「日本語」は除く） */
/** Visible text that contains Japanese (excluding the label for Japanese on the language switch button) */
async function visibleJapanese(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    const JP = /[぀-ヿ一-鿿！-｠]/;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode())) {
      const el = n.parentElement;
      if (!el || el.closest('script,style,#btn-lang')) continue;
      if (el.getClientRects().length === 0) continue; // 見えていない
                                                      // Not visible
      const t = n.textContent ?? '';
      if (JP.test(t)) bad.push(`${el.id || el.tagName}: ${t.trim().slice(0, 80)}`);
    }
    for (const el of document.querySelectorAll<HTMLElement>('[placeholder],[aria-label]')) {
      if (el.closest('#btn-lang')) continue;
      for (const a of ['placeholder', 'aria-label']) {
        const v = el.getAttribute(a);
        if (v && JP.test(v)) bad.push(`${el.id || el.tagName}@${a}: ${v}`);
      }
    }
    return bad;
  });
}

async function expectNoJapanese(page: Page, where: string) {
  expect(await visibleJapanese(page), where).toEqual([]);
}

async function expectStage(page: Page, n: number, total: number, name: string) {
  await expect(page.locator('#nowline')).toContainText(`Now: step ${n} / ${total} "${name}"`);
  await expect(page.locator('#stages li.done')).toHaveCount(n - 1);
  await expect(page.locator('#stages li.now .sname')).toHaveText(name);
}

async function useFake(page: Page, prefix: 'seal' | 'rec') {
  await page.locator(`#${prefix}-advanced`).evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.fill(`#${prefix}-endpoint`, FAKE_BASE);
  await page.setChecked(`#${prefix}-endpoint-defaults`, false);
  if (prefix === 'rec') await page.selectOption('#rec-network', 'testnet4');
}

test('EN-01 初期言語：ブラウザが英語なら英語、?lang= が優先。切り替えボタンで日本語と英語を行き来できる', async ({ page }) => {
  await instrument(page);
  await page.goto(PUBLIC_URL);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('Takara-Hako 1.0');
  await expect(page.locator('#btn-lang')).toHaveText('日本語');
  await expect(page.locator('#mode-seal')).toHaveText('Seal');
  await expect(page.locator('#mode-open')).toHaveText('Open');
  await expect(page.locator('#btn-help')).toHaveText('Need help?');
  await expect(page.locator('#opt-test')).toContainText('Recommended for first-timers');
  await expectStage(page, 1, 6, 'Enter contents');
  await expect(page.locator('#nowline .pill')).toHaveText('Your turn');
  await expect(page.locator('#seal-bytes')).toHaveText('0 / 1,024 bytes');
  await expectNoJapanese(page, 'stage 1');

  // 「困ったとき」と取り出しの画面も英語
  // The "Need help" and Open screens are also in English
  await page.click('#btn-help');
  await expect(page.locator('#help-menu button')).toHaveText([/Check sealing status/, /Speed up confirmation/, /Get your reserve funds back/]);
  await expectNoJapanese(page, 'help menu');
  await page.keyboard.press('Escape');
  await page.click('#mode-open');
  await expectStage(page, 1, 3, 'Enter 24 words');
  await expect(page.locator('#rec-w-1')).toHaveAttribute('aria-label', 'Word 1');
  await expectNoJapanese(page, 'open 1');

  // 日本語へ切り替え → 英語へ戻す
  // Switch to Japanese → back to English
  await page.click('#btn-lang');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(page.locator('#btn-lang')).toHaveText('English');
  await expect(page.locator('#mode-open')).toHaveText('取り出す');
  await expect(page.locator('#nowline')).toContainText('いま：ステップ 1 / 3「24単語を入れる」');
  await expect(page.locator('#rec-w-1')).toHaveAttribute('aria-label', '1 番目の単語');
  await page.click('#btn-lang');
  await expect(page.locator('#mode-open')).toHaveText('Open');
  await expectNoJapanese(page, 'open 1 after switching back');

  // ?lang=ja はブラウザの言語より優先する。選んだ言語は保存しない
  // ?lang=ja takes precedence over the browser language. The chosen language is not saved
  await page.goto(`${PUBLIC_URL}?lang=ja`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(page.locator('#mode-seal')).toHaveText('封印する');
  await page.click('#btn-lang');
  await expect(page.locator('#mode-seal')).toHaveText('Seal');
  const store = await storageSnapshot(page);
  expect(store.local).toBe(0);
  expect(store.session).toBe(0);
  expect(store.cookie).toBe('');
});

test.describe('ブラウザの言語', () => {
  test.use({ locale: 'fr-FR' });
  test('EN-01b 日本語でも英語でもないブラウザでは英語', async ({ page }) => {
    await instrument(page);
    await page.goto(PUBLIC_URL);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('#mode-seal')).toHaveText('Seal');
  });
});

test('EN-02 英語の画面で封印の通し（ステージ 1→6）と取り出し 1→3。途中で言語を切り替えても作業は失われない', async ({ page }) => {
  test.setTimeout(180_000);
  const fake = new FakeEsplora({ network: 'testnet4' });
  const mon = await instrument(page, fake);
  await page.goto(PUBLIC_URL);

  const BODY = 'English sealing test';
  await page.fill('#seal-text', BODY);
  await expect(page.locator('#seal-bytes')).toHaveText(`${BODY.length} / 1,024 bytes`);
  await page.click('#opt-test');
  await useFake(page, 'seal');
  await expect(page.locator('#cost-tx')).toContainText('depends on the size of the contents');
  await page.click('#btn-generate');
  await expectStage(page, 2, 6, 'Write 24 words');
  await expect(page.locator('#words-show')).toContainText('Do not choose "Save as PDF"');
  await expectNoJapanese(page, 'stage 2 write');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());
  expect(words).toHaveLength(24);

  // ステージ 2 の途中で日本語に切り替えて戻しても、24 単語とステージ・入力は保たれる
  // Switching to Japanese and back in the middle of stage 2 keeps the 24 words, the stage and the inputs
  await page.click('#btn-words-written');
  for (let i = 0; i < 12; i++) await page.fill(`#retype-${i + 1}`, words[i]);
  await expect(page.locator('#retype-count')).toHaveText('12 / 24 words match');
  await page.click('#btn-lang');
  await expect(page.locator('#retype-count')).toHaveText('12 / 24 語 一致');
  await expect(page.locator('#nowline')).toContainText('いま：ステップ 2 / 6「24単語を書く」');
  await page.click('#btn-lang');
  await expect(page.locator('#retype-count')).toHaveText('12 / 24 words match');
  await expect(page.locator('#retype-12')).toHaveValue(words[11]);
  await expect(page.locator('#seal-text')).toHaveValue(BODY);
  await expect(page.locator('#seal-text')).toBeDisabled(); // A1 の固定も保たれる
                                                           // The A1 lock is also kept
  for (let i = 12; i < 24; i++) await page.fill(`#retype-${i + 1}`, i === 20 ? 'grav' : words[i]);
  await page.click('#btn-confirm-words');
  await expect(page.locator('#words-status')).toContainText('Some words do not match');
  await expectNoJapanese(page, 'stage 2 check (mismatch)');
  await page.fill('#retype-21', words[20]);
  await page.click('#btn-confirm-words');

  // ステージ 3：テスト用コインの入金
  // Stage 3: funding with test coins
  await expectStage(page, 3, 6, 'Deposit');
  await expect(page.locator('#fund-title')).toHaveText('3. Deposit test coins');
  await expect(page.locator('#faucet-list li')).toHaveCount(3);
  await expect(page.locator('#faucet-guide')).toContainText('Test coins have no value');
  await expect(page.locator('#fund-amount')).toContainText('tBTC');
  await expect(page.locator('#fund-status')).toContainText('Waiting for the test coins to arrive');
  await expectNoJapanese(page, 'stage 3');
  const address = (await page.textContent('#fund-address'))!.trim();
  const m = /fees ([\d,]+) sats \+ reserve ([\d,]+) sats/.exec((await page.textContent('#fund-breakdown'))!)!;
  const required = Number(m[1].replace(/,/g, '')) + Number(m[2].replace(/,/g, ''));
  fake.fund(spkHexForAddress(address), required + 1000, false);
  await page.click('#btn-check-fund');
  await expect(page.locator('#fund-status')).toContainText('Waiting for the first confirmation');
  await expect(page.locator('#nowline .pill')).toHaveText('Waiting');
  // ステージ 3 の途中の切り替え：状態表示も新しい言語で出る
  // Switching in the middle of stage 3: the status display also appears in the new language
  await page.click('#btn-lang');
  await expect(page.locator('#fund-status')).toContainText('1 回目の承認を待っています');
  await expect(page.locator('#fund-title')).toHaveText('3. テスト用コインを入金する');
  await page.click('#btn-lang');
  await expect(page.locator('#fund-status')).toContainText('Waiting for the first confirmation');
  await expectNoJapanese(page, 'stage 3 detected');

  fake.mine(1);
  await page.click('#btn-check-fund');
  await expectStage(page, 4, 6, 'Write');
  await expect(page.locator('#bc-lead')).toContainText('written in 1 write');
  await expect(page.locator('#bc-sub span').nth(1)).toHaveText('② Save backup');
  await expectNoJapanese(page, 'stage 4');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  const thtxs = readFileSync(await dl.path(), 'utf-8');
  expect(dl.suggestedFilename()).toMatch(/^takara-hako-[0-9a-f]{8}\.thtxs\.txt$/);
  await page.check('#chk-saved');
  await expect(page.locator('#bc-sub span').nth(1)).toHaveText('✓ Save backup');
  await page.click('#btn-broadcast');

  await expectStage(page, 5, 6, 'Wait to finalize');
  await expect(page.locator('#seal-5')).toContainText('sealing continues even if you close this page');
  await expect(page.locator('#conf-count')).toHaveText('0 / 6 confirmations');
  const rootTxid = (await page.locator('#root-txid').textContent())!.trim();
  expect(thtxs).toContain(`# root_txid=${rootTxid}`);
  fake.mine(3);
  await page.click('#btn-check-conf');
  await expect(page.locator('#conf-count')).toHaveText('3 / 6 confirmations');
  await expect(page.locator('#conf-remain')).toContainText('About 30 min left');
  await expect(page.locator('#nowline')).toContainText('3/6 confirmations');
  await expectNoJapanese(page, 'stage 5');
  const [pdf5] = await Promise.all([page.waitForEvent('download'), page.click('#btn-cert-5')]);
  expect(pdf5.suggestedFilename()).toBe(`takara-hako-certificate-${rootTxid.slice(0, 8)}.pdf`);
  await expect(page.locator('#conf-status')).toHaveText('Saved the sealing certificate (PDF). You can print it on A4.');

  fake.mine(3);
  await page.click('#btn-check-conf');
  await expectStage(page, 6, 6, 'Done');
  await expectNoJapanese(page, 'stage 6');
  await page.check('#chk-card');
  await page.click('#btn-close-done');
  await expectStage(page, 1, 6, 'Enter contents');
  await expect(page.locator('#seal-status')).toContainText('Finished.');

  // 取り出し
  // Open
  await page.click('#mode-open');
  for (let i = 0; i < 24; i++) await page.fill(`#rec-w-${i + 1}`, words[i]);
  await useFake(page, 'rec');
  await page.click('#btn-recover');
  await expectStage(page, 3, 3, 'Check contents');
  await expect(page.locator('#rec-found')).toContainText('Found.');
  await expect(page.locator('#rec-found')).toContainText('Practice (test network)');
  await expect(page.locator('#rec-text')).toHaveValue(BODY);
  await expectNoJapanese(page, 'open 3');
  await page.click('#btn-rec-done');
  await expectStage(page, 1, 3, 'Enter 24 words');

  expect(mon.requests.filter((r) => !r.allowed).map((r) => r.url)).toEqual([]);
});

test('EN-03 英語の画面では、24 単語の印刷の注意書きが英語。単語と注意書き以外は載せない', async ({ page }) => {
  await instrument(page);
  await page.addInitScript(() => {
    (window as any).__printed = [];
    window.print = () => {
      const el = document.getElementById('print-words');
      (window as any).__printed.push({ text: el ? el.textContent : null });
      setTimeout(() => window.dispatchEvent(new Event('afterprint')), 0);
    };
  });
  await page.goto(PUBLIC_URL);
  await page.click('#opt-test');
  await page.fill('#seal-text', 'print check');
  await page.click('#btn-generate');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());
  await page.click('#btn-print-words');
  await expect(page.locator('#print-words')).toHaveCount(0);
  const printed = await page.evaluate(() => (window as any).__printed as { text: string }[]);
  expect(printed).toHaveLength(1);
  for (const w of words) expect(printed[0].text).toContain(w);
  expect(printed[0].text).toContain('This paper is the only key.');
  expect(printed[0].text).not.toMatch(/[぀-ヿ一-鿿]/);
  let rest = printed[0].text;
  for (const w of words) rest = rest.replace(w, ' ');
  expect(rest).not.toMatch(/testnet4|mainnet|signet|tb1|bc1|Root|TXID|Format/);
  expect(printed[0].text).not.toContain('print check');
});

test('EN-04 英語の画面では、エンジンのエラーが英語の案内に置き換わる（A5）', async ({ page }) => {
  await instrument(page);
  await page.goto(PUBLIC_URL);
  await page.click('#mode-open');
  await page.fill('#rec-w-1', 'notaword');
  for (let i = 1; i < 24; i++) await page.fill(`#rec-w-${i + 1}`, 'abandon');
  await page.click('#btn-recover');
  await expect(page.locator('#rec-input-status')).toHaveText('Word 1 ("notaword") is not in the word list. Please check the spelling.');
  await page.fill('#rec-w-24', '');
  await page.click('#btn-recover');
  await expect(page.locator('#rec-input-status')).toContainText('24 words are needed');
  // 表示中のエラーも、言語を切り替えると新しい言語になる
  // An error being displayed also switches to the new language when the language is switched
  await page.click('#btn-lang');
  await expect(page.locator('#rec-input-status')).toContainText('24 単語が必要です');
  await page.click('#btn-lang');
  await expectNoJapanese(page, 'open 1 with error');
});
