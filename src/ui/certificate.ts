// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { VaultNetwork } from '../types/container';
import type { Lang } from './msg';
import { encodeQr } from './qr';

/**
 * 封印証明書（A4 1 枚の PDF）。
 * Seal certificate (a one-page A4 PDF).
 * 封印の記録（ネットワーク・入金アドレス・Root TXID・鎖の全 TXID・入金の内訳・手数料）を載せる。
 * Contains the sealing record (network, funding address, Root TXID, all TXIDs of the chain, funding breakdown, fees).
 * 24 単語・本文・ファイル名は載せない（この紙だけでは中身を読めない）。
 * The 24 words, the contents and the file name are not included (this paper alone cannot be used to read the contents).
 *
 * 日本語フォントを埋め込むと単一 HTML の予算を超えるため、画面内の canvas に A4 を描き、
 * Embedding a Japanese font would exceed the single-HTML budget, so A4 is drawn on an in-page canvas,
 * JPEG にして 1 ページの PDF に包む（外部ライブラリなし）。
 * turned into a JPEG and wrapped in a one-page PDF (no external libraries).
 */
export interface SealCertificate {
  network: VaultNetwork;
  fundingAddress: string;
  rootTxid: string;
  txids: string[];
  fundingInputs: { txid: string; vout: number; value: number }[];
  ciphertextBytes: number;
  totalPaidFees: number;
  reserveValue: number;
  rateMilli: number;
  issuedAt: Date;
  /** 承認数を確認したときだけ入る */
  /** Present only when the confirmation count was checked */
  firstBlockHeight?: number;
  tailBlockHeight?: number;
  confirmations?: number;
}

export const CERT_TITLE = '宝箱 封印証明書';
export const CERT_TITLE_EN = 'Takara-Hako Sealing Certificate';

function fmtInt(n: number): string {
  return n.toLocaleString('en-US');
}

function fmtRate(milli: number): string {
  const whole = Math.floor(milli / 1000);
  const frac = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/** 発行日時（利用者の端末の時刻帯で、時差つき） */
/** Issue date and time (in the user's device time zone, with UTC offset) */
export function formatIssuedAt(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} (UTC${sign}${p(Math.floor(a / 60))}:${p(a % 60)})`;
}

/** 証明書の表の行。描画とテストの両方で使う。英語は一般公開版の英語の画面から（DRAFT 8.3 7.9） */
/** Rows of the certificate table. Used by both rendering and tests. The English comes from the public edition's English UI (DRAFT 8.3 7.9) */
export function certificateRows(c: SealCertificate, lang: Lang = 'ja'): [string, string][] {
  if (lang === 'en') return certificateRowsEn(c);
  const conf =
    c.confirmations === undefined
      ? '未確認（送信直後に発行。承認後に「承認数を確認」を押してから発行し直すと、ブロック高が入ります）'
      : c.confirmations >= 6
        ? `封印完了（最終 TX が ${c.confirmations} 承認）`
        : `最終 TX が ${c.confirmations} 承認（6 承認で完了）`;
  const rows: [string, string][] = [
    ['発行日時', formatIssuedAt(c.issuedAt)],
    ['ネットワーク', c.network],
    ['入金アドレス', c.fundingAddress],
    ['Root TXID', c.rootTxid],
    ['TX 数', `${c.txids.length}`],
    ['暗号文のサイズ', `${fmtInt(c.ciphertextBytes)} バイト`],
    ['手数料率', `${fmtRate(c.rateMilli)} sat/vB`],
    ['支払った手数料の合計', `${fmtInt(c.totalPaidFees)} sats`],
    ['予備残高 R（最終 TX に残した額）', `${fmtInt(c.reserveValue)} sats`],
    ['承認状況', conf],
  ];
  if (c.firstBlockHeight !== undefined) rows.push(['最初の承認ブロック高', `${c.firstBlockHeight}`]);
  if (c.tailBlockHeight !== undefined) rows.push(['最終 TX の承認ブロック高', `${c.tailBlockHeight}`]);
  return rows;
}

function certificateRowsEn(c: SealCertificate): [string, string][] {
  const conf =
    c.confirmations === undefined
      ? 'Not yet confirmed (issued right after sending; issue it again after confirmation to include block heights)'
      : c.confirmations >= 6
        ? `Sealing complete (last TX has ${c.confirmations} confirmations)`
        : `Last TX has ${c.confirmations} confirmations (complete at 6)`;
  const rows: [string, string][] = [
    ['Issued', formatIssuedAt(c.issuedAt)],
    ['Network', c.network],
    ['Deposit address', c.fundingAddress],
    ['Root TXID', c.rootTxid],
    ['Number of TXs', `${c.txids.length}`],
    ['Ciphertext size', `${fmtInt(c.ciphertextBytes)} bytes`],
    ['Fee rate', `${fmtRate(c.rateMilli)} sat/vB`],
    ['Total fees paid', `${fmtInt(c.totalPaidFees)} sats`],
    ['Reserve R (left in the last TX)', `${fmtInt(c.reserveValue)} sats`],
    ['Confirmation status', conf],
  ];
  if (c.firstBlockHeight !== undefined) rows.push(['First confirmation block height', `${c.firstBlockHeight}`]);
  if (c.tailBlockHeight !== undefined) rows.push(['Last TX block height', `${c.tailBlockHeight}`]);
  return rows;
}

export const CERT_NOTES_EN = [
  'This certificate is a record of the sealing. The contents cannot be read from this paper alone.',
  'Recovering the contents requires the 24 words written on paper at sealing time. Do not write the 24 words on this certificate; keep them in a separate place.',
  'The vault uses only the deposit address above. The change of each TX in the chain and the reserve also return to this address.',
  'Records on the blockchain cannot be deleted.',
];

export const CERT_NOTES = [
  'この証明書は封印の記録です。この紙だけでは中身を読むことはできません。',
  '中身の復元には、封印時に紙に書いた 24 単語が必要です。24 単語はこの証明書に書き込まず、別の場所に保管してください。',
  '宝箱が使うアドレスは上の入金アドレス 1 つだけです。鎖の各 TX のお釣りと予備残高もこのアドレスに戻ります。',
  'ブロックチェーン上の記録は削除できません。',
];

// ------------------------------------------------------------------ PDF

const enc = new TextEncoder();

/**
 * JPEG 1 枚を A4 縦（595.28 x 841.89 pt）いっぱいに貼った 1 ページの PDF を作る。
 * Builds a one-page PDF with a single JPEG filling an A4 portrait page (595.28 x 841.89 pt).
 * 作成日時などの可変値は入れない（同じ画像からは同じバイト列になる）。
 * No variable values such as the creation date are included (the same image always gives the same bytes).
 */
export function jpegToA4Pdf(jpeg: Uint8Array, widthPx: number, heightPx: number, title = 'Takara-hako Sealing Certificate'): Uint8Array {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('Not a JPEG image');
  if (!/^[\x20-\x7e]*$/.test(title) || /[()\\]/.test(title)) throw new Error('PDF title must be plain ASCII');
  const W = '595.28';
  const H = '841.89';
  const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q\n`;
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (b: Uint8Array | string) => {
    const bytes = typeof b === 'string' ? enc.encode(b) : b;
    parts.push(bytes);
    pos += bytes.length;
  };
  const obj = (n: number, body: string) => {
    offsets[n] = pos;
    push(`${n} 0 obj\n${body}\nendobj\n`);
  };

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // バイナリを含むことを示す慣例のコメント行
                                                              // Conventional comment line indicating that the file contains binary data
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offsets[4] = pos;
  push(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`
  );
  push(jpeg);
  push('\nendstream\nendobj\n');
  offsets[5] = pos;
  push(`5 0 obj\n<< /Length ${enc.encode(content).length} >>\nstream\n${content}endstream\nendobj\n`);
  obj(6, `<< /Title (${title}) /Producer (Takara-hako 1.0) >>`);

  const xrefPos = pos;
  let xref = 'xref\n0 7\n0000000000 65535 f \n';
  for (let i = 1; i <= 6; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  const out = new Uint8Array(pos);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ------------------------------------------------------------------ 描画（ブラウザのみ）
// ------------------------------------------------------------------ Rendering (browser only)

/** A4 を 150 dpi で描く */
/** Draw A4 at 150 dpi */
export const CERT_PX = { w: 1240, h: 1754 };

const FONT = 'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif';
const MONO = 'ui-monospace, Consolas, "Courier New", monospace';

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number, byWord = false): string[] {
  const lines: string[] = [];
  let cur = '';
  // 英語は単語の途中で折り返さない（空白を区切りにする）。日本語は 1 文字ずつ
  // English is not wrapped in the middle of a word (spaces are break points). Japanese is wrapped per character
  const units = byWord ? text.split(/(?<= )/) : Array.from(text);
  for (const ch of units) {
    if (ctx.measureText(cur + ch).width > maxW && cur) {
      lines.push(cur);
      cur = ch;
    } else cur += ch;
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawQr(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number) {
  const q = encodeQr(text);
  const border = 4;
  const dim = q.size + border * 2;
  const cell = Math.floor(size / dim);
  const real = cell * dim;
  ctx.fillStyle = '#fff';
  ctx.fillRect(x, y, real, real);
  ctx.fillStyle = '#000';
  for (let r = 0; r < q.size; r++)
    for (let c = 0; c < q.size; c++) if (q.modules[r][c]) ctx.fillRect(x + (c + border) * cell, y + (r + border) * cell, cell, cell);
  return real;
}

export function renderCertificate(canvas: HTMLCanvasElement, c: SealCertificate, lang: Lang = 'ja'): void {
  const en = lang === 'en';
  canvas.width = CERT_PX.w;
  canvas.height = CERT_PX.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available');
  const M = 80;
  const right = CERT_PX.w - M;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, CERT_PX.w, CERT_PX.h);
  ctx.fillStyle = '#111';
  ctx.textBaseline = 'top';

  // 見出しと Root TXID の QR
  // Heading and the Root TXID QR code
  ctx.font = `bold 52px ${FONT}`;
  ctx.fillText(en ? CERT_TITLE_EN : CERT_TITLE, M, M);
  ctx.font = `24px ${FONT}`;
  ctx.fillStyle = '#444';
  ctx.fillText(en ? 'Takara-hako 1.0 (Format 1)' : 'Takara-hako 1.0（Format 1） Sealing Certificate', M, M + 72);
  const qrSize = 210;
  const qrX = right - qrSize;
  const qrReal = drawQr(ctx, c.rootTxid, qrX, M - 10, qrSize);
  ctx.font = `18px ${FONT}`;
  ctx.fillStyle = '#444';
  ctx.fillText('Root TXID', qrX + (qrReal - ctx.measureText('Root TXID').width) / 2, M - 10 + qrReal + 2);

  let y = M + 130;
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(M, y);
  ctx.lineTo(qrX - 30, y);
  ctx.stroke();
  y = Math.max(y + 30, M - 10 + qrReal + 40);

  // 表
  // Table
  const labelW = 330;
  const valX = M + labelW;
  const valW = right - valX;
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#bbb';
  for (const [label, value] of certificateRows(c, lang)) {
    const mono = /TXID|アドレス|address/.test(label);
    ctx.font = mono ? `bold 19px ${MONO}` : `22px ${FONT}`;
    const lines = wrap(ctx, value, valW, en && !mono);
    const h = Math.max(1, lines.length) * 29 + 12;
    ctx.fillStyle = '#555';
    ctx.font = `20px ${FONT}`;
    ctx.fillText(label, M, y + 8);
    ctx.fillStyle = '#111';
    ctx.font = mono ? `bold 19px ${MONO}` : `22px ${FONT}`;
    lines.forEach((l, i) => ctx.fillText(l, valX, y + 7 + i * 29));
    y += h;
    ctx.beginPath();
    ctx.moveTo(M, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }

  // 鎖の全 TXID
  // All TXIDs of the chain
  y += 26;
  ctx.font = `bold 26px ${FONT}`;
  ctx.fillStyle = '#111';
  ctx.fillText(en ? `Chain TXIDs (TX0 → TX${c.txids.length - 1})` : `鎖の TXID（TX0 → TX${c.txids.length - 1}）`, M, y);
  y += 40;
  ctx.font = `19px ${MONO}`;
  c.txids.forEach((t, i) => {
    ctx.fillStyle = '#555';
    ctx.fillText(`TX${String(i).padEnd(2, ' ')}`, M, y);
    ctx.fillStyle = '#111';
    ctx.fillText(t, M + 70, y);
    y += 25;
  });

  // 入金の内訳
  // Funding breakdown
  y += 18;
  ctx.font = `bold 26px ${FONT}`;
  ctx.fillText(en ? `Deposit (${c.fundingInputs.length} input(s) of TX0)` : `入金（TX0 の入力 ${c.fundingInputs.length} 個）`, M, y);
  y += 40;
  ctx.font = `20px ${MONO}`;
  const maxInputs = 3;
  for (const u of c.fundingInputs.slice(0, maxInputs)) {
    ctx.fillText(`${u.txid}:${u.vout}`, M, y);
    const v = `${fmtInt(u.value)} sats`;
    ctx.fillText(v, right - ctx.measureText(v).width, y);
    y += 27;
  }
  if (c.fundingInputs.length > maxInputs) {
    ctx.font = `20px ${FONT}`;
    const sum = fmtInt(c.fundingInputs.reduce((a, u) => a + u.value, 0));
    const more = c.fundingInputs.length - maxInputs;
    ctx.fillText(en ? `and ${more} more (total ${sum} sats)` : `ほか ${more} 個（合計 ${sum} sats）`, M, y);
    y += 27;
  }

  // 注意書き（下端に寄せる）
  // Notes (aligned to the bottom)
  ctx.font = `20px ${FONT}`;
  const noteLines = (en ? CERT_NOTES_EN : CERT_NOTES).flatMap((n) => wrap(ctx, en ? `• ${n}` : `・${n}`, right - M - 40, en));
  const boxH = noteLines.length * 28 + 32;
  const boxY = Math.max(y + 24, CERT_PX.h - M - boxH);
  ctx.fillStyle = '#fff6e0';
  ctx.fillRect(M, boxY, right - M, boxH);
  ctx.strokeStyle = '#d90';
  ctx.lineWidth = 2;
  ctx.strokeRect(M, boxY, right - M, boxH);
  ctx.fillStyle = '#111';
  noteLines.forEach((l, i) => ctx.fillText(l, M + 20, boxY + 16 + i * 28));
}

function dataUrlToBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 証明書の PDF バイト列を作る（ブラウザのみ） */
/** Builds the certificate PDF bytes (browser only) */
export function certificatePdf(c: SealCertificate, lang: Lang = 'ja'): Uint8Array {
  const canvas = document.createElement('canvas');
  renderCertificate(canvas, c, lang);
  const jpeg = dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.92));
  canvas.width = 0;
  canvas.height = 0;
  return jpegToA4Pdf(jpeg, CERT_PX.w, CERT_PX.h);
}
