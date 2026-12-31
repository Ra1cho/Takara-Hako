// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { CellType, FORMAT_VERSION, LIMITS } from '../types/container';

/** オンライン（Esplora TX JSON）用の検証入力型 */
/** Validation input type for online use (Esplora TX JSON) */
export interface ChainTx {
  txid: string;
  vin: { txid: string; vout: number; prevoutScriptPubKeyHex: string }[];
  vout: { scriptPubKeyHex: string }[];
}

/** オフライン（生 TX デコード結果）用の検証入力型 */
/** Validation input type for offline use (raw TX decode result) */
export interface OfflineRawTx {
  txid: string;
  vin: { txid: string; vout: number; scriptSigHex: string; witnessHex: string[] }[];
  vout: { scriptPubKeyHex: string; value?: number }[];
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new Error('Bad hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i++) out += b[i].toString(16).padStart(2, '0');
  return out;
}

/** 最小プッシュ規則（正準形）を満たす単一 push の OP_RETURN からデータを取り出す。それ以外は null */
/** Extracts data from an OP_RETURN with a single push that satisfies the minimal push rule (canonical form). Otherwise null */
export function extractOpReturnData(scriptPubKeyHex: string): Uint8Array | null {
  let b: Uint8Array;
  try {
    b = hexToBytes(scriptPubKeyHex);
  } catch {
    return null;
  }
  if (b.length < 2 || b[0] !== 0x6a) return null;
  let len: number;
  let off: number;
  if (b[1] >= 0x05 && b[1] <= 0x4b) {
    len = b[1];
    off = 2;
  } else if (b[1] === 0x4c && b.length >= 3 && b[2] >= 0x4c && b[2] <= LIMITS.MAX_CELL) {
    len = b[2];
    off = 3;
  } else {
    return null;
  }
  if (b.length !== off + len) return null;
  return b.subarray(off);
}

export function validateHeaderCellCanonical(cell: Uint8Array): boolean {
  if (cell.length < LIMITS.MIN_HEADER_CELL || cell.length > LIMITS.MAX_CELL) return false;
  if (
    cell[0] !== 0x54 ||
    cell[1] !== 0x48 ||
    cell[2] !== CellType.HEADER ||
    cell[3] !== FORMAT_VERSION
  ) {
    return false;
  }
  if (cell[6] !== 0x00 || cell[7] !== 0x00) return false;
  const ctLen = cell[4] | (cell[5] << 8);
  if (ctLen < LIMITS.MIN_CT || ctLen > LIMITS.MAX_CT) return false;
  const expectedLen = LIMITS.HEADER_FIXED + Math.min(ctLen, LIMITS.HEADER_CT_CAP);
  return cell.length === expectedLen;
}

/** V1（オンライン）: ヘッダー TX の検証。通ればセルを返し、通らなければ null */
/** V1 (online): validates the header TX. Returns the cell if it passes, otherwise null */
export function checkHeaderTx(tx: ChainTx, fundingSpkHex: string): Uint8Array | null {
  const spkLower = fundingSpkHex.toLowerCase();
  if (tx.vin.length < 1 || tx.vin.length > LIMITS.MAX_TX0_INPUTS) return null;
  if (!tx.vin.every((i) => i.prevoutScriptPubKeyHex.toLowerCase() === spkLower)) return null;
  if (tx.vout.length !== 2) return null;
  if (tx.vout[1].scriptPubKeyHex.toLowerCase() !== spkLower) return null;
  const cell = extractOpReturnData(tx.vout[0].scriptPubKeyHex);
  if (!cell || !validateHeaderCellCanonical(cell)) return null;
  return cell;
}

/**
 * V1-offline（経路 C）: 親 TX が存在しない生 TX 単体に対するヘッダー検証。
 * V1-offline (path C): header validation for a raw TX on its own, with no parent TX available.
 * 署名は検証しない（金額・入金元の情報が手元にないため）。最終判定は AEAD が行う。
 * Signatures are not verified (amount and funding source information is not at hand). AEAD makes the final decision.
 */
export function checkHeaderTxOffline(
  tx: OfflineRawTx,
  fundingSpkHex: string,
  p2wpkhSpkFromPubkeyHex: (pubkeyHex: string) => string | null
): Uint8Array | null {
  const spkLower = fundingSpkHex.toLowerCase();
  if (tx.vin.length < 1 || tx.vin.length > LIMITS.MAX_TX0_INPUTS) return null;
  for (const input of tx.vin) {
    if (input.scriptSigHex !== '' || input.witnessHex.length !== 2) return null;
    const pubkeyHex = input.witnessHex[1];
    if (pubkeyHex.length !== 66) return null; // 33B 圧縮公開鍵
                                              // 33B compressed public key
    const derived = p2wpkhSpkFromPubkeyHex(pubkeyHex);
    if (!derived || derived.toLowerCase() !== spkLower) return null;
  }
  if (tx.vout.length !== 2) return null;
  if (tx.vout[1].scriptPubKeyHex.toLowerCase() !== spkLower) return null;
  const cell = extractOpReturnData(tx.vout[0].scriptPubKeyHex);
  if (!cell || !validateHeaderCellCanonical(cell)) return null;
  return cell;
}

/**
 * オフラインの生 TX を、V2 の入力形式（ChainTx）に変換する。
 * Converts offline raw TXs into V2's input format (ChainTx).
 * 各入力の prevout は、同じファイル内の親 TX の出力から得る。
 * The prevout of each input is taken from the outputs of the parent TX in the same file.
 */
export function offlineToChainTx(
  tx: OfflineRawTx,
  byTxid: Map<string, OfflineRawTx>
): ChainTx | null {
  const vin: ChainTx['vin'] = [];
  for (const i of tx.vin) {
    const parent = byTxid.get(i.txid.toLowerCase());
    const out = parent?.vout[i.vout];
    if (!out) return null;
    vin.push({ txid: i.txid.toLowerCase(), vout: i.vout, prevoutScriptPubKeyHex: out.scriptPubKeyHex });
  }
  return { txid: tx.txid.toLowerCase(), vin, vout: tx.vout };
}

/** V2: データ TX の検証。通ればセルを返し、通らなければ null */
/** V2: validates a data TX. Returns the cell if it passes, otherwise null */
export function checkDataTx(
  tx: ChainTx,
  prevTxid: string,
  fundingSpkHex: string,
  expectedIndex: number,
  expectedPayloadLen: number
): Uint8Array | null {
  const spkLower = fundingSpkHex.toLowerCase();
  if (tx.vin.length !== 1) return null;
  const i = tx.vin[0];
  if (i.txid.toLowerCase() !== prevTxid.toLowerCase() || i.vout !== 1) return null;
  if (i.prevoutScriptPubKeyHex.toLowerCase() !== spkLower) return null;
  if (tx.vout.length !== 2) return null;
  if (tx.vout[1].scriptPubKeyHex.toLowerCase() !== spkLower) return null;
  const cell = extractOpReturnData(tx.vout[0].scriptPubKeyHex);
  if (!cell || cell.length !== LIMITS.DATA_FIXED + expectedPayloadLen) return null;
  if (
    cell[0] !== 0x54 ||
    cell[1] !== 0x48 ||
    cell[2] !== CellType.DATA ||
    cell[3] !== expectedIndex
  ) {
    return null;
  }
  return cell;
}
