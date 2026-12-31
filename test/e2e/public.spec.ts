// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 一般公開版の画面（dist/takara-hako-public.html）の最低限の E2E。バックエンドは FakeEsplora（実網には出ない）。
 * Minimal E2E for the public edition UI (dist/takara-hako-public.html). The backend is FakeEsplora (never goes to a real network).
 * ステージ表示の遷移、封印の通し → 取り出し、困ったとき（再開・CPFP・スイープ）、狭い幅のバー表示、
 * Checks stage display transitions, a full seal run → open, Need help (resume, CPFP, sweep), the bar display at narrow widths,
 * 本番（取引所の注意書き）とお試し（配布サイトの案内）の出し分け、誤操作の防止（A1・A4）を確かめる。
 * showing the right content for real (exchange notes) vs. trial (faucet guidance), and protection against mistakes (A1, A4).
 * 画面キャプチャは chromium のときだけ test-results/public-ui/ に保存する（コミットしない）。
 * Screenshots are saved to test-results/public-ui/ only with chromium (not committed).
 */
import { test, expect, Page, TestInfo } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FakeEsplora } from '../harness/backend/FakeEsplora';
import { entropy32ToWords24, words24ToEntropy32 } from '../../src/crypto/mnemonic';
import { deriveFundingKey } from '../../src/crypto/vault';
import { bytesToHex } from '../../src/chain/verify';
import { fundingKeyToAccount } from '../../src/chain/tx_builder';
import { FAKE_BASE, instrument, Monitor, ROOT, spkHexForAddress, storageSnapshot } from './helpers';
import { makeThtxsFixture, sealIntoFake, textContainer } from './fixtures';

const PUBLIC_HTML = resolve(ROOT, 'dist/takara-hako-public.html');
const PUBLIC_URL = pathToFileURL(PUBLIC_HTML).href;
const SHOTS = resolve(ROOT, 'test-results/public-ui');

// 画面キャプチャは人が見るため 2 倍の解像度で撮る
// Screenshots are taken at 2x resolution because people look at them
test.use({ deviceScaleFactor: 2 });

const ENT_A = '3ec77b133b6699e8a8c4f9ff72d02297ff3e7c6776c7091b6d6970eea532a2b8';
const ENT_B = '4df4bb909419411c5d4cb52996bf9f52ea26690ccb716e395287317cf4fa97e5';
const SALT = '00112233445566778899aabbccddeeff';

async function shot(page: Page, info: TestInfo, name: string) {
  if (info.project.name !== 'chromium') return;
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true });
}

/** 封印の「詳しい設定」で、お試し（testnet4）の接続先を FakeEsplora だけにする */
/** In the sealing "Advanced settings", restrict the trial (testnet4) endpoint to FakeEsplora only */
async function sealUseFake(page: Page) {
  await page.locator('#seal-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.fill('#seal-endpoint', FAKE_BASE);
  await page.setChecked('#seal-endpoint-defaults', false);
}
async function recUseFake(page: Page) {
  await page.locator('#rec-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.fill('#rec-endpoint', FAKE_BASE);
  await page.setChecked('#rec-endpoint-defaults', false);
  await page.selectOption('#rec-network', 'testnet4');
}
async function helpUseFake(page: Page) {
  await page.locator('#help-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.fill('#help-endpoint', FAKE_BASE);
  await page.setChecked('#help-endpoint-defaults', false);
}

/** 上部のステージ表示：いまのステップ番号と、済み（✓）の数 */
/** Stage display at the top: the current step number and the number completed (✓) */
async function expectStage(page: Page, n: number, total: number, name: string) {
  await expect(page.locator('#nowline')).toContainText(`いま：ステップ ${n} / ${total}「${name}」`);
  await expect(page.locator('#stages li')).toHaveCount(total);
  await expect(page.locator('#stages li.done')).toHaveCount(n - 1);
  await expect(page.locator('#stages li.now .sname')).toHaveText(name);
  for (let i = 0; i < n - 1; i++) await expect(page.locator('#stages li').nth(i).locator('.dot')).toHaveText('✓');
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

/** ページ離脱の警告が出る状態か（beforeunload が既定動作を止めるか） */
/** Whether the leave-page warning is active (whether beforeunload prevents the default action) */
async function unloadGuarded(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
}

/** 封印をステージ 4（書き込む）の手前まで進め、24 単語と送り先を返す */
/** Advance sealing to just before stage 4 (write) and return the 24 words and the destination */
async function sealToFunding(page: Page, body: string, opts: { rate?: string } = {}) {
  await page.fill('#seal-text', body);
  await page.click('#opt-test');
  await sealUseFake(page);
  if (opts.rate !== undefined) await page.fill('#seal-rate', opts.rate);
  await page.click('#btn-generate');
  await expectStage(page, 2, 6, '24単語を書く');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());
  expect(words).toHaveLength(24);
  await page.click('#btn-words-written');
  await page.locator('#retype-1').focus();
  // 24 単語をまとめて貼り付けると、24 個の欄に振り分ける。
  // Pasting all 24 words at once distributes them across the 24 fields.
  // Firefox は合成した ClipboardEvent に clipboardData を持たせられないため、1 語ずつ入れる
  // Firefox cannot attach clipboardData to a synthesized ClipboardEvent, so enter one word at a time
  if (page.context().browser()?.browserType().name() === 'firefox') {
    for (let i = 0; i < 24; i++) await page.fill(`#retype-${i + 1}`, words[i]);
  } else await page.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData('text', t);
    document.getElementById('retype-1')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, words.join(' '));
  await expect(page.locator('#retype-count')).toHaveText('24 / 24 語 一致');
  await page.click('#btn-confirm-words');
  await expectStage(page, 3, 6, '入金する');
  const address = (await page.textContent('#fund-address'))!.trim();
  expect(address).toMatch(/^tb1q/);
  return { words, mnemonic: words.join(' '), address };
}

/** 印刷用の文字列から 24 単語を順に取り除く（単語以外に余計な情報がないかを調べるため） */
/** Remove the 24 words in order from the print text (to check that there is no extra information besides the words) */
function withoutWords(text: string, words: string[]): string {
  let rest = text;
  for (const w of words) rest = rest.replace(w, ' ');
  return rest;
}

test('PU-01 起動時は通信 0 件。封印 6 段階のステージ表示、取り出し 3 段階への切り替え、困ったときメニュー', async ({ page }, info) => {
  const mon = await instrument(page);
  await page.goto(PUBLIC_URL);
  await page.waitForLoadState('load');
  await page.waitForTimeout(300);
  expect(mon.requests).toEqual([]);
  const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content');
  expect(csp).toContain("default-src 'none'");
  const html = readFileSync(PUBLIC_HTML, 'utf-8');
  expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)=["']https?:/i);

  await expectStage(page, 1, 6, '中身を入れる');
  await expect(page.locator('#nowline .pill')).toHaveText('あなたの作業');
  await expect(page.locator('#nowline .remain')).toContainText('全体の残り目安：約 1 時間');
  const names = await page.locator('#stages .sname').allTextContents();
  expect(names).toEqual(['中身を入れる', '24単語を書く', '入金する', '書き込む', '確定を待つ', '完了']);
  const times = await page.locator('#stages .stime').allTextContents();
  expect(times).toEqual(['目安 2〜5分', '目安 10〜20分', '目安 15〜40分', '目安 2〜5分', '目安 約60分', '目安 5分〜']);
  // 本番が既定で、お試しは「初めての方におすすめ」
  // Real is the default, and trial is "recommended for first-timers"
  await expect(page.locator('#opt-main input')).toBeChecked();
  await expect(page.locator('#opt-test')).toContainText('初めての方におすすめ');
  // 用語（sat/vB・Esplora・UTXO）は詳しい設定の中だけ
  // Terms (sat/vB, Esplora, UTXO) appear only inside the advanced settings
  const visibleText = await page.evaluate(() => {
    const d = document.getElementById('seal-advanced') as HTMLDetailsElement;
    d.open = false;
    return document.body.innerText;
  });
  expect(visibleText).not.toMatch(/sat\/vB|Esplora|UTXO|testnet4|mainnet/);
  // 本文を入れると費用の目安が出る
  // Entering contents shows an estimate of the cost
  await page.fill('#seal-text', 'あいう');
  await expect(page.locator('#seal-bytes')).toHaveText('9 / 1,024 バイト');
  await expect(page.locator('#cost-tx')).toContainText('1 回');
  await expect(page.locator('#cost-fee')).toContainText('sats');
  await shot(page, info, 'seal-1');

  await page.click('#mode-open');
  await expectStage(page, 1, 3, '24単語を入れる');
  expect(await page.locator('#stages .sname').allTextContents()).toEqual(['24単語を入れる', '探す', '中身を確認']);
  await expect(page.locator('#rec-grid input')).toHaveCount(24);
  await shot(page, info, 'open-1');
  await page.click('#mode-seal');
  await expectStage(page, 1, 6, '中身を入れる');
  await expect(page.locator('#seal-text')).toHaveValue('あいう');

  await page.click('#btn-help');
  await expect(page.locator('#help-menu')).toBeVisible();
  await expect(page.locator('#help-menu button')).toHaveText([/封印の状況を確認・送信の再開/, /承認を早める/, /予備のお金を取り戻す/]);
  await shot(page, info, 'help-menu');
  await page.click('#help-cpfp');
  await expect(page.locator('#hv-cpfp')).toBeVisible();
  await expect(page.locator('#seal-1')).toBeHidden();
  await page.click('#btn-help-back');
  await expect(page.locator('#seal-1')).toBeVisible();
  expect(mon.requests).toEqual([]);
});

test('PU-02 狭い幅（375px）では丸の列の代わりに進捗バーと「ステップ n / 6」を出す', async ({ page }, info) => {
  await instrument(page);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(PUBLIC_URL);
  await expect(page.locator('#stages')).toBeHidden();
  await expect(page.locator('#compact')).toBeVisible();
  await expect(page.locator('#compact .compact-label')).toHaveText('ステップ 1 / 6 中身を入れる');
  const w = await page.locator('#compact .bar i').evaluate((el) => (el as HTMLElement).style.width);
  expect(parseFloat(w)).toBeCloseTo(100 / 6, 1);
  await shot(page, info, 'narrow-seal-1');
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(page.locator('#stages')).toBeVisible();
  await expect(page.locator('#compact')).toBeHidden();
});

test('PU-03 入金ステージの出し分け：本番は取引所の注意書き、お試しは配布サイトの案内', async ({ page }, info) => {
  test.setTimeout(180_000);
  // 本番：既定の接続先は遮断（手数料の相場は取れない → 手入力を求めて先へ進めない。4.5、DRAFT 8.1 表 C の 4）
  // Real: default endpoints are blocked (the market fee rate cannot be fetched → ask for manual entry and do not proceed. 4.5, DRAFT 8.1 table C item 4)
  const mon = await instrument(page);
  await page.goto(PUBLIC_URL);
  await page.fill('#seal-text', '本番の入金画面');
  await page.click('#btn-generate');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());
  await page.click('#btn-words-written');
  for (let i = 0; i < 24; i++) await page.fill(`#retype-${i + 1}`, words[i]);
  await page.click('#btn-confirm-words');
  await expectStage(page, 3, 6, '入金する');
  await expect(page.locator('#fund-title')).toHaveText('3. 手数料を入金する');
  await expect(page.locator('#fund-exchange-warn')).toBeVisible();
  await expect(page.locator('#fund-exchange-warn')).toContainText('取引所から直接送らないでください');
  await expect(page.locator('#faucet-guide')).toBeHidden();
  await expect(page.locator('#fund-address')).toHaveText(/^bc1q/);
  await expect(page.locator('#fund-msg')).toContainText('手数料の相場を取得できませんでした', { timeout: 90_000 });
  await expect(page.locator('#fund-msg')).toContainText('「詳しい設定」に手数料率を入れて');
  // 2 sat/vB で勝手に続けない：金額・QR を出さず、入金の確認もしない
  // Do not silently continue with 2 sat/vB: no amount or QR is shown, and funding is not checked
  await expect(page.locator('#fund-amount')).toHaveText('—');
  await expect(page.locator('#fund-qr svg')).toHaveCount(0);
  await expect(page.locator('#fund-status')).toHaveText('');
  await expect(page.locator('#fund-advanced')).toBeVisible();
  await expect(page.locator('#fund-advanced')).toHaveJSProperty('open', true);
  await page.click('#btn-check-fund');
  await expectStage(page, 3, 6, '入金する');
  expect(mon.requests.filter((r) => /\/utxo$/.test(new URL(r.url).pathname))).toEqual([]);
  await shot(page, info, 'seal-3-mainnet-rate-needed');

  // 誤った手入力は拒否する
  // Invalid manual input is rejected
  await page.fill('#fund-rate', '0.5');
  await page.click('#btn-fund-rate');
  await expect(page.locator('#fund-msg')).toContainText('手数料率は 1〜10,000 sat/vB');
  await expect(page.locator('#fund-amount')).toHaveText('—');
  // 手入力した手数料率で金額を決める（3 sat/vB × 205 vB = 615 sats）
  // The amount is decided by the manually entered fee rate (3 sat/vB × 205 vB = 615 sats)
  await page.fill('#fund-rate', '3');
  await page.click('#btn-fund-rate');
  await expect(page.locator('#fund-amount')).toContainText(' BTC');
  await expect(page.locator('#fund-breakdown')).toContainText('手数料 615 sats');
  await expect(page.locator('#fund-qr svg')).toHaveCount(1);
  await expect(page.locator('#fund-advanced')).toBeHidden();
  await expect(page.locator('#fund-status')).toContainText('入金を待っています');
  await shot(page, info, 'seal-3-mainnet');
});

test('PU-09 お試しで手数料の相場が取れないときは 2 sat/vB で計算して続け、表には「標準の手数料」、数字は詳しい設定の中に出す', async ({ page }, info) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  fake.feeMode = 'none';
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  const { address } = await sealToFunding(page, '相場なしのお試し');
  await expect(page.locator('#fund-msg')).toContainText('標準の手数料で計算しました', { timeout: 60_000 });
  await expect(page.locator('#fund-msg')).not.toContainText('sat/vB');
  await expect(page.locator('#fund-used')).toBeVisible();
  await expect(page.locator('#fund-used-rate')).toHaveText(/2 sat\/vB で計算しました/);
  expect(await jargonOutsideDetails(page)).toEqual([]);
  await expect(page.locator('#fund-amount')).toContainText('tBTC 以上');
  // 2 sat/vB × 205 vB = 410 sats
  await expect(page.locator('#fund-breakdown')).toContainText('手数料 410 sats');
  await expect(page.locator('#fund-qr svg')).toHaveCount(1);
  await expect(page.locator('#fund-advanced')).toBeHidden();
  fake.fund(spkHexForAddress(address), 100_000, true);
  await page.click('#btn-check-fund');
  await expectStage(page, 4, 6, '書き込む');
  await expect(page.locator('#bc-fee')).toHaveText('410 sats');
  await shot(page, info, 'seal-3-test-fallback-rate');
});

test('PU-10 困ったとき（スイープ）：本番で相場が取れなければ手入力を求め、お試しは 2 sat/vB で続ける（数字は詳しい設定の中）', async ({ page }) => {
  test.setTimeout(180_000);
  const fake = new FakeEsplora({ network: 'testnet4' });
  fake.feeMode = 'none';
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  const entA = Buffer.from(ENT_A, 'hex');
  const words = entropy32ToWords24(entA); // 先頭 0x3e：形式識別子では本番
                                          // Leading 0x3e: real according to the format identifier
  const skA = await deriveFundingKey(entA);
  const skB = await deriveFundingKey(Buffer.from(ENT_B, 'hex'));

  // 本番：既定の接続先は遮断 → 手入力を求める（残高の問い合わせより前に止める）
  // Real: default endpoints are blocked → ask for manual entry (stop before querying the balance)
  await page.click('#btn-help');
  await page.click('#help-sweep');
  await page.fill('#sweep-words', words);
  await page.fill('#sweep-recipient', fundingKeyToAccount(skB, 'mainnet').address);
  await page.click('#btn-sweep-plan');
  await expect(page.locator('#sweep-plan-status')).toContainText('手数料の相場を取得できませんでした', { timeout: 90_000 });
  await expect(page.locator('#sweep-plan-status')).toContainText('「詳しい設定」に手数料率を入れて');
  await expect(page.locator('#sweep-advanced')).toHaveJSProperty('open', true);
  await expect(page.locator('#chk-sweep')).toBeDisabled();

  // お試し：FakeEsplora も相場を返さない → 2 sat/vB で計算し、その旨を出す
  // Trial: FakeEsplora also returns no market rate → compute with 2 sat/vB and say so
  fake.fund(fundingKeyToAccount(skA, 'testnet4').scriptPubKeyHex, 50_000, true);
  await helpUseFake(page);
  await page.selectOption('#help-network', 'testnet4');
  await page.fill('#sweep-recipient', fundingKeyToAccount(skB, 'testnet4').address);
  await page.click('#btn-sweep-plan');
  await expect(page.locator('#sweep-plan-status')).toContainText('受け取る額');
  await expect(page.locator('#sweep-plan-status')).toContainText('標準の手数料で計算しました');
  await expect(page.locator('#sweep-plan-status')).not.toContainText('sat/vB');
  await expect(page.locator('#sweep-advanced-used')).toHaveText(/2 sat\/vB で計算しました/);
  await expect(page.locator('#chk-sweep')).toBeEnabled();
});

test('PU-03b お試しの入金画面：配布サイト 3 件（新しいタブ）と第三者・無価値の注意。取引所の注意書きは出さない', async ({ page }, info) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  await sealToFunding(page, 'お試しの入金画面');
  await expect(page.locator('#fund-title')).toHaveText('3. テスト用コインを入金する');
  await expect(page.locator('#fund-exchange-warn')).toBeHidden();
  await expect(page.locator('#faucet-guide')).toBeVisible();
  const links = page.locator('#faucet-list a');
  await expect(links).toHaveCount(3);
  expect(await links.allTextContents()).toEqual(['coinfaucet.eu（testnet4）', 'Eternity Bits の testnet4 faucet', 'mempool.space の testnet4 faucet']);
  for (let i = 0; i < 3; i++) {
    await expect(links.nth(i)).toHaveAttribute('target', '_blank');
    await expect(links.nth(i)).toHaveAttribute('rel', /noopener/);
  }
  await expect(page.locator('#faucet-guide')).toContainText('宝箱とは関係のない第三者');
  await expect(page.locator('#faucet-guide')).toContainText('テスト用コインには価値がなく');
  await expect(page.locator('#fund-amount')).toContainText('tBTC 以上');
  await expect(page.locator('#fund-status')).toContainText('テスト用コインの到着を待っています');
  await shot(page, info, 'seal-3-test');
});

test('PU-04 封印の通し（FakeEsplora）：ステージ 1→6 の遷移、自動で次へ、証明書、取り出し 1→3', async ({ page }, info) => {
  test.setTimeout(180_000);
  const fake = new FakeEsplora({ network: 'testnet4' });
  const mon = await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  expect(await unloadGuarded(page)).toBe(false);

  const BODY = '一般公開版の封印テスト';
  await page.fill('#seal-text', BODY);
  await page.click('#opt-test');
  await sealUseFake(page);
  await page.click('#btn-generate');
  await expectStage(page, 2, 6, '24単語を書く');
  // A1: 生成後は中身・ネットワークを変えられない。A4: 離脱の警告が出る
  // A1: after generation, the contents and network cannot be changed. A4: the leave-page warning appears
  await expect(page.locator('#seal-text')).toBeDisabled();
  await expect(page.locator('#opt-main input')).toBeDisabled();
  expect(await unloadGuarded(page)).toBe(true);
  await expect(page.locator('#words-show')).toContainText('PDF として保存」は選ばないでください');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());
  await shot(page, info, 'seal-2a-words');

  // 確かめる：間違いがあると先へ進めない
  // Verify: with a mistake you cannot proceed
  await page.click('#btn-words-written');
  for (let i = 0; i < 24; i++) await page.fill(`#retype-${i + 1}`, i === 10 ? 'grav' : words[i]);
  await expect(page.locator('#retype-count')).toHaveText('23 / 24 語 一致');
  await shot(page, info, 'seal-2b-check');
  await page.click('#btn-confirm-words');
  await expect(page.locator('#words-status')).toContainText('一致しない単語があります');
  await expect(page.locator('#retype-grid label.bad')).toHaveCount(1);
  await expectStage(page, 2, 6, '24単語を書く');
  await page.fill('#retype-11', words[10]);
  await page.click('#btn-confirm-words');
  await expectStage(page, 3, 6, '入金する');
  // 確認後は 24 単語を画面から消し、再入力欄も空にする
  // After confirmation, remove the 24 words from the screen and clear the re-entry fields too
  await expect(page.locator('#words-box .w')).toHaveCount(0);
  await expect(page.locator('#retype-1')).toHaveValue('');
  await expect(page.locator('#nowline .pill')).toHaveText('あなたの作業');

  // 入金（未承認）→ 待ち時間の表示（青）
  // Funding (unconfirmed) → waiting time display (blue)
  const address = (await page.textContent('#fund-address'))!.trim();
  await expect(page.locator('#fund-amount')).toContainText('tBTC');
  const required = Number(/手数料 ([\d,]+) sats ＋ 予備 ([\d,]+) sats/.exec((await page.textContent('#fund-breakdown'))!)!.slice(1, 3).reduce((a, s) => a + Number(s.replace(/,/g, '')), 0));
  const pt = fake.fund(spkHexForAddress(address), required + 1000, false);
  void pt;
  await page.click('#btn-check-fund');
  await expect(page.locator('#fund-status')).toContainText('1 回目の承認を待っています');
  await expect(page.locator('#nowline .pill')).toHaveText('待ち時間');
  await expect(page.locator('#stages li.now .dot')).toHaveClass(/waiting/);
  await shot(page, info, 'seal-3-detected');

  // 1 承認 → 自動で署名してステージ 4 へ（ボタンを押させない。ここでは確認を早めるため「今すぐ確認する」を使う）
  // 1 confirmation → automatically sign and go to stage 4 (no button press needed; here "Check now" is used to speed up the check)
  fake.mine(1);
  await page.click('#btn-check-fund');
  await expectStage(page, 4, 6, '書き込む');
  await expect(page.locator('#bc-lead')).toContainText('1 回で書き込みます');
  await expect(page.locator('#btn-broadcast')).toBeDisabled();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  const thtxs = readFileSync(await dl.path(), 'utf-8');
  expect(dl.suggestedFilename()).toMatch(/\.thtxs\.txt$/);
  expect(thtxs).toContain('# network=testnet4');
  await page.check('#chk-saved');
  await expect(page.locator('#bc-sub span').nth(1)).toHaveText('✓ 控えを保存');
  await expect(page.locator('#btn-broadcast')).toBeEnabled();
  await shot(page, info, 'seal-4');
  expect(await unloadGuarded(page)).toBe(true);
  await page.click('#btn-broadcast');

  // ステージ 5：送信完了で A4 を解除。「ページを閉じても進む」
  // Stage 5: sending completes and A4 is cleared. "It keeps going even if you close the page"
  await expectStage(page, 5, 6, '確定を待つ');
  expect(await unloadGuarded(page)).toBe(false);
  await expect(page.locator('#seal-5')).toContainText('このページを閉じても封印は進みます');
  await expect(page.locator('#conf-count')).toHaveText('承認 0 / 6');
  await expect(page.locator('#nowline .pill')).toHaveText('待ち時間');
  const rootTxid = (await page.locator('#root-txid').textContent())!.trim();
  expect(thtxs).toContain(`# root_txid=${rootTxid}`);
  expect(fake.hasTx(rootTxid)).toBe(true);
  fake.mine(3);
  await page.click('#btn-check-conf');
  await expect(page.locator('#conf-count')).toHaveText('承認 3 / 6');
  await expect(page.locator('#conf-blocks i.ok')).toHaveCount(3);
  await expect(page.locator('#nowline')).toContainText('承認 3/6');
  await expect(page.locator('#conf-remain')).toContainText('あと約 30 分');
  await shot(page, info, 'seal-5');
  // 待っている間に証明書を保存できる
  // The certificate can be saved while waiting
  const [pdf5] = await Promise.all([page.waitForEvent('download'), page.click('#btn-cert-5')]);
  expect(pdf5.suggestedFilename()).toBe(`takara-hako-certificate-${rootTxid.slice(0, 8)}.pdf`);

  // 6 承認 → 自動でステージ 6
  // 6 confirmations → automatically stage 6
  fake.mine(3);
  await page.click('#btn-check-conf');
  await expectStage(page, 6, 6, '完了');
  await shot(page, info, 'seal-6');
  const [pdf6] = await Promise.all([page.waitForEvent('download'), page.click('#btn-cert-6')]);
  const pdf = readFileSync(await pdf6.path());
  expect(pdf.subarray(0, 9).toString('latin1')).toBe('%PDF-1.4\n');
  for (const w of words) expect(pdf.toString('latin1')).not.toContain(` ${w} `);
  await expect(page.locator('#btn-close-done')).toBeDisabled();
  await page.check('#chk-card');
  await page.click('#btn-close-done');
  await expectStage(page, 1, 6, '中身を入れる');
  await expect(page.locator('#seal-text')).toHaveValue('');
  await expect(page.locator('#seal-text')).toBeEnabled();

  // 取り出し：24 単語だけ
  // Open: 24 words only
  await page.click('#mode-open');
  for (let i = 0; i < 24; i++) await page.fill(`#rec-w-${i + 1}`, words[i]);
  await recUseFake(page);
  await page.click('#btn-recover');
  await expectStage(page, 3, 3, '中身を確認');
  await expect(page.locator('#rec-found')).toContainText('見つかりました');
  await expect(page.locator('#rec-found')).toContainText('お試し（テスト用ネットワーク）');
  await expect(page.locator('#rec-text')).toHaveValue(BODY);
  await shot(page, info, 'open-3');
  await page.click('#btn-rec-done');
  await expectStage(page, 1, 3, '24単語を入れる');
  await expect(page.locator('#rec-w-1')).toHaveValue('');

  // 通信は FakeEsplora だけ。秘密は通信・コンソール・ストレージに出ない
  // Traffic only to FakeEsplora. Secrets do not appear in traffic, the console or storage
  expect(mon.requests.filter((r) => !r.allowed).map((r) => r.url)).toEqual([]);
  const mnemonic = words.join(' ');
  const ent = words24ToEntropy32(mnemonic);
  secretsLeakCheck(mon, [mnemonic, bytesToHex(ent), bytesToHex(await deriveFundingKey(ent))]);
  const store = await storageSnapshot(page);
  expect(store.local).toBe(0);
  expect(store.session).toBe(0);
  expect(store.cookie).toBe('');
  expect(await mon.clipboardCalls()).toEqual([]);
});

test('PU-05 困ったとき：状況の確認・再開、承認を早める（CPFP）、予備のお金を取り戻す（スイープ）', async ({ page }, info) => {
  test.setTimeout(180_000);
  const fake = new FakeEsplora({ network: 'testnet4' });
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  const { mnemonic, address } = await sealToFunding(page, '困ったときの試験');
  await expect(page.locator('#fund-amount')).toContainText('tBTC');
  fake.fund(spkHexForAddress(address), 100_000, true);
  await page.click('#btn-check-fund');
  await expectStage(page, 4, 6, '書き込む');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  const thtxsPath = await dl.path();
  await page.check('#chk-saved');
  await page.click('#btn-broadcast');
  await expectStage(page, 5, 6, '確定を待つ');
  await expect(page.locator('#reset-area')).toBeHidden();

  // 状況の確認：控えファイルから（ネットワークはファイルのヒントで自動）
  // Check status: from the backup file (network chosen automatically from the file's hint)
  await page.click('#btn-help');
  await page.click('#help-resume');
  await helpUseFake(page);
  await page.setInputFiles('#resume-file', thtxsPath);
  await page.click('#btn-resume');
  await expect(page.locator('#resume-status')).toContainText('すべての書き込みが届いています');
  await expect(page.locator('#resume-status')).toContainText('承認 0 / 6');
  // ステージ表示はそのまま（封印 5）
  // The stage display stays as is (Seal 5)
  await expectStage(page, 5, 6, '確定を待つ');
  await shot(page, info, 'help-resume');

  // 承認を早める（CPFP）
  // Speed up confirmation (CPFP)
  await page.click('#btn-help');
  await page.click('#help-cpfp');
  await page.fill('#cpfp-words', mnemonic);
  await page.setInputFiles('#cpfp-file', thtxsPath);
  await page.click('#btn-cpfp-plan');
  await expect(page.locator('#cpfp-status')).toContainText('承認を早めるのに必要な費用');
  await expect(page.locator('#btn-cpfp-send')).toBeEnabled();
  await shot(page, info, 'help-cpfp');
  await page.click('#btn-cpfp-send');
  await expect(page.locator('#cpfp-status')).toContainText('承認を早める送金をしました');

  // 確定 → 完了 → 予備のお金を取り戻す（この封印の 24 単語を使うので入力は不要）
  // Confirmed → complete → get the reserve funds back (uses this seal's 24 words, so no input is needed)
  await page.click('#btn-help-back');
  fake.mine(6);
  await page.click('#btn-check-conf');
  await expectStage(page, 6, 6, '完了');
  await page.click('#btn-sweep-open');
  await expect(page.locator('#hv-sweep')).toBeVisible();
  await expect(page.locator('#sweep-words-area')).toBeHidden();
  await expect(page.locator('#sweep-session-note')).toBeVisible();
  const other = fundingKeyToAccount(await deriveFundingKey(Buffer.from(ENT_B, 'hex')), 'testnet4').address;
  await page.fill('#sweep-recipient', other);
  await expect(page.locator('#chk-sweep')).toBeDisabled();
  await page.click('#btn-sweep-plan');
  await expect(page.locator('#sweep-plan-status')).toContainText('受け取る額');
  await expect(page.locator('#btn-sweep-send')).toBeDisabled();
  await page.check('#chk-sweep');
  await shot(page, info, 'help-sweep');
  await page.click('#btn-sweep-send');
  await expect(page.locator('#sweep-status')).toContainText('取り戻しました');
});

test('PU-06 A1 やり直し（確認後は 2 回押す）と取り出しの失敗表示', async ({ page }, info) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  await sealIntoFake(fake, { entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('x') });
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  await sealToFunding(page, 'やり直しの確認');
  await page.click('#btn-reset-seal');
  await expect(page.locator('#reset-status')).toContainText('もう一度押すと最初からやり直します');
  await shot(page, info, 'seal-reset-armed');
  await expectStage(page, 3, 6, '入金する');
  await page.click('#btn-reset-seal');
  await expectStage(page, 1, 6, '中身を入れる');
  await expect(page.locator('#seal-text')).toBeEnabled();
  await expect(page.locator('#seal-text')).toHaveValue('やり直しの確認');
  expect(await unloadGuarded(page)).toBe(false);

  // 取り出し：単語の誤りは日本語で示し、別の封印の単語では見つからない（原因は断定しない）
  // Open: word errors are shown in Japanese, and words from a different seal find nothing (the cause is not asserted)
  await page.click('#mode-open');
  const otherFx = await makeThtxsFixture({ entropyHex: ENT_B, saltHex: SALT, containerBytes: textContainer('y') });
  const w = otherFx.words.split(' ');
  for (let i = 0; i < 24; i++) await page.fill(`#rec-w-${i + 1}`, i === 4 ? 'notaword' : w[i]);
  await page.click('#btn-recover');
  await expect(page.locator('#rec-input-status')).toContainText('5 番目の単語「notaword」');
  await expectStage(page, 1, 3, '24単語を入れる');
  await page.fill('#rec-w-5', w[4]);
  await recUseFake(page);
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('見つかりませんでした');
  await expect(page.locator('#rec-status')).toContainText('原因は断定できません');
  await expectStage(page, 2, 3, '探す');
  await shot(page, info, 'open-2-notfound');
  await page.click('#btn-rec-back');
  await expectStage(page, 1, 3, '24単語を入れる');
});

/**
 * 本番（mainnet）の送信前の最終確認（A6）。mainnet の Esplora への問い合わせは Playwright で横取りし、
 * Final confirmation before sending on the real network (mainnet) (A6). Queries to the mainnet Esplora are intercepted by Playwright and
 * 架空の確認済み UTXO を返す。POST /tx（送信）はすべてブラウザの中で遮断し、外へは一切出さない。
 * a fictitious confirmed UTXO is returned. All POST /tx (sending) is blocked inside the browser and nothing ever goes out.
 */
test('PU-07 A6 本番では送信前に内容（回数・手数料・Root TXID）を出し、もう一度押して初めて送信する（送信は遮断）', async ({ page }, info) => {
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
    const path = m[2];
    if (req.method() === 'POST') {
      posts.push(url); // 送信は必ず遮断する
                       // Sending is always blocked
      return route.abort('blockedbyclient');
    }
    const json = (body: unknown) =>
      route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    if (path === '/v1/fees/recommended') return json({ fastestFee: 3, halfHourFee: 2, hourFee: 2, economyFee: 1, minimumFee: 1 });
    if (/^\/address\/bc1q[0-9a-z]+\/utxo$/.test(path)) {
      return json([{ txid: 'cd'.repeat(32), vout: 0, value: 50_000, status: { confirmed: true, block_height: 930_000 } }]);
    }
    return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'not found' });
  });

  await page.goto(PUBLIC_URL);
  await expect(page.locator('#opt-main input')).toBeChecked();
  await page.fill('#seal-text', 'A6 の確認（送信は遮断）');
  await page.click('#btn-generate');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());
  await page.click('#btn-words-written');
  for (let i = 0; i < 24; i++) await page.fill(`#retype-${i + 1}`, words[i]);
  await page.click('#btn-confirm-words');
  await expect(page.locator('#fund-address')).toHaveText(/^bc1q/);
  // 架空の確認済み入金で、自動的に署名してステージ 4 へ
  // With a fictitious confirmed funding, automatically sign and go to stage 4
  await expectStage(page, 4, 6, '書き込む');
  await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  await page.check('#chk-saved');
  await expect(page.locator('#btn-broadcast')).toHaveText('書き込む');

  // 1 回目：内容の確認だけ。送信はしない
  // First press: only reviewing the details. Nothing is sent
  await page.click('#btn-broadcast');
  const confirm = page.locator('#bc-confirm');
  await expect(confirm).toContainText('書き込む内容の確認（本番・取り消せません）');
  await expect(confirm).toContainText('書き込み回数 1 回');
  await expect(confirm).toContainText(/手数料 [\d,]+ sats/);
  await expect(confirm).toContainText(/記録の番号（Root TXID） [0-9a-f]{64}/);
  await expect(page.locator('#btn-broadcast')).toHaveText('内容を確認しました：書き込む');
  await expectStage(page, 4, 6, '書き込む');
  expect(posts).toEqual([]);
  await shot(page, info, 'seal-4-mainnet-a6');

  // 2 回目：送信を試みる → 遮断されるので書き込みは止まり、ステージ 4 のまま
  // Second press: tries to send → blocked, so writing stops and it stays at stage 4
  await page.click('#btn-broadcast');
  await expect(page.locator('#broadcast-status')).toContainText('書き込みが途中で止まりました', { timeout: 90_000 });
  expect(posts.length).toBeGreaterThan(0);
  for (const u of posts) expect(u).toMatch(/^https:\/\/(mempool\.space|blockstream\.info)\/api\/tx$/);
  await expectStage(page, 4, 6, '書き込む');
  expect(others).toEqual([]);
});

test('PU-08 24 単語の印刷：単語と注意書きだけ。印刷ダイアログを閉じたら印刷用の要素が残らない', async ({ page }) => {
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
  await page.fill('#seal-text', '印刷の確認');
  await page.click('#btn-generate');
  const words = (await page.locator('#words-box .w').allTextContents()).map((w) => w.trim());
  await page.click('#btn-print-words');
  await expect(page.locator('#print-words')).toHaveCount(0);
  const printed = await page.evaluate(() => (window as any).__printed as { text: string }[]);
  expect(printed).toHaveLength(1);
  for (const w of words) expect(printed[0].text).toContain(w);
  expect(printed[0].text).toContain('この紙が唯一の鍵です');
  // 単語どうしが区切りなしでつながると、たまたま "zero"+"other" が "root" に見える。単語を除いた残りで調べる
  // When words are joined without separators, "zero"+"other" can happen to look like "root". Check what remains after removing the words
  expect(withoutWords(printed[0].text, words)).not.toMatch(/testnet4|mainnet|signet|tb1|bc1|Root|TXID|Format/i);
  expect(printed[0].text).not.toContain('印刷の確認'); // 中身（本文）は印刷しない
  // The contents (text) are not printed
  // 印刷用のスタイル：印刷時は印刷用要素だけを出す
  // Print style: when printing, only the print element is shown
  const css = await page.evaluate(() => [...document.styleSheets].flatMap((s) => [...s.cssRules].map((r) => r.cssText)).join('\n'));
  expect(css).toMatch(/@media print[^}]*body\s*>\s*\*/);
});

/** 手数料推定のリクエスト（mempool.space 形式と Esplora 形式） */
/** Fee estimate requests (mempool.space style and Esplora style) */
const feeRequests = (mon: Monitor) => mon.requests.filter((r) => /\/(v1\/fees\/recommended|fee-estimates)$/.test(new URL(r.url).pathname));

/** Firefox は合成した ClipboardEvent に clipboardData を持たせられないため、貼り付けの試験はほかのエンジンで行う */
/** Firefox cannot attach clipboardData to a synthesized ClipboardEvent, so the paste test is done on the other engines */
async function pasteInto(page: Page, selector: string, text: string) {
  await page.locator(selector).focus();
  await page.evaluate(
    ({ sel, t }) => {
      const dt = new DataTransfer();
      dt.setData('text', t);
      document.querySelector(sel)!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    { sel: selector, t: text }
  );
}

/**
 * 仕様 7.7: sat/vB・Esplora・UTXO は「詳しい設定」の中だけ。見えている文字のうち、<details> の中（見出しの <summary> を除く）
 * Spec 7.7: sat/vB, Esplora and UTXO appear only inside "Advanced settings". Check that they do not appear in the visible text
 * 以外にこれらが出ていないかを調べる。
 * outside <details> (excluding the <summary> heading).
 */
async function jargonOutsideDetails(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode())) {
      const el = n.parentElement;
      if (!el || el.closest('script,style')) continue;
      if (el.closest('details') && !el.closest('summary')) continue;
      if (el.getClientRects().length === 0) continue; // 見えていない
                                                      // Not visible
      const t = n.textContent ?? '';
      if (/sat\/vB|Esplora|UTXO/i.test(t)) bad.push(`${el.id || el.tagName}: ${t.trim().slice(0, 80)}`);
    }
    return bad;
  });
}

test('PU-11 困ったとき（CPFP）：本番で相場が取れなければ手入力を求める（控えの照会より前に止める）', async ({ page }) => {
  test.setTimeout(180_000);
  const mon = await instrument(page); // 本番の接続先はすべて遮断
                                      // All real-network endpoints are blocked
  await page.goto(PUBLIC_URL);
  const fx = await makeThtxsFixture({ entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('PU-11') });
  await page.click('#btn-help');
  await page.click('#help-cpfp');
  await page.fill('#cpfp-words', fx.words);
  await page.setInputFiles('#cpfp-file', { name: 'x.thtxs.txt', mimeType: 'text/plain', buffer: Buffer.from(fx.thtxs) });
  await page.locator('#help-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.selectOption('#help-network', 'mainnet');
  await page.click('#btn-cpfp-plan');
  await expect(page.locator('#cpfp-status')).toContainText('手数料の相場を取得できませんでした', { timeout: 90_000 });
  await expect(page.locator('#cpfp-status')).toContainText('「詳しい設定」に手数料率を入れて');
  await expect(page.locator('#cpfp-advanced')).toHaveJSProperty('open', true);
  await expect(page.locator('#btn-cpfp-send')).toBeDisabled();
  // 相場の問い合わせ以外（TX の状態・消費先）は照会していない
  // Nothing other than the market rate (TX status, spenders) is queried
  const others = mon.requests.filter((r) => !/\/(v1\/fees\/recommended|fee-estimates)$/.test(new URL(r.url).pathname));
  expect(others.map((r) => r.url)).toEqual([]);
  expect(mon.requests.every((r) => r.method === 'GET')).toBe(true);
  // 手入力すれば先へ進む（本番の接続先は遮断のままなので、控えの照会で止まる）
  // Entering it manually lets you proceed (the real-network endpoints stay blocked, so it stops at the backup query)
  await page.fill('#cpfp-target', '3');
  await page.click('#btn-cpfp-plan');
  await expect(page.locator('#cpfp-status')).toContainText('調べられませんでした', { timeout: 90_000 });
  await expect(page.locator('#cpfp-status')).not.toContainText('手数料の相場を取得できませんでした');
});

test('PU-11b 困ったとき（CPFP）：お試しで相場が取れなければ 2 sat/vB で続け、表には「標準の手数料」、数字は詳しい設定の中', async ({ page }) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  fake.feeMode = 'none';
  // 未承認の鎖を FakeEsplora に置く（入金は確認済み、鎖は未承認）
  // Put an unconfirmed chain on FakeEsplora (funding confirmed, chain unconfirmed)
  const sk = await deriveFundingKey(Buffer.from(ENT_B, 'hex'));
  const spk = fundingKeyToAccount(sk, 'testnet4').scriptPubKeyHex;
  const pt = fake.fund(spk, 200_000, true);
  const fx = await makeThtxsFixture({ entropyHex: ENT_B, saltHex: SALT, containerBytes: textContainer('PU-11b'), fundingUtxo: { ...pt, value: 200_000 } });
  for (const hex of fx.rawTxHex) {
    const r = await fake.fetch(`${FAKE_BASE}/tx`, { method: 'POST', body: hex });
    expect(r.ok).toBe(true);
  }
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  await page.click('#btn-help');
  await page.click('#help-cpfp');
  await helpUseFake(page);
  await page.fill('#cpfp-words', fx.words);
  await page.setInputFiles('#cpfp-file', { name: 'x.thtxs.txt', mimeType: 'text/plain', buffer: Buffer.from(fx.thtxs) });
  await page.click('#btn-cpfp-plan');
  await expect(page.locator('#cpfp-status')).toContainText('承認を早めるのに必要な費用');
  await expect(page.locator('#cpfp-status')).toContainText('標準の手数料で計算しました');
  await expect(page.locator('#cpfp-status')).not.toContainText('sat/vB');
  await expect(page.locator('#cpfp-advanced-used')).toHaveText(/2 sat\/vB で計算しました/);
  await expect(page.locator('#btn-cpfp-send')).toBeEnabled();
  await page.click('#btn-cpfp-send');
  await expect(page.locator('#cpfp-status')).toContainText('承認を早める送金をしました');
});

test('PU-12 手数料の相場は入金ステージに入るときに 1 回だけ取得し、表示した金額を固定する', async ({ page }) => {
  test.setTimeout(120_000);
  const fake = new FakeEsplora({ network: 'testnet4' });
  const mon = await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  await page.fill('#seal-text', '取得は 1 回');
  await expect(page.locator('#cost-fee')).toContainText('sats');
  expect(feeRequests(mon)).toHaveLength(0); // ステージ 1 の目安では取得しない
                                            // Not fetched for the stage 1 estimate
  // sealToFunding は本文を入れ直すだけ
  // sealToFunding only re-enters the contents
  await sealToFunding(page, '取得は 1 回');
  await expect(page.locator('#fund-amount')).toContainText('tBTC');
  const amount = await page.textContent('#fund-amount');
  const breakdown = await page.textContent('#fund-breakdown');
  expect(feeRequests(mon)).toHaveLength(1);
  // 相場が変わっても、確認を繰り返しても、金額は変わらず、取得もしない
  // Even if the market rate changes or the check is repeated, the amount does not change and nothing is fetched
  fake.feeValue = 40;
  for (let i = 0; i < 3; i++) await page.click('#btn-check-fund');
  await page.waitForTimeout(16_000); // 自動の確認（約 15 秒ごと）を 1 回以上はさむ
                                     // Let at least one automatic check (about every 15 seconds) run in between
  expect(feeRequests(mon)).toHaveLength(1);
  await expect(page.locator('#fund-amount')).toHaveText(amount!);
  await expect(page.locator('#fund-breakdown')).toHaveText(breakdown!);
  // 「24 単語をもう一度見る」の行き来でも変わらない
  // It does not change when going back and forth with "Show the 24 words again" either
  await page.click('#btn-show-words');
  await page.click('#btn-show-words');
  expect(feeRequests(mon)).toHaveLength(1);
  await expect(page.locator('#fund-amount')).toHaveText(amount!);
});

test('PU-12b ステージ 1 の詳しい設定で手数料率を入れたときは、相場を取得しない', async ({ page }) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  const mon = await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  await sealToFunding(page, '手入力の手数料率', { rate: '3' });
  await expect(page.locator('#fund-amount')).toContainText('tBTC');
  await expect(page.locator('#fund-breakdown')).toContainText('手数料 615 sats');
  expect(feeRequests(mon)).toHaveLength(0);
});

test('PU-13 取り出し：1 つ目の欄に 24 単語をまとめて貼り付けると 24 欄に振り分け、そのまま取り出せる', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'Firefox は合成した貼り付けイベントに clipboardData を持たせられない（PU-04 と同じ扱い）');
  const fake = new FakeEsplora({ network: 'testnet4' });
  const fx = await sealIntoFake(fake, { entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('PU-13 貼り付け') });
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  await page.click('#mode-open');
  await expectStage(page, 1, 3, '24単語を入れる');
  const w = fx.words.split(' ');
  // 余分な空白・改行が入っていても振り分ける
  // Distributes them even with extra spaces or line breaks
  await pasteInto(page, '#rec-w-1', `  ${w.slice(0, 12).join(' ')}\n${w.slice(12).join('  ')} `);
  for (let i = 0; i < 24; i++) await expect(page.locator(`#rec-w-${i + 1}`)).toHaveValue(w[i]);
  // 途中の欄に貼ると、その欄から後ろに振り分ける
  // Pasting into a middle field distributes from that field onward
  await page.fill('#rec-w-5', '');
  await page.fill('#rec-w-6', '');
  await pasteInto(page, '#rec-w-5', `${w[4]} ${w[5]}`);
  await expect(page.locator('#rec-w-5')).toHaveValue(w[4]);
  await expect(page.locator('#rec-w-6')).toHaveValue(w[5]);
  await expect(page.locator('#rec-w-7')).toHaveValue(w[6]);
  await recUseFake(page);
  await page.click('#btn-recover');
  await expectStage(page, 3, 3, '中身を確認');
  await expect(page.locator('#rec-text')).toHaveValue('PU-13 貼り付け');
});

test('PU-14 言葉の言い換え：sat/vB・Esplora・UTXO は詳しい設定の外に出ない。予備のお金の量・記録の番号などの表示', async ({ page }) => {
  test.setTimeout(180_000);
  const fake = new FakeEsplora({ network: 'testnet4' });
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  const check = async (where: string) => expect(await jargonOutsideDetails(page), where).toEqual([]);
  await check('起動直後');
  // 検査が効いていることの確認（見えている要素に入れると見つかり、詳しい設定の中なら見つからない）
  // Confirm the check works (found when put in a visible element, not found when inside the advanced settings)
  await page.evaluate(() => {
    const d = document.createElement('p');
    d.id = 'jargon-probe';
    d.textContent = '1 sat/vB の UTXO';
    document.getElementById('seal-1')!.appendChild(d);
    const e = document.createElement('p');
    e.id = 'jargon-probe2';
    e.textContent = 'Esplora';
    document.getElementById('seal-advanced')!.appendChild(e);
  });
  expect(await jargonOutsideDetails(page)).toEqual(['jargon-probe: 1 sat/vB の UTXO']);
  await page.evaluate(() => ['jargon-probe', 'jargon-probe2'].forEach((id) => document.getElementById(id)!.remove()));
  await page.fill('#seal-text', '言葉の確認');
  await check('ステージ 1（費用の目安）');
  // 予備のお金の量は「標準／多め／なし」
  // Amount of reserve funds is "standard / more / none"
  const presets = (await page.locator('#seal-preset option').allTextContents()).map((t) => t.trim());
  expect(presets[0]).toBe('標準');
  expect(presets[1]).toBe('多め');
  expect(presets[2]).toMatch(/^なし/);
  await expect(page.locator('#seal-1')).toContainText('予備のお金');
  await expect(page.locator('#seal-1')).toContainText('書き込み回数');
  // 本番の入金ステージ（相場が取れる場合）
  // Funding stage on the real network (when the market rate can be fetched)
  const { address } = await sealToFunding(page, '言葉の確認');
  await expect(page.locator('#fund-amount')).toContainText('tBTC');
  await check('ステージ 3（お試しの入金）');
  await expect(page.locator('#seal-3')).toContainText('この宝箱専用');
  fake.fund(spkHexForAddress(address), 100_000, true);
  await page.click('#btn-check-fund');
  await expectStage(page, 4, 6, '書き込む');
  await check('ステージ 4');
  await expect(page.locator('#seal-4')).toContainText('送信の控え');
  await expect(page.locator('#seal-4')).toContainText('予備のお金');
  await Promise.all([page.waitForEvent('download'), page.click('#btn-save-thtxs')]);
  await page.check('#chk-saved');
  await page.click('#btn-broadcast');
  await expectStage(page, 5, 6, '確定を待つ');
  await check('ステージ 5');
  await expect(page.locator('#seal-5')).toContainText('記録の番号');
  fake.mine(6);
  await page.click('#btn-check-conf');
  await expectStage(page, 6, 6, '完了');
  await check('ステージ 6');
  await expect(page.locator('#seal-6')).toContainText('予備のお金を取り戻す');
  for (const v of ['help-resume', 'help-cpfp', 'help-sweep']) {
    await page.click('#btn-help');
    await check('困ったときメニュー');
    await page.click(`#${v}`);
    await check(`困ったとき：${v}`);
    await page.click('#btn-help-back');
  }
  await page.click('#mode-open');
  await check('取り出し 1');
});

test('PU-15 封印が途中の宝箱：取り戻しは注意を出して止め、再開へ案内する。あきらめる確認をしたときだけ送れる', async ({ page }, info) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  const fx = await sealIntoFake(fake, { entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('あ'.repeat(100)), sendCount: 2 });
  expect(fx.rawTxHex.length).toBeGreaterThan(2);
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  const other = fundingKeyToAccount(await deriveFundingKey(Buffer.from(ENT_B, 'hex')), 'testnet4').address;
  const plan = async () => {
    await page.click('#btn-help');
    await page.click('#help-sweep');
    await helpUseFake(page);
    await page.selectOption('#help-network', 'testnet4');
    await page.fill('#sweep-words', fx.words);
    await page.fill('#sweep-recipient', other);
    await page.click('#btn-sweep-plan');
    await expect(page.locator('#sweep-plan-status')).toContainText('受け取る額');
  };
  await plan();
  await expect(page.locator('#sweep-plan-status')).toContainText('書き込みが途中で止まっています');
  await expect(page.locator('#sweep-abandon-area')).toBeVisible();
  // 金額の確認だけでは送れない
  // Confirming the amount alone is not enough to send
  await page.check('#chk-sweep');
  await expect(page.locator('#btn-sweep-send')).toBeDisabled();
  await page.check('#chk-sweep-abandon');
  await expect(page.locator('#btn-sweep-send')).toBeEnabled();
  await shot(page, info, 'help-sweep-unfinished');
  await page.uncheck('#chk-sweep-abandon');
  await expect(page.locator('#btn-sweep-send')).toBeDisabled();
  expect(fake.stats.postTxContentTypes.length).toBe(2);

  // 取り出そうとすると、途中であることと再開の方法を示す
  // Trying to open shows that it is unfinished and how to resume
  await page.click('#mode-open');
  const w = fx.words.split(' ');
  for (let i = 0; i < 24; i++) await page.fill(`#rec-w-${i + 1}`, w[i]);
  await recUseFake(page);
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('書き込みが途中で止まっています');
  await expect(page.locator('#rec-status')).not.toContainText('見つかりませんでした');
  await shot(page, info, 'open-2-unfinished');

  // 再開して完成させると、確認の追加なしで取り戻せる
  // After resuming and completing, the funds can be taken back without the extra confirmation
  await plan();
  await page.click('#btn-sweep-resume');
  await expect(page.locator('#hv-resume')).toBeVisible();
  await page.setInputFiles('#resume-file', { name: 'x.thtxs.txt', mimeType: 'text/plain', buffer: Buffer.from(fx.thtxs) });
  await page.click('#btn-resume');
  await expect(page.locator('#resume-status')).toContainText('止まっていた 3 件を送りました');
  fake.mine(1);
  await plan();
  await expect(page.locator('#sweep-plan-status')).not.toContainText('注意');
  await expect(page.locator('#sweep-abandon-area')).toBeHidden();
  await page.check('#chk-sweep');
  await page.click('#btn-sweep-send');
  await expect(page.locator('#sweep-status')).toContainText('取り戻しました');
});

test('PU-16 取り出し：記録を見つけたあとの通信の失敗は「見つかりませんでした」と区別する', async ({ page }, info) => {
  const fake = new FakeEsplora({ network: 'testnet4' });
  const fx = await sealIntoFake(fake, { entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('通信の失敗の試験'.repeat(10)) });
  let broken = true;
  const orig = fake.fetch;
  fake.fetch = async (u, i) => (broken && /outspends/.test(String(u)) ? new Response('x', { status: 400, headers: { 'access-control-allow-origin': '*' } }) : orig(u, i));
  await instrument(page, fake);
  await page.goto(PUBLIC_URL);
  await page.click('#mode-open');
  const w = fx.words.split(' ');
  for (let i = 0; i < 24; i++) await page.fill(`#rec-w-${i + 1}`, w[i]);
  await recUseFake(page);
  await page.click('#btn-recover');
  await expect(page.locator('#rec-status')).toContainText('記録は見つかりましたが');
  await expect(page.locator('#rec-status')).not.toContainText('見つかりませんでした');
  await shot(page, info, 'open-2-fetch-failed');
  broken = false;
  await page.click('#btn-rec-back');
  await page.click('#btn-recover');
  await expect(page.locator('#rec-text')).toHaveValue('通信の失敗の試験'.repeat(10));
});
