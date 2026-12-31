// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * N-07（テスト計画 6.8）: パーサー類のファジング。任意の入力で、Error 以外の例外・ハング・暴走がないこと。
 * N-07 (test plan 6.8): fuzzing of the parsers. For any input, no exceptions other than Error, no hangs, no runaways.
 * G1 では少ない回数で回し、夜間（G2）は TH_FUZZ_RUNS を大きくして回す。
 * G1 runs a small number of iterations; nightly (G2) runs with a larger TH_FUZZ_RUNS.
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { unpackCells, recoverPlaintextContainer } from '../../src/container/packer';
import { parseThtxs } from '../../src/container/thtxs';
import { extractOpReturnData, checkHeaderTx } from '../../src/chain/verify';
import { decodeBitcoinRawTx } from '../../src/chain/tx_builder';
import { esploraTxToChainTx } from '../../src/network/esplora';
import { bytesToHex } from '../../src/chain/verify';

const RUNS = Number(process.env.TH_FUZZ_RUNS ?? 300);
const MAX_MS = 200; // 1 入力あたりの上限（ハング検出）
                    // Limit per input (hang detection)

/** 戻るか Error を投げるかのどちらかで、時間内に終わること */
/** Either returns or throws an Error, and finishes in time */
function safe(fn: () => unknown) {
  const t0 = performance.now();
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
  }
  expect(performance.now() - t0).toBeLessThan(MAX_MS);
}

const bytes = (max: number) => fc.uint8Array({ minLength: 0, maxLength: max });
const hex = (max: number) => bytes(max).map(bytesToHex);
/** 正しい形に近い入力も混ぜる（魔法の 2 バイトや OP_RETURN 接頭辞から始まるもの） */
/** Also mix in inputs close to the correct form (those starting with the magic 2 bytes or the OP_RETURN prefix) */
const nearCell = fc.oneof(bytes(90), bytes(88).map((b) => Uint8Array.from([0x54, 0x48, ...b])));

describe('N-07 ファジング', () => {
  it('unpackCells', () => {
    fc.assert(fc.property(fc.array(nearCell, { maxLength: 20 }), (cells) => safe(() => unpackCells(cells))), { numRuns: RUNS });
  });
  it('recoverPlaintextContainer（例外を投げない規則）', () => {
    fc.assert(
      fc.property(bytes(1200), (b) => {
        const r = recoverPlaintextContainer(b);
        expect(r.rawDecrypted.length).toBe(b.length);
      }),
      { numRuns: RUNS }
    );
  });
  it('extractOpReturnData', () => {
    fc.assert(
      fc.property(fc.oneof(hex(100), hex(98).map((h) => '6a' + h), hex(97).map((h) => '6a4c' + h), fc.string()), (s) =>
        safe(() => extractOpReturnData(s))
      ),
      { numRuns: RUNS }
    );
  });
  it('parseThtxs', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 4000 }), fc.array(fc.oneof(hex(300), fc.constant('# network=testnet4'), fc.string())).map((l) => l.join('\n'))), (s) =>
        safe(() => parseThtxs(s))
      ),
      { numRuns: RUNS }
    );
  });
  it('生 TX デコーダー', () => {
    const nearTx = bytes(300).map((b) => '02000000' + bytesToHex(b));
    fc.assert(fc.property(fc.oneof(hex(400), nearTx, fc.string()), (s) => safe(() => decodeBitcoinRawTx(s))), { numRuns: RUNS });
  });
  it('Esplora の JSON（esploraTxToChainTx → checkHeaderTx）', () => {
    const vout = fc.record({ scriptpubkey: fc.oneof(hex(90), fc.anything()), value: fc.oneof(fc.integer(), fc.anything()) }, { requiredKeys: [] });
    const vin = fc.record(
      { txid: fc.oneof(hex(32), fc.anything()), vout: fc.anything(), prevout: fc.oneof(fc.constant(null), vout, fc.anything()), witness: fc.anything() },
      { requiredKeys: [] }
    );
    const tx = fc.oneof(
      fc.anything(),
      fc.record({ txid: hex(32), vin: fc.array(vin, { maxLength: 4 }), vout: fc.array(vout, { maxLength: 4 }), status: fc.anything() }, { requiredKeys: [] })
    );
    fc.assert(
      fc.property(tx, (t) =>
        safe(() => {
          const c = esploraTxToChainTx(t as any);
          if (c) checkHeaderTx(c, '0014' + '00'.repeat(20));
        })
      ),
      { numRuns: RUNS }
    );
  });
});
