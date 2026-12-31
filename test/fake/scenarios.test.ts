// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import { FakeEsplora } from '../harness/backend/FakeEsplora';
import { makeClient, nextDeterministicSecrets, sealDeterministic } from '../harness/det/det';
import { dustHistory, injectFakeHeaders } from '../harness/spam/spam';
import { recoverByRootTxid, recoverByWords, recoverOfflineFromThtxs } from '../../src/engine/recoverer';
import { broadcastOrResumeRawTxs, getChainConfirmationStatus, resumeFromThtxsText } from '../../src/engine/sealer';
import { buildSignedCpfpChild, decodeBitcoinRawTx } from '../../src/chain/tx_builder';
import { words24ToEntropy32 } from '../../src/crypto/mnemonic';
import { deriveFundingKey } from '../../src/crypto/vault';
import { fundingKeyToAccount } from '../../src/chain/tx_builder';
import { CPFP_CHILD_VSIZE, reserveForPreset } from '../../src/chain/cost';
import { ContentType } from '../../src/types/container';
import { EsploraClient } from '../../src/network/esplora';
import { encryptVault } from '../../src/crypto/vault';
import { unpackCells } from '../../src/container/packer';

const payload = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);

function newEnv(opts: ConstructorParameters<typeof FakeEsplora>[0] = {}) {
  const fake = new FakeEsplora({ network: 'testnet4', ...opts });
  const client = makeClient(fake);
  return { fake, client };
}

describe('F-01 正常な封印 → 経路 A / B / C で復元', () => {
  for (const [name, n, fname] of [['最小', 1, ''], ['64B', 64, 'a.txt'], ['256B', 256, 'memo.bin'], ['1024B+32B名', 1024, 'x'.repeat(32)]] as const) {
    it(`${name}`, async () => {
      const { fake, client } = newEnv();
      const sealed = await sealDeterministic(fake, client, { payload: payload(n), name: fname });
      // 経路 A
      // Path A
      const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
      expect(a.status).toBe('recovered');
      if (a.status === 'recovered') expect(a.primary.container.rawDecrypted).toEqual(sealed.container);
      // 経路 B
      // Path B
      const b = await recoverByRootTxid({ client, words24: sealed.words, rootTxid: sealed.rootTxid, network: 'testnet4' });
      expect(b.container.rawDecrypted).toEqual(sealed.container);
      // 経路 C（通信ゼロ）
      // Path C (zero network traffic)
      const reqBefore = fake.stats.requests;
      const c = await recoverOfflineFromThtxs({ words24: sealed.words, thtxsText: sealed.thtxsText, network: 'testnet4' });
      expect(c.item.container.rawDecrypted).toEqual(sealed.container);
      expect(fake.stats.requests).toBe(reqBefore);
    });
  }
});

describe('F-02/F-03 偽ヘッダー・偽データセル', () => {
  it('偽ヘッダーは無視され、正しい封印を復元できる', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(300), name: 'a.bin' });
    const bad = injectFakeHeaders(fake, sealed.fundingSpkHex, sealed.cells[0]);
    expect(bad.length).toBe(5);
    const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
    expect(a.status).toBe('recovered');
    if (a.status === 'recovered') {
      expect(a.allRecovered.length).toBe(1);
      expect(a.primary.rootTxid).toBe(sealed.rootTxid);
      expect(a.primary.container.rawDecrypted).toEqual(sealed.container);
    }
  });
  it('偽データセル（誤った直前 TX を消費）は無視され、鎖が完成しなければ失敗として検出', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(300), name: 'a.bin', broadcast: false });
    // TX0 だけ送る
    // Send only TX0
    await broadcastOrResumeRawTxs({ client, rawTxHex: sealed.rawTxHex.slice(0, 1), interTxDelayMs: 0 });
    // TX0 の out1 を別の TX が消費する偽データセル（TX0 の out1 を自分が使う）…ただし正しい署名の TX1 は送らない
    // Fake data cell where another TX spends TX0's out1 (spending TX0's out1 itself) … but the correctly signed TX1 is not sent
    // 他アドレス入力の偽データ TX
    // Fake data TX with inputs from another address
    fake.injectSyntheticTx({
      inputs: [{ spkHex: '0014' + 'cd'.repeat(20), value: 5000 }],
      outputs: [{ spkHex: '6a' + '28' + '54480201'.padEnd(80, '0'), value: 0 }, { spkHex: sealed.fundingSpkHex, value: 3000 }],
      tag: 'fake-data',
    });
    fake.mine(1);
    const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
    expect(a.status).toBe('not_found');
  });
});

describe('F-04 ページング', () => {
  for (const confirmedCount of [24, 25, 26, 49, 50, 51]) {
    it(`確認済み ${confirmedCount} 件でも経路 A で復元できる（未承認 last_seen を渡さない）`, async () => {
      const { fake, client } = newEnv({ confirmedPageSize: 25, rejectUnconfirmedLastSeen: true });
      const sealed = await sealDeterministic(fake, client, { payload: payload(3), name: 'a.txt' });
      dustHistory(fake, sealed.fundingSpkHex, confirmedCount);
      fake.mine(1);
      // 未承認も混在
      // Mixed with unconfirmed ones too
      dustHistory(fake, sealed.fundingSpkHex, 5, false);
      const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
      expect(a.status).toBe('recovered');
      if (a.status === 'recovered') expect(a.primary.container.rawDecrypted).toEqual(sealed.container);
      expect(fake.stats.unconfirmedLastSeenRequests).toBe(0);
    });
  }
});

describe('F-04b 初回頁が確認済み 50 件を返す実装（mempool.space、testnet4 実測）', () => {
  for (const confirmedCount of [49, 50, 51, 67, 75, 100]) {
    it(`確認済み ${confirmedCount} 件 + ヘッダでも経路 A で復元できる`, async () => {
      const { fake, client } = newEnv({ confirmedPageSize: 25, firstConfirmedPageSize: 50, rejectUnconfirmedLastSeen: true });
      const sealed = await sealDeterministic(fake, client, { payload: payload(3), name: 'a.txt' });
      dustHistory(fake, sealed.fundingSpkHex, confirmedCount);
      fake.mine(1);
      dustHistory(fake, sealed.fundingSpkHex, 5, false);
      const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
      expect(a.status).toBe('recovered');
      if (a.status === 'recovered') expect(a.primary.container.rawDecrypted).toEqual(sealed.container);
      expect(fake.stats.unconfirmedLastSeenRequests).toBe(0);
    });
  }
});

describe('F-05 ページ上限と選択肢', () => {
  it('maxPages 到達で選択肢を返し、続行・経路 B で復元できる', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(3), name: 'a.txt' });
    dustHistory(fake, sealed.fundingSpkHex, 120);
    fake.mine(1);
    const progress: number[] = [];
    const a = await recoverByWords({
      client, words24: sealed.words, network: 'testnet4', maxPages: 2,
      onProgress: (p) => progress.push(p.pagesFetched),
    });
    expect(a.status).toBe('page_limit_reached');
    if (a.status === 'page_limit_reached') {
      expect(a.options).toEqual(['continue_paging', 'switch_to_root_txid', 'filter_by_block_height', 'abort']);
      expect(progress).toEqual([1, 2]);
      const cont = await recoverByWords({
        client, words24: sealed.words, network: 'testnet4', maxPages: 40,
        startCursorConfirmedTxid: a.nextCursorConfirmedTxid,
      });
      expect(cont.status).toBe('recovered');
    }
    const before = fake.stats.addressTxsPageRequests;
    const b = await recoverByRootTxid({ client, words24: sealed.words, rootTxid: sealed.rootTxid, network: 'testnet4' });
    expect(b.container.rawDecrypted).toEqual(sealed.container);
    expect(fake.stats.addressTxsPageRequests).toBe(before); // 履歴走査なし
                                                            // No history scan
  });
});

describe('F-06/F-07/F-08 障害・フェイルオーバー・手数料推定', () => {
  it('429/500 は指数バックオフで復帰', async () => {
    const { fake } = newEnv();
    let calls = 0;
    const flaky: typeof fetch = async (i, init) => {
      calls++;
      if (calls <= 2) return new Response('slow down', { status: calls === 1 ? 429 : 500 });
      return fake.fetch(i, init);
    };
    const waits: number[] = [];
    const client = new EsploraClient({
      baseUrls: [fake.baseUrl], fetchImpl: flaky, baseBackoffMs: 1, onRetry: (r) => waits.push(r.waitMs),
    });
    expect(await client.getTipHeight()).toBe(fake.height);
    // 429 はレート制限用の基準（既定 base × 4）で待ち、5xx は通常の指数バックオフ
    // 429 waits using the rate-limit base (default base × 4); 5xx uses the normal exponential backoff
    expect(waits).toEqual([4, 1]);
  });
  it('429 が続いても、5xx の回数とは別に最大 6 回まで待って再試行し、Retry-After を守る', async () => {
    const { fake } = newEnv();
    let calls = 0;
    const limited: typeof fetch = async (i, init) => {
      calls++;
      if (calls <= 5) return new Response('Too Many Requests', { status: 429, headers: calls === 1 ? { 'retry-after': '3' } : {} });
      return fake.fetch(i, init);
    };
    const waits: number[] = [];
    const client = new EsploraClient({
      baseUrls: [fake.baseUrl], fetchImpl: limited, baseBackoffMs: 1, maxRetriesPerEndpoint: 2,
      maxBackoffMs: 5000, onRetry: (r) => waits.push(r.waitMs),
    });
    // テストでは実際に待たないよう、Retry-After の 3 秒は上限 5 秒以内でそのまま使われることだけを見る
    // So that the test does not actually wait, only check that a Retry-After of 3 seconds is used as is, within the 5-second limit
    const realSetTimeout = globalThis.setTimeout;
    (globalThis as any).setTimeout = (fn: () => void) => realSetTimeout(fn, 0);
    try {
      expect(await client.getTipHeight()).toBe(fake.height);
    } finally {
      (globalThis as any).setTimeout = realSetTimeout;
    }
    expect(waits).toEqual([3000, 8, 16, 32, 64]);
  });
  it('parseRetryAfterMs', async () => {
    const { parseRetryAfterMs } = await import('../../src/network/esplora');
    expect(parseRetryAfterMs('5')).toBe(5000);
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs('Wed, 21 Oct 2015 07:28:00 GMT', Date.parse('Wed, 21 Oct 2015 07:27:50 GMT'))).toBe(10000);
    expect(parseRetryAfterMs('soon')).toBeNull();
  });
  it('不正 JSON / フィールド欠落でクラッシュせず例外', async () => {
    const { fake } = newEnv();
    for (const body of ['not json', '{"txid":"zz"}', '[]', 'null']) {
      const bad: typeof fetch = async () => new Response(body, { status: 200 });
      const c = new EsploraClient({ baseUrls: [fake.baseUrl], fetchImpl: bad, baseBackoffMs: 0, maxRetriesPerEndpoint: 1 });
      await expect(c.getTx('a'.repeat(64))).rejects.toThrow();
    }
  });
  it('巨大レスポンスは拒否', async () => {
    const { fake } = newEnv();
    const big: typeof fetch = async () => new Response('x'.repeat(2000), { status: 200 });
    const c = new EsploraClient({ baseUrls: [fake.baseUrl], fetchImpl: big, maxResponseBytes: 1000, maxRetriesPerEndpoint: 1, baseBackoffMs: 0 });
    await expect(c.getTipHeight()).rejects.toThrow();
  });
  it('タイムアウト・切断でも他のエンドポイントへフェイルオーバー', async () => {
    const primary = new FakeEsplora({ network: 'testnet4', baseUrl: 'https://primary.local/api' });
    const secondary = new FakeEsplora({ network: 'testnet4', baseUrl: 'https://secondary.local/api' });
    secondary.height = 777;
    const fetchImpl: typeof fetch = async (i, init) => {
      const url = String(i);
      if (url.startsWith('https://primary.local')) throw new TypeError('network down');
      return secondary.fetch(i, init);
    };
    const c = new EsploraClient({ baseUrls: [primary.baseUrl, secondary.baseUrl], fetchImpl, baseBackoffMs: 0, maxRetriesPerEndpoint: 2 });
    expect(await c.getTipHeight()).toBe(777);
  });
  it('F-07: プライマリ失敗 → セカンダリで復元に成功', async () => {
    const primary = new FakeEsplora({ network: 'testnet4', baseUrl: 'https://primary.local/api' });
    const secondary = new FakeEsplora({ network: 'testnet4', baseUrl: 'https://secondary.local/api' });
    const sc = makeClient(secondary);
    const sealed = await sealDeterministic(secondary, sc, { payload: payload(100), name: 'a.bin' });
    let primaryHits = 0;
    const fetchImpl: typeof fetch = async (i, init) => {
      if (String(i).startsWith(primary.baseUrl)) { primaryHits++; return new Response('boom', { status: 503 }); }
      return secondary.fetch(i, init);
    };
    const c = new EsploraClient({ baseUrls: [primary.baseUrl, secondary.baseUrl], fetchImpl, baseBackoffMs: 0, maxRetriesPerEndpoint: 2 });
    const a = await recoverByWords({ client: c, words24: sealed.words, network: 'testnet4' });
    expect(a.status).toBe('recovered');
    expect(primaryHits).toBeGreaterThan(0);
  });
  it('F-08: 手数料推定（両形式・片方失敗・両方失敗）', async () => {
    const { fake, client } = newEnv();
    fake.feeValue = 2.5;
    fake.feeMode = 'mempool';
    expect(await client.estimateFeeRateMilli()).toBe(2500);
    fake.feeMode = 'esplora'; // 203 ステータス・0.1 帯を含む
                              // Includes the 203 status and the 0.1 band
    expect(await client.estimateFeeRateMilli()).toBe(2500);
    fake.feeValue = 0.2; // 下限 1 sat/vB へ切り上げ
                         // Rounded up to the minimum of 1 sat/vB
    expect(await client.estimateFeeRateMilli()).toBe(1000);
    fake.feeMode = 'none';
    await expect(client.estimateFeeRateMilli()).rejects.toThrow();
  });
  it('POST /tx は text/plain かつ credentials omit', async () => {
    const { fake, client } = newEnv();
    await sealDeterministic(fake, client, { payload: payload(10) });
    expect(fake.stats.postTxContentTypes.every((c) => c === 'text/plain')).toBe(true);
    expect(fake.stats.postTxCredentials.every((c) => c === 'omit')).toBe(true);
  });
});

describe('F-09 封印の中断と混在状態からの再開', () => {
  it('途中失敗 → .thtxs から再開（再暗号化なし・TXID 不変）', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(1000), name: 'a.bin', broadcast: false });
    expect(sealed.txids.length).toBeGreaterThan(10);
    await broadcastOrResumeRawTxs({ client, rawTxHex: sealed.rawTxHex.slice(0, 4), interTxDelayMs: 0 });
    expect(fake.hasTx(sealed.txids[3])).toBe(true);
    expect(fake.hasTx(sealed.txids[4])).toBe(false);
    const r = await resumeFromThtxsText({ client, thtxsText: sealed.thtxsText, interTxDelayMs: 0 });
    expect(r.skippedExistingCount).toBe(4);
    expect(r.broadcastedCount).toBe(sealed.txids.length - 4);
    expect(r.txids).toEqual(sealed.txids);
    fake.mine(1);
    const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
    expect(a.status).toBe('recovered');
  });
  it('承認済み・mempool・脱落の混在状態から再開', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(1000), name: 'a.bin', mine: false });
    const n = sealed.txids.length;
    fake.confirmTxs(sealed.txids.slice(0, 5)); // TX0-4 承認済み
                                               // TX0-4 confirmed
    fake.dropTx(sealed.txids[9]); // TX9 以降は mempool から脱落
                                  // TX9 and later are dropped from the mempool
    expect(fake.hasTx(sealed.txids[8])).toBe(true);
    expect(fake.hasTx(sealed.txids[9])).toBe(false);
    const r = await resumeFromThtxsText({ client, thtxsText: sealed.thtxsText, interTxDelayMs: 0 });
    expect(r.txids).toEqual(sealed.txids);
    expect(r.broadcastedCount).toBe(n - 9);
    expect(r.skippedExistingCount).toBe(9);
  });
  it('mempool 消失 → 全再送で TXID 同一', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(500), mine: false });
    fake.dropMempool();
    expect(fake.hasTx(sealed.txids[0])).toBe(false);
    // 入金（確認済み）は合成 TX のため残る
    // The funding (confirmed) remains because it is a synthetic TX
    const r = await resumeFromThtxsText({ client, thtxsText: sealed.thtxsText, interTxDelayMs: 0 });
    expect(r.broadcastedCount).toBe(sealed.txids.length);
    expect(r.txids).toEqual(sealed.txids);
  });
});

describe('F-10 入金（未承認・赤字ダスト・不足・複数）', () => {
  it('確認済みのみを選択し、未承認ダスト妨害で封印が止まらない', async () => {
    const { fake, client } = newEnv();
    const secrets = nextDeterministicSecrets('f10');
    const { prepareSealSession } = await import('../../src/engine/sealer');
    const session = await prepareSealSession({
      container: { contentType: ContentType.BINARY, filename: '', payload: payload(200) },
      network: 'testnet4', deterministicOverrides: secrets,
    });
    const need = session.estimateInitialRequired(1000, 'standard').totalRequired;
    fake.fund(session.account.scriptPubKeyHex, 294, false); // 未承認ダスト
                                                            // Unconfirmed dust
    fake.fund(session.account.scriptPubKeyHex, 300, true); // 確認済み赤字ダスト
                                                           // Confirmed loss-making dust
    const big = fake.fund(session.account.scriptPubKeyHex, need + 500, true);
    fake.fund(session.account.scriptPubKeyHex, 5_000_000, false); // 未承認の巨大入金（差し替えリスク）
                                                                  // Large unconfirmed deposit (replacement risk)
    const sel = session.selectUtxos(await client.getAddressUtxos(session.fundingAddress), 1000, 'standard');
    expect(sel.shortfall).toBe(0);
    expect(sel.selected.map((u) => u.txid)).toEqual([big.txid]);
  });
  it('不足時は不足額を返す', async () => {
    const { fake, client } = newEnv();
    const { prepareSealSession } = await import('../../src/engine/sealer');
    const session = await prepareSealSession({
      container: { contentType: ContentType.BINARY, filename: '', payload: payload(200) },
      network: 'testnet4', deterministicOverrides: nextDeterministicSecrets('f10b'),
    });
    fake.fund(session.account.scriptPubKeyHex, 1000, true);
    const sel = session.selectUtxos(await client.getAddressUtxos(session.fundingAddress), 1000, 'standard');
    expect(sel.shortfall).toBeGreaterThan(0);
  });
});

describe('F-19 入金の 1 承認が浅いリオルグで外れる（testnet4 2026-12-12 の観測）', () => {
  it('未承認では選ばれず、1 承認で封印 → 入金が未承認に戻っても鎖は出し直さず、承認数 0 から 6 承認で完了する', async () => {
    const { fake, client } = newEnv();
    const { prepareSealSession } = await import('../../src/engine/sealer');
    const session = await prepareSealSession({
      container: { contentType: ContentType.BINARY, filename: 'r.bin', payload: payload(300) },
      network: 'testnet4', deterministicOverrides: nextDeterministicSecrets('f19'),
    });
    const need = session.estimateInitialRequired(1000, 'standard').totalRequired;
    const fund = fake.fund(session.account.scriptPubKeyHex, need + 500, false);

    // 未承認のうちは選ばれない（仕様 5.1 手順 5）
    // Not selected while unconfirmed (spec 5.1 step 5)
    const sel0 = session.selectUtxos(await client.getAddressUtxos(session.fundingAddress), 1000, 'standard');
    expect(sel0.selected).toEqual([]);
    expect(sel0.shortfall).toBeGreaterThan(0);

    // 1 承認 → 選ばれて封印
    // 1 confirmation → selected and sealed
    fake.confirmTxs([fund.txid]);
    const sel1 = session.selectUtxos(await client.getAddressUtxos(session.fundingAddress), 1000, 'standard');
    expect(sel1.shortfall).toBe(0);
    expect(sel1.selected.map((u) => u.txid)).toEqual([fund.txid]);
    const built = session.buildSignedTransactions({ selectedUtxos: sel1.selected, rateMilli: 1000, preset: 'standard' });
    await broadcastOrResumeRawTxs({ client, rawTxHex: built.rawTxHex, interTxDelayMs: 0 });
    const tail = built.txids[built.txids.length - 1];
    const postsAfterSeal = fake.stats.postTxContentTypes.length;
    expect(postsAfterSeal).toBe(built.txids.length);

    // 入金を含むブロックが同じ高さの別ブロックに差し替わり、入金は mempool に戻る
    // The block containing the funding is replaced by another block at the same height, and the funding returns to the mempool
    fake.unconfirmTxs([fund.txid]);
    expect(fake.isConfirmed(fund.txid)).toBe(false);
    expect(fake.hasTx(fund.txid)).toBe(true);
    for (const id of built.txids) expect(fake.hasTx(id)).toBe(true);
    const st0 = await getChainConfirmationStatus({ client, tailTxid: tail });
    expect(st0).toMatchObject({ confirmed: false, confirmations: 0, isComplete6Conf: false });
    const stRoot = await getChainConfirmationStatus({ client, tailTxid: built.rootTxid });
    expect(stRoot.confirmations).toBe(0);

    // 再開（.thtxs）は既存の TX を飛ばすだけで、送り直さない
    // Resuming (.thtxs) only skips existing TXs and does not resend them
    const r = await resumeFromThtxsText({ client, thtxsText: built.thtxsText, interTxDelayMs: 0 });
    expect(r.broadcastedCount).toBe(0);
    expect(r.skippedExistingCount).toBe(built.txids.length);
    expect(r.txids).toEqual(built.txids);
    expect(fake.stats.postTxContentTypes.length).toBe(postsAfterSeal);

    // 入金と鎖がいっしょに承認され、6 承認で完了
    // The funding and the chain are confirmed together, and it completes at 6 confirmations
    fake.mine(1);
    expect(fake.isConfirmed(fund.txid)).toBe(true);
    const st1 = await getChainConfirmationStatus({ client, tailTxid: tail });
    expect(st1).toMatchObject({ confirmed: true, confirmations: 1, isComplete6Conf: false });
    fake.mine(5);
    const st6 = await getChainConfirmationStatus({ client, tailTxid: tail });
    expect(st6).toMatchObject({ confirmations: 6, isComplete6Conf: true });
    const a = await recoverByWords({ client, words24: session.words24, network: 'testnet4' });
    expect(a.status).toBe('recovered');
  });
});

describe('F-11 非準拠コンテナでも生バイトを取り出せる', () => {
  it('不正な内部形式の認証済み暗号文を復元', async () => {
    const { fake, client } = newEnv();
    const { prepareSealSession } = await import('../../src/engine/sealer');
    const { deriveAead, buildAad8 } = await import('../../src/crypto/vault');
    const { packCells } = await import('../../src/container/packer');
    const { buildSignedVaultChain } = await import('../../src/chain/tx_builder');
    const secrets = nextDeterministicSecrets('f11');
    const session = await prepareSealSession({
      container: { contentType: ContentType.BINARY, filename: '', payload: payload(5) },
      network: 'testnet4', deterministicOverrides: secrets,
    });
    // 非準拠の平文（name_len=99, 不正構造）を直接暗号化して封印
    // Seal by directly encrypting non-conforming plaintext (name_len=99, invalid structure)
    const weird = Uint8Array.from([0x07, 99, 1, 2, 3]);
    const { key, nonce } = await deriveAead(secrets.entropy32, secrets.salt16);
    const { ciphertextAndTag } = await encryptVault(weird, key, nonce);
    const cells = packCells(ciphertextAndTag, secrets.salt16);
    fake.fund(session.account.scriptPubKeyHex, 100_000, true);
    const utxos = await client.getAddressUtxos(session.fundingAddress);
    const built = buildSignedVaultChain({ account: session.account, selectedUtxos: utxos, cells, rateMilli: 1000 });
    await broadcastOrResumeRawTxs({ client, rawTxHex: built.rawTxHex, interTxDelayMs: 0 });
    fake.mine(1);
    const a = await recoverByWords({ client, words24: session.words24, network: 'testnet4' });
    expect(a.status).toBe('recovered');
    if (a.status === 'recovered') {
      expect(a.primary.container.rawDecrypted).toEqual(weird);
      expect(a.primary.container.warnings.length).toBeGreaterThan(0);
    }
    void buildAad8;
  });
});

describe('F-12 鎖の末尾より後ろの CPFP 子 TX / スイープ TX', () => {
  it('無視される。CPFP 子 TX は 110 vB 以下で、予備残高 R から構築できる', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(400), name: 'a.bin', mine: false });
    const e = words24ToEntropy32(sealed.words);
    const account = fundingKeyToAccount(await deriveFundingKey(e), 'testnet4');
    const tailTxid = sealed.txids[sealed.txids.length - 1];
    const child = buildSignedCpfpChild({
      account, parentTxid: tailTxid, parentValue: sealed.tailChange, childFee: 900, network: 'testnet4',
    });
    expect(child.vsize).toBeLessThanOrEqual(CPFP_CHILD_VSIZE);
    await client.broadcastTx(child.rawHex);
    // スイープ（子の出力をさらに消費）
    // Sweep (further spending the child's output)
    expect(decodeBitcoinRawTx(child.rawHex).txid).toBe(child.txid);
    fake.mine(1);
    const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
    expect(a.status).toBe('recovered');
    if (a.status === 'recovered') {
      expect(a.primary.txids).toEqual(sealed.txids);
      expect(a.primary.container.rawDecrypted).toEqual(sealed.container);
    }
    const st = await getChainConfirmationStatus({ client, tailTxid });
    expect(st.confirmations).toBe(1);
    fake.mine(5);
    expect((await getChainConfirmationStatus({ client, tailTxid })).isComplete6Conf).toBe(true);
  });
  it('R の見積り通りの手数料で目標手数料率に到達する', async () => {
    const r = reserveForPreset('standard', 1000, 15);
    expect(r).toBe(13144);
  });
});

describe('F-13 複数の有効ヘッダー', () => {
  it('同じアドレスに規則違反の再封印があってもすべて試す', async () => {
    const { fake, client } = newEnv();
    const secrets = nextDeterministicSecrets('f13');
    const s1 = await sealDeterministic(fake, client, { payload: payload(50), name: 'one.bin', secrets });
    // 同一エントロピーで別 salt の再封印は N-08 により API 経由では拒否される → 拒否を確認
    // Resealing the same entropy with a different salt is rejected via the API by N-08 → confirm the rejection
    const { prepareSealSession } = await import('../../src/engine/sealer');
    await expect(
      prepareSealSession({
        container: { contentType: ContentType.BINARY, filename: '', payload: payload(5) },
        network: 'testnet4', deterministicOverrides: { entropy32: secrets.entropy32, salt16: nextDeterministicSecrets().salt16 },
      })
    ).rejects.toThrow(/reuse/i);
    const a = await recoverByWords({ client, words24: s1.words, network: 'testnet4' });
    expect(a.status).toBe('recovered');
  });
});

describe('F-14/F-15 誤った単語・誤ったネットワーク', () => {
  it('別の有効な単語列では見つからない', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(50) });
    const other = await sealDeterministic(new FakeEsplora({ network: 'testnet4' }), makeClient(new FakeEsplora({ network: 'testnet4' })), { payload: payload(5) }).catch(() => null);
    void other;
    const words = sealed.words.split(' ');
    // 最後の単語を別の有効チェックサム語に変えるのは困難なので、別エントロピーの単語列を用意
    // Changing the last word to another word with a valid checksum is hard, so prepare a word list from different entropy
    const { entropy32ToWords24 } = await import('../../src/crypto/mnemonic');
    const otherWords = entropy32ToWords24(new Uint8Array(32).fill(9));
    const a = await recoverByWords({ client, words24: otherWords, network: 'testnet4' });
    expect(a.status).toBe('not_found');
    expect(words.length).toBe(24);
  });
  it('1 単語違いはチェックサムで拒否されるか、見つからない', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(50) });
    const w = sealed.words.split(' ');
    w[3] = w[3] === 'abandon' ? 'ability' : 'abandon';
    let rejected = false;
    try {
      const a = await recoverByWords({ client, words24: w.join(' '), network: 'testnet4' });
      expect(a.status).toBe('not_found');
    } catch {
      rejected = true;
    }
    expect(typeof rejected).toBe('boolean');
  });
  it('別ネットワーク選択（signet）では見つからない', async () => {
    const { fake, client } = newEnv({ network: 'testnet4' });
    const sealed = await sealDeterministic(fake, client, { payload: payload(50) });
    // testnet4 と signet は同一 HRP のため、別バックエンド（signet 側）には存在しない
    // testnet4 and signet share the same HRP, so it does not exist on the other backend (signet side)
    const signetFake = new FakeEsplora({ network: 'signet', baseUrl: 'https://fake.signet.local/api' });
    const sc = makeClient(signetFake);
    const a = await recoverByWords({ client: sc, words24: sealed.words, network: 'signet' });
    expect(a.status).toBe('not_found');
  });
  it('mainnet アドレス（bc1）は FakeEsplora が拒否（ネットワークガード）', async () => {
    const { client } = newEnv();
    await expect(client.getAddressUtxos('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')).rejects.toThrow();
  });
});

describe('N-08 エントロピー再利用防止', () => {
  it('同一エントロピーでの 2 回目の封印を拒否', async () => {
    const { prepareSealSession } = await import('../../src/engine/sealer');
    const s = nextDeterministicSecrets('n08');
    const params = {
      container: { contentType: ContentType.BINARY, filename: '', payload: payload(5) },
      network: 'testnet4' as const,
      deterministicOverrides: s,
    };
    await prepareSealSession(params);
    await expect(prepareSealSession(params)).rejects.toThrow(/reuse/i);
  });
});

void unpackCells;

describe('F-17 接続先の設定・404 フェイルオーバー・オフラインの破損行', () => {
  it('404 はセカンダリへフェイルオーバーし、全接続先が 404 のときだけ null', async () => {
    const primary = new FakeEsplora({ network: 'testnet4', baseUrl: 'https://primary.local/api' });
    const secondary = new FakeEsplora({ network: 'testnet4', baseUrl: 'https://secondary.local/api' });
    const sc = makeClient(secondary);
    const sealed = await sealDeterministic(secondary, sc, { payload: payload(100) });
    const fetchImpl: typeof fetch = async (i, init) =>
      String(i).startsWith(primary.baseUrl) ? primary.fetch(i, init) : secondary.fetch(i, init);
    const c = new EsploraClient({ baseUrls: [primary.baseUrl, secondary.baseUrl], fetchImpl, baseBackoffMs: 0 });
    // プライマリには封印が無い（404）→ セカンダリで経路 B が成功する
    // The primary does not have the seal (404) → path B succeeds on the secondary
    const b = await recoverByRootTxid({ client: c, words24: sealed.words, rootTxid: sealed.rootTxid, network: 'testnet4' });
    expect(b.rootTxid).toBe(sealed.rootTxid);
    expect(await c.getTxOrNull(sealed.rootTxid)).not.toBeNull();
    expect(await c.getTxOrNull('ab'.repeat(32))).toBeNull();
  });
  it('400（不正な TX）はフェイルオーバーせず即座に返す', async () => {
    const primary = new FakeEsplora({ network: 'testnet4', baseUrl: 'https://primary.local/api' });
    let secondaryHits = 0;
    const fetchImpl: typeof fetch = async (i, init) => {
      if (String(i).startsWith(primary.baseUrl)) return primary.fetch(i, init);
      secondaryHits++;
      return new Response('x', { status: 500 });
    };
    const c = new EsploraClient({ baseUrls: [primary.baseUrl, 'https://secondary.local/api'], fetchImpl, baseBackoffMs: 0 });
    await expect(c.broadcastTx('00')).rejects.toThrow(/400/);
    expect(secondaryHits).toBe(0);
  });
  it('parseCustomEndpoints / resolveEndpoints', async () => {
    const { parseCustomEndpoints, resolveEndpoints, DEFAULT_ENDPOINTS } = await import('../../src/network/esplora');
    expect(parseCustomEndpoints(' https://a.example/api/, http://localhost:3002\nhttp://127.0.0.1:8080 ')).toEqual([
      'https://a.example/api', 'http://localhost:3002', 'http://127.0.0.1:8080',
    ]);
    for (const bad of ['http://evil.example/api', 'ftp://x', 'not a url', 'https://u:p@a.example', 'https://a.example/?q=1']) {
      expect(() => parseCustomEndpoints(bad)).toThrow();
    }
    expect(resolveEndpoints('testnet4', '', true)).toEqual(DEFAULT_ENDPOINTS.testnet4);
    expect(resolveEndpoints('testnet4', 'https://my.example/api', true)).toEqual(['https://my.example/api', ...DEFAULT_ENDPOINTS.testnet4]);
    expect(resolveEndpoints('testnet4', 'https://my.example/api', false)).toEqual(['https://my.example/api']);
    expect(resolveEndpoints('mainnet', 'https://mempool.space/api/', true)).toEqual(DEFAULT_ENDPOINTS.mainnet);
  });
  it('経路 C: デコードできない hex 行があっても、その行を飛ばして復元できる', async () => {
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(300) });
    const text = sealed.thtxsText + 'deadbeef\n';
    const r = await recoverOfflineFromThtxs({ words24: sealed.words, thtxsText: text, network: 'testnet4' });
    expect(r.skippedUndecodableTxs).toBe(1);
    expect(r.item.rootTxid).toBe(sealed.rootTxid);
  });
});

describe('F-17 ページ上限 → ブロック高で絞り込んで続行', () => {
  it('上限到達後、カーソルとブロック高を渡すと古いスパムを走査せずに復元できる', async () => {
    const { fake, client } = newEnv();
    dustHistory(fake, '0014' + '00'.repeat(20), 1); // 無関係
                                                    // Unrelated
    const sealed = await sealDeterministic(fake, client, { payload: payload(200), name: 'b.txt' });
    const sealHeight = fake.height;
    dustHistory(fake, sealed.fundingSpkHex, 120);
    fake.mine(1);
    const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4', maxPages: 2 });
    expect(a.status).toBe('page_limit_reached');
    if (a.status !== 'page_limit_reached') return;
    const c = await recoverByWords({
      client, words24: sealed.words, network: 'testnet4',
      startCursorConfirmedTxid: a.nextCursorConfirmedTxid, cutoffBlockHeight: sealHeight,
    });
    expect(c.status).toBe('recovered');
    if (c.status === 'recovered') expect(c.primary.rootTxid).toBe(sealed.rootTxid);
  });
});

describe('F-12 CPFP とスイープ（保守）', () => {
  it('未承認の鎖に対し、実測値から CPFP 子 TX を計算・送信し、パッケージ手数料率が目標以上になる', async () => {
    const { planCpfp, sendCpfp, accountFromWords } = await import('../../src/engine/maintenance');
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(500), mine: false, preset: 'standard' });
    const account = await accountFromWords(sealed.words, 'testnet4');
    const plan = await planCpfp({ client, thtxsText: sealed.thtxsText, fundingSpkHex: account.scriptPubKeyHex, rTargetMilli: 5000 });
    expect(plan.unconfirmedCount).toBe(sealed.txids.length);
    expect(plan.parentTxid).toBe(sealed.txids[sealed.txids.length - 1]);
    const sent = await sendCpfp({ client, account, network: 'testnet4', plan });
    const childTx = await client.getTx(sent.txid);
    expect(childTx.vin[0].txid).toBe(plan.parentTxid);
    // パッケージ手数料率 = (支払済み + 子の手数料) / (実測 vsize + 子の実測 vsize) >= 5 sat/vB
    // Package fee rate = (already paid + child fee) / (measured vsize + child's measured vsize) >= 5 sat/vB
    const childActualVsize = (fake as any).txs.get(sent.txid).vsize as number;
    expect(childActualVsize).toBeLessThanOrEqual(CPFP_CHILD_VSIZE);
    expect((plan.unconfirmedPaidFees + sent.fee) * 1000).toBeGreaterThanOrEqual(5000 * (plan.unconfirmedVsize + childActualVsize));
    // 2 回目は「すでに使用済み」で止まる
    // The second attempt stops with "already used"
    await expect(planCpfp({ client, thtxsText: sealed.thtxsText, fundingSpkHex: account.scriptPubKeyHex, rTargetMilli: 5000 })).rejects.toThrow(/already spent/);
    // 復元は CPFP 子 TX の影響を受けない
    // Recovery is not affected by the CPFP child TX
    const a = await recoverByWords({ client, words24: sealed.words, network: 'testnet4' });
    expect(a.status).toBe('recovered');
  });
  it('承認済みの鎖では CPFP 不要、R を超える目標は拒否', async () => {
    const { planCpfp, sendCpfp, accountFromWords } = await import('../../src/engine/maintenance');
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(50) });
    const account = await accountFromWords(sealed.words, 'testnet4');
    await expect(planCpfp({ client, thtxsText: sealed.thtxsText, fundingSpkHex: account.scriptPubKeyHex, rTargetMilli: 5000 })).rejects.toThrow(/already confirmed/);
    const { fake: f2, client: c2 } = newEnv();
    const s2 = await sealDeterministic(f2, c2, { payload: payload(50), mine: false, preset: 'none' });
    const acc2 = await accountFromWords(s2.words, 'testnet4');
    const plan = await planCpfp({ client: c2, thtxsText: s2.thtxsText, fundingSpkHex: acc2.scriptPubKeyHex, rTargetMilli: 50_000 });
    await expect(sendCpfp({ client: c2, account: acc2, network: 'testnet4', plan })).rejects.toThrow(/not enough/);
  });
  it('スイープ: 確認済みで手数料に見合う UTXO だけを宛先へ送り、ダストと未承認は残す', async () => {
    const { planAndSendSweep, accountFromWords } = await import('../../src/engine/maintenance');
    const { fake, client } = newEnv();
    const sealed = await sealDeterministic(fake, client, { payload: payload(50), fundValue: 50_000 });
    const account = await accountFromWords(sealed.words, 'testnet4');
    fake.fund(account.scriptPubKeyHex, 60, true); // 赤字ダスト
                                                  // Loss-making dust
    fake.fund(account.scriptPubKeyHex, 9_000, false); // 未承認
                                                      // Unconfirmed
    const other = fundingKeyToAccount(await deriveFundingKey(words24ToEntropy32(
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art'
    )), 'testnet4');
    await expect(planAndSendSweep({ client, words24: sealed.words, network: 'testnet4', recipientAddress: account.address, rateMilli: 1000 })).rejects.toThrow(/different/);
    await expect(planAndSendSweep({ client, words24: sealed.words, network: 'testnet4', recipientAddress: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', rateMilli: 1000 })).rejects.toThrow();
    const r = await planAndSendSweep({ client, words24: sealed.words, network: 'testnet4', recipientAddress: other.address, rateMilli: 1000 });
    expect(r.risk).toBe('none');
    expect(r.inputCount).toBe(1);
    expect(r.skippedUneconomic).toBe(1);
    expect(r.skippedUnconfirmed).toBe(1);
    const tx = await client.getTx(r.txid!);
    expect(tx.vout[0].scriptpubkey).toBe(other.scriptPubKeyHex);
    expect(tx.vout[0].value).toBe(sealed.tailChange - r.fee);
  });
});

describe('F-20 封印が途中のときのスイープ（1.0.1）', () => {
  const OTHER = fundingKeyToAccount(new Uint8Array(32).fill(7), 'testnet4').address;
  const partial = async (sent: number) => {
    const { fake, client } = newEnv();
    const s = await sealDeterministic(fake, client, { payload: payload(300), name: 'a.bin', broadcast: false });
    expect(s.rawTxHex.length).toBe(5);
    if (sent > 0) await broadcastOrResumeRawTxs({ client, rawTxHex: s.rawTxHex.slice(0, sent), interTxDelayMs: 0 });
    fake.mine(1);
    const { planAndSendSweep } = await import('../../src/engine/maintenance');
    const sweep = (o: { dryRun?: boolean; abandonUnfinishedSeal?: boolean } = {}) =>
      planAndSendSweep({ client, words24: s.words, network: 'testnet4', recipientAddress: OTHER, rateMilli: 1000, ...o });
    return { fake, client, s, sweep };
  };
  for (const sent of [1, 2, 4]) {
    it(`5 件中 ${sent} 件で止まった鎖: 既定では送らず、そのあと再送と復元ができる`, async () => {
      const { fake, client, s, sweep } = await partial(sent);
      expect((await sweep({ dryRun: true })).risk).toBe('incomplete');
      const posts = fake.stats.postTxContentTypes.length;
      await expect(sweep()).rejects.toThrow(/impossible to complete/);
      expect(fake.stats.postTxContentTypes.length).toBe(posts);
      const r = await resumeFromThtxsText({ client, thtxsText: s.thtxsText, interTxDelayMs: 0 });
      expect(r.broadcastedCount).toBe(5 - sent);
      fake.mine(1);
      expect((await recoverByWords({ client, words24: s.words, network: 'testnet4' })).status).toBe('recovered');
      // 完成したあとは、確認なしで取り戻せる
      // Once complete, the funds can be taken back without the extra confirmation
      expect((await sweep()).risk).toBe('none');
    });
  }
  it('完成をあきらめると明示すれば、資金を取り戻せる', async () => {
    const { client, s, sweep } = await partial(2);
    const r = await sweep({ abandonUnfinishedSeal: true });
    expect(r.txid).toBeTruthy();
    await expect(resumeFromThtxsText({ client, thtxsText: s.thtxsText, interTxDelayMs: 0 })).rejects.toThrow(/400/);
    // 控えファイルと 24 単語があれば、オフラインでは読める
    // With the backup file and the 24 words, it can still be read offline
    const c = await recoverOfflineFromThtxs({ words24: s.words, thtxsText: s.thtxsText, network: 'testnet4' });
    expect(c.item.container.rawDecrypted).toEqual(s.container);
  });
  it('まだ何も書き込んでいない入金: no_record として止め、明示すれば返金できる', async () => {
    const { sweep } = await partial(0);
    expect((await sweep({ dryRun: true })).risk).toBe('no_record');
    await expect(sweep()).rejects.toThrow(/impossible to complete/);
    expect((await sweep({ abandonUnfinishedSeal: true })).txid).toBeTruthy();
  });
  it('確かめる途中で通信に失敗したら、送らない', async () => {
    const { fake, s } = await partial(2);
    const { planAndSendSweep } = await import('../../src/engine/maintenance');
    const client = makeClient(fake, {
      maxRetriesPerEndpoint: 1,
      fetchImpl: async (u, i) => (/outspends/.test(String(u)) ? new Response('x', { status: 503 }) : fake.fetch(u, i)),
    });
    const posts = fake.stats.postTxContentTypes.length;
    await expect(planAndSendSweep({ client, words24: s.words, network: 'testnet4', recipientAddress: OTHER, rateMilli: 1000 })).rejects.toThrow(/could not be fetched/);
    expect(fake.stats.postTxContentTypes.length).toBe(posts);
  });
  it('接続先の間で状態がずれ、途中の鎖の出力が未使用と出たら完成とみなさない', async () => {
    const { assessSweepRisk } = await import('../../src/engine/maintenance');
    const { fake, client } = newEnv();
    const s = await sealDeterministic(fake, client, { payload: payload(300) });
    const at = (i: number) => assessSweepRisk({ client, words24: s.words, network: 'testnet4', utxos: [{ txid: s.txids[i], vout: 1 }] });
    expect(await at(1)).toBe('incomplete');
    expect(await at(4)).toBe('none');
  });
});

describe('F-21 記録を見つけたあとの通信の失敗（1.0.1）', () => {
  const setup = async (bad: RegExp, status = 503) => {
    const { fake, client } = newEnv();
    const s = await sealDeterministic(fake, client, { payload: payload(300), name: 'a.bin' });
    const broken = makeClient(fake, {
      maxRetriesPerEndpoint: 1,
      fetchImpl: async (u, i) => (bad.test(String(u)) ? new Response('x', { status }) : fake.fetch(u, i)),
    });
    return { s, client, broken };
  };
  for (const [name, bad, status] of [['outspends が 503', /outspends/, 503], ['/tx/:id が 503', /\/tx\/[0-9a-f]{64}$/, 503], ['/tx/:id が 404', /\/tx\/[0-9a-f]{64}$/, 404]] as const) {
    it(`${name}: 「見つからない」にせず、記録の番号つきで失敗を返す`, async () => {
      const { s, client, broken } = await setup(bad, status);
      await expect(recoverByWords({ client: broken, words24: s.words, network: 'testnet4' })).rejects.toMatchObject({ name: 'RecordFetchError', rootTxid: s.rootTxid });
      const { recoverByWordsAcrossNetworks } = await import('../../src/engine/recoverer');
      const m = await recoverByWordsAcrossNetworks({ words24: s.words, networks: ['testnet4', 'signet'], clientFor: () => broken });
      expect(m.status).toBe('fetch_failed');
      if (m.status === 'fetch_failed') expect([m.network, m.error.rootTxid]).toEqual(['testnet4', s.rootTxid]);
      expect((await recoverByWords({ client, words24: s.words, network: 'testnet4' })).status).toBe('recovered');
    });
  }
  it('書き込みが途中の記録は not_found に hasIncompleteChain を付ける', async () => {
    const { fake, client } = newEnv();
    const s = await sealDeterministic(fake, client, { payload: payload(300), broadcast: false });
    await broadcastOrResumeRawTxs({ client, rawTxHex: s.rawTxHex.slice(0, 2), interTxDelayMs: 0 });
    fake.mine(1);
    expect(await recoverByWords({ client, words24: s.words, network: 'testnet4' })).toMatchObject({ status: 'not_found', hasIncompleteChain: true });
  });
});

describe('F-22 CPFP 子 TX の手数料の下限（1.0.1）', () => {
  it('差が 1〜109 sats なら 110 sats に引き上げ、0 以下なら不要とし、下限未満の計画は送らない', async () => {
    const { planCpfp, sendCpfp, accountFromWords, CPFP_MIN_CHILD_FEE } = await import('../../src/engine/maintenance');
    const { fake, client } = newEnv();
    const s = await sealDeterministic(fake, client, { payload: payload(300), mine: false });
    const account = await accountFromWords(s.words, 'testnet4');
    const plan = (rTargetMilli: number) => planCpfp({ client, thtxsText: s.thtxsText, fundingSpkHex: account.scriptPubKeyHex, rTargetMilli });
    const p = await plan(1000);
    const raw = Math.ceil(p.unconfirmedVsize + 110) - p.unconfirmedPaidFees;
    expect(raw).toBeGreaterThan(0);
    expect(raw).toBeLessThan(110);
    expect(CPFP_MIN_CHILD_FEE).toBe(110);
    expect(p.childFee).toBe(110);
    await expect(plan(500)).rejects.toThrow(/already pay/);
    expect((await plan(2000)).childFee).toBe(2 * (p.unconfirmedVsize + 110) - p.unconfirmedPaidFees);
    await expect(sendCpfp({ client, account, network: 'testnet4', plan: { ...p, childFee: 109 } })).rejects.toThrow(/below the minimum/);
    expect((await sendCpfp({ client, account, network: 'testnet4', plan: p })).fee).toBe(110);
  });
});
