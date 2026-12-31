// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { Address, OutScript } from '@scure/btc-signer';
import { sha256 } from '@noble/hashes/sha2';
import { DecodedBitcoinTx, decodeBitcoinRawTx, getBtcNetwork } from '../../../src/chain/tx_builder';
import { bytesToHex } from '../../../src/chain/verify';
import { DUST_P2WPKH } from '../../../src/chain/cost';
import type { VaultNetwork } from '../../../src/types/container';
import { assertTestAddress } from '../guards/networkGuard';

interface OutRec {
  spkHex: string;
  value: number;
  spentBy?: { txid: string; vin: number };
}

interface TxRec {
  txid: string;
  decoded: DecodedBitcoinTx | null; // 資金供給用の合成 TX は null
                                    // null for the synthetic funding TX
  syntheticVin: boolean;
  outs: OutRec[];
  insPrev: { txid: string; vout: number }[];
  confirmed: boolean;
  height?: number;
  seq: number;
  vsize: number;
}

export interface FakeEsploraOptions {
  network?: VaultNetwork;
  confirmedPageSize?: number;
  /** 初回 GET /address/:a/txs の確認済み件数（既定 confirmedPageSize）。mempool.space は 50 件返す（testnet4 実測） */
  /** Number of confirmed TXs returned on the first GET /address/:a/txs (default confirmedPageSize). mempool.space returns 50 (measured on testnet4) */
  firstConfirmedPageSize?: number;
  maxUnconfirmedInHistory?: number;
  rejectUnconfirmedLastSeen?: boolean;
  /** 未承認の祖先個数上限（既定 25: 旧ポリシー）。新ポリシー再現時は 64 等を指定 */
  /** Limit on the number of unconfirmed ancestors (default 25: old policy). Specify 64 or similar to reproduce the new policy */
  maxUnconfirmedChain?: number;
}

export interface FakeStats {
  requests: number;
  unconfirmedLastSeenRequests: number;
  postTxContentTypes: string[];
  postTxCredentials: string[];
  getTxRequests: number;
  addressTxsPageRequests: number;
  byUrl: Record<string, number>;
}

export class FakeEsploraHttpReject extends Error {}

export class FakeEsplora {
  readonly network: VaultNetwork;
  readonly opts: Required<Omit<FakeEsploraOptions, 'network'>>;
  readonly baseUrl: string;
  height = 100;
  feeMode: 'mempool' | 'esplora' | 'both' | 'none' = 'both';
  feeValue = 1.5;
  readonly stats: FakeStats = {
    requests: 0,
    unconfirmedLastSeenRequests: 0,
    postTxContentTypes: [],
    postTxCredentials: [],
    getTxRequests: 0,
    addressTxsPageRequests: 0,
    byUrl: {},
  };

  private txs = new Map<string, TxRec>();
  private seqCounter = 0;
  private fundCounter = 0;

  constructor(options: FakeEsploraOptions & { baseUrl?: string } = {}) {
    this.network = options.network ?? 'testnet4';
    this.baseUrl = (options.baseUrl ?? 'https://fake.testnet4.local/api').replace(/\/+$/, '');
    this.opts = {
      confirmedPageSize: options.confirmedPageSize ?? 25,
      firstConfirmedPageSize: options.firstConfirmedPageSize ?? options.confirmedPageSize ?? 25,
      maxUnconfirmedInHistory: options.maxUnconfirmedInHistory ?? 50,
      rejectUnconfirmedLastSeen: options.rejectUnconfirmedLastSeen ?? true,
      maxUnconfirmedChain: options.maxUnconfirmedChain ?? 25,
    };
  }

  /** `fetch` 互換関数。本番 EsploraClient の fetchImpl に注入する */
  /** `fetch`-compatible function. Injected into the production EsploraClient's fetchImpl */
  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return this.handle(url, init ?? {});
  };

  // ------------------------------------------------------------------ 台帳操作
  // ------------------------------------------------------------------ Ledger operations

  /** 指定 scriptPubKey へ合成入金 TX（親なし）を作る */
  /** Create a synthetic funding TX (no parent) to the given scriptPubKey */
  fund(spkHex: string, value: number, confirmed = true): { txid: string; vout: number } {
    const txid = bytesToHex(sha256(new TextEncoder().encode(`fake-funding:${this.fundCounter++}:${spkHex}:${value}`)));
    this.insertSynthetic(txid, [{ spkHex, value }], confirmed);
    return { txid, vout: 0 };
  }

  /** 任意の合成 TX（偽 TX の注入用）。入力の scriptPubKey を自由に指定できる */
  /** Arbitrary synthetic TX (for injecting fake TXs). The input scriptPubKeys can be specified freely */
  injectSyntheticTx(params: {
    inputs?: { spkHex: string; value: number; prevTxid?: string; prevVout?: number }[];
    outputs: { spkHex: string; value: number }[];
    confirmed?: boolean;
    tag?: string;
  }): string {
    const txid = bytesToHex(
      sha256(new TextEncoder().encode(`fake-synth:${this.fundCounter++}:${params.tag ?? ''}:${JSON.stringify(params.outputs)}`))
    );
    const insPrev: { txid: string; vout: number }[] = [];
    for (const inp of params.inputs ?? []) {
      if (inp.prevTxid !== undefined) {
        insPrev.push({ txid: inp.prevTxid, vout: inp.prevVout ?? 0 });
      } else {
        const pt = this.fund(inp.spkHex, inp.value, true);
        insPrev.push(pt);
      }
    }
    this.insertSynthetic(txid, params.outputs, params.confirmed ?? true, insPrev);
    return txid;
  }

  private insertSynthetic(
    txid: string,
    outs: { spkHex: string; value: number }[],
    confirmed: boolean,
    insPrev: { txid: string; vout: number }[] = []
  ) {
    if (confirmed) this.height += 0; // 合成入金は現在のブロックに載せる
                                     // Synthetic funding is placed in the current block
    this.txs.set(txid, {
      txid,
      decoded: null,
      syntheticVin: true,
      outs: outs.map((o) => ({ spkHex: o.spkHex.toLowerCase(), value: o.value })),
      insPrev,
      confirmed,
      height: confirmed ? this.height : undefined,
      seq: this.seqCounter++,
      vsize: 150,
    });
    for (let i = 0; i < insPrev.length; i++) {
      const p = this.txs.get(insPrev[i].txid)?.outs[insPrev[i].vout];
      if (p && !p.spentBy) p.spentBy = { txid, vin: i };
    }
  }

  /** n ブロック進める。mempool の全 TX が最初のブロックで承認される */
  /** Advance n blocks. All TXs in the mempool are confirmed in the first block */
  mine(n = 1): void {
    for (let i = 0; i < n; i++) {
      this.height += 1;
      for (const t of this.txs.values()) {
        if (!t.confirmed) {
          t.confirmed = true;
          t.height = this.height;
        }
      }
    }
  }

  /** mempool の全 TX を破棄する（`-persistmempool=0` 再起動相当）。子孫も含めて除去 */
  /** Discard all TXs in the mempool (equivalent to restarting with `-persistmempool=0`). Removes descendants too */
  dropMempool(): void {
    for (const [id, t] of [...this.txs.entries()]) {
      if (!t.confirmed) {
        for (const inp of t.insPrev) {
          const p = this.txs.get(inp.txid)?.outs[inp.vout];
          if (p && p.spentBy?.txid === id) delete p.spentBy;
        }
        this.txs.delete(id);
      }
    }
  }

  /** 特定 TX（と未承認の子孫）だけを mempool から落とす */
  /** Drop only the given TX (and its unconfirmed descendants) from the mempool */
  dropTx(txid: string): void {
    const t = this.txs.get(txid);
    if (!t) return;
    for (let vout = 0; vout < t.outs.length; vout++) {
      const sp = t.outs[vout].spentBy;
      if (sp) this.dropTx(sp.txid);
    }
    for (const inp of t.insPrev) {
      const p = this.txs.get(inp.txid)?.outs[inp.vout];
      if (p && p.spentBy?.txid === txid) delete p.spentBy;
    }
    this.txs.delete(txid);
  }

  hasTx(txid: string): boolean {
    return this.txs.has(txid);
  }

  isConfirmed(txid: string): boolean {
    return this.txs.get(txid)?.confirmed ?? false;
  }

  /** 直接確認済みとして一部の TX だけを承認する（混在状態の再現用） */
  /** Confirm only some TXs directly as confirmed (for reproducing a mixed state) */
  confirmTxs(txids: string[]): void {
    this.height += 1;
    for (const id of txids) {
      const t = this.txs.get(id);
      if (t) {
        t.confirmed = true;
        t.height = this.height;
      }
    }
  }

  /**
   * 浅いリオルグ: 指定 TX を承認済みから mempool（未承認）へ戻し、先端の高さを depth だけ下げる（既定 0: 同じ高さの別ブロックに差し替わる）。
   * Shallow reorg: moves the given TXs from confirmed back to the mempool (unconfirmed) and lowers the tip height by depth (default 0: replaced by another block at the same height).
   * 差し替わったブロックにその TX が入らなかった状態を再現する（testnet4 2026-12-12 の観測）。
   * Reproduces the case where the replacing block did not include that TX (observed on testnet4 on 2026-12-12).
   */
  unconfirmTxs(txids: string[], depth = 0): void {
    this.height = Math.max(0, this.height - depth);
    for (const id of txids) {
      const t = this.txs.get(id);
      if (t) {
        t.confirmed = false;
        t.height = undefined;
      }
    }
  }

  allRawRecords(): number {
    return this.txs.size;
  }

  // ------------------------------------------------------------------ HTTP ルーター
  // ------------------------------------------------------------------ HTTP router

  private json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', ...headers },
    });
  }

  private text(body: string, status = 200): Response {
    return new Response(body, {
      status,
      headers: { 'content-type': 'text/plain', 'access-control-allow-origin': '*' },
    });
  }

  private spkFromAddress(addr: string): string {
    assertTestAddress(addr);
    const net = getBtcNetwork(this.network);
    const dec = Address(net).decode(addr);
    return bytesToHex(OutScript.encode(dec));
  }

  private txToJson(t: TxRec) {
    const vin = t.insPrev.map((p, i) => {
      const prev = this.txs.get(p.txid)?.outs[p.vout];
      return {
        txid: p.txid,
        vout: p.vout,
        prevout: prev ? { scriptpubkey: prev.spkHex, value: prev.value } : null,
        sequence: 0xfffffffd,
      };
    });
    return {
      txid: t.txid,
      version: 2,
      locktime: 0,
      vin,
      vout: t.outs.map((o) => ({ scriptpubkey: o.spkHex, value: o.value })),
      size: t.vsize,
      weight: t.vsize * 4,
      fee: 0,
      status: t.confirmed
        ? { confirmed: true, block_height: t.height, block_hash: '00'.repeat(32), block_time: 0 }
        : { confirmed: false },
    };
  }

  private addressTxList(spkHex: string): TxRec[] {
    const out: TxRec[] = [];
    for (const t of this.txs.values()) {
      const touchesOut = t.outs.some((o) => o.spkHex === spkHex);
      const touchesIn = t.insPrev.some((p) => this.txs.get(p.txid)?.outs[p.vout]?.spkHex === spkHex);
      if (touchesOut || touchesIn) out.push(t);
    }
    return out;
  }

  private async handle(url: string, init: RequestInit): Promise<Response> {
    this.stats.requests++;
    const method = (init.method ?? 'GET').toUpperCase();
    if (!url.startsWith(this.baseUrl)) {
      throw new TypeError(`FakeEsplora: unexpected host for ${url}`);
    }
    const path = url.slice(this.baseUrl.length);
    this.stats.byUrl[`${method} ${path.split('?')[0]}`] = (this.stats.byUrl[`${method} ${path.split('?')[0]}`] ?? 0) + 1;

    let m: RegExpExecArray | null;

    if (method === 'GET' && path === '/v1/fees/recommended') {
      if (this.feeMode === 'mempool' || this.feeMode === 'both') {
        return this.json({ fastestFee: this.feeValue + 1, halfHourFee: this.feeValue, hourFee: this.feeValue, economyFee: 1, minimumFee: 1 });
      }
      return this.text('Not Found', 404);
    }
    if (method === 'GET' && path === '/fee-estimates') {
      if (this.feeMode === 'esplora' || this.feeMode === 'both') {
        return this.json({ '1': this.feeValue + 1, '3': this.feeValue, '6': 0.1, '144': 0.1 }, 203);
      }
      return this.text('Not Found', 404);
    }
    if (method === 'GET' && path === '/blocks/tip/height') return this.text(String(this.height));

    if (method === 'GET' && (m = /^\/address\/([^/]+)\/utxo$/.exec(path))) {
      const spk = this.spkFromAddress(decodeURIComponent(m[1]));
      const list: unknown[] = [];
      for (const t of this.txs.values()) {
        t.outs.forEach((o, vout) => {
          if (o.spkHex === spk && !o.spentBy) {
            list.push({
              txid: t.txid,
              vout,
              value: o.value,
              status: t.confirmed ? { confirmed: true, block_height: t.height } : { confirmed: false },
            });
          }
        });
      }
      return this.json(list);
    }

    if (method === 'GET' && (m = /^\/address\/([^/]+)\/txs(?:\/chain\/([0-9a-fA-F]{64}))?$/.exec(path))) {
      this.stats.addressTxsPageRequests++;
      const spk = this.spkFromAddress(decodeURIComponent(m[1]));
      const lastSeen = m[2]?.toLowerCase();
      const all = this.addressTxList(spk);
      const unconf = all.filter((t) => !t.confirmed).sort((a, b) => b.seq - a.seq);
      const conf = all
        .filter((t) => t.confirmed)
        .sort((a, b) => (b.height! - a.height!) || (b.seq - a.seq));
      if (lastSeen === undefined) {
        const page = [...unconf.slice(0, this.opts.maxUnconfirmedInHistory), ...conf.slice(0, this.opts.firstConfirmedPageSize)];
        return this.json(page.map((t) => this.txToJson(t)));
      }
      const ref = this.txs.get(lastSeen);
      if (!ref || !ref.confirmed) {
        this.stats.unconfirmedLastSeenRequests++;
        if (this.opts.rejectUnconfirmedLastSeen) {
          return this.text('Invalid hash or unconfirmed last_seen txid', 400);
        }
      }
      const idx = conf.findIndex((t) => t.txid === lastSeen);
      const rest = idx >= 0 ? conf.slice(idx + 1) : [];
      return this.json(rest.slice(0, this.opts.confirmedPageSize).map((t) => this.txToJson(t)));
    }

    if (method === 'GET' && (m = /^\/tx\/([0-9a-fA-F]{64})\/outspends$/.exec(path))) {
      const t = this.txs.get(m[1].toLowerCase());
      if (!t) return this.text('Transaction not found', 404);
      return this.json(
        t.outs.map((o) => {
          if (!o.spentBy) return { spent: false };
          const c = this.txs.get(o.spentBy.txid)!;
          return {
            spent: true,
            txid: c.txid,
            vin: o.spentBy.vin,
            status: c.confirmed ? { confirmed: true, block_height: c.height } : { confirmed: false },
          };
        })
      );
    }

    if (method === 'GET' && (m = /^\/tx\/([0-9a-fA-F]{64})$/.exec(path))) {
      this.stats.getTxRequests++;
      const t = this.txs.get(m[1].toLowerCase());
      if (!t) return this.text('Transaction not found', 404);
      return this.json(this.txToJson(t));
    }

    if (method === 'POST' && path === '/tx') {
      const headers = new Headers(init.headers as HeadersInit | undefined);
      this.stats.postTxContentTypes.push(headers.get('content-type') ?? '');
      this.stats.postTxCredentials.push(String(init.credentials ?? 'unset'));
      const body = typeof init.body === 'string' ? init.body : '';
      try {
        const txid = this.acceptRawTx(body);
        return this.text(txid);
      } catch (e) {
        return this.text(`sendrawtransaction RPC error: ${(e as Error).message}`, 400);
      }
    }

    return this.text('Not Found', 404);
  }

  // ------------------------------------------------------------------ mempool 受理検査
  // ------------------------------------------------------------------ mempool acceptance checks

  private unconfirmedAncestorCount(insPrev: { txid: string }[]): number {
    const seen = new Set<string>();
    const stack = insPrev.map((p) => p.txid);
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      const t = this.txs.get(id);
      if (!t || t.confirmed) continue;
      seen.add(id);
      for (const p of t.insPrev) stack.push(p.txid);
    }
    return seen.size;
  }

  private acceptRawTx(rawHex: string): string {
    let d: DecodedBitcoinTx;
    try {
      d = decodeBitcoinRawTx(rawHex);
    } catch (e) {
      throw new Error(`TX decode failed: ${(e as Error).message}`);
    }
    if (this.txs.has(d.txid)) {
      throw new Error(this.txs.get(d.txid)!.confirmed ? 'Transaction already in block chain' : 'txn-already-in-mempool');
    }
    let inSum = 0;
    const insPrev: { txid: string; vout: number }[] = [];
    for (const vin of d.vin) {
      const prev = this.txs.get(vin.txid)?.outs[vin.vout];
      if (!prev) throw new Error('bad-txns-inputs-missingorspent');
      if (prev.spentBy) throw new Error('txn-mempool-conflict');
      inSum += prev.value;
      insPrev.push({ txid: vin.txid, vout: vin.vout });
    }
    let outSum = 0;
    let opReturns = 0;
    for (const o of d.vout) {
      outSum += o.value;
      if (o.scriptPubKeyHex.startsWith('6a')) {
        opReturns++;
        if (o.scriptPubKeyHex.length / 2 > 83) throw new Error('scriptpubkey (datacarrier size exceeded)');
        if (o.value !== 0) throw new Error('dust');
      } else if (o.value < DUST_P2WPKH) {
        throw new Error('dust');
      }
    }
    if (opReturns > 1) throw new Error('multi-op-return');
    if (outSum > inSum) throw new Error('bad-txns-in-belowout');
    const ancestors = this.unconfirmedAncestorCount(insPrev);
    if (ancestors + 1 > this.opts.maxUnconfirmedChain) {
      throw new Error('too-long-mempool-chain');
    }
    // ※ P2WPKH 署名検証は実装しない（独立検証は R 系の bitcoind が担う。テスト計画 4.2）
    // Note: P2WPKH signature verification is not implemented (independent verification is done by bitcoind in group R; test plan 4.2)
    this.txs.set(d.txid, {
      txid: d.txid,
      decoded: d,
      syntheticVin: false,
      outs: d.vout.map((o) => ({ spkHex: o.scriptPubKeyHex.toLowerCase(), value: o.value })),
      insPrev,
      confirmed: false,
      seq: this.seqCounter++,
      vsize: d.vsize,
    });
    d.vin.forEach((vin, i) => {
      this.txs.get(vin.txid)!.outs[vin.vout].spentBy = { txid: d.txid, vin: i };
    });
    return d.txid;
  }
}
