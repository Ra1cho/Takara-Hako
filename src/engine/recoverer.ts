// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { LIMITS, RECOVERY, RecoveredContainer, VaultNetwork } from '../types/container';
import { decryptVault, deriveAead, deriveFundingKey } from '../crypto/vault';
import { words24ToEntropy32 } from '../crypto/mnemonic';
import { networkSearchOrder } from '../crypto/format_id';
import { recoverPlaintextContainer, txCountForCtLen, unpackCells } from '../container/packer';
import { parseThtxs } from '../container/thtxs';
import {
  OfflineRawTx,
  checkDataTx,
  checkHeaderTx,
  checkHeaderTxOffline,
  offlineToChainTx,
} from '../chain/verify';
import {
  decodeBitcoinRawTx,
  fundingKeyToAccount,
  p2wpkhSpkFromPubkeyHex,
} from '../chain/tx_builder';
import { EsploraClient, EsploraTxJson, esploraTxToChainTx } from '../network/esplora';

export interface VaultRecoveryItem {
  rootTxid: string;
  txids: string[];
  confirmedBlockHeight?: number;
  container: RecoveredContainer;
}

export interface RecoveryScanProgress {
  pagesFetched: number;
  confirmedTxScanned: number;
  lowestBlockHeightSeen?: number;
  elapsedMs: number;
}

/**
 * 記録（ヘッダー）は見つかったが、続きの取得で通信に失敗した。「記録がない」とは区別して知らせる（Format 1 の 9 章）。
 * A record (header) was found, but fetching the rest failed. Reported separately from "no record" (Format 1, chapter 9).
 */
export class RecordFetchError extends Error {
  readonly cause: unknown;
  constructor(readonly rootTxid: string, cause: unknown) {
    super(`Record found but the rest could not be fetched: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'RecordFetchError';
    this.cause = cause;
  }
}

export type PathARecoveryOutcome =
  | {
      status: 'recovered';
      primary: VaultRecoveryItem;
      allRecovered: VaultRecoveryItem[];
      progress: RecoveryScanProgress;
    }
  | {
      status: 'page_limit_reached';
      nextCursorConfirmedTxid: string;
      partialRecovered: VaultRecoveryItem[];
      progress: RecoveryScanProgress;
      options: readonly ['continue_paging', 'switch_to_root_txid', 'filter_by_block_height', 'abort'];
    }
  | {
      status: 'not_found';
      hadCandidateDecryptFailure: boolean;
      /** この鍵で書かれたヘッダーはあるが、続きがまだ書き込まれていない（封印が途中） */
      /** A header written with this key exists, but what follows has not been written yet (unfinished seal) */
      hasIncompleteChain: boolean;
      progress: RecoveryScanProgress;
    };

async function collectAndDecryptOnlineCandidate(params: {
  client: EsploraClient;
  entropy32: Uint8Array;
  fundingSpkHex: string;
  headerTx: EsploraTxJson;
  headerCell: Uint8Array;
  /** 続きの TX がまだ存在しない（書き込みが途中）と分かったときに呼ぶ */
  /** Called when the next TX is found not to exist yet (writing stopped partway) */
  onIncomplete?: () => void;
}): Promise<VaultRecoveryItem | null> {
  const { client, entropy32, fundingSpkHex, headerTx, headerCell } = params;
  const ctLen = headerCell[4] | (headerCell[5] << 8);
  const totalCells = txCountForCtLen(ctLen);

  const fetchPart = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      throw new RecordFetchError(headerTx.txid, e);
    }
  };

  const cells: Uint8Array[] = [headerCell];
  const txids: string[] = [headerTx.txid];

  let prevTxid = headerTx.txid;
  let remainingCt = ctLen - Math.min(ctLen, LIMITS.HEADER_CT_CAP);

  for (let expectedIndex = 1; expectedIndex < totalCells; expectedIndex++) {
    const outspends = await fetchPart(() => client.getOutspends(prevTxid));
    const spend1 = outspends[1];
    if (!spend1 || !spend1.spent || !spend1.txid) {
      params.onIncomplete?.();
      return null; // 未完の鎖
                   // Incomplete chain
    }
    const childTxid = spend1.txid;
    const childChainTx = await fetchPart(async () => {
      const t = esploraTxToChainTx(await client.getTx(childTxid));
      if (!t) throw new Error('Missing prevout data in node response');
      return t;
    });

    const wantLen = Math.min(LIMITS.DATA_CT_CAP, remainingCt);
    const dataCell = checkDataTx(childChainTx, prevTxid, fundingSpkHex, expectedIndex, wantLen);
    if (!dataCell) return null;

    cells.push(dataCell);
    txids.push(childChainTx.txid);
    prevTxid = childChainTx.txid;
    remainingCt -= wantLen;
  }

  const { ciphertextAndTag, salt16, aad8 } = unpackCells(cells);
  const { key, nonce } = await deriveAead(entropy32, salt16);
  const decrypted = await decryptVault(ciphertextAndTag, key, nonce, aad8);
  const container = recoverPlaintextContainer(decrypted);

  return {
    rootTxid: headerTx.txid,
    txids,
    confirmedBlockHeight: headerTx.status.block_height,
    container,
  };
}

/**
 * 経路 A: 24 単語のみからの自律位置特定・復元（DRAFT 7.3 5.2 経路 A）。
 * Path A: autonomous location and recovery from the 24 words alone (DRAFT 7.3 5.2 path A).
 * 40 ページ上限・進捗通知・複数有効ヘッダー候補試行（F-04, F-05, F-13）に対応する。
 * Supports the 40-page limit, progress notifications, and trying multiple valid header candidates (F-04, F-05, F-13).
 */
export async function recoverByWords(params: {
  client: EsploraClient;
  words24: string;
  network: VaultNetwork;
  maxPages?: number;
  startCursorConfirmedTxid?: string;
  cutoffBlockHeight?: number;
  onProgress?: (p: RecoveryScanProgress) => void;
}): Promise<PathARecoveryOutcome> {
  const {
    client,
    words24,
    network,
    maxPages = RECOVERY.DEFAULT_MAX_PAGES,
    startCursorConfirmedTxid,
    cutoffBlockHeight,
    onProgress,
  } = params;

  const startTime = Date.now();
  const entropy32 = words24ToEntropy32(words24);
  const fundingKey = await deriveFundingKey(entropy32);
  const account = fundingKeyToAccount(fundingKey, network);

  let cursor = startCursorConfirmedTxid;
  let pagesFetched = 0;
  let confirmedTxScanned = 0;
  let lowestBlockHeightSeen: number | undefined = undefined;

  const candidateHeaders: { tx: EsploraTxJson; cell: Uint8Array }[] = [];
  const seenTxids = new Set<string>();
  let hitPageLimit = false;
  let nextCursorForResume: string | undefined = undefined;

  while (true) {
    if (pagesFetched >= maxPages) {
      if (cursor) {
        hitPageLimit = true;
        nextCursorForResume = cursor;
      }
      break;
    }

    const page = await client.getAddressTxsPage(account.address, cursor);
    pagesFetched++;

    const confirmedInPage: EsploraTxJson[] = [];
    let reachedCutoff = false;

    for (const tx of page) {
      if (tx.status.confirmed) {
        confirmedInPage.push(tx);
        confirmedTxScanned++;
        if (tx.status.block_height !== undefined) {
          if (lowestBlockHeightSeen === undefined || tx.status.block_height < lowestBlockHeightSeen) {
            lowestBlockHeightSeen = tx.status.block_height;
          }
          if (cutoffBlockHeight !== undefined && tx.status.block_height < cutoffBlockHeight) {
            reachedCutoff = true;
            continue; // 打ち切りブロック高より古い TX は除外
                      // Exclude TXs older than the cutoff block height
          }
        }
      }

      if (seenTxids.has(tx.txid)) continue;
      seenTxids.add(tx.txid);

      const chainTx = esploraTxToChainTx(tx);
      if (!chainTx) continue;
      const cell = checkHeaderTx(chainTx, account.scriptPubKeyHex);
      if (cell) {
        candidateHeaders.push({ tx, cell });
      }
    }

    onProgress?.({
      pagesFetched,
      confirmedTxScanned,
      lowestBlockHeightSeen,
      elapsedMs: Date.now() - startTime,
    });

    if (reachedCutoff) {
      break;
    }

    // ページング規則（4.5）: 確認済み TX が 25 件以上ある場合に限り、末尾の確認済み TXID を次頁に渡す。
    // Paging rule (4.5): pass the last confirmed TXID to the next page only when there are 25 or more confirmed TXs.
    // 初回の /txs は実装により確認済みを 25 件より多く返す（mempool.space は 50 件、testnet4 実測）ため、
    // Some implementations return more than 25 confirmed TXs on the first /txs (mempool.space returns 50, measured on testnet4), so
    // 「ちょうど 25 件」で判定すると 2 頁目以降を取りこぼす。
    // checking for "exactly 25" would miss page 2 and beyond.
    if (confirmedInPage.length >= RECOVERY.CONFIRMED_PAGE_SIZE) {
      cursor = confirmedInPage[confirmedInPage.length - 1].txid;
    } else {
      cursor = undefined;
      break;
    }
  }

  const allRecovered: VaultRecoveryItem[] = [];
  let hadCandidateDecryptFailure = false;
  let hasIncompleteChain = false;
  let fetchError: RecordFetchError | null = null;

  for (const cand of candidateHeaders) {
    try {
      const item = await collectAndDecryptOnlineCandidate({
        client,
        entropy32,
        fundingSpkHex: account.scriptPubKeyHex,
        headerTx: cand.tx,
        headerCell: cand.cell,
        onIncomplete: () => {
          hasIncompleteChain = true;
        },
      });
      if (item) {
        allRecovered.push(item);
      } else {
        hadCandidateDecryptFailure = true;
      }
    } catch (e) {
      if (e instanceof RecordFetchError) fetchError ??= e;
      else hadCandidateDecryptFailure = true;
    }
  }
  // 記録があるのに通信の失敗で読めないときは、「見つからない」「ページ上限」にせず失敗として投げる
  // When a record exists but cannot be read because of a communication failure, throw instead of reporting "not found" or "page limit"
  if (allRecovered.length === 0 && fetchError) throw fetchError;

  const progress: RecoveryScanProgress = {
    pagesFetched,
    confirmedTxScanned,
    lowestBlockHeightSeen,
    elapsedMs: Date.now() - startTime,
  };

  if (hitPageLimit && nextCursorForResume && allRecovered.length === 0) {
    return {
      status: 'page_limit_reached',
      nextCursorConfirmedTxid: nextCursorForResume,
      partialRecovered: allRecovered,
      progress,
      options: ['continue_paging', 'switch_to_root_txid', 'filter_by_block_height', 'abort'],
    };
  }

  if (allRecovered.length > 0) {
    return {
      status: 'recovered',
      primary: allRecovered[0],
      allRecovered,
      progress,
    };
  }

  return {
    status: 'not_found',
    hadCandidateDecryptFailure,
    hasIncompleteChain,
    progress,
  };
}

/** 経路 A を複数のネットワークで順に探した結果（5.2.1 手順 2） */
/** Result of searching path A over multiple networks in order (5.2.1 step 2) */
export type MultiNetworkOutcome = {
  /** 実際に照会したネットワーク（照会した順） */
  /** Networks actually queried (in query order) */
  searched: VaultNetwork[];
  /** 接続できなかったネットワークとその例外（結果に併記する。5.2.1） */
  /** Networks that could not be reached and their exceptions (reported alongside the result. 5.2.1) */
  failed: { network: VaultNetwork; error: unknown }[];
} & (
  | { status: 'recovered'; network: VaultNetwork; outcome: Extract<PathARecoveryOutcome, { status: 'recovered' }> }
  | {
      status: 'page_limit_reached';
      network: VaultNetwork;
      outcome: Extract<PathARecoveryOutcome, { status: 'page_limit_reached' }>;
      /** 「さらに続ける」で、このネットワークの後に探す残り */
      /** Remaining networks to search after this one with "Continue" */
      remaining: VaultNetwork[];
    }
  | {
      status: 'not_found';
      /** 書き込みが途中の記録があったネットワーク */
      /** Networks where an unfinished record was found */
      incomplete: VaultNetwork[];
    }
  | { status: 'fetch_failed'; network: VaultNetwork; error: RecordFetchError }
  | { status: 'cancelled' }
);

/**
 * 経路 A のネットワーク自動判定（5.2.1 手順 2。テスト用 UI と一般公開版で共用）。
 * Automatic network detection for path A (5.2.1 step 2; shared by the test UI and the public edition).
 * - `autoOrder` のときは、1 語目の形式識別子で探す順番を決める（networkSearchOrder）。未知の形式なら基本順で全部を探し、
 * - With `autoOrder`, the search order is decided from the format identifier in the first word (networkSearchOrder). For an unknown format, everything is searched in the base order and
 *   `formatKnown: false` を返す（画面は「新しい版の宝箱で作られた可能性」を案内する）。
 *   `formatKnown: false` is returned (the UI explains that "it may have been made with a newer version of Takara-Hako").
 * - 見つかったところで止め、以降のネットワークは照会しない。ページ上限に達したら、そこで止めて残りを返す。
 * - Stops once found and does not query later networks. When the page limit is reached, stops there and returns the rest.
 * - 記録は見つかったが続きを取得できなかったときは、そこで止めて `fetch_failed` を返す（「見つからない」にしない）。
 * - When a record was found but the rest could not be fetched, stops there and returns `fetch_failed` (never "not found").
 * - 接続できなかったネットワークは `failed` に記録して次へ進む。ただし探すネットワークが 1 つだけのときは、例外をそのまま投げる。
 * - Networks that cannot be reached are recorded in `failed` and the search moves on. But when there is only one network to search, the exception is thrown as is.
 * - `startCursorConfirmedTxid` は最初のネットワークにだけ使う（「さらに続ける」の再開。再開では `autoOrder` を切り、残りの順をそのまま渡す）。
 * - `startCursorConfirmedTxid` is used only for the first network (resuming with "Continue". When resuming, `autoOrder` is turned off and the remaining order is passed as is).
 * - `onPlan` は探す前に 1 回だけ、決まった順番と形式が既知かを知らせる（画面が案内を先に出すため）。
 * - `onPlan` reports the decided order and whether the format is known, exactly once before searching (so the UI can show guidance first).
 */
export async function recoverByWordsAcrossNetworks(params: {
  words24: string;
  networks: readonly VaultNetwork[];
  clientFor: (network: VaultNetwork) => EsploraClient;
  autoOrder?: boolean;
  onPlan?: (order: readonly VaultNetwork[], formatKnown: boolean) => void;
  startCursorConfirmedTxid?: string;
  maxPages?: number;
  onNetworkStart?: (network: VaultNetwork, index: number) => void;
  onProgress?: (network: VaultNetwork, p: RecoveryScanProgress) => void;
  isCancelled?: () => boolean;
}): Promise<MultiNetworkOutcome & { order: VaultNetwork[]; formatKnown: boolean }> {
  const entropy32 = words24ToEntropy32(params.words24);
  let order = [...params.networks];
  let formatKnown = true;
  if (params.autoOrder) {
    const o = networkSearchOrder(entropy32, order);
    order = o.order;
    formatKnown = o.known;
  }
  params.onPlan?.(order, formatKnown);
  const single = order.length === 1;
  const searched: VaultNetwork[] = [];
  const failed: { network: VaultNetwork; error: unknown }[] = [];
  const incomplete: VaultNetwork[] = [];
  const done = (r: MultiNetworkOutcome) => ({ ...r, order, formatKnown });
  for (let i = 0; i < order.length; i++) {
    const network = order[i];
    if (params.isCancelled?.()) return done({ status: 'cancelled', searched, failed });
    params.onNetworkStart?.(network, i);
    searched.push(network);
    let out: PathARecoveryOutcome;
    try {
      out = await recoverByWords({
        client: params.clientFor(network),
        words24: params.words24,
        network,
        maxPages: params.maxPages,
        startCursorConfirmedTxid: i === 0 ? params.startCursorConfirmedTxid : undefined,
        onProgress: params.onProgress ? (p) => params.onProgress!(network, p) : undefined,
      });
    } catch (e) {
      if (params.isCancelled?.()) return done({ status: 'cancelled', searched, failed });
      if (e instanceof RecordFetchError) return done({ status: 'fetch_failed', network, error: e, searched, failed });
      if (single) throw e;
      failed.push({ network, error: e });
      continue;
    }
    if (params.isCancelled?.()) return done({ status: 'cancelled', searched, failed });
    if (out.status === 'recovered') return done({ status: 'recovered', network, outcome: out, searched, failed });
    if (out.status === 'page_limit_reached') {
      return done({ status: 'page_limit_reached', network, outcome: out, remaining: order.slice(i + 1), searched, failed });
    }
    if (out.hasIncompleteChain) incomplete.push(network);
  }
  return done({ status: 'not_found', incomplete, searched, failed });
}

/**
 * 経路 B: Root TXID からの直接復元（最優先経路: DRAFT 7.3 5.2 経路 B）。
 * Path B: direct recovery from the Root TXID (highest-priority path: DRAFT 7.3 5.2 path B).
 * アドレス履歴走査を行わないため、履歴スパムの影響を一切受けない。
 * It does not scan address history, so it is completely unaffected by history spam.
 */
export async function recoverByRootTxid(params: {
  client: EsploraClient;
  words24: string;
  rootTxid: string;
  network: VaultNetwork;
}): Promise<VaultRecoveryItem> {
  const { client, words24, rootTxid, network } = params;
  const cleanTxid = rootTxid.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanTxid)) {
    throw new Error('Invalid Root TXID format (expected 64 hex characters)');
  }

  const entropy32 = words24ToEntropy32(words24);
  const fundingKey = await deriveFundingKey(entropy32);
  const account = fundingKeyToAccount(fundingKey, network);

  const rootTxJson = await client.getTx(cleanTxid);
  const chainTx = esploraTxToChainTx(rootTxJson);
  if (!chainTx) {
    throw new Error('Root transaction is missing input prevout data');
  }

  const headerCell = checkHeaderTx(chainTx, account.scriptPubKeyHex);
  if (!headerCell) {
    throw new Error('Transaction did not pass Format 1 Header verification (V1)');
  }

  const item = await collectAndDecryptOnlineCandidate({
    client,
    entropy32,
    fundingSpkHex: account.scriptPubKeyHex,
    headerTx: rootTxJson,
    headerCell,
  });

  if (!item) {
    throw new Error('Incomplete vault transaction chain');
  }
  return item;
}

/**
 * 経路 C: `.thtxs.txt` からの完全オフライン復元（ネットワーク通信ゼロ: DRAFT 7.3 5.2 経路 C）。
 * Path C: fully offline recovery from `.thtxs.txt` (zero network traffic: DRAFT 7.3 5.2 path C).
 * コメント行のヒントは検証には一切信用せず、V1-offline・V2・AEAD タグのみで確定させる。
 * Hints on comment lines are never trusted for validation; only V1-offline, V2 and the AEAD tag decide.
 */
export async function recoverOfflineFromThtxs(params: {
  words24: string;
  thtxsText: string;
  network?: VaultNetwork;
}): Promise<{ item: VaultRecoveryItem; hints: Record<string, string>; skippedUndecodableTxs: number }> {
  const { words24, thtxsText, network = 'mainnet' } = params;
  const parsed = parseThtxs(thtxsText);
  if (parsed.rawTxHex.length === 0) {
    throw new Error('No raw transactions found in .thtxs.txt');
  }

  const entropy32 = words24ToEntropy32(words24);
  const fundingKey = await deriveFundingKey(entropy32);
  const account = fundingKeyToAccount(fundingKey, network);

  const byTxid = new Map<string, OfflineRawTx>();
  const spentByOutpoint = new Map<string, OfflineRawTx[]>();

  // 生 TX としてデコードできない行は、その行だけを飛ばす（1 行の破損で全体を止めない）。
  // Lines that cannot be decoded as a raw TX are skipped individually (one corrupted line does not stop everything).
  // 必要な TX が欠けていれば、鎖が完成せず失敗として検出される。
  // If a required TX is missing, the chain will not complete and this is detected as a failure.
  let skippedUndecodableTxs = 0;
  for (const hex of parsed.rawTxHex) {
    let decoded: ReturnType<typeof decodeBitcoinRawTx>;
    try {
      decoded = decodeBitcoinRawTx(hex);
    } catch {
      skippedUndecodableTxs++;
      continue;
    }
    if (!byTxid.has(decoded.txid)) {
      byTxid.set(decoded.txid, decoded);
      for (const vin of decoded.vin) {
        const key = `${vin.txid}:${vin.vout}`;
        const list = spentByOutpoint.get(key) ?? [];
        list.push(decoded);
        spentByOutpoint.set(key, list);
      }
    }
  }

  // 全デコード済み TX に対して V1-offline を評価する
  // Evaluate V1-offline on all decoded TXs
  for (const tx of byTxid.values()) {
    const headerCell = checkHeaderTxOffline(tx, account.scriptPubKeyHex, p2wpkhSpkFromPubkeyHex);
    if (!headerCell) continue;

    try {
      const ctLen = headerCell[4] | (headerCell[5] << 8);
      const totalCells = txCountForCtLen(ctLen);
      const cells: Uint8Array[] = [headerCell];
      const txids: string[] = [tx.txid];

      let prevTxid = tx.txid;
      let remainingCt = ctLen - Math.min(ctLen, LIMITS.HEADER_CT_CAP);
      let chainComplete = true;

      for (let expectedIndex = 1; expectedIndex < totalCells; expectedIndex++) {
        const spenders = spentByOutpoint.get(`${prevTxid}:1`) ?? [];
        let matchedChild: OfflineRawTx | null = null;
        let matchedCell: Uint8Array | null = null;
        const wantLen = Math.min(LIMITS.DATA_CT_CAP, remainingCt);

        for (const candChild of spenders) {
          const asChainTx = offlineToChainTx(candChild, byTxid);
          if (!asChainTx) continue;
          const cell = checkDataTx(
            asChainTx,
            prevTxid,
            account.scriptPubKeyHex,
            expectedIndex,
            wantLen
          );
          if (cell) {
            matchedChild = candChild;
            matchedCell = cell;
            break;
          }
        }

        if (!matchedChild || !matchedCell) {
          chainComplete = false;
          break;
        }

        cells.push(matchedCell);
        txids.push(matchedChild.txid);
        prevTxid = matchedChild.txid;
        remainingCt -= wantLen;
      }

      if (!chainComplete) continue;

      const { ciphertextAndTag, salt16, aad8 } = unpackCells(cells);
      const { key, nonce } = await deriveAead(entropy32, salt16);
      const decrypted = await decryptVault(ciphertextAndTag, key, nonce, aad8);
      const container = recoverPlaintextContainer(decrypted);

      return {
        item: {
          rootTxid: tx.txid,
          txids,
          container,
        },
        hints: parsed.hints,
        skippedUndecodableTxs,
      };
    } catch {
      // 偽の候補が V1-offline を通った場合は AEAD タグ検証で失敗し、次の候補へ進む（5.2）
      // If a fake candidate passes V1-offline, it fails AEAD tag verification and we move on to the next candidate (5.2)
      continue;
    }
  }

  const skippedNote =
    skippedUndecodableTxs > 0 ? `; ${skippedUndecodableTxs} line(s) could not be decoded as transactions` : '';
  throw new Error(`Failed to recover vault from offline transactions (check words, network and file${skippedNote})`);
}
