// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import {
  buildOpReturnScript,
  packCells,
  recoverPlaintextContainer,
  sanitizeDownloadFilename,
  serializePlaintextContainer,
  txCountForCtLen,
  unpackCells,
  validateFilenameForSeal,
} from '../../src/container/packer';
import { extractOpReturnData, bytesToHex } from '../../src/chain/verify';
import { ContentType, LIMITS } from '../../src/types/container';
import {
  parseRateMilli,
  rateMilliFromNumber,
  reserveForPreset,
  selectFundingUtxos,
  totalRequired,
} from '../../src/chain/cost';
import { formatThtxs, parseThtxs } from '../../src/container/thtxs';

const salt = new Uint8Array(16).fill(7);
const mkCt = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 5) & 0xff);

describe('U-01/U-02 packCells / unpackCells', () => {
  const boundaries = [19, 51, 52, 56, 57, 127, 128, 132, 133, 1054, 1074];
  for (const n of boundaries) {
    it(`往復 ct_len=${n}`, () => {
      const ct = mkCt(n);
      const cells = packCells(ct, salt);
      expect(cells.length).toBe(txCountForCtLen(n));
      for (const c of cells) expect(c.length).toBeLessThanOrEqual(80);
      const r = unpackCells(cells);
      expect(r.ciphertextAndTag).toEqual(ct);
      expect(r.salt16).toEqual(salt);
    });
  }
  it('ct_len=1075 は拒否', () => {
    expect(() => packCells(mkCt(1075), salt)).toThrow();
  });
  it('拒否規則', () => {
    const cells = packCells(mkCt(300), salt);
    const mut = (f: (c: Uint8Array[]) => Uint8Array[]) => () => unpackCells(f(cells.map((c) => c.slice())));
    expect(mut((c) => { c[0][6] = 1; return c; })).toThrow();
    expect(mut((c) => { c[0][0] = 0; return c; })).toThrow();
    expect(mut((c) => { c[0][3] = 2; return c; })).toThrow();
    expect(mut((c) => { c[1][3] = 9; return c; })).toThrow();
    expect(mut((c) => c.slice(0, -1))).toThrow();
    expect(mut((c) => [...c, c[1]])).toThrow();
    expect(mut((c) => { [c[1], c[2]] = [c[2], c[1]]; return c; })).toThrow();
    expect(mut((c) => { c[1] = c[1].slice(0, -1); return c; })).toThrow();
    expect(() => unpackCells([])).toThrow();
  });
});

describe('U-03 OP_RETURN 符号化', () => {
  it('L=5,75,76,80 を往復、4/81 は拒否', () => {
    for (const L of [5, 75, 76, 80]) {
      const cell = mkCt(L);
      const s = buildOpReturnScript(cell);
      expect(s.length).toBe(L <= 75 ? L + 2 : L + 3);
      expect(extractOpReturnData(bytesToHex(s))).toEqual(cell);
    }
    expect(() => buildOpReturnScript(mkCt(4))).toThrow();
    expect(() => buildOpReturnScript(mkCt(81))).toThrow();
  });
  it('非正準形は null', () => {
    const cell = mkCt(40);
    const nonMinimal = '6a4c28' + bytesToHex(cell); // L<=75 に PUSHDATA1
                                                    // PUSHDATA1 for L<=75
    expect(extractOpReturnData(nonMinimal)).toBeNull();
    expect(extractOpReturnData('6a4d2800' + bytesToHex(cell))).toBeNull(); // PUSHDATA2
    expect(extractOpReturnData('6a05' + 'aa'.repeat(4))).toBeNull();
    expect(extractOpReturnData('6a28' + bytesToHex(cell) + '00')).toBeNull(); // 余剰
                                                                              // Surplus
    expect(extractOpReturnData('6a4c51' + 'aa'.repeat(81))).toBeNull(); // 81B
  });
});

describe('U-04 txCountForCtLen 全数', () => {
  it('19..1074 全件が参照式と一致、範囲外は例外', () => {
    for (let n = 19; n <= 1074; n++) {
      const ref = n <= 56 ? 1 : 1 + Math.floor((n - 56 + 75) / 76);
      expect(txCountForCtLen(n)).toBe(ref);
      expect(ref).toBeLessThanOrEqual(15);
    }
    expect(() => txCountForCtLen(18)).toThrow();
    expect(() => txCountForCtLen(1075)).toThrow();
  });
});

describe('U-05 ファイル名規則', () => {
  const bad = ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\u0000b', 'a\u007fb', 'a\u0085b',
    'a\u200bb', 'a\u202eb', 'a\u2066b', 'a\ufeffb', '.', '..', 'a.', 'a ', 'a.\u00a0', 'CON', 'con.txt', 'COM9', 'nul', 'x'.repeat(33)];
  for (const b of bad) {
    it(`封印拒否: ${JSON.stringify(b)}`, () => {
      expect(() => validateFilenameForSeal(b)).toThrow();
    });
  }
  it('NFC 正規化と 32B 判定', () => {
    expect(validateFilenameForSeal('か\u3099.txt')).toBe('が.txt');
    expect(validateFilenameForSeal('')).toBe('');
    expect(validateFilenameForSeal('x'.repeat(32))).toHaveLength(32);
  });
  it('復元側の無害化', () => {
    expect(sanitizeDownloadFilename('a/b:c.')).toBe('a_b_c');
    expect(sanitizeDownloadFilename('memo.\u00a0')).toBe('memo');
    expect(sanitizeDownloadFilename('CON')).toBe('_CON');
    expect(sanitizeDownloadFilename('..')).toBe('takara-hako-output.bin');
    expect(sanitizeDownloadFilename('')).toBe('takara-hako-output.bin');
    expect(sanitizeDownloadFilename('a\u202eb')).toBe('a_b');
  });
});

describe('U-06 復元の寛容規則', () => {
  const cases: [string, Uint8Array][] = [
    ['2B 未満', new Uint8Array([1])],
    ['空', new Uint8Array(0)],
    ['未知 type', new Uint8Array([9, 0, 1, 2])],
    ['name_len>32', new Uint8Array([0, 40, 1, 2, 3])],
    ['name_len>len', new Uint8Array([0, 5, 1, 2])],
    ['不正 UTF-8 名', new Uint8Array([0, 2, 0xff, 0xfe, 7])],
    ['不正 UTF-8 本文', new Uint8Array([1, 0, 0xff, 0xfe])],
    ['本文 0B', new Uint8Array([0, 0])],
    ['本文 1025B', new Uint8Array([0, 0, ...new Uint8Array(1025)])],
  ];
  for (const [name, input] of cases) {
    it(`例外なし・生バイト保持: ${name}`, () => {
      const r = recoverPlaintextContainer(input);
      expect(r.rawDecrypted).toEqual(input);
      expect(r.sanitizedFilename.length).toBeGreaterThan(0);
      if (name !== '本文 0B') expect(r.warnings.length).toBeGreaterThan(0);
    });
  }
  it('正常系の往復', () => {
    const c = serializePlaintextContainer({
      contentType: ContentType.UTF8_TEXT,
      filename: 'memo.txt',
      payload: new TextEncoder().encode('宝箱'),
    });
    const r = recoverPlaintextContainer(c);
    expect(r.filename).toBe('memo.txt');
    expect(r.warnings).toEqual([]);
  });
  it('封印側は不正 UTF-8 / 範囲外を拒否', () => {
    expect(() => serializePlaintextContainer({ contentType: ContentType.UTF8_TEXT, filename: '', payload: new Uint8Array([0xff]) })).toThrow();
    expect(() => serializePlaintextContainer({ contentType: ContentType.BINARY, filename: '', payload: new Uint8Array(0) })).toThrow();
    expect(() => serializePlaintextContainer({ contentType: ContentType.BINARY, filename: '', payload: new Uint8Array(1025) })).toThrow();
  });
});

describe('U-07 手数料と予備残高 R', () => {
  it('parseRateMilli', () => {
    expect(parseRateMilli('1')).toBe(1000);
    expect(parseRateMilli('1.1')).toBe(1100);
    expect(parseRateMilli('1.001')).toBe(1001);
    expect(parseRateMilli('2.5')).toBe(2500);
    for (const bad of ['0.5', '1.0001', 'abc', '-1', '', '0.999']) expect(() => parseRateMilli(bad)).toThrow();
  });
  it('rateMilliFromNumber', () => {
    expect(rateMilliFromNumber(1.2345)).toBe(1235);
    expect(rateMilliFromNumber(0.1)).toBe(1000);
    expect(() => rateMilliFromNumber(NaN)).toThrow();
    expect(() => rateMilliFromNumber(0)).toThrow();
  });
  it('R の固定値（仕様 4.4）', () => {
    expect(reserveForPreset('standard', 1000, 2)).toBe(2484);
    expect(reserveForPreset('standard', 1000, 5)).toBe(4944);
    expect(reserveForPreset('standard', 1000, 15)).toBe(13144);
    expect(reserveForPreset('high', 1000, 15)).toBe(60919);
    expect(reserveForPreset('none', 1000, 15)).toBe(294);
  });
  it('k に対して単調', () => {
    for (let k = 1; k < 20; k++) {
      expect(totalRequired(15, 1000, 'standard', k + 1)).toBeGreaterThan(totalRequired(15, 1000, 'standard', k));
    }
  });
});

describe('U-08 selectFundingUtxos', () => {
  const u = (txid: string, value: number, confirmed = true) => ({ txid: txid.padEnd(64, '0'), vout: 0, value, confirmed });
  it('未承認を除外', () => {
    const r = selectFundingUtxos([u('a', 1_000_000, false)], 5, 1000, 'standard');
    expect(r.selected.length).toBe(0);
    expect(r.shortfall).toBeGreaterThanOrEqual(294);
  });
  it('十分な 1 UTXO で完了', () => {
    const r = selectFundingUtxos([u('a', 100_000), u('b', 294)], 5, 1000, 'standard');
    expect(r.selected.length).toBe(1);
    expect(r.shortfall).toBe(0);
  });
  it('赤字ダストは除外', () => {
    const need = totalRequired(5, 1000, 'standard', 1);
    const r = selectFundingUtxos([u('a', need - 10), u('b', 294), u('c', 50)], 5, 1000, 'standard');
    expect(r.selected.map((x) => x.value)).toEqual([need - 10]);
    expect(r.shortfall).toBeGreaterThan(0);
  });
  it('複数 UTXO を大きい順に合算', () => {
    const need = totalRequired(5, 1000, 'standard', 2);
    const r = selectFundingUtxos([u('a', Math.floor(need / 2) + 1000), u('b', Math.ceil(need / 2) + 1000)], 5, 1000, 'standard');
    expect(r.selected.length).toBe(2);
    expect(r.shortfall).toBe(0);
  });
  it('不足額はダスト閾値以上で表示', () => {
    const need = totalRequired(5, 1000, 'standard', 2);
    const r = selectFundingUtxos([u('a', need - 1_000_000 + 1_000_000 - 100_000)], 5, 1000, 'standard');
    expect(r.shortfall).toBeGreaterThanOrEqual(294);
  });
  it('20 本上限', () => {
    const many = Array.from({ length: 30 }, (_, i) => u(`m${i}`, 2000 + i));
    const r = selectFundingUtxos(many, 15, 1000, 'high');
    expect(r.selected.length).toBeLessThanOrEqual(LIMITS.MAX_TX0_INPUTS);
  });
});

describe('U-09 .thtxs.txt', () => {
  it('往復・CRLF・BOM・大文字・ヒント', () => {
    const t = formatThtxs('testnet4', 'ab'.repeat(32), ['AA11', 'bb22']);
    const p = parseThtxs(t);
    expect(p.rawTxHex).toEqual(['aa11', 'bb22']);
    expect(p.hints.network).toBe('testnet4');
    const p2 = parseThtxs('\uFEFF# network=signet\r\n\r\nAABB\r\n');
    expect(p2.rawTxHex).toEqual(['aabb']);
    expect(p2.hints.network).toBe('signet');
  });
  it('不正行は例外', () => {
    expect(() => parseThtxs('zz')).toThrow();
    expect(() => parseThtxs('abc')).toThrow();
  });
});

describe('U-07 formatRateMilli', () => {
  it('parseRateMilli と往復する', async () => {
    const { formatRateMilli, parseRateMilli } = await import('../../src/chain/cost');
    for (const [m, t] of [[1000, '1'], [1100, '1.1'], [1001, '1.001'], [2500, '2.5'], [12345, '12.345']] as const) {
      expect(formatRateMilli(m)).toBe(t);
      expect(parseRateMilli(t)).toBe(m);
    }
    expect(() => formatRateMilli(1.5)).toThrow();
  });
});
