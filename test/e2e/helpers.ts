// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * B 系（ブラウザ E2E）の共通部品。
 * Shared components for group B (browser E2E).
 * - 本番ビルドの単一 HTML（dist/takara-hako.html）を `file://` で開く
 * - Opens the single production HTML (dist/takara-hako.html) via `file://`
 * - すべての通信を記録し、FakeEsplora（https://fake.testnet4.local/api）以外は遮断する
 * - Records all traffic and blocks everything except FakeEsplora (https://fake.testnet4.local/api)
 * - クリップボード API の呼び出しとコンソール出力を記録する（B-04）
 * - Records clipboard API calls and console output (B-04)
 */
import { Page, Request } from '@playwright/test';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Address, OutScript } from '@scure/btc-signer';
import { FakeEsplora } from '../harness/backend/FakeEsplora';
import { getBtcNetwork } from '../../src/chain/tx_builder';

export const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
export const PROD_HTML = resolve(ROOT, 'dist/takara-hako.html');
export const PROD_URL = pathToFileURL(PROD_HTML).href;
export const FAKE_BASE = 'https://fake.testnet4.local/api';

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  allowed: boolean;
}

export interface Monitor {
  requests: RecordedRequest[];
  console: string[];
  /** ページ内でのクリップボード API 呼び出し（init script が記録） */
  /** Clipboard API calls inside the page (recorded by the init script) */
  clipboardCalls: () => Promise<string[]>;
}

/** 通信の記録と遮断、コンソール記録、クリップボード監視を仕掛ける。fake を渡すと FakeEsplora に中継する */
/** Sets up traffic recording and blocking, console recording, and clipboard monitoring. If fake is passed, requests are relayed to FakeEsplora */
export async function instrument(page: Page, fake?: FakeEsplora): Promise<Monitor> {
  const requests: RecordedRequest[] = [];
  const consoleLines: string[] = [];
  page.on('console', (m) => consoleLines.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => consoleLines.push(`pageerror: ${e.message}`));

  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as any).__thClipboardCalls = calls;
    const clip = navigator.clipboard as any;
    if (clip) {
      for (const k of ['writeText', 'write', 'readText', 'read']) {
        if (typeof clip[k] === 'function') {
          const orig = clip[k].bind(clip);
          try {
            Object.defineProperty(clip, k, {
              configurable: true,
              value: (...a: unknown[]) => {
                calls.push(`clipboard.${k}`);
                return orig(...a);
              },
            });
          } catch {
            /* 定義できないエンジンでは execCommand の監視のみ */
            /* On engines where it cannot be defined, only execCommand is monitored */
          }
        }
      }
    }
    const origExec = document.execCommand.bind(document);
    document.execCommand = (cmd: string, ...rest: any[]) => {
      if (/^(copy|cut|paste)$/i.test(cmd)) calls.push(`execCommand.${cmd}`);
      return origExec(cmd, ...rest);
    };
    for (const ev of ['copy', 'cut']) {
      document.addEventListener(ev, (e) => {
        // 利用者の操作ではなくスクリプトが clipboardData を書き換えた場合を捕まえる
        // Catches cases where a script, not a user action, rewrites clipboardData
        const setData = (e as ClipboardEvent).clipboardData?.setData;
        if (setData && (e as ClipboardEvent).clipboardData) {
          (e as ClipboardEvent).clipboardData!.setData = (...a: [string, string]) => {
            calls.push(`clipboardData.setData(${ev})`);
            return setData.apply((e as ClipboardEvent).clipboardData, a);
          };
        }
      }, true);
    }
  });

  await page.context().route('**/*', async (route) => {
    const req: Request = route.request();
    const url = req.url();
    if (url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')) {
      return route.continue();
    }
    const allowed = !!fake && url.startsWith(FAKE_BASE);
    requests.push({
      url,
      method: req.method(),
      headers: await req.allHeaders(),
      body: req.postData() ?? '',
      allowed,
    });
    if (!allowed || !fake) return route.abort('blockedbyclient');
    const resp = await fake.fetch(url, {
      method: req.method(),
      body: req.postData() ?? undefined,
      headers: { 'content-type': req.headers()['content-type'] ?? 'text/plain' },
    });
    const headers: Record<string, string> = {};
    resp.headers.forEach((v, k) => (headers[k] = v));
    headers['access-control-allow-origin'] = '*';
    await route.fulfill({ status: resp.status, headers, body: Buffer.from(await resp.arrayBuffer()) });
  });

  return {
    requests,
    console: consoleLines,
    clipboardCalls: () => page.evaluate(() => (window as any).__thClipboardCalls as string[]),
  };
}

export function spkHexForAddress(address: string): string {
  const s = OutScript.encode(Address(getBtcNetwork('testnet4')).decode(address));
  return Buffer.from(s).toString('hex');
}

/** 封印・復元・保守の各欄で、接続先を FakeEsplora だけにする */
/** In the sealing, recovery and maintenance sections, restrict the endpoint to FakeEsplora only */
export async function useFakeEndpoint(page: Page, prefix: 'seal' | 'rec' | 'mt') {
  // 復元欄の接続先とネットワークは「詳細設定」の中にある
  // The endpoint and network for the recovery section are inside "Advanced settings"
  if (prefix === 'rec') await page.locator('#rec-advanced').evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.fill(`#${prefix}-endpoint`, FAKE_BASE);
  await page.setChecked(`#${prefix}-endpoint-defaults`, false);
  await page.selectOption(`#${prefix}-network`, 'testnet4');
}

/** ストレージが空であること（B-04）。IndexedDB は databases() が使えるエンジンのみ */
/** Storage is empty (B-04). IndexedDB only on engines where databases() is available */
export async function storageSnapshot(page: Page) {
  return page.evaluate(async () => {
    let idb: string[] | 'unsupported' = 'unsupported';
    try {
      if (typeof indexedDB !== 'undefined' && typeof (indexedDB as any).databases === 'function') {
        idb = ((await (indexedDB as any).databases()) as { name: string }[]).map((d) => d.name);
      }
    } catch {
      idb = 'unsupported';
    }
    let cookie = '';
    try {
      cookie = document.cookie;
    } catch {
      cookie = '';
    }
    let local = -1;
    let sessionLen = -1;
    try {
      local = localStorage.length;
    } catch {
      local = 0; // file:// で localStorage を使えないエンジンは「空」と同じ扱い
                 // Engines that cannot use localStorage on file:// are treated the same as "empty"
    }
    try {
      sessionLen = sessionStorage.length;
    } catch {
      sessionLen = 0;
    }
    return { local, session: sessionLen, idb, cookie };
  });
}
