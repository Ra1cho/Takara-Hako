// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 画面の文言を日本語と英語の組で持つための型（一般公開版の英語対応。DRAFT 8.3 7.9）。
 * Type for holding UI text as a Japanese/English pair (English support in the public edition. DRAFT 8.3 7.9).
 * テスト用 UI は日本語（ja）だけを使う。
 * The test UI uses only Japanese (ja).
 */
export type Lang = 'ja' | 'en';

export interface Msg {
  ja: string;
  en: string;
}

/** 日本語と英語の組を作る */
/** Creates a Japanese/English pair */
export const L = (ja: string, en: string): Msg => ({ ja, en });

/** 文字列（言語によらない値）と Msg をつなげる */
/** Joins strings (language-independent values) and Msg values */
export function cat(...parts: (Msg | string)[]): Msg {
  const pick = (k: Lang) => parts.map((p) => (typeof p === 'string' ? p : p[k])).join('');
  return { ja: pick('ja'), en: pick('en') };
}
