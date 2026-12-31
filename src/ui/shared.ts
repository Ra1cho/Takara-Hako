// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 画面の共通部品（テスト用 UI と一般公開版 UI で共用する）。
 * Shared UI components (shared by the test UI and the public edition UI).
 * 24 単語の直接印刷・QR コードの描画・ファイルの保存・金額の表記。
 * Direct printing of the 24 words, QR code rendering, saving files, and formatting amounts.
 */
import { encodeQr } from './qr';
import type { Lang } from './msg';

export function download(filename: string, bytes: Uint8Array | string, mime = 'application/octet-stream') {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** sats → BTC の 10 進文字列（浮動小数を使わない） */
/** sats → decimal BTC string (no floating point) */
export function satsToBtcString(sats: number): string {
  const whole = Math.floor(sats / 100_000_000);
  const frac = String(sats % 100_000_000).padStart(8, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/** QR コードを SVG 要素として描く（外部ライブラリなし。CSP の img-src に依存しない） */
/** Draws a QR code as an SVG element (no external libraries; does not depend on the CSP img-src) */
export function renderQr(container: HTMLElement, text: string) {
  container.textContent = '';
  const q = encodeQr(text);
  const border = 4;
  const dim = q.size + border * 2;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${dim} ${dim}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', String(dim));
  bg.setAttribute('height', String(dim));
  bg.setAttribute('fill', '#fff');
  svg.appendChild(bg);
  let d = '';
  for (let y = 0; y < q.size; y++) {
    for (let x = 0; x < q.size; x++) if (q.modules[y][x]) d += `M${x + border},${y + border}h1v1h-1z`;
  }
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000');
  svg.appendChild(path);
  container.appendChild(svg);
}

/**
 * 24 単語の直接印刷（DRAFT 7.6 5.3）。番号付きの 24 単語と注意書きだけを載せる
 * Direct printing of the 24 words (DRAFT 7.6 5.3). Only the numbered 24 words and the notes are included
 * （Root TXID・ネットワーク名・入金アドレスは載せない）。印刷用の要素は印刷の直前に作り、
 * (no Root TXID, network name or funding address). The print element is created right before printing, and
 * 印刷ダイアログが閉じたら（afterprint。キャンセルを含む）ページから取り除く。アプリは PDF を作らない。
 * removed from the page when the print dialog closes (afterprint, including cancel). The app does not create a PDF.
 * 注意書きは画面の言語で出す（一般公開版の英語対応。DRAFT 8.3 7.9）。テスト用 UI は日本語。
 * The notes are printed in the UI language (English support in the public edition. DRAFT 8.3 7.9). The test UI uses Japanese.
 */
/** 24 単語の印刷に載せる注意書き（5.3.1）。この 2 つだけを載せる */
/** Notes printed with the 24 words (5.3.1). Only these two are included */
export const PRINT_WORDS_NOTES: Record<Lang, string[]> = {
  ja: [
    'この単語は一般の暗号資産ウォレットでは使えません。一般ウォレットに入れても宝箱のデータは見えません。',
    'この紙が唯一の鍵です。人に見せず、写真を撮らないでください。',
  ],
  en: [
    'These words do not work in a regular cryptocurrency wallet. Entering them in a regular wallet will not show the vault data.',
    'This paper is the only key. Do not show it to anyone, and do not take photos of it.',
  ],
};

export function printWords(words24: string, lang: Lang = 'ja') {
  document.getElementById('print-words')?.remove();
  const el = document.createElement('div');
  el.id = 'print-words';
  const ol = document.createElement('ol');
  for (const w of words24.split(' ')) {
    const li = document.createElement('li');
    li.textContent = w;
    ol.appendChild(li);
  }
  el.appendChild(ol);
  for (const t of PRINT_WORDS_NOTES[lang]) {
    const p = document.createElement('p');
    p.textContent = t;
    el.appendChild(p);
  }
  const clear = () => {
    el.remove();
    window.removeEventListener('afterprint', clear);
  };
  window.addEventListener('afterprint', clear);
  document.body.appendChild(el);
  window.print();
}
