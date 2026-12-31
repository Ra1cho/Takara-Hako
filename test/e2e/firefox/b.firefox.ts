// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * B 系の Firefox 版（テスト計画 6.7「3 エンジン」）。Playwright の Firefox がこのPCで起動しないため、
 * Firefox version of group B (test plan 6.7 "3 engines"). Playwright's Firefox does not start on this PC, so
 * インストール済みの標準 Firefox を WebDriver BiDi で操作する（ff.ts）。確認内容は ui.spec.ts・vectors.spec.ts・
 * the installed standard Firefox is driven via WebDriver BiDi (ff.ts). It checks the same things as ui.spec.ts, vectors.spec.ts and
 * regtest.spec.ts と同じ。実行: npm run test:firefox（事前に npm run build・build:test・b08 ページのビルド）
 * regtest.spec.ts. Run: npm run test:firefox (build first with npm run build, build:test and the b08 page build)
 *
 * Playwright 版との違い:
 * Differences from the Playwright version:
 * - 通信は BiDi の network.addIntercept で全件止め、FakeEsplora・RegtestShim 以外は失敗させる。
 * - All traffic is intercepted with BiDi network.addIntercept, and anything other than FakeEsplora and RegtestShim is failed.
 *   POST の本文は BiDi で取れないため、ページ内で fetch を包んで記録する（その分、ページの環境に手を入れている）。
 *   POST bodies cannot be read via BiDi, so fetch is wrapped inside the page to record them (which means the page environment is modified).
 * - クリックは BiDi の input.performActions による実際のマウス操作。入力欄への入力は value の設定と input イベント。
 * - Clicks are real mouse operations via BiDi input.performActions. Typing into fields sets value and fires an input event.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Firefox, firefoxAvailable } from './ff';
import { FakeEsplora } from '../../harness/backend/FakeEsplora';
import { RegtestShim } from '../../harness/backend/RegtestShim';
import { RegtestNode, availableMatrix } from '../../harness/regtest/node';
import { invalidUtf8Container, makeThtxsFixture, sealIntoFake, textContainer } from '../fixtures';
import { words24ToEntropy32 } from '../../../src/crypto/mnemonic';
import { deriveFundingKey } from '../../../src/crypto/vault';
import { bytesToHex } from '../../../src/chain/verify';
import { OutScript, Address } from '@scure/btc-signer';
import { getBtcNetwork } from '../../../src/chain/tx_builder';

const ROOT = resolve(__dirname, '../../..');
const PROD = resolve(ROOT, 'dist/takara-hako.html');
const PROD_URL = pathToFileURL(PROD).href;
const TEST_URL = pathToFileURL(resolve(ROOT, 'dist/takara-hako.test.html')).href;
const B08_URL = pathToFileURL(resolve(ROOT, 'dist/b08-vectors.html')).href;
const FAKE_BASE = 'https://fake.testnet4.local/api';

const ENT_A = '3ec77b133b6699e8a8c4f9ff72d02297ff3e7c6776c7091b6d6970eea532a2b8';
const ENT_B = '4df4bb909419411c5d4cb52996bf9f52ea26690ccb716e395287317cf4fa97e5';
const SALT = '00112233445566778899aabbccddeeff';

const ok = firefoxAvailable() && existsSync(PROD);
let ff: Firefox;

function spkHex(address: string, net: 'testnet4' | 'regtest') {
  return Buffer.from(OutScript.encode(Address(getBtcNetwork(net)).decode(address))).toString('hex');
}

function fakeRelay(fake: FakeEsplora) {
  return (url: string, init: { method: string; body?: string; headers: Record<string, string> }) =>
    url.startsWith(FAKE_BASE)
      ? fake.fetch(url, { method: init.method, body: init.body, headers: { 'content-type': init.headers['content-type'] ?? 'text/plain' } })
      : null;
}

async function secretsLeakCheck(secrets: string[]) {
  const forms = secrets.flatMap((s) => [s, encodeURIComponent(s), s.replace(/ /g, '+'), s.replace(/ /g, '')]).map((f) => f.toLowerCase());
  for (const r of ff.requests) {
    const hay = [r.url, r.headers, r.body].join('\n').toLowerCase();
    for (const f of forms) expect(hay.includes(f), `request ${r.method} ${r.url} に秘密が含まれる`).toBe(false);
  }
  const con = (await ff.consoleLines()).join('\n').toLowerCase();
  for (const f of forms) expect(con.includes(f), 'コンソールに秘密が出ている').toBe(false);
}

async function useEndpoint(prefix: 'seal' | 'rec', endpoint: string, network: string) {
  // 復元欄の接続先とネットワークは「詳細設定」の中にある
  // The endpoint and network for the recovery section are inside "Advanced settings"
  if (prefix === 'rec') await ff.eval(`() => { document.getElementById('rec-advanced').open = true; }`);
  await ff.fill(`#${prefix}-endpoint`, endpoint);
  await ff.check(`#${prefix}-endpoint-defaults`, false);
  await ff.select(`#${prefix}-network`, network);
}

describe.skipIf(!ok)('B 系（Firefox、WebDriver BiDi）', () => {
  beforeAll(async () => {
    ff = new Firefox();
    await ff.launch();
    console.log(`Firefox ${ff.version}`);
  });
  afterAll(async () => ff?.close());

  const fresh = async (url = PROD_URL) => {
    ff.requests.length = 0;
    ff.relay = null;
    ff.passThroughPrefix = null;
    await ff.goto(url);
  };

  it('B-08 V-01 ベクタと HKDF ゼロ salt がこのエンジンで一致する', async () => {
    expect(existsSync(resolve(ROOT, 'dist/b08-vectors.html')), 'node scripts/build-b08-page.mjs を先に').toBe(true);
    await fresh(B08_URL);
    const sum = await ff.expectText('#sum', /合格|不合格/, false, 60_000);
    expect(sum, await ff.text('#out')).toMatch(/^合格（一致 \d+ 件、不一致 0 件）/);
    expect(ff.requests).toEqual([]);
  });

  it('B-03 起動時の通信が 0 件で、CSP が設定されている', async () => {
    await fresh();
    await new Promise((r) => setTimeout(r, 500));
    expect(ff.requests).toEqual([]);
    const csp = await ff.eval<string>(`() => document.querySelector('meta[http-equiv="Content-Security-Policy"]').content`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('connect-src https:');
  });

  it('B-02 復元欄は 24 単語だけ（Root TXID・ファイル・ブロック高の欄がない）', async () => {
    await fresh();
    const absent = await ff.eval<boolean>(
      `() => ['rec-root', 'rec-height', 'rec-file', 'btn-pl-root', 'btn-pl-height', 'btn-print-card', 'print-card'].every((id) => !document.getElementById(id))`
    );
    expect(absent).toBe(true);
    expect(await ff.eval<string>(`() => document.getElementById('rec-network').value`)).toBe('auto');
    expect(ff.requests).toEqual([]);
  });

  it('B-07 警告付きの復元でも「生バイトを保存」が使える（24 単語のみ）', async () => {
    const fake = new FakeEsplora({ network: 'testnet4' });
    const fx = await sealIntoFake(fake, { entropyHex: ENT_A, saltHex: SALT, containerBytes: invalidUtf8Container() });
    await fresh();
    ff.relay = fakeRelay(fake);
    await ff.fill('#rec-words', fx.words);
    await useEndpoint('rec', FAKE_BASE, 'testnet4');
    await ff.click('#btn-recover');
    await ff.expectText('#rec-status', '復元に成功しました');
    await ff.expectText('#rec-warnings', 'not valid UTF-8');
    await ff.waitFor('#btn-save-raw', 'visible');
    const before = ff.listDownloads();
    await ff.click('#btn-save-raw');
    const dl = await ff.waitDownload(before);
    expect(dl.bytes.toString('hex')).toBe('0100fffe41');
  });

  it('B-06 別の 24 単語では見つからず、文言が原因を断定しない', async () => {
    const fake = new FakeEsplora({ network: 'testnet4' });
    await sealIntoFake(fake, { entropyHex: ENT_A, saltHex: SALT, containerBytes: textContainer('x') });
    const other = await makeThtxsFixture({ entropyHex: ENT_B, saltHex: SALT, containerBytes: textContainer('y') });
    await fresh();
    ff.relay = fakeRelay(fake);
    await ff.fill('#rec-words', other.words);
    await useEndpoint('rec', FAKE_BASE, 'testnet4');
    await ff.click('#btn-recover');
    await ff.expectText('#rec-status', '見つかりませんでした');
    await ff.expectText('#rec-status', '原因は断定できません');
    expect(await ff.visible('#rec-result')).toBe(false);
  });

  it('B-03・B-04・B-05・B-06 画面で封印 → 送信 → 証明書 → 24 単語で復元（FakeEsplora）', async () => {
    const fake = new FakeEsplora({ network: 'testnet4' });
    await fresh();
    ff.relay = fakeRelay(fake);

    await ff.expectText('.warnbox', '既存ウォレットの単語を流用しないでください');
    await ff.expectText('.warnbox', '一般ウォレットに入れても空に見えるだけ');
    expect(await ff.visible('#words-retype')).toBe(false);
    const sealInputs = await ff.eval<string[]>(`() => [...document.querySelectorAll('textarea, input[type=text]')].filter((e) => !e.id.startsWith('rec-') && !e.id.startsWith('mt-')).map((e) => e.id)`);
    expect(sealInputs.sort()).toEqual(['seal-endpoint', 'seal-filename', 'seal-rate', 'seal-text', 'words-retype'].sort());

    const BODY = 'B 系の封印テスト（Firefox）';
    await ff.fill('#seal-text', BODY);
    await useEndpoint('seal', FAKE_BASE, 'testnet4');
    await ff.fill('#seal-rate', '1');
    await ff.click('#btn-generate');
    await ff.waitFor('#step-words', 'visible');

    // 番号は表示されるが、範囲選択して写すと単語だけになる
    // Numbers are displayed, but selecting a range and copying it yields only the words
    expect(await ff.eval<string>(`() => document.querySelector('#words-box .w').dataset.n`)).toBe(' 1. ');
    const selected = await ff.eval<string>(`() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('words-box')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); const t = s.toString(); s.removeAllRanges(); return t; }`);
    expect(selected).not.toMatch(/\d/);
    const words = selected.trim().split(/\s+/);
    expect(words).toHaveLength(24);
    const mnemonic = words.join(' ');

    await ff.fill('#words-retype', [...words].reverse().join(' '));
    await ff.click('#btn-confirm-words');
    await ff.expectText('#seal-status', '再入力が一致しません');
    expect(await ff.visible('#step-fund')).toBe(false);
    await ff.fill('#words-retype', selected);
    await ff.click('#btn-confirm-words');
    await ff.waitFor('#step-fund', 'visible');

    const address = (await ff.text('#fund-address')).trim();
    expect(address).toMatch(/^tb1q/);
    const required = Number(/必要入金額 (\d+) sats/.exec(await ff.text('#quote'))![1]);
    fake.fund(spkHex(address, 'testnet4'), required, true);
    await ff.click('#btn-check-fund');
    await ff.waitFor('#step-backup', 'visible').catch(async (e) => {
      throw new Error(`${e.message}: ${await ff.text('#fund-status')} / ${JSON.stringify(ff.errors.slice(0, 2))}`);
    });

    expect(await ff.enabled('#btn-broadcast')).toBe(false);
    const before = ff.listDownloads();
    await ff.click('#btn-save-thtxs');
    const thtxs = (await ff.waitDownload(before)).bytes.toString('utf-8');
    expect(thtxs).toContain('# network=testnet4');
    await ff.check('#chk-saved');
    await ff.click('#btn-broadcast');
    await ff.waitFor('#step-done', 'visible');
    const rootTxid = (await ff.text('#root-txid')).trim();
    expect(thtxs).toContain(`# root_txid=${rootTxid}`);
    expect(fake.hasTx(rootTxid)).toBe(true);

    expect(await ff.enabled('#btn-close-done')).toBe(false);
    fake.mine(6);
    await ff.click('#btn-confirmations');
    await ff.expectText('#done-status', '封印完了');
    {
      const before = ff.listDownloads();
      await ff.click('#btn-certificate');
      const pdf = (await ff.waitDownload(before)).bytes;
      expect(pdf.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    }
    await ff.check('#chk-card');
    await ff.click('#btn-close-done');
    expect(await ff.text('#words-box')).toBe('');

    await ff.fill('#rec-words', mnemonic);
    await useEndpoint('rec', FAKE_BASE, 'testnet4');
    await ff.click('#btn-recover');
    await ff.expectText('#rec-status', '復元に成功しました（testnet4');
    await ff.expectText('#rec-text', BODY, true);
    void rootTxid;

    expect(ff.requests.filter((r) => !r.allowed).map((r) => r.url)).toEqual([]);
    expect(ff.requests.length).toBeGreaterThan(0);
    const ent = words24ToEntropy32(mnemonic);
    const sk = await deriveFundingKey(ent);
    await secretsLeakCheck([mnemonic, bytesToHex(ent), bytesToHex(sk)]);
    const store = await ff.eval<{ local: number; session: number; cookie: string; idb: string[] | string }>(`async () => {
      let idb = 'unsupported'; try { if (indexedDB.databases) idb = (await indexedDB.databases()).map((d) => d.name); } catch {}
      let local = 0, session = 0, cookie = '';
      try { local = localStorage.length; } catch {} try { session = sessionStorage.length; } catch {} try { cookie = document.cookie; } catch {}
      return { local, session, cookie, idb };
    }`);
    expect(store.local).toBe(0);
    expect(store.session).toBe(0);
    expect(store.cookie).toBe('');
    if (store.idb !== 'unsupported') expect(store.idb).toEqual([]);
    expect(await ff.clipboardCalls()).toEqual([]);
  });

  // ---- B-01・B-09（テストビルド × ローカル regtest） ----
  // ---- B-01 and B-09 (test build × local regtest) ----
  const spec = availableMatrix().find((x) => x.label === 'N-A') ?? availableMatrix()[0];
  describe.skipIf(!spec || !existsSync(resolve(ROOT, 'dist/takara-hako.test.html')))('regtest', () => {
    let node: RegtestNode;
    let shim: RegtestShim;
    let endpoint = '';
    beforeAll(async () => {
      (globalThis as any).__TH_TEST__ = true;
      node = new RegtestNode(spec!);
      await node.start();
      await node.ensureWallet();
      shim = new RegtestShim(node);
      endpoint = await shim.listen();
    }, 120_000);
    afterAll(async () => {
      await shim?.close();
      await node?.stop();
    });

    async function sealInUi(body: string) {
      await fresh(TEST_URL);
      ff.passThroughPrefix = endpoint;
      await ff.waitFor('#test-banner', 'visible');
      await ff.fill('#seal-text', body);
      await useEndpoint('seal', endpoint, 'regtest');
      await ff.fill('#seal-rate', '1');
      await ff.click('#btn-generate');
      await ff.waitFor('#step-words', 'visible', 30_000);
      const words = (await ff.eval<string[]>(`() => [...document.querySelectorAll('#words-box .w')].map((e) => e.textContent)`)).join(' ');
      await ff.fill('#words-retype', words);
      await ff.click('#btn-confirm-words');
      await ff.waitFor('#step-fund', 'visible');
      const address = (await ff.text('#fund-address')).trim();
      expect(address).toMatch(/^bcrt1q/);
      const required = Number(/必要入金額 (\d+) sats/.exec(await ff.text('#quote'))![1]);
      await node.fund(address, required, false);
      await ff.click('#btn-check-fund');
      await ff.expectText('#fund-status', '入金不足', false, 30_000);
      await node.mine(1);
      await ff.click('#btn-check-fund');
      await ff.waitFor('#step-backup', 'visible');
      const before = ff.listDownloads();
      await ff.click('#btn-save-thtxs');
      await ff.waitDownload(before);
      await ff.check('#chk-saved');
      await ff.click('#btn-broadcast');
      await ff.expectText('#broadcast-status', '送信完了');
      return { words, address, rootTxid: (await ff.text('#root-txid')).trim() };
    }

    it('B-01 file:// のテストビルドで封印 → 復元の一巡（regtest）', async () => {
      const BODY = 'B-01 regtest 一巡（Firefox）';
      const s = await sealInUi(BODY);
      expect(await node.rpc('getrawmempool')).toContain(s.rootTxid);
      await ff.click('#btn-confirmations');
      await ff.expectText('#done-status', '承認数 0');
      await node.mine(6);
      await ff.click('#btn-confirmations');
      await ff.expectText('#done-status', '封印完了（6 承認）');
      const h = Number(/最初の承認ブロック高 (\d+)/.exec(await ff.text('#done-status'))![1]);

      await ff.fill('#rec-words', s.words);
      await useEndpoint('rec', endpoint, 'regtest');
      await ff.click('#btn-recover');
      await ff.expectText('#rec-status', '復元に成功しました');
      await ff.expectText('#rec-text', BODY, true);
      expect(h).toBeGreaterThan(0);
      expect(ff.requests.filter((r) => !r.allowed)).toEqual([]);
    }, 120_000);

    it('B-09 ページ上限に到達した画面の選択肢（続ける・中止）', async () => {
      const BODY = 'B-09 ページ上限（Firefox）';
      const s = await sealInUi(BODY);
      await node.mine(1);
      for (let i = 0; i < 1050; i++) {
        await node.rpc('sendtoaddress', [s.address, 0.00001], 'miner');
        if (i % 20 === 19) await node.mine(1);
      }
      await node.mine(1);
      const recover = async () => {
        await ff.fill('#rec-words', s.words);
        await useEndpoint('rec', endpoint, 'regtest');
        await ff.click('#btn-recover');
        await ff.waitFor('#rec-pagelimit', 'visible', 60_000);
        await ff.expectText('#rec-status', 'ページ上限に達しました（regtest: 40 ページ');
      };
      await recover();
      await ff.click('#btn-pl-abort');
      await ff.waitFor('#rec-pagelimit', 'hidden');
      await ff.expectText('#rec-status', '中止しました。', true);

      await recover();
      await ff.click('#btn-pl-continue');
      await ff.expectText('#rec-status', '復元に成功しました', false, 60_000);
      await ff.expectText('#rec-text', BODY, true);
    }, 600_000);
  });
});
