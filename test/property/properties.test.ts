// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { FakeEsplora } from '../harness/backend/FakeEsplora';
import { makeClient, nextDeterministicSecrets, sealDeterministic } from '../harness/det/det';
import { recoverByWords } from '../../src/engine/recoverer';
import { packCells, unpackCells } from '../../src/container/packer';
import { totalRequired, ReservePreset, DUST_P2WPKH, totalFees, CPFP_CHILD_VSIZE, VSIZE_UPPER, VSIZE_PER_EXTRA_INPUT, reserveForPreset } from '../../src/chain/cost';
import { buildSignedCpfpChild, buildSignedVaultChain, fundingKeyToAccount } from '../../src/chain/tx_builder';
import { decryptVault, deriveAead, deriveFundingKey, encryptVault } from '../../src/crypto/vault';
import { sha256 } from '@noble/hashes/sha2';
import { ContentType, LIMITS } from '../../src/types/container';

const NUM_RUNS = Number(process.env.TH_PROP_RUNS ?? 200);
const asciiName = fc.stringMatching(/^[a-z0-9_-]{0,32}$/);

describe('P-01 任意の本文・名前・種別 → 封印 → 復元', () => {
  it('本文が一致', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ minLength: 1, maxLength: 1024 }),
        asciiName,
        async (payload, name) => {
          const fake = new FakeEsplora({ network: 'testnet4' });
          const client = makeClient(fake);
          const sealed = await sealDeterministic(fake, client, { payload, name });
          const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
          expect(a.status).toBe('recovered');
          if (a.status === 'recovered') expect(a.primary.container.rawDecrypted).toEqual(sealed.container);
        }
      ),
      { numRuns: Math.min(NUM_RUNS, 60) }
    );
  }, 120_000);
});

describe('P-02/P-03 改ざん・並べ替え・重複・欠落は無警告で成功しない', () => {
  it('任意の 1 バイト変異は復号失敗か検証拒否', async () => {
    const secrets = nextDeterministicSecrets('p02');
    const payload = Uint8Array.from({ length: 400 }, (_, i) => i & 0xff);
    const { key, nonce } = await deriveAead(secrets.entropy32, secrets.salt16);
    const container = new Uint8Array([0, 0, ...payload]);
    const { ciphertextAndTag } = await encryptVault(container, key, nonce);
    const cells = packCells(ciphertextAndTag, secrets.salt16);
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: cells.length - 1 }),
        fc.nat({ max: 79 }),
        fc.integer({ min: 1, max: 255 }),
        async (ci, bi, xor) => {
          const mut = cells.map((c) => c.slice());
          if (bi >= mut[ci].length) return;
          mut[ci][bi] ^= xor;
          let ok = false;
          try {
            const r = unpackCells(mut);
            await decryptVault(r.ciphertextAndTag, key, nonce, r.aad8);
            ok = true; // salt 部分の変異は鍵に影響しないが AAD 外のため…下で個別に確認
                       // Mutating the salt part does not affect the key, but it is outside the AAD, so… checked separately below
          } catch {
            ok = false;
          }
          // salt (header[8..23]) の変異のみ、セル検証と AEAD の両方を通る可能性がある（鍵は別 salt で再導出される）
          // Only a mutation of the salt (header[8..23]) might pass both cell validation and AEAD (the key is re-derived with the other salt)
          if (ci === 0 && bi >= 8 && bi < 24) {
            const r2 = unpackCells(mut);
            const { key: k2, nonce: n2 } = await deriveAead(secrets.entropy32, r2.salt16);
            await expect(decryptVault(r2.ciphertextAndTag, k2, n2, r2.aad8)).rejects.toThrow();
            return;
          }
          expect(ok).toBe(false);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
  it('セルの並べ替え・重複・欠落はすべて拒否', () => {
    const cells = packCells(Uint8Array.from({ length: 500 }, (_, i) => i & 0xff), new Uint8Array(16));
    fc.assert(
      fc.property(fc.nat({ max: cells.length - 1 }), fc.nat({ max: cells.length - 1 }), (i, j) => {
        if (i === j) return;
        const sw = cells.map((c) => c.slice());
        [sw[i], sw[j]] = [sw[j], sw[i]];
        expect(() => unpackCells(sw)).toThrow();
        const dup = [...cells.slice(0, j + 1), cells[j], ...cells.slice(j + 1)];
        expect(() => unpackCells(dup)).toThrow();
        const miss = cells.filter((_, idx) => idx !== (j === 0 ? cells.length - 1 : j));
        expect(() => unpackCells(miss)).toThrow();
      }),
      { numRuns: NUM_RUNS }
    );
  });
});

describe('P-04 totalRequired の単調性・下限・整数性', () => {
  it('性質', () => {
    const preset = fc.constantFrom<ReservePreset>('none', 'standard', 'high');
    fc.assert(
      fc.property(fc.integer({ min: 1000, max: 200_000 }), fc.integer({ min: 1, max: 15 }), fc.integer({ min: 1, max: 19 }), preset,
        (r, n, k, p) => {
          const v = totalRequired(n, r, p, k);
          expect(Number.isInteger(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(totalFees(n, r, k) + DUST_P2WPKH);
          expect(totalRequired(n, r + 1, p, k)).toBeGreaterThanOrEqual(v);
          expect(totalRequired(n, r, p, k + 1)).toBeGreaterThan(v);
          if (n < 15) expect(totalRequired(n + 1, r, p, k)).toBeGreaterThan(v);
        }),
      { numRuns: NUM_RUNS * 5 }
    );
  });
});

describe('P-05 vsize 上限（TX0・データ TX・CPFP 子 TX）', () => {
  it('任意サイズ・k で上限以下', async () => {
    const secrets = nextDeterministicSecrets('p05');
    const sk = await deriveFundingKey(secrets.entropy32);
    const account = fundingKeyToAccount(sk, 'testnet4');
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 19, max: 1074 }), fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1000, max: 20_000 }),
        async (ctLen, k, rate) => {
          const ct = Uint8Array.from({ length: ctLen }, (_, i) => (i * 13) & 0xff);
          const cells = packCells(ct, new Uint8Array(16).fill(1));
          const utxos = Array.from({ length: k }, (_, i) => ({
            txid: Buffer.from(sha256(new Uint8Array([i, k, ctLen & 0xff]))).toString('hex'),
            vout: 0,
            value: Math.ceil(totalRequired(cells.length, rate, 'high', k) / k) + 100,
            confirmed: true,
          }));
          const built = buildSignedVaultChain({ account, selectedUtxos: utxos, cells, rateMilli: rate });
          expect(built.vsizes[0]).toBeLessThanOrEqual(VSIZE_UPPER + VSIZE_PER_EXTRA_INPUT * (k - 1));
          for (const v of built.vsizes.slice(1)) expect(v).toBeLessThanOrEqual(VSIZE_UPPER);
          const child = buildSignedCpfpChild({
            account,
            parentTxid: built.txids[built.txids.length - 1],
            parentValue: built.finalReserveValue,
            childFee: Math.max(0, built.finalReserveValue - DUST_P2WPKH),
            network: 'testnet4',
          });
          expect(child.vsize).toBeLessThanOrEqual(CPFP_CHILD_VSIZE);
        }),
      { numRuns: Math.min(NUM_RUNS, 100) }
    );
  }, 180_000);
  it('R が実測パッケージ手数料率 rT に到達する', async () => {
    const secrets = nextDeterministicSecrets('p05b');
    const account = fundingKeyToAccount(await deriveFundingKey(secrets.entropy32), 'testnet4');
    for (const [n, k, r0, preset] of [[15, 1, 1000, 'standard'], [15, 2, 1000, 'high'], [5, 1, 1500, 'standard'], [2, 3, 2000, 'high']] as const) {
      const ctLen = Math.min(LIMITS.MAX_CT, 56 + 76 * (n - 1));
      const ct = Uint8Array.from({ length: ctLen }, (_, i) => i & 0xff);
      const cells = packCells(ct, new Uint8Array(16).fill(2));
      expect(cells.length).toBe(n);
      const total = totalRequired(n, r0, preset, k);
      const utxos = Array.from({ length: k }, (_, i) => ({
        txid: Buffer.from(sha256(new Uint8Array([i, n, 9]))).toString('hex'), vout: 0,
        value: Math.ceil(total / k), confirmed: true,
      }));
      const built = buildSignedVaultChain({ account, selectedUtxos: utxos, cells, rateMilli: r0 });
      const R = reserveForPreset(preset, r0, n, k);
      const rT = preset === 'standard' ? Math.max(3 * r0, 5000) : Math.max(6 * r0, 20000);
      const extra = built.finalReserveValue - R; // 超過分（端数切り上げ）
                                                 // Excess (fraction rounded up)
      const childFee = built.finalReserveValue - DUST_P2WPKH; // R 全額を子の手数料にする最大ケース
                                                              // Maximum case where all of R goes to the child's fee
      const child = buildSignedCpfpChild({
        account, parentTxid: built.txids[n - 1], parentValue: built.finalReserveValue, childFee, network: 'testnet4',
      });
      const pkgVsize = built.vsizes.reduce((a, b) => a + b, 0) + child.vsize;
      const pkgFee = built.totalPaidFees + childFee;
      expect(extra).toBeGreaterThanOrEqual(0);
      expect(pkgFee * 1000 / pkgVsize).toBeGreaterThanOrEqual(rT);
    }
  });
});

void ContentType;
