// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * Playwright の Firefox が起動しない環境（このPC: Windows 10 で mozglue の SxS エラー）向けに、
 * For environments where Playwright's Firefox does not start (this PC: mozglue SxS error on Windows 10),
 * インストール済みの標準 Firefox を WebDriver BiDi で操作する最小の部品。
 * minimal components for driving the installed standard Firefox via WebDriver BiDi.
 * ui.spec.ts・regtest.spec.ts・vectors.spec.ts と同じ確認を、b.firefox.ts から行う。
 * b.firefox.ts uses them to perform the same checks as ui.spec.ts, regtest.spec.ts and vectors.spec.ts.
 */
import { spawn, ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { expect } from 'vitest';

export const FIREFOX = process.env.TH_FIREFOX ?? 'C:/Program Files/Mozilla Firefox/firefox.exe';
export const firefoxAvailable = () => existsSync(FIREFOX);

export interface RecordedRequest { url: string; method: string; headers: string; body: string; allowed: boolean }

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => (a && typeof a !== 'string' ? res(a.port) : rej(new Error('no port'))));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** ページ読み込み前に入れる監視（helpers.ts の instrument と同じ: クリップボード API・execCommand） */
/** Instrumentation injected before page load (same as instrument in helpers.ts: clipboard API and execCommand) */
const PRELOAD = `() => {
  const calls = []; window.__thClipboardCalls = calls;
  const clip = navigator.clipboard;
  if (clip) for (const k of ['writeText','write','readText','read']) if (typeof clip[k] === 'function') {
    const orig = clip[k].bind(clip);
    try { Object.defineProperty(clip, k, { configurable: true, value: (...a) => { calls.push('clipboard.' + k); return orig(...a); } }); } catch {}
  }
  const origExec = document.execCommand.bind(document);
  document.execCommand = (cmd, ...rest) => { if (/^(copy|cut|paste)$/i.test(cmd)) calls.push('execCommand.' + cmd); return origExec(cmd, ...rest); };
  window.__thBodies = [];
  const origFetch = window.fetch.bind(window);
  window.fetch = (input, init) => { try { const u = typeof input === 'string' ? input : input.url; if (init && typeof init.body === 'string') window.__thBodies.push({ url: String(u), body: init.body }); } catch {} return origFetch(input, init); };
  window.__thConsole = [];
  for (const lvl of ['log','info','warn','error','debug']) { const o = console[lvl].bind(console); console[lvl] = (...a) => { try { window.__thConsole.push(lvl + ': ' + a.map(String).join(' ')); } catch {} return o(...a); }; }
}`;

export type Relay = (url: string, init: { method: string; body?: string; headers: Record<string, string> }) => Promise<Response> | null;

export class Firefox {
  private proc!: ChildProcess;
  private ws!: WebSocket;
  private id = 0;
  private pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
  private profile = '';
  downloads = '';
  context = '';
  version = '';
  requests: RecordedRequest[] = [];
  errors: string[] = [];
  /** 許可する通信（FakeEsplora・RegtestShim）。null を返したものは遮断する */
  /** Allowed traffic (FakeEsplora and RegtestShim). Anything returning null is blocked */
  relay: Relay | null = null;
  /** 遮断せずに通す接頭辞（ローカルの RegtestShim など）。記録はする */
  /** Prefixes passed through without blocking (such as the local RegtestShim). They are still recorded */
  passThroughPrefix: string | null = null;

  async launch(headless = process.env.TH_FF_HEADED !== '1') {
    const port = await freePort();
    this.profile = mkdtempSync(join(tmpdir(), 'th-ff-'));
    this.downloads = join(this.profile, 'downloads');
    const dlDir = this.downloads.replace(/\\/g, '\\\\');
    writeFileSync(
      join(this.profile, 'user.js'),
      [
        `user_pref("browser.download.folderList", 2);`,
        `user_pref("browser.download.dir", "${dlDir}");`,
        `user_pref("browser.download.useDownloadDir", true);`,
        `user_pref("browser.download.always_ask_before_handling_new_types", false);`,
        `user_pref("browser.download.alwaysOpenPanel", false);`,
        `user_pref("browser.download.start_downloads_in_tmp_dir", false);`,
        // 封印証明書 PDF の保存で PDF ビューアのタブが手前に来て、試験のタブが hidden になり requestAnimationFrame が止まるため
        // Because saving the seal certificate PDF brings a PDF viewer tab to the front, the test tab becomes hidden and requestAnimationFrame stops
        `user_pref("browser.download.open_pdf_attachments_inline", false);`,
        `user_pref("pdfjs.disabled", true);`,
        `user_pref("datareporting.policy.dataSubmissionEnabled", false);`,
        `user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);`,
        `user_pref("browser.shell.checkDefaultBrowser", false);`,
        `user_pref("app.update.enabled", false);`,
        // 起動時の外部通信（更新・スタートページなど）を減らす。ページからの通信は BiDi で全件見張る
        // Reduce external traffic at startup (updates, start page, etc.). All traffic from the page is watched via BiDi
        `user_pref("browser.startup.homepage", "about:blank");`,
        `user_pref("browser.startup.page", 0);`,
        `user_pref("network.captive-portal-service.enabled", false);`,
        `user_pref("network.connectivity-service.enabled", false);`,
      ].join('\n')
    );
    const args = ['-no-remote', '-profile', this.profile, `--remote-debugging-port=${port}`];
    if (headless) args.push('--headless');
    this.proc = spawn(FIREFOX, args, { stdio: 'ignore' });
    for (let i = 0; i < 150 && !this.ws; i++) {
      await sleep(200);
      try {
        this.ws = await new Promise<WebSocket>((res, rej) => {
          const s = new WebSocket(`ws://127.0.0.1:${port}/session`);
          s.onopen = () => res(s);
          s.onerror = () => rej(new Error('ws'));
        });
      } catch { /* まだ起動中 */ }
                /* Still starting up */
    }
    if (!this.ws) throw new Error('Firefox の WebDriver BiDi に接続できない');
    this.ws.onmessage = (m) => this.onMessage(JSON.parse(String(m.data)));
    const ses = await this.send('session.new', { capabilities: { alwaysMatch: {} } });
    this.version = ses.capabilities.browserVersion;
    const tree = await this.send('browsingContext.getTree', {});
    this.context = tree.contexts[0].context;
    await this.send('browsingContext.setViewport', { context: this.context, viewport: { width: 1280, height: 1000 } }).catch(() => {});
    await this.send('script.addPreloadScript', { functionDeclaration: PRELOAD });
    await this.send('session.subscribe', { events: ['network.beforeRequestSent'] });
    await this.send('network.addIntercept', { phases: ['beforeRequestSent'] });
  }

  private onMessage(msg: any) {
    if (msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.type === 'error') p.rej(new Error(`${msg.error}: ${msg.message}`));
      else p.res(msg.result);
      return;
    }
    if (msg.type === 'event' && msg.method === 'network.beforeRequestSent' && msg.params.isBlocked) {
      void this.onRequest(msg.params);
    }
  }

  private async onRequest(p: any) {
    const req = p.request;
    const url: string = req.url;
    if (/^(file|data|blob|about|moz-extension|chrome|resource):/.test(url)) {
      await this.send('network.continueRequest', { request: req.request }).catch(() => {});
      return;
    }
    const headers: Record<string, string> = {};
    for (const h of req.headers ?? []) headers[h.name.toLowerCase()] = h.value?.value ?? '';
    // 本文は BiDi の beforeRequestSent では取れないため、ページ側で fetch を見張った記録（__thBodies）から取る
    // Bodies cannot be read in BiDi beforeRequestSent, so take them from the page-side fetch record (__thBodies)
    let body = '';
    if (req.method !== 'GET') {
      const got = await this.eval<{ url: string; body: string }[]>(`(u) => { const a = window.__thBodies || []; const i = a.findIndex((x) => x.url === u); return i < 0 ? [] : a.splice(i, 1); }`, url).catch(() => []);
      body = got[0]?.body ?? '';
    }
    const pass = !!this.passThroughPrefix && url.startsWith(this.passThroughPrefix);
    const rec: RecordedRequest = { url, method: req.method, headers: JSON.stringify(headers), body, allowed: pass };
    this.requests.push(rec);
    if (pass) {
      await this.send('network.continueRequest', { request: req.request }).catch(() => {});
      return;
    }
    const resp = this.relay?.(url, { method: req.method, headers, body: body || undefined });
    if (!resp) {
      await this.send('network.failRequest', { request: req.request }).catch(() => {});
      return;
    }
    rec.allowed = true;
    const r = await resp;
    const hmap: Record<string, string> = {};
    r.headers.forEach((v, k) => (hmap[k.toLowerCase()] = v));
    hmap['access-control-allow-origin'] = '*'; // 1 つだけにする（重複すると CORS で失敗する）
                                               // Keep only one (duplicates fail with CORS)
    delete hmap['content-length'];
    const outHeaders = Object.entries(hmap).map(([name, value]) => ({ name, value: { type: 'string' as const, value } }));
    const b64 = Buffer.from(await r.arrayBuffer()).toString('base64');
    await this.send('network.provideResponse', {
      request: req.request,
      statusCode: r.status,
      reasonPhrase: r.statusText || 'OK',
      headers: outHeaders,
      body: { type: 'base64', value: b64 },
    }).catch((e) => { this.errors.push(`provideResponse ${url}: ${e.message}`); });
  }

  send(method: string, params: object = {}): Promise<any> {
    return new Promise((res, rej) => {
      const n = ++this.id;
      this.pending.set(n, { res, rej });
      this.ws.send(JSON.stringify({ id: n, method, params }));
    });
  }

  async close() {
    try { await this.send('session.end'); } catch { /* 終了済み */ }
                                                    /* Already exited */
    try { this.ws?.close(); } catch { /* 終了済み */ }
                                      /* Already exited */
    this.proc?.kill();
    await sleep(800);
    try { rmSync(this.profile, { recursive: true, force: true }); } catch { /* ロック中 */ }
                                                                            /* Locked */
  }

  goto(url: string) {
    return this.send('browsingContext.navigate', { context: this.context, url, wait: 'complete' });
  }

  /** ページ内で関数を実行する。args は JSON で渡す */
  /** Runs a function inside the page. args are passed as JSON */
  async eval<T = any>(fn: string, ...args: unknown[]): Promise<T> {
    const expression = `(async () => { const __r = await (${fn})(...${JSON.stringify(args)}); return JSON.stringify(__r === undefined ? null : __r); })()`;
    const r = await this.send('script.evaluate', { expression, target: { context: this.context }, awaitPromise: true });
    if (r.type === 'exception') throw new Error(`page: ${r.exceptionDetails.text}`);
    return JSON.parse(r.result.value);
  }

  // ---- Playwright 風の操作（利用者の操作と同じイベントを起こす） ----
  // ---- Playwright-style actions (fire the same events as user actions) ----
  fill(sel: string, value: string) {
    return this.eval(`(s, v) => { const e = document.querySelector(s); if (!e) throw new Error('no ' + s); e.focus(); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }`, sel, value);
  }
  async click(sel: string) {
    await this.waitFor(sel, 'visible');
    await this.waitFor(sel, 'enabled');
    // BiDi の input.performActions で実際のマウス操作を送る（スクロールして、画面上の要素の中心を押す）
    // Send real mouse operations via BiDi input.performActions (scroll, then press the center of the element on screen)
    const pt = await this.eval<{ x: number; y: number }>(`async (s) => {
      const e = document.querySelector(s); e.scrollIntoView({ block: 'center', inline: 'center' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
    }`, sel);
    await this.send('input.performActions', {
      context: this.context,
      actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', x: pt.x, y: pt.y, origin: 'viewport' },
        { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
      ] }],
    });
    await this.send('input.releaseActions', { context: this.context });
  }
  check(sel: string, on = true) {
    return this.eval(`(s, on) => { const e = document.querySelector(s); if (e.checked !== on) e.click(); }`, sel, on);
  }
  select(sel: string, value: string) {
    return this.eval(`(s, v) => { const e = document.querySelector(s); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }`, sel, value);
  }
  text(sel: string) {
    return this.eval<string>(`(s) => (document.querySelector(s)?.textContent ?? '')`, sel);
  }
  visible(sel: string) {
    return this.eval<boolean>(`(s) => { const e = document.querySelector(s); if (!e) return false; const r = e.getBoundingClientRect(); return !e.closest('[hidden]') && getComputedStyle(e).visibility !== 'hidden' && r.width + r.height > 0; }`, sel);
  }
  enabled(sel: string) {
    return this.eval<boolean>(`(s) => { const e = document.querySelector(s); return !!e && !e.disabled; }`, sel);
  }
  /** input[type=file] にファイルを入れる（BiDi の input.setFiles。実ファイルを一時フォルダに置く） */
  /** Put a file into input[type=file] (BiDi input.setFiles; the real file is placed in a temporary folder) */
  async setFile(sel: string, name: string, content: string | Uint8Array) {
    const p = join(this.profile, name);
    writeFileSync(p, content);
    const r = await this.send('script.evaluate', {
      expression: `document.querySelector(${JSON.stringify(sel)})`,
      target: { context: this.context },
      awaitPromise: false,
      resultOwnership: 'root',
    });
    await this.send('input.setFiles', { context: this.context, element: { sharedId: r.result.sharedId }, files: [p] });
  }
  async waitFor(sel: string, state: 'visible' | 'hidden' | 'enabled' | 'disabled', timeout = 10_000) {
    const t0 = Date.now();
    for (;;) {
      const ok = state === 'visible' ? await this.visible(sel) : state === 'hidden' ? !(await this.visible(sel))
        : state === 'enabled' ? await this.enabled(sel) : !(await this.enabled(sel));
      if (ok) return;
      if (Date.now() - t0 > timeout) throw new Error(`${sel} が ${state} にならない`);
      await sleep(100);
    }
  }
  /** 文字列を含むまで待つ（Playwright の toContainText 相当） */
  /** Wait until it contains the string (equivalent to Playwright's toContainText) */
  async expectText(sel: string, want: string | RegExp, exact = false, timeout = 15_000) {
    const t0 = Date.now();
    let got = '';
    for (;;) {
      got = await this.text(sel);
      const ok = want instanceof RegExp ? want.test(got) : exact ? got === want : got.includes(want);
      if (ok) return got;
      if (Date.now() - t0 > timeout) expect(got, sel).toContain(String(want));
      await sleep(150);
    }
  }
  /** ダウンロードフォルダに新しいファイルができるまで待って中身を返す */
  /** Wait until a new file appears in the download folder and return its contents */
  async waitDownload(before: string[], timeout = 15_000): Promise<{ name: string; bytes: Buffer }> {
    const t0 = Date.now();
    for (;;) {
      const now = existsSync(this.downloads) ? readdirSync(this.downloads) : [];
      const fresh = now.filter((f) => !before.includes(f) && !f.endsWith('.part'));
      if (fresh.length) {
        await sleep(300);
        return { name: fresh[0], bytes: readFileSync(join(this.downloads, fresh[0])) };
      }
      if (Date.now() - t0 > timeout) throw new Error('ダウンロードが見つからない');
      await sleep(200);
    }
  }
  listDownloads() {
    return existsSync(this.downloads) ? readdirSync(this.downloads) : [];
  }
  clipboardCalls() {
    return this.eval<string[]>(`() => window.__thClipboardCalls || []`);
  }
  consoleLines() {
    return this.eval<string[]>(`() => window.__thConsole || []`);
  }
}
