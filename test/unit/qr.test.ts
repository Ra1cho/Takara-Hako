// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { encodeQr } from '../../src/ui/qr';

const golden = JSON.parse(readFileSync(resolve(__dirname, '../fixtures/qr/golden_v1.json'), 'utf-8')) as {
  cases: { t: string; mask: number; version: number; rows: string[] }[];
};

describe('U-18 入金先 QR コード（自前実装）', () => {
  it('OpenCV で読み取りを確認済みの行列と一致する', () => {
    expect(golden.cases.length).toBeGreaterThan(0);
    for (const c of golden.cases) {
      const q = encodeQr(c.t, c.mask);
      expect(q.version).toBe(c.version);
      expect(q.modules.map((r) => r.map((b) => (b ? '1' : '0')).join(''))).toEqual(c.rows);
    }
  });
  it('BIP-21 の最長級（mainnet・金額付き）が収まり、長すぎる入力は例外', () => {
    const q = encodeQr('bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=21000000.00000000');
    expect(q.size).toBe(q.version * 4 + 17);
    expect(q.mask).toBeGreaterThanOrEqual(0);
    expect(() => encodeQr('z'.repeat(400))).toThrow();
  });
});
