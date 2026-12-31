// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * B-02〜B-07（テスト計画 v1.2 6.7）。本番ビルドの単一 HTML を `file://` で開いて実行する。
 * B-02 to B-07 (test plan v1.2 6.7). Opens the single production HTML via `file://` and runs the tests.
 * バックエンドは FakeEsplora（実網には出ない）。B-01・B-09 は regtest が必要なため R 系と一緒に扱う。
 * The backend is FakeEsplora (never goes to a real network). B-01 and B-09 need regtest, so they are handled together with group R.
 */
import { test, expect, Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { FakeEsplora } from '../harness/backend/FakeEsplora';
import { words24ToEntropy32 } from '../../src/crypto/mnemonic';
import { deriveFundingKey } from '../../src/crypto/vault';
import { bytesToHex } from '../../src/chain/verify';
import { instrument, PROD_URL, PROD_HTML, spkHexForAddress, storageSnapshot, useFakeEndpoint, Monitor } from './helpers';
import { invalidUtf8Container, makeThtxsFixture, sealIntoFake, textContainer } from './fixtures';

const ENT_A = '3ec77b133b6699e8a8c4f9ff72d02297ff3e7c6776c7091b6d6970eea532a2b8';
const ENT_B = '4df4bb909419411c5d4cb52996bf9f52ea26690ccb716e395287317cf4fa97e5';
const SALT = '00112233445566778899aabbccddeeff';

async function setFile(page: Page, selector: string, name: string, content: string | Uint8Array) {
  await page.setInputFiles(selector, { name, mimeType: 'text/plain', buffer: Buffer.from(content) });
}

/** 画面上の 24 単語欄を、利用者が範囲選択したときと同じ方法で文字列にする */
/** Turn the 24-word field on screen into a string the same way as when the user selects a range */
async function selectedWordsText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const box = document.getElementById('words-box')!;
    const r = document.createRange();
    r.selectNodeContents(box);
    const s = getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
    const t = s.toString();
    s.removeAllRanges();
    return t;
  });
}

function secretsLeakCheck(mon: Monitor, secrets: string[]) {
  const forms = secrets.flatMap((s) => [s, encodeURIComponent(s), s.replace(/ /g, '+'), s.replace(/ /g, '')]);
  for (const r of mon.requests) {
    const hay = [r.url, JSON.stringify(r.headers), r.body].join('\n').toLowerCase();
    for (const f of forms) expect(hay, `request ${r.method} ${r.url} に秘密が含まれる`).not.toContain(f.toLowerCase());
  }
  const con = mon.console.join('\n').toLowerCase();
  for (const f of forms) expect(con, 'コンソールに秘密が出ている').not.toContain(f.toLowerCase());
}

/** 印刷用の文字列から 24 単語を順に取り除く（単語以外に余計な情報がないかを調べるため） */
/** Remove the 24 words in order from the print text (to check that there is no extra information besides the words) */
function withoutWords(text: string, words: string[]): string {
  let rest = text;
  for (const w of words) rest = rest.replace(w, ' ');
  return rest;
}

test('B-03 起動時の通信が 0 件で、CSP が設定されている', async ({ page }) => {
  const mon = await instrument(page);
  await page.goto(PROD_URL);
  await page.waitForLoadState('load');
  await page.waitForTimeout(500);
  expect(mon.requests).toEqual([]);
  const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content');
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain('connect-src https:');
  // 外部のフォント・スクリプト・画像を参照していない
  // Does not reference external fonts, scripts or images
  const html = readFileSync(PROD_HTML, 'utf-8');
  expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)=["']https?:/i);
});

test('B-02 復元欄は 24 単語だけ（Root TXID・ファイル・ブロック高の欄がない）。ネットワークは自動で順に探す', async ({ page }) => {
  const fx = await makeThtxsFixture({ entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('x') });
  const mon = await instrument(page);
  await page.goto(PROD_URL);
  for (const id of ['#rec-root', '#rec-height', '#rec-file', '#btn-pl-root', '#btn-pl-height', '#btn-print-card', '#print-card']) {
    await expect(page.locator(id)).toHaveCount(0);
  }
  await expect(page.locator('#rec-network')).toHaveValue('auto');
  await expect(page.locator('#rec-network')).toBeHidden(); // 詳細設定の中
                                                           // Inside the advanced settings
  await page.fill('#rec-words', fx.words);
  await page.click('#btn-recover');
  // 既定の接続先はすべて遮断しているので「探しきれませんでした」になる（1.0.1。「見つからない」とは言わない）。mainnet → testnet4 → signet の順に探したことを確かめる
  // All default endpoints are blocked, so the search is reported as not completed (1.0.1; it does not say "not found"). Check that it searched in the order mainnet → testnet4 → signet
  const st = page.locator('#rec-status');
  // 遮断された接続先は再試行してから次へ進むので、3 つ分の時間がかかる
  // Blocked endpoints are retried before moving on, so it takes the time of three
  await expect(st).toContainText('探しきれませんでした', { timeout: 60_000 });
  await expect(st).toContainText('原因は断定できません');
  await expect(st).toContainText('接続できなかったネットワーク: mainnet');
  // ENT_A の先頭 0x3e は 1.0 の識別子ではないので、案内のうえ 1.0 の方法で探す
  // The leading 0x3e of ENT_A is not a 1.0 identifier, so after showing guidance it searches the 1.0 way
  await expect(st).toContainText('新しい版の宝箱で作られた可能性があります');
  const order = mon.requests.map((r) => (/testnet4/.test(r.url) ? 'testnet4' : /signet/.test(r.url) ? 'signet' : 'mainnet'));
  const firsts = order.filter((n, i) => order.indexOf(n) === i);
  expect(firsts).toEqual(['mainnet', 'testnet4', 'signet']);
  secretsLeakCheck(mon, [fx.words, fx.entropyHex, fx.fundingSecretHex]);
});

test('B-02b 自動判定のまま接続先を指定すると、ネットワークを選ぶよう促す', async ({ page }) => {
  const fx = await makeThtxsFixture({ entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('x') });
  const mon = await instrument(page);
  await page.goto(PROD_URL);
  await page.fill('#rec-words', fx.words);
  await page.locator('#rec-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.fill('#rec-endpoint', 'https://fake.testnet4.local/api');
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('ネットワークも選んでください');
  expect(mon.requests).toEqual([]);
});

test('B-07 警告付きの復元でも「生バイトを保存」が使える（24 単語のみ）', async ({ page }) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  const fx = await sealIntoFake(fake, { entropyHex: ENT_A, saltHex: SALT, containerBytes: invalidUtf8Container() });
  await instrument(page, fake);
  await page.goto(PROD_URL);
  await page.fill('#rec-words', fx.words);
  await useFakeEndpoint(page, 'rec');
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('復元に成功しました');
  await expect(page.locator('#rec-warnings')).toContainText('not valid UTF-8');
  const raw = page.locator('#btn-save-raw');
  await expect(raw).toBeVisible();
  await expect(raw).toBeEnabled();
  const [dl] = await Promise.all([page.waitForEvent('download'), raw.click()]);
  const bytes = readFileSync(await dl.path());
  // 生バイト = 復号結果そのもの（コンテナ全体）
  // Raw bytes = the decryption result itself (the whole container)
  expect(Buffer.from(bytes).toString('hex')).toBe('0100fffe41');
});

test('B-06 別の 24 単語では見つからず、文言が原因を断定しない', async ({ page }) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  await sealIntoFake(fake, { entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('x') });
  const other = await makeThtxsFixture({ entropyHex: ENT_B, saltHex: SALT, containerBytes: textContainer('y') });
  await instrument(page, fake);
  await page.goto(PROD_URL);
  await page.fill('#rec-words', other.words); // 別の封印の単語
                                              // Words from a different seal
  await useFakeEndpoint(page, 'rec');
  await page.click('#btn-recover');
  const st = page.locator('#rec-status');
  await expect(st).toContainText('見つかりませんでした');
  await expect(st).toContainText('原因は断定できません');
  await expect(page.locator('#rec-result')).toBeHidden();
});

test('B-06b 単語の誤りは、どこが違うかを日本語で示す', async ({ page }) => {
  const fx = await makeThtxsFixture({ entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('x') });
  const mon = await instrument(page);
  await page.goto(PROD_URL);
  const w = fx.words.split(' ');
  await page.fill('#rec-words', w.slice(0, 23).join(' '));
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('入力は 23 単語');
  w[4] = 'notaword';
  await page.fill('#rec-words', w.join(' '));
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('5 番目の単語「notaword」');
  expect(mon.requests).toEqual([]);
});

test('B-03・B-04・B-05・B-06 画面で封印 → 送信 → 証明書 → 24 単語で復元（FakeEsplora）', async ({ page }) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  const mon = await instrument(page, fake);
  await page.goto(PROD_URL);

  // B-06: 常時表示の警告
  // B-06: always-visible warning
  const warn = page.locator('.warnbox');
  await expect(warn).toContainText('既存ウォレットの単語を流用しないでください');
  await expect(warn).toContainText('一般ウォレットに入れても空に見えるだけ');

  // B-05: 封印モードに「自分の単語を入れる欄」がない（再入力欄は生成後にだけ現れる）
  // B-05: seal mode has no "field for entering your own words" (the re-entry fields appear only after generation)
  await expect(page.locator('#words-retype')).toBeHidden();
  const sealInputs = await page.$$eval('textarea, input[type=text]', (els) =>
    els.filter((e) => !e.id.startsWith('rec-') && !e.id.startsWith('mt-')).map((e) => e.id)
  );
  expect(sealInputs.sort()).toEqual(['seal-endpoint', 'seal-filename', 'seal-rate', 'seal-text', 'words-retype'].sort());

  const BODY = 'B 系の封印テスト';
  await page.fill('#seal-text', BODY);
  await useFakeEndpoint(page, 'seal');
  await page.fill('#seal-rate', '1');
  await page.click('#btn-generate');
  await expect(page.locator('#step-words')).toBeVisible();
  // 生成後は本文・ネットワークを変えられない（生成時の内容が封印されるため）
  // After generation, the contents and network cannot be changed (because what was there at generation is what gets sealed)
  await expect(page.locator('#seal-text')).toBeDisabled();
  await expect(page.locator('#seal-network')).toBeDisabled();
  await expect(page.locator('#btn-generate')).toBeDisabled();

  // 番号は表示されるが、範囲選択して写すと単語だけになる（2026-12-10 の修正）
  // Numbers are displayed, but selecting a range and copying it yields only the words (fix on 2026-12-10)
  await expect(page.locator('#words-box .w').first()).toHaveAttribute('data-n', ' 1. ');
  const selected = await selectedWordsText(page);
  expect(selected).not.toMatch(/\d/);
  const words = selected.trim().split(/\s+/);
  expect(words).toHaveLength(24);
  const mnemonic = words.join(' ');

  // B-05: 再入力に合格するまで入金へ進めない
  // B-05: cannot proceed to funding until the re-entry passes
  await page.fill('#words-retype', [...words].reverse().join(' '));
  await page.click('#btn-confirm-words');
  await expect(page.locator('#seal-status')).toContainText('再入力が一致しません');
  await expect(page.locator('#step-fund')).toBeHidden();
  await page.fill('#words-retype', selected); // 選択して写した文字列をそのまま貼る
                                              // Paste the selected and copied string as is
  await page.click('#btn-confirm-words');
  await expect(page.locator('#step-fund')).toBeVisible();
  // 確認後は 24 単語を隠し、再入力欄も空にする
  // After confirmation, hide the 24 words and clear the re-entry fields too
  await expect(page.locator('#words-box')).toBeHidden();
  await expect(page.locator('#words-retype')).toHaveValue('');

  const address = (await page.textContent('#fund-address'))!.trim();
  expect(address).toMatch(/^tb1q/);
  const quote = (await page.textContent('#quote'))!;
  const required = Number(/必要入金額 (\d+) sats/.exec(quote)![1]);
  fake.fund(spkHexForAddress(address), required, true);

  await page.click('#btn-check-fund');
  await expect(page.locator('#step-backup')).toBeVisible();

  // B-05: バックアップ保存の確認がないと送信できない
  // B-05: cannot send without confirming the backup was saved
  await expect(page.locator('#btn-broadcast')).toBeDisabled();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  const thtxs = readFileSync(await dl.path(), 'utf-8');
  expect(thtxs).toContain('# network=testnet4');
  await page.check('#chk-saved');
  await expect(page.locator('#btn-broadcast')).toBeEnabled();
  await page.click('#btn-broadcast');
  await expect(page.locator('#step-done')).toBeVisible();
  const rootTxid = (await page.textContent('#root-txid'))!.trim();
  expect(thtxs).toContain(`# root_txid=${rootTxid}`);
  expect(fake.hasTx(rootTxid)).toBe(true);

  // 封印証明書（PDF）: 承認後に発行するとブロック高が入る。24 単語は含まない
  // Seal certificate (PDF): issued after confirmation, it includes the block height. It does not contain the 24 words
  await expect(page.locator('#btn-close-done')).toBeDisabled();
  fake.mine(6);
  await page.click('#btn-confirmations');
  await expect(page.locator('#done-status')).toContainText('封印完了');
  await expect(page.locator('#done-status')).toContainText('最初の承認ブロック高');
  const [pdfDl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-certificate')]);
  expect(pdfDl.suggestedFilename()).toBe(`takara-hako-certificate-${rootTxid.slice(0, 8)}.pdf`);
  const pdf = readFileSync(await pdfDl.path());
  if (process.env.TH_SAVE_CERT) writeFileSync(process.env.TH_SAVE_CERT, pdf);
  expect(pdf.subarray(0, 9).toString('latin1')).toBe('%PDF-1.4\n');
  expect(pdf.toString('latin1')).toContain('/Filter /DCTDecode');
  expect(pdf.length).toBeGreaterThan(50_000);
  for (const w of words) expect(pdf.toString('latin1')).not.toContain(` ${w} `);

  // B-05: 24 単語の保管のチェックがないと閉じられない
  // B-05: cannot close without checking that the 24 words are stored safely
  await page.check('#chk-card');
  await expect(page.locator('#btn-close-done')).toBeEnabled();
  await page.click('#btn-close-done');
  await expect(page.locator('#words-box')).toHaveText('');
  await expect(page.locator('#seal-text')).toBeEnabled();

  // 復元: 24 単語のみ
  // Recovery: 24 words only
  await page.fill('#rec-words', mnemonic);
  await useFakeEndpoint(page, 'rec');
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('復元に成功しました（testnet4');
  await expect(page.locator('#rec-text')).toHaveText(BODY);

  // B-03: FakeEsplora 以外への通信が 0 件
  // B-03: zero traffic to anything other than FakeEsplora
  expect(mon.requests.filter((r) => !r.allowed).map((r) => r.url)).toEqual([]);
  expect(mon.requests.length).toBeGreaterThan(0);

  // B-04: 秘密情報が通信・コンソールに出ない、ストレージが空、クリップボード API が呼ばれない
  // B-04: secrets do not appear in traffic or the console, storage is empty, and the clipboard API is not called
  const ent = words24ToEntropy32(mnemonic);
  const sk = await deriveFundingKey(ent);
  secretsLeakCheck(mon, [mnemonic, bytesToHex(ent), bytesToHex(sk)]);
  const store = await storageSnapshot(page);
  expect(store.local).toBe(0);
  expect(store.session).toBe(0);
  expect(store.cookie).toBe('');
  if (store.idb !== 'unsupported') expect(store.idb).toEqual([]);
  expect(await mon.clipboardCalls()).toEqual([]);
});

test('B-10 A1・A2 生成後の入力は固定。署名し直すと送信用バックアップの確認をやり直す。やり直しは 2 段階', async ({ page }) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  await instrument(page, fake);
  await page.goto(PROD_URL);
  await page.fill('#seal-text', 'A2 の確認');
  await expect(page.locator('#seal-bytes')).toContainText('/ 1,024 バイト');
  await expect(page.locator('#seal-bytes')).toContainText('TX 数 1');
  await useFakeEndpoint(page, 'seal');
  await page.fill('#seal-rate', '1');
  await page.click('#btn-generate');
  await expect(page.locator('#words-box .w')).toHaveCount(24);
  const words = (await selectedWordsText(page)).trim();
  await page.fill('#words-retype', words);
  await page.click('#btn-confirm-words');
  await expect(page.locator('#step-fund')).toBeVisible();
  const address = (await page.textContent('#fund-address'))!.trim();
  fake.fund(spkHexForAddress(address), 100_000, true);

  await page.click('#btn-check-fund');
  await expect(page.locator('#step-backup')).toBeVisible();
  await page.check('#chk-saved');
  await expect(page.locator('#btn-broadcast')).toBeEnabled();

  // 同じ条件で押し直しても同じ鎖なので、確認はそのまま
  // Pressing again with the same conditions gives the same chain, so the confirmation stays
  await page.click('#btn-check-fund');
  await expect(page.locator('#fund-status')).toContainText('構築しました');
  await expect(page.locator('#chk-saved')).toBeChecked();

  // 手数料率を変えて署名し直すと別の鎖になる → 確認が外れ、送信できない
  // Signing again with a different fee rate gives a different chain → the confirmation is cleared and sending is not possible
  await page.fill('#seal-rate', '2');
  await page.click('#btn-check-fund');
  await expect(page.locator('#fund-status')).toContainText('作り直しました');
  await expect(page.locator('#chk-saved')).not.toBeChecked();
  await expect(page.locator('#btn-broadcast')).toBeDisabled();

  // やり直し: 1 回目は警告だけ、2 回目でやり直す
  // Start over: the first press only warns, the second press starts over
  await page.click('#btn-reset-seal');
  await expect(page.locator('#seal-status')).toContainText('もう一度押すと最初からやり直します');
  await expect(page.locator('#step-fund')).toBeVisible();
  await page.click('#btn-reset-seal');
  await expect(page.locator('#step-words')).toBeHidden();
  await expect(page.locator('#seal-text')).toBeEnabled();
  await expect(page.locator('#seal-text')).toHaveValue('A2 の確認');
});

const MAIN_WORDS = ['abandon', 'ability', 'able', 'about', 'above', 'absent', 'absorb', 'abstract'];
const TEST_WORDS = ['length', 'lens', 'leopard', 'lesson', 'letter', 'level', 'liar', 'liberty'];

test('B-11 F-ID 1 語目がテスト用の 24 単語は、テスト用ネットワークを先に探す（案内なし）', async ({ page }) => {
  const fx = await makeThtxsFixture({ entropyHex: '80' + ENT_A.slice(2), saltHex: SALT, containerBytes: textContainer('x') });
  expect(TEST_WORDS).toContain(fx.words.split(' ')[0]);
  const mon = await instrument(page);
  await page.goto(PROD_URL);
  await page.fill('#rec-words', fx.words);
  await page.click('#btn-recover');
  const st = page.locator('#rec-status');
  await expect(st).toContainText('探しきれませんでした', { timeout: 60_000 });
  await expect(st).not.toContainText('新しい版');
  const order = mon.requests.map((r) => (/testnet4/.test(r.url) ? 'testnet4' : /signet/.test(r.url) ? 'signet' : 'mainnet'));
  const firsts = order.filter((n, i) => order.indexOf(n) === i);
  expect(firsts).toEqual(['testnet4', 'signet', 'mainnet']);
});

test('B-12 F-ID 封印の 1 語目は本番・テスト用で決まり、ネットワークを変えるには単語を作り直す', async ({ page }) => {
  await instrument(page);
  await page.goto(PROD_URL);
  await page.fill('#seal-text', '形式識別子');
  await page.selectOption('#seal-network', 'testnet4');
  await page.click('#btn-generate');
  await expect(page.locator('#words-box .w')).toHaveCount(24);
  const first1 = (await page.locator('#words-box .w').first().textContent())!;
  expect(TEST_WORDS).toContain(first1);
  await expect(page.locator('#seal-network')).toBeDisabled();
  await page.click('#btn-reset-seal');
  await page.selectOption('#seal-network', 'mainnet');
  await page.click('#btn-generate');
  await expect(page.locator('#words-box .w')).toHaveCount(24);
  const first2 = (await page.locator('#words-box .w').first().textContent())!;
  expect(MAIN_WORDS).toContain(first2);
});

test('B-13 24 単語の直接印刷: 単語と注意書きだけ。ダイアログを閉じたら印刷用要素が残らない', async ({ page }) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  await instrument(page, fake);
  // window.print() の代わりに、その時点の印刷用要素を記録して afterprint を出す（ダイアログを閉じた／キャンセルした状態）
  // Instead of window.print(), record the print element at that moment and fire afterprint (as if the dialog was closed/cancelled)
  await page.addInitScript(() => {
    (window as any).__printed = [];
    window.print = () => {
      const el = document.getElementById('print-words');
      const visibleInPrint = el ? getComputedStyle(el).display : 'none';
      (window as any).__printed.push({ text: el ? el.textContent : null, display: visibleInPrint });
      setTimeout(() => window.dispatchEvent(new Event('afterprint')), 0);
    };
  });
  await page.goto(PROD_URL);
  await page.fill('#seal-text', '印刷の確認');
  await useFakeEndpoint(page, 'seal');
  await page.click('#btn-generate');
  await expect(page.locator('#words-box .w')).toHaveCount(24);
  await expect(page.locator('#step-words')).toContainText('PDF として保存しないでください');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());

  await page.click('#btn-print-words');
  await expect(page.locator('#print-words')).toHaveCount(0);
  let printed = await page.evaluate(() => (window as any).__printed as { text: string }[]);
  expect(printed).toHaveLength(1);
  for (const w of words) expect(printed[0].text).toContain(w);
  expect(printed[0].text).toContain('この紙が唯一の鍵です');
  expect(printed[0].text).toContain('一般の暗号資産ウォレットでは使えません');
  // 単語どうしが区切りなしでつながると、たまたま "zero"+"other" が "root" に見える。単語を除いた残りで調べる
  // When words are joined without separators, "zero"+"other" can happen to look like "root". Check what remains after removing the words
  expect(withoutWords(printed[0].text, words)).not.toMatch(/testnet4|mainnet|signet|tb1|bc1|Root|TXID|Format/i);

  // 再入力の確認後に「もう一度表示」したときも印刷できる。入金アドレスは載らない
  // Printing also works when "Show again" is used after the re-entry is confirmed. The funding address is not included
  await page.fill('#words-retype', words.join(' '));
  await page.click('#btn-confirm-words');
  await expect(page.locator('#step-fund')).toBeVisible();
  await expect(page.locator('#btn-print-words')).toBeHidden();
  await page.click('#btn-show-words');
  await page.click('#btn-print-words');
  await expect(page.locator('#print-words')).toHaveCount(0);
  printed = await page.evaluate(() => (window as any).__printed as { text: string }[]);
  expect(printed).toHaveLength(2);
  const address = (await page.textContent('#fund-address'))!.trim();
  expect(printed[1].text).not.toContain(address);
  for (const w of words) expect(printed[1].text).toContain(w);
});

/** ページ離脱の警告が出る状態か（beforeunload が既定動作を止めるか） */
/** Whether the leave-page warning is active (whether beforeunload prevents the default action) */
async function unloadGuarded(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
}

test('B-15 A3・A4 非同期の処理中はボタンを無効にし（二度押しを受け付けない）、24 単語の生成後から送信完了まで離脱を警告する', async ({ page }) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  // 入金の確認（/utxo）を止めておき、処理中のボタンの状態を見る
  // Hold the funding check (/utxo) and observe the button state while processing
  let release: () => void = () => undefined;
  let gate: Promise<void> | null = null;
  let utxoCalls = 0;
  const orig = fake.fetch;
  fake.fetch = async (input, init) => {
    if (/\/utxo$/.test(String(input))) {
      utxoCalls++;
      if (gate) await gate;
    }
    return orig(input, init);
  };
  await instrument(page, fake);
  await page.goto(PROD_URL);
  expect(await unloadGuarded(page)).toBe(false); // A4: 生成前は警告しない
                                                 // A4: no warning before generation
  await page.fill('#seal-text', 'B-15 A3・A4');
  await useFakeEndpoint(page, 'seal');
  await page.fill('#seal-rate', '1');
  await page.click('#btn-generate');
  await expect(page.locator('#words-box .w')).toHaveCount(24);
  expect(await unloadGuarded(page)).toBe(true); // A4: 生成後は警告する
                                                // A4: warns after generation
  await page.fill('#words-retype', (await selectedWordsText(page)).trim());
  await page.click('#btn-confirm-words');
  await expect(page.locator('#step-fund')).toBeVisible();
  const address = (await page.textContent('#fund-address'))!.trim();
  fake.fund(spkHexForAddress(address), 100_000, true);

  gate = new Promise<void>((r) => (release = r));
  const btn = page.locator('#btn-check-fund');
  await btn.click();
  await expect(btn).toBeDisabled(); // A3
  await expect(btn).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => utxoCalls).toBe(1);
  // 無効のボタンへのクリックを直接送っても、処理は重ならない
  // Even if a click is sent directly to a disabled button, processing does not overlap
  await btn.dispatchEvent('click');
  await btn.dispatchEvent('click');
  await page.waitForTimeout(300);
  expect(utxoCalls).toBe(1);
  gate = null;
  release();
  await expect(page.locator('#step-backup')).toBeVisible();
  await expect(btn).toBeEnabled();
  await expect(btn).not.toHaveAttribute('aria-busy', 'true');
  expect(utxoCalls).toBe(1);
  expect(await unloadGuarded(page)).toBe(true); // A4: 送信前は警告する
                                                // A4: warns before sending

  await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  await page.check('#chk-saved');
  await page.click('#btn-broadcast');
  await expect(page.locator('#step-done')).toBeVisible();
  await expect(page.locator('#broadcast-status')).toContainText('送信完了');
  await expect(page.locator('#btn-broadcast')).toBeDisabled(); // A3: 送信後は押せない
                                                               // A3: cannot be pressed after sending
  expect(await unloadGuarded(page)).toBe(false); // A4: 送信完了後は警告しない
                                                 // A4: no warning after sending completes
});

/**
 * A6（テスト用 UI）。mainnet の Esplora への問い合わせは Playwright で横取りして架空の確認済み UTXO を返し、
 * A6 (test UI). Queries to the mainnet Esplora are intercepted by Playwright, which returns a fictitious confirmed UTXO, and
 * POST /tx（送信）はすべてブラウザの中で遮断する（テスト計画 4.4。外へは一切出さない）。
 * all POST /tx (sending) is blocked inside the browser (test plan 4.4; nothing ever goes out).
 */
test('B-15 A6 mainnet では送信前に内容（TX 数・手数料・Root TXID）を出し、もう一度押して初めて送信する（送信は遮断）', async ({ page }) => {
  test.setTimeout(180_000);
  const posts: string[] = [];
  const others: string[] = [];
  await page.context().route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    const m = /^https:\/\/(mempool\.space|blockstream\.info)\/api(\/.*)$/.exec(url);
    if (!m) {
      others.push(url);
      return route.abort('blockedbyclient');
    }
    if (req.method() === 'POST') {
      posts.push(url); // 送信は必ず遮断する
                       // Sending is always blocked
      return route.abort('blockedbyclient');
    }
    const json = (body: unknown) =>
      route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    if (/^\/address\/bc1q[0-9a-z]+\/utxo$/.test(m[2])) {
      return json([{ txid: 'cd'.repeat(32), vout: 0, value: 50_000, status: { confirmed: true, block_height: 930_000 } }]);
    }
    return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'not found' });
  });
  await page.goto(PROD_URL);
  await page.selectOption('#seal-network', 'mainnet');
  await page.fill('#seal-text', 'B-15 A6（送信は遮断）');
  await page.fill('#seal-rate', '2');
  await page.click('#btn-generate');
  await expect(page.locator('#words-box .w')).toHaveCount(24);
  await page.fill('#words-retype', (await selectedWordsText(page)).trim());
  await page.click('#btn-confirm-words');
  await expect(page.locator('#fund-address')).toHaveText(/^bc1q/);
  await page.click('#btn-check-fund');
  await expect(page.locator('#step-backup')).toBeVisible();
  await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  await page.check('#chk-saved');

  // 1 回目：内容の確認だけ。送信はしない
  // First press: only reviewing the details. Nothing is sent
  await page.click('#btn-broadcast');
  const st = page.locator('#broadcast-status');
  await expect(st).toContainText('送信内容の確認（mainnet・取り消せません）');
  await expect(st).toContainText('TX 数 1');
  await expect(st).toContainText(/手数料の合計 \d+ sats/);
  await expect(st).toContainText(/Root TXID [0-9a-f]{64}/);
  await expect(page.locator('#btn-broadcast')).toHaveText('mainnet に送信する');
  await expect(page.locator('#step-done')).toBeHidden();
  expect(posts).toEqual([]);

  // 2 回目：送信を試みる → 遮断されるので送信エラーになり、完了にはならない
  // Second press: tries to send → blocked, so a send error occurs and it does not complete
  await page.click('#btn-broadcast');
  await expect(st).toContainText('送信エラー', { timeout: 120_000 });
  expect(posts.length).toBeGreaterThan(0);
  for (const u of posts) expect(u).toMatch(/^https:\/\/(mempool\.space|blockstream\.info)\/api\/tx$/);
  await expect(page.locator('#step-done')).toBeHidden();
  expect(others).toEqual([]);
});
