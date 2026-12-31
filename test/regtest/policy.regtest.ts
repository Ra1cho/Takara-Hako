// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * R 系（テスト計画 v1.2 6.4）のうち、ノードのポリシーと TX の独立検証にかかわるもの。
 * Of group R (test plan v1.2 6.4), the tests concerning node policy and independent TX verification.
 * R-01・R-02・R-03・R-04・R-05・R-06・R-07・R-15・R-16。
 * R-01, R-02, R-03, R-04, R-05, R-06, R-07, R-15, R-16.
 * 手元にある Bitcoin Core の各版（availableMatrix）で同じテストを回す。
 * Runs the same tests on each locally available Bitcoin Core version (availableMatrix).
 * 実行: npm run test:regtest（TH_BITCOIN_DIR で置き場所、TH_NODES=N-A,N-B などで絞り込み）
 * Run: npm run test:regtest (location via TH_BITCOIN_DIR; filter with TH_NODES=N-A,N-B etc.)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RegtestNode, availableMatrix, RpcError } from '../harness/regtest/node';
import { RegtestShim } from '../harness/backend/RegtestShim';
import { fundAndBuild, newVault, opReturn, signRaw } from '../harness/regtest/vault';
import { EsploraClient } from '../../src/network/esplora';
import { planCpfp, sendCpfp } from '../../src/engine/maintenance';
import { buildOpReturnScript } from '../../src/container/packer';
import { bytesToHex } from '../../src/chain/verify';
import { CPFP_CHILD_VSIZE, VSIZE_PER_EXTRA_INPUT, VSIZE_UPPER, parseRateMilli } from '../../src/chain/cost';
import { buildSignedVaultChain } from '../../src/chain/tx_builder';
import { record } from './record';

const matrix = availableMatrix();

describe.skipIf(matrix.length === 0)('R 系（ポリシー）', () => {
  for (const spec of matrix) {
    describe(`${spec.label} Core ${spec.version} ${spec.args.join(' ')}`, () => {
      const node = new RegtestNode(spec);
      let shim: RegtestShim;
      let client: EsploraClient;
      const obs = (id: string, value: unknown) => record(spec, id, value);

      beforeAll(async () => {
        await node.start();
        await node.ensureWallet();
        shim = new RegtestShim(node);
        client = new EsploraClient({ baseUrls: [shim.baseUrl], fetchImpl: shim.fetch, baseBackoffMs: 1, maxRetriesPerEndpoint: 1 });
        obs('node', { version: (await node.rpc('getnetworkinfo')).subversion, args: spec.args });
      }, 120_000);
      afterAll(async () => {
        await node.stop();
      }, 60_000);

      it('R-01・R-15 15 TX の鎖を TX0 から順に送り、全 TX が mempool に入る。OP_RETURN が一致', async () => {
        const v = await newVault(1024, 32);
        expect(v.cells).toHaveLength(15);
        const { built } = await fundAndBuild(node, v);
        // 参考観測: 配列 testmempoolaccept（版によって直列鎖を拒否する）
        // Reference observation: array testmempoolaccept (some versions reject serial chains)
        try {
          const r = await node.rpc('testmempoolaccept', [built.rawTxHex]);
          obs('R-01 testmempoolaccept(array)', r.map((x: any) => x.allowed ?? x['reject-reason'] ?? x['package-error']));
        } catch (e) {
          obs('R-01 testmempoolaccept(array)', `error: ${(e as Error).message}`);
        }
        for (const hex of built.rawTxHex) await node.rpc('sendrawtransaction', [hex]);
        const pool: string[] = await node.rpc('getrawmempool');
        for (const id of built.txids) expect(pool).toContain(id);
        // R-15: ノードのデコード結果で OP_RETURN のバイト列がセルと一致
        // R-15: the OP_RETURN bytes in the node's decode result match the cell
        for (let i = 0; i < built.rawTxHex.length; i++) {
          const d = await node.rpc('decoderawtransaction', [built.rawTxHex[i]]);
          expect(d.vout[0].scriptPubKey.hex).toBe(bytesToHex(buildOpReturnScript(v.cells[i])));
        }
        obs('R-01', 'all 15 accepted');

        // R-02: 16 個目として CPFP 子 TX（RegtestShim 経由で本番の planCpfp・sendCpfp を使う）
        // R-02: a CPFP child TX as the 16th (uses the production planCpfp and sendCpfp via RegtestShim)
        const { formatThtxs } = await import('../../src/container/thtxs');
        const plan = await planCpfp({
          client,
          thtxsText: formatThtxs('regtest', built.txids[0], built.rawTxHex),
          fundingSpkHex: v.account.scriptPubKeyHex,
          rTargetMilli: 5000,
        });
        expect(plan.unconfirmedCount).toBe(15);
        const child = await sendCpfp({ client, account: v.account, network: 'regtest', plan });
        expect(await node.rpc('getrawmempool')).toContain(child.txid);
        const entry = await node.rpc('getmempoolentry', [child.txid]);
        obs('R-02', { ancestorcount: entry.ancestorcount, childVsize: entry.vsize });
        expect(entry.vsize).toBeLessThanOrEqual(CPFP_CHILD_VSIZE);
        const [hash] = await node.mine(1);
        const blk = await node.rpc('getblock', [hash, 1]);
        for (const id of [...built.txids, child.txid]) expect(blk.tx).toContain(id);
      }, 180_000);

      const cluster = spec.label.startsWith('N-C');
      it('R-03 ネガティブコントロール: 直列鎖の上限（旧版は 26 個目で拒否、クラスター mempool は 64 まで受理）', async () => {
        const v = await newVault(1);
        const u = await node.fund(v.account.address, 100_000, true);
        let prev = u;
        let rejectedAt: number | null = null;
        let reason = '';
        const limit = cluster ? 65 : 26;
        for (let i = 1; i <= limit; i++) {
          const out = prev.value - 200;
          const t = signRaw(v.account, [prev], [{ script: v.account.scriptPubKey, value: out }]);
          try {
            await node.rpc('sendrawtransaction', [t.hex]);
          } catch (e) {
            rejectedAt = i;
            reason = e instanceof RpcError ? e.rpcMessage : String(e);
            break;
          }
          prev = { txid: t.txid, vout: 0, value: out };
        }
        obs('R-03', { rejectedAt, reason });
        // Core 27〜30 は祖先・子孫 25 個の制限。31 以降はクラスター 64 TX の制限（仕様 4.2）
        // Core 27 to 30 limit ancestors/descendants to 25. 31 and later limit clusters to 64 TXs (spec 4.2)
        expect(rejectedAt).toBe(cluster ? 65 : 26);
        expect(reason).toMatch(/too-long-mempool-chain|too many|cluster/i);
        await node.mine(1);
      }, 120_000);

      it('R-04 OP_RETURN のセル長 75・76・80 は受理、81（スクリプト 84B）は版と設定しだい', async () => {
        const v = await newVault(1);
        const results: Record<string, string> = {};
        for (const len of [75, 76, 80, 81]) {
          const u = await node.fund(v.account.address, 10_000, true);
          const t = signRaw(v.account, [u], [
            { script: opReturn(len), value: 0 },
            { script: v.account.scriptPubKey, value: 9_000 },
          ]);
          const [r] = await node.rpc('testmempoolaccept', [[t.hex]]);
          results[len] = r.allowed ? 'accepted' : r['reject-reason'];
        }
        obs('R-04', results);
        expect(results[75]).toBe('accepted');
        expect(results[76]).toBe('accepted');
        expect(results[80]).toBe('accepted');
        const strict = spec.label === 'N-B' || spec.label.startsWith('N-D');
        if (strict) expect(results[81]).toMatch(/datacarrier|scriptpubkey/);
        else expect(results[81]).toBe('accepted');
      }, 120_000);

      it('R-05 非最小プッシュ（L ≤ 75 に OP_PUSHDATA1）の受否（観測）', async () => {
        const v = await newVault(1);
        const u = await node.fund(v.account.address, 10_000, true);
        const t = signRaw(v.account, [u], [
          { script: opReturn(40, 'pushdata1'), value: 0 },
          { script: v.account.scriptPubKey, value: 9_000 },
        ]);
        const [r] = await node.rpc('testmempoolaccept', [[t.hex]]);
        obs('R-05', r.allowed ? 'accepted' : r['reject-reason']);
      }, 60_000);

      it('R-06 ダスト境界: P2WPKH 出力 293 は拒否、294 は受理', async () => {
        const v = await newVault(1);
        const res: Record<number, string> = {};
        for (const val of [293, 294]) {
          const u = await node.fund(v.account.address, 10_000, true);
          const t = signRaw(v.account, [u], [
            { script: v.account.scriptPubKey, value: val },
            { script: v.account.scriptPubKey, value: 9_000 },
          ]);
          const [r] = await node.rpc('testmempoolaccept', [[t.hex]]);
          res[val] = r.allowed ? 'accepted' : r['reject-reason'];
        }
        obs('R-06', res);
        expect(res[293]).toBe('dust');
        expect(res[294]).toBe('accepted');
      }, 60_000);

      it('R-07 vsize の実測: TX0（k=1〜20）・データ TX・CPFP 子 TX が設計上限以内', async () => {
        const v = await newVault(1024, 32); // 15 セル（データ TX はセル 80B = OP_RETURN 83B）
                                            // 15 cells (data TX cell 80B = OP_RETURN 83B)
        const maxByK: Record<number, number> = {};
        for (const k of [1, 2, 5, 10, 20]) {
          const utxos = [];
          for (let i = 0; i < k; i++) utxos.push({ ...(await node.fund(v.account.address, 5_000, false)), confirmed: true });
          await node.mine(1);
          const built = buildSignedVaultChain({ account: v.account, selectedUtxos: utxos, cells: v.cells, rateMilli: 1000 });
          const vs = [];
          for (const hex of built.rawTxHex) vs.push((await node.rpc('decoderawtransaction', [hex])).vsize as number);
          expect(vs[0]).toBeLessThanOrEqual(VSIZE_UPPER + VSIZE_PER_EXTRA_INPUT * (k - 1));
          for (const x of vs.slice(1)) expect(x).toBeLessThanOrEqual(VSIZE_UPPER);
          maxByK[k] = vs[0];
          if (k === 1) maxByK[0] = Math.max(...vs.slice(1)); // 0 = データ TX の最大
                                                             // 0 = maximum for a data TX
        }
        obs('R-07', { tx0ByK: maxByK });
      }, 180_000);

      it('R-16 手数料率の下限: アプリは 0.99 を拒否し 1.000 を受け付ける。1 sat/vB の鎖はノードに受理される', async () => {
        expect(() => parseRateMilli('0.99')).toThrow();
        expect(parseRateMilli('1.000')).toBe(1000);
        const info = await node.rpc('getmempoolinfo');
        obs('R-16', { minrelaytxfee: info.minrelaytxfee, mempoolminfee: info.mempoolminfee });
        const v = await newVault(64);
        const { built } = await fundAndBuild(node, v, { rateMilli: 1000 });
        for (const hex of built.rawTxHex) await node.rpc('sendrawtransaction', [hex]);
        await node.mine(1);
      }, 120_000);
    });
  }
});
