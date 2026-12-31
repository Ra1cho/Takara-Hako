// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import {
  MAGIC_BYTES,
  FORMAT_VERSION,
  CellType,
  ContentType,
  LIMITS,
  PlaintextContainer,
  RecoveredContainer,
} from '../types/container';

// ---- ファイル名の規則（封印側・復元側で同一の禁止集合: DRAFT 7.3 2.5 / 11.3） ----
// ---- File name rules (same forbidden set on the sealing and recovery sides: DRAFT 7.3 2.5 / 11.3) ----

// パス区切り・Windows 禁止記号、C0/DEL/C1 制御文字、ゼロ幅・書字方向制御文字
// Path separators, Windows-forbidden symbols, C0/DEL/C1 control characters, zero-width and bidi control characters
const FORBIDDEN_FILENAME_CHARS =
  /[\u0000-\u001f\u007f-\u009f\\\/:*?"<>|\u200b-\u200f\u2028-\u202e\u2066-\u2069\u061c\ufeff]/;

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** 封印時の厳密検査。NFC 正規化した名前を返す。違反なら例外 */
/** Strict check at sealing time. Returns the NFC-normalized name. Throws on violation */
export function validateFilenameForSeal(filename: string): string {
  const name = filename.normalize('NFC');
  if (name === '.' || name === '..') throw new Error('Filename is "." or ".."');
  if (FORBIDDEN_FILENAME_CHARS.test(name)) throw new Error('Filename contains forbidden characters');
  if (/[.\s]$/u.test(name)) throw new Error('Filename ends with a dot or whitespace');
  if (WINDOWS_RESERVED_NAME.test(name)) throw new Error('Filename is a reserved device name');
  if (new TextEncoder().encode(name).length > LIMITS.MAX_NAME) {
    throw new Error('Filename exceeds 32 bytes (after NFC)');
  }
  return name;
}

/** 復元保存用のファイル名無害化（非準拠データへの防御。例外は投げない） */
/** Sanitizes the file name for saving after recovery (defense against non-conforming data; does not throw) */
export function sanitizeDownloadFilename(filename: string): string {
  let cleaned = filename
    .normalize('NFC')
    .replace(new RegExp(FORBIDDEN_FILENAME_CHARS.source, 'g'), '_')
    .trim()
    .replace(/[.\s]+$/u, '');
  if (WINDOWS_RESERVED_NAME.test(cleaned)) cleaned = `_${cleaned}`;
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'takara-hako-output.bin';
  return cleaned;
}

// ---- コンテナ ----
// ---- Container ----

/** 封印側: 厳密検査してバイト列に直列化する */
/** Sealing side: strictly checks and serializes into bytes */
export function serializePlaintextContainer(c: PlaintextContainer): Uint8Array {
  const filename = validateFilenameForSeal(c.filename);
  const name = new TextEncoder().encode(filename);
  if (c.payload.length < 1 || c.payload.length > LIMITS.MAX_PAYLOAD) {
    throw new Error('Payload must be 1..1024 bytes');
  }
  if (c.contentType !== ContentType.BINARY && c.contentType !== ContentType.UTF8_TEXT) {
    throw new Error('Invalid content_type');
  }
  if (c.contentType === ContentType.UTF8_TEXT) {
    new TextDecoder('utf-8', { fatal: true }).decode(c.payload); // 不正なら例外（封印側のみ）
                                                                 // Throws if invalid (sealing side only)
  }
  const out = new Uint8Array(2 + name.length + c.payload.length);
  out[0] = c.contentType;
  out[1] = name.length;
  out.set(name, 2);
  out.set(c.payload, 2 + name.length);
  return out;
}

/**
 * 復元側: 寛容に解析する。例外を投げない。
 * Recovery side: parses leniently. Does not throw.
 * AEAD のタグ検証に成功した復号結果は、必ず生バイトとして取り出せる（2.5）。
 * A decryption result that passed AEAD tag verification can always be extracted as raw bytes (2.5).
 */
export function recoverPlaintextContainer(decrypted: Uint8Array): RecoveredContainer {
  const raw = decrypted.slice();
  const warnings: string[] = [];

  const asRaw = (why: string): RecoveredContainer => {
    warnings.push(why);
    return {
      contentType: ContentType.BINARY,
      filename: '',
      sanitizedFilename: 'takara-hako-output.bin',
      payload: raw,
      warnings,
      rawDecrypted: raw,
    };
  };

  if (raw.length < 2) return asRaw('Container shorter than 2 bytes; output as raw bytes');

  let contentType = raw[0] as ContentType;
  if (contentType !== ContentType.BINARY && contentType !== ContentType.UTF8_TEXT) {
    warnings.push(`Unknown content_type 0x${raw[0].toString(16)}; treated as binary`);
    contentType = ContentType.BINARY;
  }

  const nameLen = raw[1];
  if (nameLen > LIMITS.MAX_NAME || 2 + nameLen > raw.length) {
    return asRaw('Invalid name_len; output the whole container as raw bytes');
  }

  const nameBytes = raw.subarray(2, 2 + nameLen);
  let filename: string;
  try {
    filename = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
  } catch {
    warnings.push('Filename is not valid UTF-8; decoded with replacement characters');
    filename = new TextDecoder('utf-8', { fatal: false }).decode(nameBytes);
  }

  const payload = raw.slice(2 + nameLen);
  if (payload.length === 0) warnings.push('Payload is empty');
  if (payload.length > LIMITS.MAX_PAYLOAD) {
    warnings.push('Payload exceeds 1,024 bytes (non-conformant sealer)');
  }
  if (contentType === ContentType.UTF8_TEXT) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(payload);
    } catch {
      warnings.push('Payload is not valid UTF-8; offer it as raw bytes');
    }
  }
  return {
    contentType,
    filename,
    sanitizedFilename: sanitizeDownloadFilename(filename),
    payload,
    warnings,
    rawDecrypted: raw,
  };
}

// ---- OP_RETURN スクリプト（正準形） ----
// ---- OP_RETURN script (canonical form) ----

/** 最小プッシュ形式の OP_RETURN scriptPubKey を構築する（3.1） */
/** Builds an OP_RETURN scriptPubKey in minimal push form (3.1) */
export function buildOpReturnScript(cell: Uint8Array): Uint8Array {
  const len = cell.length;
  if (len < 5 || len > LIMITS.MAX_CELL) throw new Error(`Invalid cell length: ${len}`);
  if (len <= 0x4b) {
    const out = new Uint8Array(2 + len);
    out[0] = 0x6a; // OP_RETURN
    out[1] = len;
    out.set(cell, 2);
    return out;
  }
  const out = new Uint8Array(3 + len);
  out[0] = 0x6a;   // OP_RETURN
  out[1] = 0x4c;   // OP_PUSHDATA1（76..80B で必須）
                   // OP_PUSHDATA1 (required for 76..80B)
  out[2] = len;
  out.set(cell, 3);
  return out;
}

/** TX 数 N = 1 + ceil(max(0, ct_len - 56) / 76) */
/** Number of TXs N = 1 + ceil(max(0, ct_len - 56) / 76) */
export function txCountForCtLen(ctLen: number): number {
  if (!Number.isInteger(ctLen) || ctLen < LIMITS.MIN_CT || ctLen > LIMITS.MAX_CT) {
    throw new Error('ct_len out of range');
  }
  return 1 + Math.ceil(Math.max(0, ctLen - LIMITS.HEADER_CT_CAP) / LIMITS.DATA_CT_CAP);
}

/** 暗号文を正準形のセル列に分割する */
/** Splits the ciphertext into a canonical sequence of cells */
export function packCells(ciphertextAndTag: Uint8Array, salt16: Uint8Array): Uint8Array[] {
  const ctLen = ciphertextAndTag.length;
  if (salt16.length !== 16) throw new Error('Salt must be 16 bytes');
  if (txCountForCtLen(ctLen) > LIMITS.MAX_TX) throw new Error('Too many transactions');

  const cells: Uint8Array[] = [];
  const headLen = Math.min(ctLen, LIMITS.HEADER_CT_CAP);

  const header = new Uint8Array(LIMITS.HEADER_FIXED + headLen);
  header.set(MAGIC_BYTES, 0);
  header[2] = CellType.HEADER;
  header[3] = FORMAT_VERSION;
  header[4] = ctLen & 0xff;
  header[5] = (ctLen >> 8) & 0xff;
  header[6] = 0x00;
  header[7] = 0x00;
  header.set(salt16, 8);
  header.set(ciphertextAndTag.subarray(0, headLen), LIMITS.HEADER_FIXED);
  cells.push(header);

  let offset = headLen;
  let index = 1;
  while (offset < ctLen) {
    const n = Math.min(ctLen - offset, LIMITS.DATA_CT_CAP);
    const cell = new Uint8Array(LIMITS.DATA_FIXED + n);
    cell.set(MAGIC_BYTES, 0);
    cell[2] = CellType.DATA;
    cell[3] = index;
    cell.set(ciphertextAndTag.subarray(offset, offset + n), LIMITS.DATA_FIXED);
    cells.push(cell);
    offset += n;
    index++;
  }
  return cells;
}

/** 回収したセル列を厳密に検証して暗号文を復元する（正準形以外は拒否） */
/** Strictly validates the recovered cell sequence and restores the ciphertext (rejects anything not in canonical form) */
export function unpackCells(cells: Uint8Array[]): {
  ciphertextAndTag: Uint8Array;
  salt16: Uint8Array;
  aad8: Uint8Array;
} {
  if (cells.length === 0) throw new Error('No cells');
  const header = cells[0];
  if (header.length < LIMITS.MIN_HEADER_CELL || header.length > LIMITS.MAX_CELL) {
    throw new Error('Header length out of bounds');
  }
  if (
    header[0] !== 0x54 ||
    header[1] !== 0x48 ||
    header[2] !== CellType.HEADER ||
    header[3] !== FORMAT_VERSION
  ) {
    throw new Error('Invalid header cell');
  }
  if (header[6] !== 0x00 || header[7] !== 0x00) {
    throw new Error('Non-zero reserved bytes');
  }
  const ctLen = header[4] | (header[5] << 8);
  if (ctLen < LIMITS.MIN_CT || ctLen > LIMITS.MAX_CT) throw new Error('ct_len out of range');

  const headLen = Math.min(ctLen, LIMITS.HEADER_CT_CAP);
  if (header.length !== LIMITS.HEADER_FIXED + headLen) throw new Error('Header length mismatch');

  const full = new Uint8Array(ctLen);
  full.set(header.subarray(LIMITS.HEADER_FIXED), 0);
  let written = headLen;
  let expected = 1;

  while (written < ctLen) {
    const cell = cells[expected];
    if (!cell) throw new Error(`Incomplete ciphertext: ${written}/${ctLen}`);
    if (cell.length < LIMITS.DATA_FIXED + 1) throw new Error(`Data cell too short at ${expected}`);
    if (cell[0] !== 0x54 || cell[1] !== 0x48 || cell[2] !== CellType.DATA) {
      throw new Error(`Invalid data cell at ${expected}`);
    }
    if (cell[3] !== expected) throw new Error(`Unexpected index at ${expected}`);
    const want = Math.min(LIMITS.DATA_CT_CAP, ctLen - written);
    if (cell.length !== LIMITS.DATA_FIXED + want) throw new Error(`Bad length at ${expected}`);
    full.set(cell.subarray(LIMITS.DATA_FIXED), written);
    written += want;
    expected++;
  }
  if (cells.length !== expected) throw new Error('Unexpected extra cells');

  return {
    ciphertextAndTag: full,
    salt16: header.slice(8, 24),
    aad8: header.slice(0, 8),
  };
}
