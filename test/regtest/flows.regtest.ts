// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * R 系（テスト計画 v1.2 6.4）のうち、本番のエンジン関数を RegtestShim 経由で動かすもの。
 * Of group R (test plan v1.2 6.4), the tests that run the production engine functions via RegtestShim.
 * R-08p・R-08（停滞 → CPFP → 一括採掘）、R-09（mempool 消失 → 再送）、R-10（リオルグ）、
 * R-08p and R-08 (stall → CPFP → mined together), R-09 (mempool loss → resend), R-10 (reorg),
 * R-11（承認数の制御）、R-12（大量スパム）、R-13（未承認入金の RBF 差し替え）。
 * R-11 (controlling the confirmation count), R-12 (mass spam), R-13 (RBF replacement of unconfirmed funding).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { RegtestNode, availableMatrix, NodeSpec, btcToSats } from '../harness/regtest/node';
import { RegtestShim } from '../harness/backend/RegtestShim';
import { fundAndBuild, newVault } from '../harness/regtest/vault';
import { EsploraClient } from '../../src/network/esplora';
import { planCpfp, sendCpfp } from '../../src/engine/maintenance';
import { prepareSealSession, broadcastOrResumeRawTxs, resumeFromThtxsText, getChainConfirmationStatus } from '../../src/engine/sealer';
import { recoverByRootTxid, recoverByWords } from '../../src/engine/recoverer';
import { ContentType } from '../../src/types/container';
import { ReservePreset } from '../../src/chain/cost';
import { record } from './record';

const matrix = availableMatrix();

function clientFor(shim: RegtestShim) {
  return new EsploraClient({ baseUrls: [shim.baseUrl], fetchImpl: shim.fetch, baseBackoffMs: 1, maxRetriesPerEndpoint: 1 });
}

async function setup(spec: NodeSpec, extra: string[] = []) {
  const node = new RegtestNode(spec, extra);
  await node.start();
  await node.ensureWallet();
  const shim = new RegtestShim(node);
  return { node, shim, client: clientFor(shim) };
}

// ------------------------------------------------------------------ R-08p・R-08（全版）
// ------------------------------------------------------------------ R-08p and R-08 (all versions)

describe.skipIf(matrix.length === 0)('R-08p・R-08 停滞 → CPFP → 一括採掘（-blockmintxfee=3 sat/vB）', () => {
  for (const spec of matrix) {
    describe(`${spec.label} Core ${spec.version}`, () => {
      let env: Awaited<ReturnType<typeof setup>>;
      beforeAll(async () => {
        env = await setup(spec, ['-blockmintxfee=0.00003000']);
      });
      afterAll(async () => env.node.stop());

      const cases: { k: number; preset: ReservePreset; target: number; payload: number }[] = [
        { k: 1, preset: 'standard', target: 5000, payload: 256 },
        { k: 3, preset: 'standard', target: 5000, payload: 256 },
        { k: 1, preset: 'high', target: 20000, payload: 1024 },
        { k: 4, preset: 'high', target: 20000, payload: 64 },
      ];
      for (const c of cases) {
        it(`k=${c.k} プリセット ${c.preset}（rT ${c.target / 1000} sat/vB）`, async () => {
          const { node, client } = env;
          const v = await newVault(c.payload);
          const { built, thtxs } = await fundAndBuild(node, v, { rateMilli: 1000, preset: c.preset, k: c.k });
          for (const hex of built.rawTxHex) await node.rpc('sendrawtransaction', [hex]);

          // R-08p ①③: 1 sat/vB の鎖だけでは採掘されない（-blockmintxfee が generatetoaddress に効く）
          // R-08p ①③: the 1 sat/vB chain alone is not mined (-blockmintxfee applies to generatetoaddress)
          await node.mine(1);
          const pool1: string[] = await node.rpc('getrawmempool');
          const stalled = built.txids.every((id) => pool1.includes(id));
          record(spec, `R-08p stalled k=${c.k} ${c.preset}`, stalled);
          expect(stalled).toBe(true);

          // CPFP（第 4.4 節の式、本番の planCpfp・sendCpfp）
          // CPFP (formula in section 4.4; production planCpfp and sendCpfp)
          const plan = await planCpfp({ client, thtxsText: thtxs, fundingSpkHex: v.account.scriptPubKeyHex, rTargetMilli: c.target });
          const child = await sendCpfp({ client, account: v.account, network: 'regtest', plan });

          // R-08p ②③ と R-08 ①: 子を足すと、鎖と子が同じブロックに一括採掘される
          // R-08p ②③ and R-08 ①: adding the child gets the chain and the child mined together in the same block
          const [hash] = await node.mine(1);
          const blk = await node.rpc('getblock', [hash, 2]);
          const ids = [...built.txids, child.txid];
          const inBlock = (blk.tx as any[]).filter((t) => ids.includes(t.txid));
          expect(inBlock.map((t) => t.txid).sort()).toEqual([...ids].sort());
          expect(built.txids[0]).toBe(blk.tx.find((t: any) => t.txid === built.txids[0]).txid); // Root TXID は不変
                                                                                                // The Root TXID does not change

          // R-08 ②: 実測の合計手数料 ÷ 実測の合計 vsize ≥ rT
          // R-08 ②: measured total fee ÷ measured total vsize ≥ rT
          const fees = inBlock.reduce((a, t) => a + btcToSats(t.fee), 0);
          const vsize = inBlock.reduce((a, t) => a + t.vsize, 0);
          const rate = (fees * 1000) / vsize;
          record(spec, `R-08 k=${c.k} ${c.preset}`, { txCount: ids.length, fees, vsize, rateMilli: Math.round(rate), target: c.target, childFee: child.fee });
          expect(rate).toBeGreaterThanOrEqual(c.target);
        });
      }
    });
  }
});

// ------------------------------------------------------------------ R-09〜R-13（N-A と最古の N-D）
// ------------------------------------------------------------------ R-09 to R-13 (N-A and the oldest N-D)

const flowNodes = matrix.filter((n, i, a) => n.label === 'N-A' || n.label === 'N-C' || n === a.filter((x) => x.label.startsWith('N-D')).slice(-1)[0]);

describe.skipIf(flowNodes.length === 0)('R-09〜R-13 復元・再送・承認数', () => {
  for (const spec of flowNodes) {
    describe(`${spec.label} Core ${spec.version}`, () => {
      let env: Awaited<ReturnType<typeof setup>>;
      beforeAll(async () => {
        env = await setup(spec);
      });
      afterAll(async () => env.node.stop());

      it('R-11 承認数の制御: 1 承認まで UTXO を選ばない。6 承認で完了', async () => {
        const { node, client } = env;
        const s = await prepareSealSession({
          container: { contentType: ContentType.UTF8_TEXT, filename: '', payload: new TextEncoder().encode('R-11') },
          network: 'regtest',
        });
        const need = s.estimateInitialRequired(1000, 'standard').totalRequired;
        await node.fund(s.fundingAddress, need, false);
        const sel0 = s.selectUtxos(await client.getAddressUtxos(s.fundingAddress), 1000, 'standard');
        expect(sel0.selected).toHaveLength(0);
        expect(sel0.shortfall).toBe(need);
        await node.mine(1);
        const sel1 = s.selectUtxos(await client.getAddressUtxos(s.fundingAddress), 1000, 'standard');
        expect(sel1.shortfall).toBe(0);
        const built = s.buildSignedTransactions({ selectedUtxos: sel1.selected, rateMilli: 1000, preset: 'standard' });
        await broadcastOrResumeRawTxs({ client, rawTxHex: built.rawTxHex, checkExistingFirst: true });
        const tail = built.txids[built.txids.length - 1];
        const seen: Record<number, { c: number; done: boolean }> = {};
        for (const [blocks, mineNow] of [[0, 0], [1, 1], [5, 4], [6, 1]] as const) {
          if (mineNow) await node.mine(mineNow);
          const st = await getChainConfirmationStatus({ client, tailTxid: tail });
          seen[blocks] = { c: st.confirmations, done: st.isComplete6Conf };
        }
        record(spec, 'R-11', seen);
        expect(seen[0]).toEqual({ c: 0, done: false });
        expect(seen[1]).toEqual({ c: 1, done: false });
        expect(seen[5]).toEqual({ c: 5, done: false });
        expect(seen[6]).toEqual({ c: 6, done: true });
      });

      it('R-09 mempool の消失（-persistmempool=0 で再起動）→ .thtxs.txt から全部を再送', async () => {
        const { node, client } = env;
        const v = await newVault(300);
        const { built, thtxs } = await fundAndBuild(node, v);
        for (const hex of built.rawTxHex) await node.rpc('sendrawtransaction', [hex]);
        await node.restart(['-persistmempool=0']);
        expect(await node.rpc('getrawmempool')).toEqual([]);
        const r = await resumeFromThtxsText({ client, thtxsText: thtxs });
        expect(r.txids).toEqual(built.txids);
        expect(r.broadcastedCount).toBe(built.txids.length);
        const pool: string[] = await node.rpc('getrawmempool');
        for (const id of built.txids) expect(pool).toContain(id);
        await node.restart([]);
        await node.mine(1);
        record(spec, 'R-09', { resent: r.broadcastedCount });
      });

      it('R-10 リオルグ: invalidateblock で巻き戻し → 索引が追従 → 再承認。6 承認の判定も追従', async () => {
        const { node, client } = env;
        const v = await newVault(200);
        const { built } = await fundAndBuild(node, v);
        for (const hex of built.rawTxHex) await node.rpc('sendrawtransaction', [hex]);
        const [first] = await node.mine(6);
        const tail = built.txids[built.txids.length - 1];
        expect((await getChainConfirmationStatus({ client, tailTxid: tail })).isComplete6Conf).toBe(true);

        await node.rpc('invalidateblock', [first]);
        const pool: string[] = await node.rpc('getrawmempool');
        for (const id of built.txids) expect(pool).toContain(id); // mempool に戻る
                                                                  // Returns to the mempool
        const back = await getChainConfirmationStatus({ client, tailTxid: tail });
        expect(back).toMatchObject({ confirmed: false, isComplete6Conf: false });
        const rec = await recoverByRootTxid({ client, words24: v.words, rootTxid: built.txids[0], network: 'regtest' });
        expect(new TextDecoder().decode(rec.container.payload)).toBe(new TextDecoder().decode(v.payload));

        // 別の枝で再び承認（無効化したブロックと同じハッシュにならないよう、別のアドレスへ採掘する）
        // Confirmed again on another branch (mine to a different address so the hash does not match the invalidated block)
        const other: string = await node.rpc('getnewaddress', [], 'miner');
        await node.rpc('generatetoaddress', [6, other]);
        const again = await getChainConfirmationStatus({ client, tailTxid: tail });
        expect(again.isComplete6Conf).toBe(true);
        const a = await recoverByWords({ client, words24: v.words, network: 'regtest' });
        expect(a.status).toBe('recovered');
        record(spec, 'R-10', { afterReorg: back, again });
      });

      it('R-13 未承認入金の RBF 差し替え: 差し替え前の UTXO を使わず、確認済みのみで進める', async () => {
        const { node, client } = env;
        const s = await prepareSealSession({
          container: { contentType: ContentType.UTF8_TEXT, filename: '', payload: new TextEncoder().encode('R-13') },
          network: 'regtest',
        });
        const need = s.estimateInitialRequired(1000, 'standard').totalRequired;
        const orig: string = await node.rpc('sendtoaddress', [s.fundingAddress, need / 1e8, '', '', false, true], 'miner');
        const before = s.selectUtxos(await client.getAddressUtxos(s.fundingAddress), 1000, 'standard');
        expect(before.selected).toHaveLength(0);
        const bumped = await node.rpc('bumpfee', [orig], 'miner');
        expect(bumped.txid).not.toBe(orig);
        await node.mine(1);
        const after = s.selectUtxos(await client.getAddressUtxos(s.fundingAddress), 1000, 'standard');
        expect(after.selected.map((u) => u.txid)).toEqual([bumped.txid]);
        expect(await client.getTxOrNull(orig)).toBeNull();
        record(spec, 'R-13', { original: orig, replacement: bumped.txid });
      });

      it.runIf(spec.label === 'N-A')('R-12 大量スパム（確認済み 1,000 件超）: 経路 A はページ上限と続行、経路 B は少数のリクエスト', async () => {
        const { node, shim, client } = env;
        const v = await newVault(100);
        const { built } = await fundAndBuild(node, v);
        await broadcastOrResumeRawTxs({ client, rawTxHex: built.rawTxHex, checkExistingFirst: false });
        await node.mine(1);
        // 封印の後に 1,000 件のダスト入金（新しい順の走査では、スパムを先に読むことになる最悪の並び）
        // 1,000 dust deposits after sealing (the worst ordering, where a newest-first scan reads the spam first)
        for (let i = 0; i < 1000; i++) {
          await node.rpc('sendtoaddress', [v.account.address, 0.00000546], 'miner');
          if (i % 20 === 19) await node.mine(1);
        }
        await node.mine(6);

        const req0 = shim.stats.requests;
        const t0 = Date.now();
        // 既定のページ上限で 1 回、さらに上限を 10 ページに絞って「続行」を繰り返す場合も試す
        // Try once with the default page limit, and also with the limit reduced to 10 pages and "Continue" repeated
        const runA = async (maxPages?: number) => {
          const steps: { status: string; pages: number; scanned: number }[] = [];
          let out = await recoverByWords({ client, words24: v.words, network: 'regtest', maxPages });
          steps.push({ status: out.status, pages: out.progress.pagesFetched, scanned: out.progress.confirmedTxScanned });
          while (out.status === 'page_limit_reached') {
            out = await recoverByWords({ client, words24: v.words, network: 'regtest', maxPages, startCursorConfirmedTxid: out.nextCursorConfirmedTxid });
            steps.push({ status: out.status, pages: out.progress.pagesFetched, scanned: out.progress.confirmedTxScanned });
          }
          expect(out.status).toBe('recovered');
          return steps;
        };
        const stepsDefault = await runA();
        const pathA = { steps: stepsDefault, requests: shim.stats.requests - req0, ms: Date.now() - t0 };
        const stepsSmall = await runA(10);
        expect(stepsSmall.length).toBeGreaterThan(1); // 上限到達 → 続行で復元
                                                      // Limit reached → recovered by continuing
        expect(stepsSmall[0].status).toBe('page_limit_reached');

        const req1 = shim.stats.requests;
        const t1 = Date.now();
        const b = await recoverByRootTxid({ client, words24: v.words, rootTxid: built.txids[0], network: 'regtest' });
        const pathB = { requests: shim.stats.requests - req1, ms: Date.now() - t1 };
        expect(b.rootTxid).toBe(built.txids[0]);
        expect(pathB.requests).toBeLessThan(10);
        record(spec, 'R-12', { pathA, pathB, maxPages10: stepsSmall });
      }, 900_000);
    });
  }
});
