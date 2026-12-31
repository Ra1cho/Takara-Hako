// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * F-16 経路 A のネットワーク自動判定（仕様 DRAFT 8.1 5.2.1 手順 2、受け入れ試験 9-14・9-15。テスト計画 v1.3 6.3）。
 * F-16 automatic network detection for path A (spec DRAFT 8.1 5.2.1 step 2, acceptance tests 9-14 and 9-15; test plan v1.3 6.3).
 * エンジンの recoverByWordsAcrossNetworks を、ネットワークごとの接続先で通す。
 * Runs the engine's recoverByWordsAcrossNetworks with per-network endpoints.
 * 封印は testnet4 の FakeEsplora に置く。mainnet と signet は「照会を記録して空の履歴を返す」だけの接続先で、
 * The seal is placed on the testnet4 FakeEsplora. mainnet and signet are endpoints that only "record queries and return empty history",
 * 資金も実網も使わない（本書 4.4。mainnet への通信は発生しない）。
 * so neither funds nor real networks are used (4.4 of this document; no traffic to mainnet occurs).
 * ① 識別子 0x80 → testnet4 を最初に照会して見つける（mainnet は照会しない）
 * ① Identifier 0x80 → queries testnet4 first and finds it (mainnet is not queried)
 * ② 識別子 0x00 で testnet4 に封印（不一致）→ mainnet のあとにフォールバックで見つける
 * ② Sealed on testnet4 with identifier 0x00 (mismatch) → found by fallback after mainnet
 * ③ 識別子を導入する前の封印（先頭バイトが任意）→ 基本順で見つける
 * ③ Seal from before the identifier was introduced (arbitrary first byte) → found in the base order
 * ④ 未知の世代・予約ビット・チェーン → formatKnown=false（画面の案内）を返し、基本順で全部を探す
 * ④ Unknown generation, reserved bits or chain → returns formatKnown=false (UI guidance) and searches everything in the base order
 * ⑤ 接続できなかったネットワークを failed に併記して次へ進む（1 つだけのときは例外）
 * ⑤ Networks that could not be reached are listed in failed and the search moves on (exception when there is only one)
 * ⑥ 見つかったところで止める（以降の照会をしない）
 * ⑥ Stop once found (no further queries)
 */
import { describe, it, expect } from 'vitest';
import { sha256 } from '@noble/hashes/sha2';
import { FakeEsplora } from '../harness/backend/FakeEsplora';
import { makeClient, sealDeterministic } from '../harness/det/det';
import { dustHistory } from '../harness/spam/spam';
import { recoverByWordsAcrossNetworks } from '../../src/engine/recoverer';
import { EsploraClient } from '../../src/network/esplora';
import { VaultNetwork } from '../../src/types/container';

const BASE: VaultNetwork[] = ['mainnet', 'testnet4', 'signet'];
let seq = 0;

/** 先頭バイトを指定したエントロピー（残りは決定論的な値） */
/** Entropy with a specified first byte (the rest is deterministic) */
function secretsWithFirstByte(first: number) {
  const n = seq++;
  const entropy32 = sha256(new TextEncoder().encode(`f16-entropy:${n}`));
  entropy32[0] = first;
  const salt16 = sha256(new TextEncoder().encode(`f16-salt:${n}`)).slice(0, 16);
  return { entropy32, salt16 };
}

/** 照会を数えて、空の履歴（何も届いていないアドレス）を返す接続先 */
/** Endpoint that counts queries and returns empty history (an address that has received nothing) */
function emptyEndpoint(name: string) {
  const urls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const body = /\/address\/[^/]+\/txs/.test(url) ? '[]' : 'not found';
    return new Response(body, { status: /\/txs/.test(url) ? 200 : 404, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { urls, client: new EsploraClient({ baseUrls: [`https://${name}.empty.local/api`], fetchImpl, baseBackoffMs: 0 }) };
}

/** 接続できない接続先（毎回 500） */
/** Endpoint that cannot be reached (500 every time) */
function brokenEndpoint(name: string) {
  const urls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response('down', { status: 500 });
  }) as typeof fetch;
  return { urls, client: new EsploraClient({ baseUrls: [`https://${name}.broken.local/api`], fetchImpl, baseBackoffMs: 0, maxRetriesPerEndpoint: 1 }) };
}

async function sealedOnTestnet4(first: number) {
  const fake = new FakeEsplora({ network: 'testnet4' });
  const client = makeClient(fake);
  const sealed = await sealDeterministic(fake, client, { payload: new TextEncoder().encode(`F-16 0x${first.toString(16)}`), secrets: secretsWithFirstByte(first) });
  return { fake, client, sealed };
}

describe('F-16 経路 A のネットワーク自動判定（エンジン）', () => {
  it('① 識別子 0x80（テスト用）: testnet4 を最初に照会して見つけ、mainnet と signet は照会しない（⑥）', async () => {
    const { client, sealed } = await sealedOnTestnet4(0x80);
    const main = emptyEndpoint('mainnet');
    const sig = emptyEndpoint('signet');
    const r = await recoverByWordsAcrossNetworks({
      words24: sealed.words,
      networks: BASE,
      autoOrder: true,
      clientFor: (n) => (n === 'testnet4' ? client : n === 'signet' ? sig.client : main.client),
    });
    expect(r.order).toEqual(['testnet4', 'signet', 'mainnet']);
    expect(r.formatKnown).toBe(true);
    expect(r.status).toBe('recovered');
    if (r.status === 'recovered') {
      expect(r.network).toBe('testnet4');
      expect(r.outcome.primary.container.rawDecrypted).toEqual(sealed.container);
    }
    expect(r.searched).toEqual(['testnet4']);
    expect(main.urls).toEqual([]);
    expect(sig.urls).toEqual([]);
  });

  it('② 識別子 0x00（本番）で testnet4 に封印（不一致）: 本番群（mainnet）のあとにフォールバックで見つけ、signet は照会しない', async () => {
    const { client, sealed } = await sealedOnTestnet4(0x00);
    const main = emptyEndpoint('mainnet');
    const sig = emptyEndpoint('signet');
    const r = await recoverByWordsAcrossNetworks({
      words24: sealed.words,
      networks: BASE,
      autoOrder: true,
      clientFor: (n) => (n === 'testnet4' ? client : n === 'signet' ? sig.client : main.client),
    });
    expect(r.order).toEqual(['mainnet', 'testnet4', 'signet']);
    expect(r.status).toBe('recovered');
    if (r.status === 'recovered') expect(r.network).toBe('testnet4');
    expect(r.searched).toEqual(['mainnet', 'testnet4']);
    expect(main.urls.length).toBeGreaterThan(0);
    expect(main.urls.every((u) => u.startsWith('https://mainnet.empty.local/api/'))).toBe(true);
    expect(sig.urls).toEqual([]);
  });

  it('③ 識別子を導入する前の封印（先頭バイトが任意。0x3e・0x5a）: 基本順で探して見つける', async () => {
    for (const first of [0x3e, 0x5a]) {
      const { client, sealed } = await sealedOnTestnet4(first);
      const main = emptyEndpoint('mainnet');
      const sig = emptyEndpoint('signet');
      const r = await recoverByWordsAcrossNetworks({
        words24: sealed.words,
        networks: BASE,
        autoOrder: true,
        clientFor: (n) => (n === 'testnet4' ? client : n === 'signet' ? sig.client : main.client),
      });
      expect(r.status, `first=0x${first.toString(16)}`).toBe('recovered');
      if (r.status === 'recovered') {
        expect(r.network).toBe('testnet4');
        expect(r.outcome.primary.container.rawDecrypted).toEqual(sealed.container);
      }
      // 全ネットワークが探索順に残る（どの値でもフォールバックで探す）
      // All networks remain in the search order (whatever the value, they are searched as a fallback)
      expect([...r.order].sort()).toEqual([...BASE].sort());
      expect(r.searched[r.searched.length - 1]).toBe('testnet4');
    }
  });

  it('④ 未知の世代・予約ビット・チェーン: formatKnown=false を返し、基本順（mainnet → testnet4 → signet）で全部を探す', async () => {
    // 世代 01（0x20）、予約ビット（0x08）、チェーン 001（0x01）、テスト用ビット付きの世代 11（0xe0）
    // Generation 01 (0x20), reserved bit (0x08), chain 001 (0x01), generation 11 with the test bit (0xe0)
    for (const first of [0x20, 0x08, 0x01, 0xe0]) {
      const { client, sealed } = await sealedOnTestnet4(first);
      const main = emptyEndpoint('mainnet');
      const sig = emptyEndpoint('signet');
      const r = await recoverByWordsAcrossNetworks({
        words24: sealed.words,
        networks: BASE,
        autoOrder: true,
        clientFor: (n) => (n === 'testnet4' ? client : n === 'signet' ? sig.client : main.client),
      });
      expect(r.formatKnown, `first=0x${first.toString(16)}`).toBe(false);
      expect(r.order).toEqual(BASE);
      expect(r.status).toBe('recovered');
      expect(r.searched).toEqual(['mainnet', 'testnet4']);
      expect(sig.urls).toEqual([]);
    }
  });

  it('④b 未知の形式で、どこにも無い: 全ネットワークを照会して not_found', async () => {
    const { sealed } = await sealedOnTestnet4(0x20);
    const eps = { mainnet: emptyEndpoint('mainnet'), testnet4: emptyEndpoint('testnet4'), signet: emptyEndpoint('signet') };
    const r = await recoverByWordsAcrossNetworks({
      words24: sealed.words,
      networks: BASE,
      autoOrder: true,
      clientFor: (n) => eps[n as keyof typeof eps].client,
    });
    expect(r.status).toBe('not_found');
    expect(r.searched).toEqual(BASE);
    expect(r.failed).toEqual([]);
  });

  it('⑤ 接続できなかったネットワークを failed に併記し、次のネットワークへ進む', async () => {
    const { client, sealed } = await sealedOnTestnet4(0x00);
    const main = brokenEndpoint('mainnet');
    const sig = emptyEndpoint('signet');
    const r = await recoverByWordsAcrossNetworks({
      words24: sealed.words,
      networks: BASE,
      autoOrder: true,
      clientFor: (n) => (n === 'testnet4' ? client : n === 'signet' ? sig.client : main.client),
    });
    expect(r.status).toBe('recovered');
    if (r.status === 'recovered') expect(r.network).toBe('testnet4');
    expect(r.searched).toEqual(['mainnet', 'testnet4']);
    expect(r.failed.map((f) => f.network)).toEqual(['mainnet']);
    expect(String((r.failed[0].error as Error).message)).toMatch(/500/);
    expect(main.urls.length).toBeGreaterThan(0);
  });

  it('⑤b どこにも無く、1 つのネットワークに接続できない: not_found に failed を併記する', async () => {
    const { sealed } = await sealedOnTestnet4(0x80);
    const t4 = emptyEndpoint('testnet4');
    const sig = brokenEndpoint('signet');
    const main = emptyEndpoint('mainnet');
    const r = await recoverByWordsAcrossNetworks({
      words24: sealed.words,
      networks: BASE,
      autoOrder: true,
      clientFor: (n) => (n === 'testnet4' ? t4.client : n === 'signet' ? sig.client : main.client),
    });
    expect(r.status).toBe('not_found');
    expect(r.searched).toEqual(['testnet4', 'signet', 'mainnet']);
    expect(r.failed.map((f) => f.network)).toEqual(['signet']);
  });

  it('⑤c ネットワークを 1 つだけ指定したとき（詳しい設定）は、接続の失敗を例外のまま返す', async () => {
    const { sealed } = await sealedOnTestnet4(0x80);
    const sig = brokenEndpoint('signet');
    await expect(
      recoverByWordsAcrossNetworks({ words24: sealed.words, networks: ['signet'], autoOrder: true, clientFor: () => sig.client })
    ).rejects.toThrow(/500/);
  });

  it('autoOrder なし（画面で順番を決めて渡す・「さらに続ける」の再開）は、渡した順のまま探す', async () => {
    const { client, sealed } = await sealedOnTestnet4(0x80);
    const main = emptyEndpoint('mainnet');
    const r = await recoverByWordsAcrossNetworks({
      words24: sealed.words,
      networks: ['mainnet', 'testnet4'],
      clientFor: (n) => (n === 'testnet4' ? client : main.client),
    });
    expect(r.order).toEqual(['mainnet', 'testnet4']);
    expect(r.searched).toEqual(['mainnet', 'testnet4']);
    expect(r.status).toBe('recovered');
  });

  it('中止（isCancelled）: 次のネットワークへ進まずに cancelled を返す', async () => {
    const { sealed } = await sealedOnTestnet4(0x80);
    const eps = { mainnet: emptyEndpoint('mainnet'), testnet4: emptyEndpoint('testnet4'), signet: emptyEndpoint('signet') };
    let cancelled = false;
    const r = await recoverByWordsAcrossNetworks({
      words24: sealed.words,
      networks: BASE,
      autoOrder: true,
      clientFor: (n) => eps[n as keyof typeof eps].client,
      onNetworkStart: (_n, i) => {
        if (i === 1) cancelled = true;
      },
      isCancelled: () => cancelled,
    });
    expect(r.status).toBe('cancelled');
    expect(eps.mainnet.urls).toEqual([]);
  });

  it('ページ上限: そのネットワークで止め、残りのネットワークを返す（さらに続けるの再開に使う）', async () => {
    const { fake, client, sealed } = await sealedOnTestnet4(0x80);
    // ヘッダーより後に確認済みのダストを 60 件積み、1 ページで上限にする
    // Pile 60 confirmed dust deposits after the header to hit the limit within one page
    dustHistory(fake, sealed.fundingSpkHex, 60);
    const sig = emptyEndpoint('signet');
    const main = emptyEndpoint('mainnet');
    const r = await recoverByWordsAcrossNetworks({
      words24: sealed.words,
      networks: BASE,
      autoOrder: true,
      maxPages: 1,
      clientFor: (n) => (n === 'testnet4' ? client : n === 'signet' ? sig.client : main.client),
    });
    expect(r.status).toBe('page_limit_reached');
    if (r.status === 'page_limit_reached') {
      expect(r.network).toBe('testnet4');
      expect(r.remaining).toEqual(['signet', 'mainnet']);
      // 再開: 同じネットワークをカーソルから続ければ見つかる
      // Resume: continuing on the same network from the cursor finds it
      const again = await recoverByWordsAcrossNetworks({
        words24: sealed.words,
        networks: [r.network, ...r.remaining],
        startCursorConfirmedTxid: r.outcome.nextCursorConfirmedTxid,
        clientFor: (n) => (n === 'testnet4' ? client : n === 'signet' ? sig.client : main.client),
      });
      expect(again.status).toBe('recovered');
      expect(again.searched).toEqual(['testnet4']);
    }
    expect(sig.urls).toEqual([]);
  });
});
