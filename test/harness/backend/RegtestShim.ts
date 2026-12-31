// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * RegtestShim（テスト計画 v1.2 4.2）: regtest の bitcoind RPC の上に載せる Esplora 互換のバックエンド。
 * RegtestShim (test plan v1.2 4.2): an Esplora-compatible backend on top of the regtest bitcoind RPC.
 *
 * bitcoind には任意アドレスの履歴や outspends を返す RPC がないため、起動後の全ブロック
 * bitcoind has no RPC that returns the history or outspends of an arbitrary address, so all blocks since startup
 * （getblock verbosity 3。入力の prevout 付き）と mempool を走査して、
 * (getblock verbosity 3, with input prevouts) and the mempool are scanned to build
 * `scriptPubKey -> txs` と `outpoint -> 使用 TX` のオンメモリ索引を作る。
 * in-memory indexes of `scriptPubKey -> txs` and `outpoint -> spending TX`.
 * 要求のたびに差分を取り込み、チェーン先端の巻き戻し（invalidateblock、R-10）を検出したら作り直す。
 * Each request pulls in the differences, and the indexes are rebuilt when a rewind of the chain tip (invalidateblock, R-10) is detected.
 *
 * 使い方: 本番 EsploraClient の fetchImpl に `shim.fetch` を渡す（Node 内）か、
 * Usage: pass `shim.fetch` to the production EsploraClient's fetchImpl (inside Node), or
 * `listen()` でローカル HTTP サーバーとして起動してブラウザから使う（B-01）。
 * start it as a local HTTP server with `listen()` and use it from a browser (B-01).
 */
import { createServer, Server } from 'node:http';
import { Address, OutScript } from '@scure/btc-signer';
import { getBtcNetwork } from '../../../src/chain/tx_builder';
import { bytesToHex } from '../../../src/chain/verify';
import { RegtestNode, RpcError, btcToSats } from '../regtest/node';

interface OutRec {
  spk: string;
  value: number;
}
interface TxRec {
  txid: string;
  vin: { txid: string; vout: number; prevout: OutRec | null; sequence: number }[];
  vout: OutRec[];
  height?: number;
  blockHash?: string;
  blockTime?: number;
  /** ブロック内の位置（同じ高さの並び順用）。mempool は受理順 */
  /** Position within the block (for ordering at the same height). For the mempool, acceptance order */
  pos: number;
  vsize: number;
  weight: number;
  size: number;
  fee: number;
  version: number;
  locktime: number;
}

export interface ShimStats {
  requests: number;
  addressTxsPageRequests: number;
  byUrl: Record<string, number>;
}

export class RegtestShim {
  readonly baseUrl: string;
  /** mempool.space の実測（testnet4）: 初回は確認済み 50 件、続きは 25 件 */
  /** Measured on mempool.space (testnet4): 50 confirmed on the first page, 25 for the rest */
  firstConfirmedPageSize = 50;
  confirmedPageSize = 25;
  maxUnconfirmedInHistory = 50;
  readonly stats: ShimStats = { requests: 0, addressTxsPageRequests: 0, byUrl: {} };

  private confirmed = new Map<string, TxRec>();
  private mempool = new Map<string, TxRec>();
  private blockHashes: string[] = []; // 高さ → ハッシュ（索引済みの範囲）
                                      // Height → hash (indexed range)
  private mempoolSeq = 0;
  private server: Server | null = null;

  constructor(readonly node: RegtestNode, baseUrl = 'http://127.0.0.1:0/api') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  // ---------------------------------------------------------------- 索引
  // ---------------------------------------------------------------- Indexing

  private txFromRpc(t: any, pos: number, block?: { height: number; hash: string; time: number }): TxRec {
    let inSum = 0;
    const vin = (t.vin as any[])
      .filter((i) => !i.coinbase)
      .map((i) => {
        const p = i.prevout
          ? { spk: String(i.prevout.scriptPubKey.hex).toLowerCase(), value: btcToSats(i.prevout.value) }
          : this.lookupOut(i.txid, i.vout);
        if (p) inSum += p.value;
        return { txid: i.txid, vout: i.vout, prevout: p, sequence: i.sequence };
      });
    const vout = (t.vout as any[]).map((o) => ({ spk: String(o.scriptPubKey.hex).toLowerCase(), value: btcToSats(o.value) }));
    const outSum = vout.reduce((a, o) => a + o.value, 0);
    const isCoinbase = (t.vin as any[]).some((i) => i.coinbase);
    return {
      txid: t.txid,
      vin,
      vout,
      height: block?.height,
      blockHash: block?.hash,
      blockTime: block?.time,
      pos,
      vsize: t.vsize,
      weight: t.weight,
      size: t.size,
      fee: isCoinbase ? 0 : t.fee !== undefined ? btcToSats(t.fee) : inSum - outSum,
      version: t.version,
      locktime: t.locktime,
    };
  }

  private lookupOut(txid: string, vout: number): OutRec | null {
    const t = this.mempool.get(txid) ?? this.confirmed.get(txid);
    return t?.vout[vout] ?? null;
  }

  private async rebuildAll(): Promise<void> {
    this.confirmed.clear();
    this.blockHashes = [];
  }

  /** ブロックと mempool の差分を取り込む */
  /** Pull in the differences of blocks and the mempool */
  async refresh(): Promise<void> {
    const tip: number = await this.node.rpc('getblockcount');
    // 巻き戻しの検出: 索引済みの最上位ブロックのハッシュが変わっていたら作り直す
    // Rewind detection: rebuild if the hash of the highest indexed block has changed
    if (this.blockHashes.length > 0) {
      const top = Math.min(this.blockHashes.length - 1, tip);
      const h: string = await this.node.rpc('getblockhash', [top]);
      if (h !== this.blockHashes[top] || tip < this.blockHashes.length - 1) await this.rebuildAll();
    }
    for (let height = this.blockHashes.length; height <= tip; height++) {
      const hash: string = await this.node.rpc('getblockhash', [height]);
      const b = await this.node.rpc('getblock', [hash, 3]);
      (b.tx as any[]).forEach((t, pos) => {
        this.confirmed.set(t.txid, this.txFromRpc(t, pos, { height, hash, time: b.time }));
      });
      this.blockHashes[height] = hash;
    }
    // mempool は毎回取り直す（小さいので十分）。親が mempool 内なら索引から prevout を補う
    // The mempool is re-fetched every time (it is small enough). If the parent is in the mempool, fill in the prevout from the index
    const ids: string[] = await this.node.rpc('getrawmempool');
    const keep = new Map<string, TxRec>();
    const pending = ids.filter((id) => !this.confirmed.has(id));
    const raw = new Map<string, any>();
    for (const id of pending) {
      try {
        raw.set(id, await this.node.rpc('getrawtransaction', [id, true]));
      } catch (e) {
        if (!(e instanceof RpcError)) throw e; // 取得の間に掘られた等
                                               // Mined during the fetch, etc.
      }
    }
    // 親から順に処理する（mempool 内の親の prevout を先に確定させる）
    // Process parents first (settle the prevouts of parents in the mempool first)
    const done = new Set<string>();
    const visit = (id: string) => {
      if (done.has(id) || !raw.has(id)) return;
      done.add(id);
      for (const i of raw.get(id).vin) if (raw.has(i.txid)) visit(i.txid);
      const prevRec = this.mempool.get(id);
      const rec = this.txFromRpc(raw.get(id), prevRec?.pos ?? this.mempoolSeq++);
      this.mempool.set(id, rec); // 子の lookupOut 用に先に入れる
                                 // Add it first for the child's lookupOut
      keep.set(id, rec);
    };
    for (const id of raw.keys()) visit(id);
    this.mempool = keep;
  }

  private allTxs(): TxRec[] {
    return [...this.confirmed.values(), ...this.mempool.values()];
  }

  private spender(txid: string, vout: number): { tx: TxRec; vin: number } | null {
    for (const t of this.allTxs()) {
      const i = t.vin.findIndex((v) => v.txid === txid && v.vout === vout);
      if (i >= 0) return { tx: t, vin: i };
    }
    return null;
  }

  private status(t: TxRec) {
    return t.height !== undefined
      ? { confirmed: true, block_height: t.height, block_hash: t.blockHash, block_time: t.blockTime }
      : { confirmed: false };
  }

  private txJson(t: TxRec) {
    return {
      txid: t.txid,
      version: t.version,
      locktime: t.locktime,
      vin: t.vin.map((v) => ({
        txid: v.txid,
        vout: v.vout,
        prevout: v.prevout ? { scriptpubkey: v.prevout.spk, value: v.prevout.value } : null,
        sequence: v.sequence,
      })),
      vout: t.vout.map((o) => ({ scriptpubkey: o.spk, value: o.value })),
      size: t.size,
      weight: t.weight,
      fee: t.fee,
      status: this.status(t),
    };
  }

  private spkFromAddress(addr: string): string {
    return bytesToHex(OutScript.encode(Address(getBtcNetwork('regtest')).decode(addr)));
  }

  private touches(t: TxRec, spk: string): boolean {
    return t.vout.some((o) => o.spk === spk) || t.vin.some((v) => v.prevout?.spk === spk);
  }

  // ---------------------------------------------------------------- HTTP

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : '';
    const r = await this.handle(method, new URL(url).pathname.replace(/^\/api/, ''), body);
    return new Response(r.body, { status: r.status, headers: r.headers });
  };

  private async handle(method: string, path: string, body: string): Promise<{ status: number; body: string; headers: Record<string, string> }> {
    this.stats.requests++;
    const key = `${method} ${path.replace(/[0-9a-f]{64}/g, ':id').replace(/\/address\/[^/]+/, '/address/:a')}`;
    this.stats.byUrl[key] = (this.stats.byUrl[key] ?? 0) + 1;
    const H = { 'access-control-allow-origin': '*' };
    const json = (b: unknown, status = 200) => ({ status, body: JSON.stringify(b), headers: { ...H, 'content-type': 'application/json' } });
    const text = (b: string, status = 200) => ({ status, body: b, headers: { ...H, 'content-type': 'text/plain' } });
    let m: RegExpExecArray | null;

    if (method === 'POST' && path === '/tx') {
      try {
        const txid: string = await this.node.rpc('sendrawtransaction', [body.trim()]);
        return text(txid);
      } catch (e) {
        if (e instanceof RpcError) return text(`sendrawtransaction RPC error: ${JSON.stringify({ code: e.code, message: e.rpcMessage })}`, 400);
        throw e;
      }
    }
    if (method !== 'GET') return text('Not Found', 404);

    if (path === '/v1/fees/recommended') return json({ fastestFee: 1, halfHourFee: 1, hourFee: 1, economyFee: 1, minimumFee: 1 });
    if (path === '/fee-estimates') return json({ '1': 1, '3': 1, '6': 1, '144': 1 }, 203);

    await this.refresh();
    if (path === '/blocks/tip/height') return text(String(this.blockHashes.length - 1));

    if ((m = /^\/address\/([^/]+)\/utxo$/.exec(path))) {
      const spk = this.spkFromAddress(decodeURIComponent(m[1]));
      const list: unknown[] = [];
      for (const t of this.allTxs()) {
        t.vout.forEach((o, vout) => {
          if (o.spk === spk && !this.spender(t.txid, vout)) {
            list.push({ txid: t.txid, vout, value: o.value, status: this.status(t) });
          }
        });
      }
      return json(list);
    }

    if ((m = /^\/address\/([^/]+)\/txs(?:\/chain\/([0-9a-f]{64}))?$/.exec(path))) {
      this.stats.addressTxsPageRequests++;
      const spk = this.spkFromAddress(decodeURIComponent(m[1]));
      const unconf = [...this.mempool.values()].filter((t) => this.touches(t, spk)).sort((a, b) => b.pos - a.pos);
      const conf = [...this.confirmed.values()]
        .filter((t) => this.touches(t, spk))
        .sort((a, b) => b.height! - a.height! || b.pos - a.pos);
      if (!m[2]) {
        return json([...unconf.slice(0, this.maxUnconfirmedInHistory), ...conf.slice(0, this.firstConfirmedPageSize)].map((t) => this.txJson(t)));
      }
      if (!this.confirmed.has(m[2])) return text('Invalid hash or unconfirmed last_seen txid', 400);
      const idx = conf.findIndex((t) => t.txid === m![2]);
      return json(conf.slice(idx + 1, idx + 1 + this.confirmedPageSize).map((t) => this.txJson(t)));
    }

    if ((m = /^\/tx\/([0-9a-f]{64})\/outspends$/.exec(path))) {
      const t = this.mempool.get(m[1]) ?? this.confirmed.get(m[1]);
      if (!t) return text('Transaction not found', 404);
      return json(
        t.vout.map((_, vout) => {
          const s = this.spender(t.txid, vout);
          return s ? { spent: true, txid: s.tx.txid, vin: s.vin, status: this.status(s.tx) } : { spent: false };
        })
      );
    }

    if ((m = /^\/tx\/([0-9a-f]{64})$/.exec(path))) {
      const t = this.mempool.get(m[1]) ?? this.confirmed.get(m[1]);
      if (!t) return text('Transaction not found', 404);
      return json(this.txJson(t));
    }

    return text('Not Found', 404);
  }

  /** ブラウザ（B-01）用に、127.0.0.1 のローカル HTTP サーバーとして起動する。CORS ヘッダーは付ける */
  /** Start as a local HTTP server on 127.0.0.1 for the browser (B-01). CORS headers are added */
  async listen(): Promise<string> {
    this.server = createServer(async (req, res) => {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET, POST' });
        res.end();
        return;
      }
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        try {
          const r = await this.handle(req.method ?? 'GET', (req.url ?? '/').split('?')[0].replace(/^\/api/, ''), body);
          res.writeHead(r.status, r.headers);
          res.end(r.body);
        } catch (e) {
          res.writeHead(500, { 'access-control-allow-origin': '*' });
          res.end(String((e as Error).message));
        }
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', () => r()));
    const addr = this.server.address();
    if (!addr || typeof addr === 'string') throw new Error('listen failed');
    return `http://127.0.0.1:${addr.port}/api`;
  }

  async close(): Promise<void> {
    if (this.server) await new Promise<void>((r) => this.server!.close(() => r()));
    this.server = null;
  }
}
