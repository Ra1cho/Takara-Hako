// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist as englishWordlist } from '@scure/bip39/wordlists/english';

/**
 * 入力されたニーモニック文字列を正規化する（DRAFT 7.3 2.1）:
 * Normalizes the entered mnemonic string (DRAFT 7.3 2.1):
 * 英小文字化、前後空白の除去、連続空白の単一スペース化。
 * lowercases, trims surrounding whitespace, and collapses runs of whitespace into a single space.
 */
export function normalizeMnemonicInput(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * 32 バイトのエントロピーから BIP-39 英語 24 単語を生成する。
 * Generates BIP-39 English 24 words from 32 bytes of entropy.
 */
export function entropy32ToWords24(entropy32: Uint8Array): string {
  if (entropy32.length !== 32) {
    throw new Error('Entropy must be 32 bytes for 24-word mnemonic');
  }
  return entropyToMnemonic(entropy32, englishWordlist);
}

/**
 * 24 単語から 32 バイトのエントロピーを復元する（標準 PBKDF2 シードは使わない）。
 * Restores 32 bytes of entropy from 24 words (the standard PBKDF2 seed is not used).
 * 単語数違い・未知の単語・チェックサム不一致は明確に区別可能な例外を投げる。
 * Wrong word count, unknown words, and checksum mismatch throw clearly distinguishable exceptions.
 */
export function words24ToEntropy32(rawInput: string): Uint8Array {
  const normalized = normalizeMnemonicInput(rawInput);
  if (!normalized) {
    throw new Error('24 words are required');
  }
  const words = normalized.split(' ');
  if (words.length !== 24) {
    throw new Error(`Expected exactly 24 words, got ${words.length}`);
  }
  for (let i = 0; i < words.length; i++) {
    if (!englishWordlist.includes(words[i])) {
      throw new Error(`Word #${i + 1} ("${words[i]}") is not in the BIP-39 English wordlist`);
    }
  }
  if (!validateMnemonic(normalized, englishWordlist)) {
    throw new Error('Mnemonic checksum mismatch; please check word order and spelling');
  }
  const ent = mnemonicToEntropy(normalized, englishWordlist);
  if (ent.length !== 32) {
    throw new Error('Decoded entropy is not 32 bytes');
  }
  return ent;
}

export { englishWordlist };
