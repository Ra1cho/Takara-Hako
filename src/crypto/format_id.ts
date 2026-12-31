// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { VaultNetwork } from '../types/container';

/**
 * 形式識別子（エントロピーの先頭 1 バイト。DRAFT 7.5 2.1.1 / 11.7）。
 * Format identifier (first byte of the entropy. DRAFT 7.5 2.1.1 / 11.7).
 * bit7 = ネットワークの種類（0 本番 / 1 テスト用）、bit6〜5 = 世代（00 = 1.0）、
 * bit7 = network type (0 real / 1 test), bit6–5 = generation (00 = 1.0),
 * bit4〜3 = 予約（封印時 00）、bit2〜0 = チェーン（000 = Bitcoin）。
 * bit4–3 = reserved (00 at sealing), bit2–0 = chain (000 = Bitcoin).
 * 復元時の値はヒントにすぎず、確定は検証規則 V1・V2 と AEAD が行う。
 * The value at recovery is only a hint; validation rules V1 and V2 and AEAD make the final decision.
 */
export const FORMAT_ID = {
  TEST_BIT: 0x80,
  GEN_SHIFT: 5,
  GEN_1_0: 0b00,
  RESERVED_MASK: 0x18,
  CHAIN_MASK: 0x07,
  CHAIN_BITCOIN: 0b000,
  CHAIN_SYMBOL: 0b001, // 予定
                       // Planned
} as const;

export interface FormatId {
  isTest: boolean;
  /** 0 = 1.0, 1 = 2.0, 2 = 3.0, 3 = 拡張 */
  /** 0 = 1.0, 1 = 2.0, 2 = 3.0, 3 = extension */
  generation: number;
  /** 0 以外は「新しい形式の可能性」 */
  /** Anything other than 0 means "possibly a newer format" */
  reserved: number;
  chain: number;
}

/** 1.0 が封印時に書き込む値（本番 0x00、テスト用 0x80） */
/** Value written by 1.0 at sealing (real 0x00, test 0x80) */
export function formatIdByte10(isTest: boolean): number {
  return (isTest ? FORMAT_ID.TEST_BIT : 0) | (FORMAT_ID.GEN_1_0 << FORMAT_ID.GEN_SHIFT) | FORMAT_ID.CHAIN_BITCOIN;
}

/** ネットワークが「テスト用」か（識別子の bit7） */
/** Whether the network is "test" (bit7 of the identifier) */
export function isTestNetwork(network: VaultNetwork): boolean {
  return network !== 'mainnet';
}

/** 封印用エントロピーの生成（直接書き込み）。2.2 の範囲外でやり直す場合も、これを呼び直す */
/** Generates the sealing entropy (writes it directly). When retrying because it is outside the range in 2.2, call this again */
export function generateEntropy10(isTest: boolean): Uint8Array {
  const e = new Uint8Array(32);
  crypto.getRandomValues(e);
  e[0] = formatIdByte10(isTest);
  return e;
}

/** 復元時の読み取り。結果はヒントであり、確定は V1・V2 と AEAD が行う */
/** Read at recovery. The result is a hint; V1, V2 and AEAD make the final decision */
export function readFormatId(entropy32: Uint8Array): FormatId {
  const b = entropy32[0];
  return {
    isTest: (b & FORMAT_ID.TEST_BIT) !== 0,
    generation: (b >> FORMAT_ID.GEN_SHIFT) & 0x03,
    reserved: (b & FORMAT_ID.RESERVED_MASK) >> 3,
    chain: b & FORMAT_ID.CHAIN_MASK,
  };
}

/** 1.0 のツールが「既知の形式」として扱えるか（それ以外も、案内のうえフォールバックで探す） */
/** Whether the 1.0 tool can treat it as a "known format" (others are still searched as a fallback, with guidance) */
export function isKnownFormat10(id: FormatId): boolean {
  return id.generation === FORMAT_ID.GEN_1_0 && id.reserved === 0 && id.chain === FORMAT_ID.CHAIN_BITCOIN;
}

/**
 * 復元で探すネットワークの順番（5.2 経路 A 手順 2）。
 * Order of networks to search during recovery (5.2 path A step 2).
 * - 既知の形式なら、識別子が示す種類（本番 / テスト用）を先に、残りを後に探す。
 * - For a known format, search the type the identifier indicates (real / test) first, and the rest after.
 * - 未知の形式なら、基本順（mainnet → testnet4 → signet …）のまま全部を探す。
 * - For an unknown format, search everything in the base order (mainnet → testnet4 → signet …).
 * どの場合も、渡されたネットワークはすべて試す（1.0 / Bitcoin のフォールバック）。
 * In every case, all networks passed in are tried (1.0 / Bitcoin fallback).
 */
export function networkSearchOrder(
  entropy32: Uint8Array,
  networks: readonly VaultNetwork[]
): { order: VaultNetwork[]; known: boolean; id: FormatId } {
  const id = readFormatId(entropy32);
  const known = isKnownFormat10(id);
  if (!known) return { order: [...networks], known, id };
  const first = networks.filter((n) => isTestNetwork(n) === id.isTest);
  const rest = networks.filter((n) => isTestNetwork(n) !== id.isTest);
  return { order: [...first, ...rest], known, id };
}
