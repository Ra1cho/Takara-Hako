// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { VaultNetwork } from '../types/container';
import { AddressUtxo, rateMilliFromNumber } from '../chain/cost';
import { ChainTx } from '../chain/verify';

export interface EsploraTxJson {
  txid: string;
  vin: {
    txid: string;
    vout: number;
    prevout?: { scriptpubkey: string; value: number } | null;
  }[];
  vout: { scriptpubkey: string; value: number }[];
  status: { confirmed: boolean; block_height?: number };
}

export interface EsploraOutspendJson {
  spent: boolean;
  txid?: string;
  vin?: number;
  status?: { confirmed: boolean; block_height?: number };
}

export const DEFAULT_ENDPOINTS: Record<VaultNetwork, string[]> = {
  mainnet: ['https://mempool.space/api', 'https://blockstream.info/api'],
  testnet4: ['https://mempool.space/testnet4/api'],
  signet: ['https://mempool.space/signet/api'],
  regtest: ['http://127.0.0.1:3002'],
};

/**
 * ユーザーが入力した接続先（カンマ・空白・改行区切り）を検証して URL 配列にする（DRAFT 7.4 4.5）。
 * Validates the endpoints entered by the user (separated by commas, spaces or newlines) and turns them into an array of URLs (DRAFT 7.4 4.5).
 * 許可するのは https:// と、ローカルの http://localhost / http://127.0.0.1 のみ（単一 HTML の CSP と一致させる）。
 * Only https:// and local http://localhost / http://127.0.0.1 are allowed (kept consistent with the CSP of the single HTML).
 */
export function parseCustomEndpoints(text: string): string[] {
  const out: string[] = [];
  for (const token of text.split(/[\s,]+/)) {
    const t = token.trim();
    if (!t) continue;
    let u: URL;
    try {
      u = new URL(t);
    } catch {
      throw new Error(`Invalid endpoint URL: ${t}`);
    }
    const isLocalHttp =
      u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
    if (u.protocol !== 'https:' && !isLocalHttp) {
      throw new Error(`Endpoint must be https:// (or http://localhost): ${t}`);
    }
    if (u.username || u.password || u.search || u.hash) {
      throw new Error(`Endpoint must not contain credentials, query or fragment: ${t}`);
    }
    out.push(t.replace(/\/+$/, ''));
  }
  return out;
}

/**
 * 実際に使う接続先の順序を決める。ユーザー指定を先頭に置き、
 * Decides the order of endpoints actually used. User-specified ones go first, and
 * includeDefaults のときは既定の接続先を予備として後ろに加える（重複は除く）。
 * with includeDefaults the default endpoints are appended as fallbacks (duplicates removed).
 */
export function resolveEndpoints(
  network: VaultNetwork,
  customText: string,
  includeDefaults = true
): string[] {
  const custom = parseCustomEndpoints(customText);
  const list = includeDefaults || custom.length === 0 ? [...custom, ...DEFAULT_ENDPOINTS[network]] : custom;
  return [...new Set(list.map((u) => u.replace(/\/+$/, '')))];
}

export interface EsploraClientOptions {
  baseUrls: string[];
  fetchImpl?: typeof fetch;
  maxRetriesPerEndpoint?: number;
  baseBackoffMs?: number;
  /** HTTP 429（レート制限）のときの再試行回数。5xx・通信エラーの回数とは別に数える（既定 6） */
  /** Number of retries on HTTP 429 (rate limit). Counted separately from 5xx and network errors (default 6) */
  maxRateLimitRetries?: number;
  /** HTTP 429 のときの待ち時間の基準（既定 baseBackoffMs × 4）。Retry-After があれば長い方を使う */
  /** Base wait time on HTTP 429 (default baseBackoffMs × 4). If Retry-After is present, the longer one is used */
  rateLimitBackoffMs?: number;
  /** 1 回の待ち時間の上限（既定 60 秒） */
  /** Upper limit for a single wait (default 60 seconds) */
  maxBackoffMs?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
  onRetry?: (info: { url: string; attempt: number; status?: number; waitMs: number }) => void;
}

export class EsploraHttpError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly bodyText?: string
  ) {
    super(message);
    this.name = 'EsploraHttpError';
  }
}

/** Retry-After（秒数または HTTP 日付）をミリ秒にする。解釈できなければ null */
/** Converts Retry-After (seconds or HTTP date) to milliseconds. null if it cannot be parsed */
export function parseRetryAfterMs(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return parseInt(v, 10) * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readBoundedText(resp: Response, maxBytes: number): Promise<string> {
  const contentLength = resp.headers?.get?.('content-length');
  if (contentLength) {
    const n = Number(contentLength);
    if (Number.isFinite(n) && n > maxBytes) {
      throw new Error(`Response content-length ${n} exceeds limit ${maxBytes}`);
    }
  }
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`Response stream exceeded maximum allowed size (${maxBytes} bytes)`);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const full = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      full.set(c, offset);
      offset += c.byteLength;
    }
    return new TextDecoder('utf-8').decode(full);
  }
  const text = await resp.text();
  if (text.length > maxBytes) {
    throw new Error(`Response text exceeded maximum allowed size (${maxBytes} chars)`);
  }
  return text;
}

function validateTxJson(raw: unknown): EsploraTxJson {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid tx JSON: expected object');
  const obj = raw as Record<string, unknown>;
  if (typeof obj.txid !== 'string' || !/^[0-9a-fA-F]{64}$/.test(obj.txid)) {
    throw new Error('Invalid tx JSON: missing or bad txid');
  }
  if (!Array.isArray(obj.vin) || !Array.isArray(obj.vout)) {
    throw new Error('Invalid tx JSON: missing vin or vout array');
  }
  if (!obj.status || typeof obj.status !== 'object') {
    throw new Error('Invalid tx JSON: missing status');
  }
  const statusObj = obj.status as Record<string, unknown>;
  if (typeof statusObj.confirmed !== 'boolean') {
    throw new Error('Invalid tx JSON: missing status.confirmed');
  }

  const vin: EsploraTxJson['vin'] = obj.vin.map((v: unknown) => {
    if (!v || typeof v !== 'object') throw new Error('Invalid vin entry');
    const vi = v as Record<string, unknown>;
    if (typeof vi.txid !== 'string' || typeof vi.vout !== 'number') {
      throw new Error('Invalid vin txid/vout');
    }
    let prevout: { scriptpubkey: string; value: number } | null | undefined = undefined;
    if (vi.prevout === null) {
      prevout = null;
    } else if (vi.prevout && typeof vi.prevout === 'object') {
      const po = vi.prevout as Record<string, unknown>;
      if (typeof po.scriptpubkey !== 'string' || typeof po.value !== 'number') {
        throw new Error('Invalid vin.prevout fields');
      }
      prevout = { scriptpubkey: po.scriptpubkey, value: po.value };
    }
    return { txid: vi.txid, vout: vi.vout, prevout };
  });

  const vout: EsploraTxJson['vout'] = obj.vout.map((o: unknown) => {
    if (!o || typeof o !== 'object') throw new Error('Invalid vout entry');
    const vo = o as Record<string, unknown>;
    if (typeof vo.scriptpubkey !== 'string' || typeof vo.value !== 'number') {
      throw new Error('Invalid vout fields');
    }
    return { scriptpubkey: vo.scriptpubkey, value: vo.value };
  });

  const blockHeight =
    typeof statusObj.block_height === 'number' ? statusObj.block_height : undefined;

  return {
    txid: obj.txid.toLowerCase(),
    vin,
    vout,
    status: { confirmed: statusObj.confirmed, block_height: blockHeight },
  };
}

export function esploraTxToChainTx(tx: EsploraTxJson): ChainTx | null {
  const vin: ChainTx['vin'] = [];
  for (const i of tx.vin) {
    if (!i.prevout || typeof i.prevout.scriptpubkey !== 'string') return null;
    vin.push({
      txid: i.txid.toLowerCase(),
      vout: i.vout,
      prevoutScriptPubKeyHex: i.prevout.scriptpubkey.toLowerCase(),
    });
  }
  return {
    txid: tx.txid.toLowerCase(),
    vin,
    vout: tx.vout.map((o) => ({ scriptPubKeyHex: o.scriptpubkey.toLowerCase() })),
  };
}

export class EsploraClient {
  private readonly baseUrls: string[];
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxRateLimitRetries: number;
  private readonly rateLimitBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly onRetry?: EsploraClientOptions['onRetry'];

  constructor(opts: EsploraClientOptions) {
    const cleaned = opts.baseUrls.map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean);
    if (cleaned.length === 0) {
      throw new Error('At least one Esplora baseUrl is required');
    }
    this.baseUrls = cleaned;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.maxRetries = opts.maxRetriesPerEndpoint ?? 3;
    this.baseBackoffMs = opts.baseBackoffMs ?? 500;
    this.maxRateLimitRetries = opts.maxRateLimitRetries ?? 6;
    this.rateLimitBackoffMs = opts.rateLimitBackoffMs ?? this.baseBackoffMs * 4;
    this.maxBackoffMs = opts.maxBackoffMs ?? 60_000;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.maxResponseBytes = opts.maxResponseBytes ?? 5 * 1024 * 1024;
    this.onRetry = opts.onRetry;
  }

  private async requestWithFailover<T>(
    path: string,
    init: RequestInit,
    parseResponse: (text: string, status: number) => T,
    opts?: { treat404AsNull?: boolean }
  ): Promise<T> {
    let lastErr: unknown = new Error('No endpoints attempted');
    // 404 は「この接続先には無い」（未索引・プルーニング・別ネットワークの接続先など）の可能性があるため、
    // 404 may mean "not on this endpoint" (not indexed, pruned, an endpoint for another network, etc.), so
    // 次の接続先へフェイルオーバーする。全接続先が 404 のときだけ「存在しない」と確定する。
    // fail over to the next endpoint. Only when every endpoint returns 404 is it settled as "does not exist".
    let notFoundCount = 0;

    for (const base of this.baseUrls) {
      const url = `${base}${path}`;
      let rateLimited = 0;
      for (let attempt = 0; attempt < this.maxRetries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const resp = await this.fetchImpl(url, {
            ...init,
            credentials: 'omit',
            signal: controller.signal,
          });
          const text = await readBoundedText(resp, this.maxResponseBytes);

          if (resp.status === 404) {
            notFoundCount++;
            lastErr = new EsploraHttpError(`HTTP 404 from ${url}`, 404, text.slice(0, 300));
            break; // 再試行はせず、次の接続先へ
                   // No retry; move on to the next endpoint
          }

          if (resp.status === 429) {
            // レート制限: 公開 Esplora（mempool.space など）は短時間の連続送信で 429 を返す。
            // Rate limit: public Esplora instances (mempool.space, etc.) return 429 for rapid consecutive requests.
            // 5xx とは別の回数で、Retry-After または指数バックオフで待ってから同じ接続先に再試行する。
            // Counted separately from 5xx; wait using Retry-After or exponential backoff, then retry the same endpoint.
            lastErr = new EsploraHttpError(`HTTP 429 from ${url}`, 429, text.slice(0, 300));
            if (rateLimited < this.maxRateLimitRetries) {
              const retryAfterMs = parseRetryAfterMs(resp.headers?.get?.('retry-after') ?? null);
              const waitMs = Math.min(
                this.maxBackoffMs,
                Math.max(retryAfterMs ?? 0, this.rateLimitBackoffMs * Math.pow(2, rateLimited))
              );
              rateLimited++;
              this.onRetry?.({ url, attempt: rateLimited, status: 429, waitMs });
              await sleep(waitMs);
              attempt--; // 5xx・通信エラーの回数には数えない
                         // Not counted toward 5xx and network errors
              continue;
            }
            break; // Fail over to next baseUrl
          }

          if (resp.status >= 500) {
            lastErr = new EsploraHttpError(
              `HTTP ${resp.status} from ${url}`,
              resp.status,
              text.slice(0, 300)
            );
            if (attempt + 1 < this.maxRetries) {
              const waitMs = Math.min(this.maxBackoffMs, this.baseBackoffMs * Math.pow(2, attempt));
              this.onRetry?.({ url, attempt: attempt + 1, status: resp.status, waitMs });
              await sleep(waitMs);
              continue;
            }
            break; // Fail over to next baseUrl
          }

          if (!resp.ok) {
            // Non-retryable client error (e.g., 400 Bad Request)
            throw new EsploraHttpError(
              `HTTP ${resp.status} from ${url}: ${text.slice(0, 300)}`,
              resp.status,
              text
            );
          }

          return parseResponse(text, resp.status);
        } catch (err) {
          if (err instanceof EsploraHttpError && err.status && err.status < 500 && err.status !== 429) {
            // 404 以外の決定的な 4xx（不正な TX への 400、未承認 last_seen への 400 など）は、
            // Definitive 4xx other than 404 (400 for an invalid TX, 400 for an unconfirmed last_seen, etc.)
            // どの接続先でも同じ結果になるため即座に返す
            // give the same result on every endpoint, so return immediately
            throw err;
          }
          lastErr = err;
          if (attempt + 1 < this.maxRetries) {
            const waitMs = this.baseBackoffMs * Math.pow(2, attempt);
            this.onRetry?.({ url, attempt: attempt + 1, waitMs });
            await sleep(waitMs);
            continue;
          }
          break; // Try next baseUrl
        } finally {
          clearTimeout(timer);
        }
      }
    }

    if (opts?.treat404AsNull && notFoundCount === this.baseUrls.length) {
      return null as unknown as T;
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  /**
   * 推奨手数料率（milli-sat/vB）を取得する（DRAFT 7.3 4.5 / F-08）。
   * Fetches the recommended fee rate (milli-sat/vB) (DRAFT 7.3 4.5 / F-08).
   * 各 baseUrl に対して `/v1/fees/recommended` と `/fee-estimates` を順に試し、全失敗時は例外を投げる（UI で手入力へ誘導）。
   * For each baseUrl, tries `/v1/fees/recommended` and `/fee-estimates` in order, and throws if all fail (the UI then guides to manual entry).
   */
  async estimateFeeRateMilli(): Promise<number> {
    let lastErr: unknown;
    for (const base of this.baseUrls) {
      const subClient = new EsploraClient({
        baseUrls: [base],
        fetchImpl: this.fetchImpl,
        maxRetriesPerEndpoint: Math.min(2, this.maxRetries),
        baseBackoffMs: this.baseBackoffMs,
        maxRateLimitRetries: this.maxRateLimitRetries,
        rateLimitBackoffMs: this.rateLimitBackoffMs,
        maxBackoffMs: this.maxBackoffMs,
        timeoutMs: this.timeoutMs,
        maxResponseBytes: this.maxResponseBytes,
        onRetry: this.onRetry,
      });

      // 1. Try mempool.space style: GET /v1/fees/recommended
      try {
        const rate = await subClient.requestWithFailover(
          '/v1/fees/recommended',
          { method: 'GET' },
          (text) => {
            const j = JSON.parse(text) as Record<string, unknown>;
            const candidate = j.halfHourFee ?? j.hourFee ?? j.fastestFee;
            if (typeof candidate !== 'number') {
              throw new Error('Missing fee field in /v1/fees/recommended');
            }
            return rateMilliFromNumber(candidate);
          }
        );
        return rate;
      } catch (e1) {
        lastErr = e1;
      }

      // 2. Try standard Esplora style: GET /fee-estimates
      try {
        const rate = await subClient.requestWithFailover(
          '/fee-estimates',
          { method: 'GET' },
          (text) => {
            const j = JSON.parse(text) as Record<string, unknown>;
            if (!j || typeof j !== 'object' || Array.isArray(j)) {
              throw new Error('Invalid /fee-estimates object');
            }
            for (const target of ['3', '6', '2', '1', '12', '25']) {
              if (typeof j[target] === 'number') {
                return rateMilliFromNumber(j[target] as number);
              }
            }
            const firstNum = Object.values(j).find((v): v is number => typeof v === 'number');
            if (firstNum === undefined) {
              throw new Error('Empty /fee-estimates response');
            }
            return rateMilliFromNumber(firstNum);
          }
        );
        return rate;
      } catch (e2) {
        lastErr = e2;
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error('Fee estimation failed on all configured endpoints');
  }

  async getAddressUtxos(address: string): Promise<AddressUtxo[]> {
    return this.requestWithFailover(
      `/address/${encodeURIComponent(address)}/utxo`,
      { method: 'GET' },
      (text) => {
        const arr = JSON.parse(text);
        if (!Array.isArray(arr)) throw new Error('Invalid UTXO response: expected array');
        return arr.map((item: unknown) => {
          if (!item || typeof item !== 'object') throw new Error('Invalid UTXO item');
          const u = item as Record<string, unknown>;
          const st = u.status as Record<string, unknown> | undefined;
          if (
            typeof u.txid !== 'string' ||
            !/^[0-9a-fA-F]{64}$/.test(u.txid) ||
            typeof u.vout !== 'number' ||
            typeof u.value !== 'number' ||
            !st ||
            typeof st.confirmed !== 'boolean'
          ) {
            throw new Error('Invalid UTXO fields');
          }
          return {
            txid: u.txid.toLowerCase(),
            vout: u.vout,
            value: u.value,
            confirmed: st.confirmed,
          };
        });
      }
    );
  }

  /**
   * アドレス履歴を 1 ページ取得する（DRAFT 7.3 4.5）。
   * Fetches one page of address history (DRAFT 7.3 4.5).
   * lastSeenConfirmedTxid には、前回応答の確認済み TX が 25 件あった場合の末尾確認済み TXID のみを渡すこと。
   * Pass as lastSeenConfirmedTxid only the last confirmed TXID, and only when the previous response had 25 confirmed TXs.
   */
  async getAddressTxsPage(address: string, lastSeenConfirmedTxid?: string): Promise<EsploraTxJson[]> {
    const path = lastSeenConfirmedTxid
      ? `/address/${encodeURIComponent(address)}/txs/chain/${encodeURIComponent(lastSeenConfirmedTxid)}`
      : `/address/${encodeURIComponent(address)}/txs`;
    return this.requestWithFailover(path, { method: 'GET' }, (text) => {
      const arr = JSON.parse(text);
      if (!Array.isArray(arr)) throw new Error('Invalid address txs response: expected array');
      return arr.map(validateTxJson);
    });
  }

  async getTx(txid: string): Promise<EsploraTxJson> {
    return this.requestWithFailover(`/tx/${encodeURIComponent(txid)}`, { method: 'GET' }, (text) =>
      validateTxJson(JSON.parse(text))
    );
  }

  async getTxOrNull(txid: string): Promise<EsploraTxJson | null> {
    return this.requestWithFailover(
      `/tx/${encodeURIComponent(txid)}`,
      { method: 'GET' },
      (text) => validateTxJson(JSON.parse(text)),
      { treat404AsNull: true }
    );
  }

  async getOutspends(txid: string): Promise<EsploraOutspendJson[]> {
    return this.requestWithFailover(
      `/tx/${encodeURIComponent(txid)}/outspends`,
      { method: 'GET' },
      (text) => {
        const arr = JSON.parse(text);
        if (!Array.isArray(arr)) throw new Error('Invalid outspends response: expected array');
        return arr.map((item: unknown) => {
          if (!item || typeof item !== 'object') throw new Error('Invalid outspend item');
          const o = item as Record<string, unknown>;
          if (typeof o.spent !== 'boolean') throw new Error('Invalid outspend.spent');
          if (!o.spent) return { spent: false };
          if (typeof o.txid !== 'string' || !/^[0-9a-fA-F]{64}$/.test(o.txid)) {
            throw new Error('Invalid outspend.txid');
          }
          const st = o.status as Record<string, unknown> | undefined;
          return {
            spent: true,
            txid: o.txid.toLowerCase(),
            vin: typeof o.vin === 'number' ? o.vin : undefined,
            status:
              st && typeof st.confirmed === 'boolean'
                ? {
                    confirmed: st.confirmed,
                    block_height: typeof st.block_height === 'number' ? st.block_height : undefined,
                  }
                : undefined,
          };
        });
      }
    );
  }

  async getTipHeight(): Promise<number> {
    return this.requestWithFailover('/blocks/tip/height', { method: 'GET' }, (text) => {
      const h = Number(text.trim());
      if (!Number.isInteger(h) || h < 0) throw new Error('Invalid tip height');
      return h;
    });
  }

  /**
   * 署名済み生 TX hex を POST /tx で送信する（DRAFT 7.3 4.5: Content-Type: text/plain, credentials: 'omit'）。
   * Broadcasts a signed raw TX hex via POST /tx (DRAFT 7.3 4.5: Content-Type: text/plain, credentials: 'omit').
   */
  async broadcastTx(rawHex: string): Promise<string> {
    return this.requestWithFailover(
      '/tx',
      {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: rawHex.trim(),
      },
      (text) => {
        const txid = text.trim().toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(txid)) {
          throw new Error(`Invalid txid returned from broadcast: ${text.slice(0, 120)}`);
        }
        return txid;
      }
    );
  }
}
