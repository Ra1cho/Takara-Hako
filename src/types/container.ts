// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
declare global {
  const __TH_TEST__: boolean;
}

export const MAGIC_BYTES = new Uint8Array([0x54, 0x48]); // "TH"
export const FORMAT_VERSION = 0x01; // Takara-hako Format 1

export const LIMITS = {
  MAX_PAYLOAD: 1024,
  MAX_NAME: 32,
  MIN_CT: 19,          // 2 + 0 + 1 + 16
  MAX_CT: 1074,        // 2 + 32 + 1024 + 16
  HEADER_FIXED: 24,
  HEADER_CT_CAP: 56,
  MIN_HEADER_CELL: 43, // 24 + 19
  MAX_CELL: 80,
  DATA_FIXED: 4,
  DATA_CT_CAP: 76,
  MAX_TX: 15,
  MAX_TX0_INPUTS: 20,
} as const;

export const RECOVERY = {
  CONFIRMED_PAGE_SIZE: 25,
  DEFAULT_MAX_PAGES: 40, // 確認済み TX 約 1,000 件分。到達したら選択肢を示す（5.2）
                         // About 1,000 confirmed TXs' worth. When reached, present the options (5.2)
} as const;

export enum CellType {
  HEADER = 0x01,
  DATA = 0x02,
}

export enum ContentType {
  BINARY = 0x00,
  UTF8_TEXT = 0x01,
}

export type ProductionNetwork = 'mainnet' | 'testnet4' | 'signet';
export type VaultNetwork = ProductionNetwork | 'regtest';

/** 封印側の入力（厳密検査後） */
/** Sealing-side input (after strict checks) */
export interface PlaintextContainer {
  contentType: ContentType;
  filename: string;     // NFC 正規化済み・禁止集合なし・UTF-8 で 0..32 バイト
                        // NFC-normalized, no forbidden characters, 0..32 bytes in UTF-8
  payload: Uint8Array;  // 1..1024 バイト
                        // 1..1024 bytes
}

/** 復元側の出力（寛容規則。例外を投げない） */
/** Recovery-side output (lenient rules; does not throw) */
export interface RecoveredContainer {
  contentType: ContentType;
  filename: string;           // サニタイズ前の復元名（空文字あり）
                              // Recovered name before sanitizing (may be empty)
  sanitizedFilename: string;  // 保存用に無害化されたファイル名
                              // File name sanitized for saving
  payload: Uint8Array;
  warnings: string[];         // 異常は警告として返す（出力は止めない）
                              // Anomalies are returned as warnings (output is not stopped)
  rawDecrypted: Uint8Array;   // 認証済みの復号結果そのもの（UI は常に保存可能にする）
                              // The authenticated decryption result itself (the UI always lets it be saved)
}
