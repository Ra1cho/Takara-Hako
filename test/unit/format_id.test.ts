// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import {
  formatIdByte10,
  generateEntropy10,
  isKnownFormat10,
  networkSearchOrder,
  readFormatId,
} from '../../src/crypto/format_id';
import { entropy32ToWords24, words24ToEntropy32 } from '../../src/crypto/mnemonic';
import { prepareSealSession } from '../../src/engine/sealer';
import { ContentType, VaultNetwork } from '../../src/types/container';

const MAIN_WORDS = ['abandon', 'ability', 'able', 'about', 'above', 'absent', 'absorb', 'abstract'];
const TEST_WORDS = ['length', 'lens', 'leopard', 'lesson', 'letter', 'level', 'liar', 'liberty'];
const ALL: VaultNetwork[] = ['mainnet', 'testnet4', 'signet', 'regtest'];

function ent(first: number): Uint8Array {
  const e = new Uint8Array(32).fill(0x5a);
  e[0] = first;
  return e;
}

describe('形式識別子（DRAFT 7.5 2.1.1・第 7 章 14）', () => {
  it('1.0 が書き込む値は本番 0x00・テスト用 0x80', () => {
    expect(formatIdByte10(false)).toBe(0x00);
    expect(formatIdByte10(true)).toBe(0x80);
  });

  it.each([
    [false, MAIN_WORDS, 0x00],
    [true, TEST_WORDS, 0x80],
  ])('生成した単語の 1 語目が 2.1.1 の 8 語に入り、チェックサムが通る（isTest=%s）', (isTest, words, byte) => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const e = generateEntropy10(isTest);
      expect(e[0]).toBe(byte);
      const w = entropy32ToWords24(e);
      const first = w.split(' ')[0];
      expect(words).toContain(first);
      seen.add(first);
      expect(Array.from(words24ToEntropy32(w))).toEqual(Array.from(e));
    }
    expect(seen.size).toBeGreaterThan(4); // 残り 3bit は乱数なので複数の語が出る
                                          // The remaining 3 bits are random, so multiple words appear
  });

  it('読み取りと既知判定', () => {
    expect(readFormatId(ent(0x00))).toEqual({ isTest: false, generation: 0, reserved: 0, chain: 0 });
    expect(readFormatId(ent(0x80))).toEqual({ isTest: true, generation: 0, reserved: 0, chain: 0 });
    expect(readFormatId(ent(0xa1))).toEqual({ isTest: true, generation: 1, reserved: 0, chain: 1 });
    expect(readFormatId(ent(0x18)).reserved).toBe(3);
    expect(isKnownFormat10(readFormatId(ent(0x00)))).toBe(true);
    expect(isKnownFormat10(readFormatId(ent(0x80)))).toBe(true);
    for (const b of [0x20, 0x21, 0x08, 0x10, 0x01, 0x07, 0xa0, 0x3e]) expect(isKnownFormat10(readFormatId(ent(b)))).toBe(false);
  });

  it('探索順: 識別子が示す種類を先に、残りも必ず試す。未知の形式は基本順', () => {
    expect(networkSearchOrder(ent(0x00), ALL)).toMatchObject({ order: ['mainnet', 'testnet4', 'signet', 'regtest'], known: true });
    expect(networkSearchOrder(ent(0x80), ALL)).toMatchObject({ order: ['testnet4', 'signet', 'regtest', 'mainnet'], known: true });
    expect(networkSearchOrder(ent(0x80), ['mainnet', 'testnet4', 'signet'])).toMatchObject({ order: ['testnet4', 'signet', 'mainnet'] });
    const unk = networkSearchOrder(ent(0x3e), ALL);
    expect(unk.known).toBe(false);
    expect(unk.order).toEqual(ALL);
    // 識別子を導入する前の封印（先頭が任意の値）でも、すべてのネットワークが対象に残る
    // Even for seals from before the identifier was introduced (arbitrary first value), all networks remain candidates
    for (let b = 0; b < 256; b++) expect(networkSearchOrder(ent(b), ALL).order.slice().sort()).toEqual(ALL.slice().sort());
  });

  it.each([
    ['mainnet', 0x00],
    ['testnet4', 0x80],
    ['signet', 0x80],
    ['regtest', 0x80],
  ] as [VaultNetwork, number][])('封印セッションの 24 単語は先頭 1 バイトが識別子（%s）', async (network, byte) => {
    const s = await prepareSealSession({
      container: { contentType: ContentType.UTF8_TEXT, filename: '', payload: new TextEncoder().encode('x') },
      network,
    });
    expect(words24ToEntropy32(s.words24)[0]).toBe(byte);
  });
});
