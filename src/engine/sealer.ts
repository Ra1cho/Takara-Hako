// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { LIMITS, PlaintextContainer, VaultNetwork } from '../types/container';
import {
  claimEntropyForSealSession,
  deriveAead,
  deriveFundingKey,
  encryptVault,
  generateSalt16,
} from '../crypto/vault';
import { entropy32ToWords24 } from '../crypto/mnemonic';
import { generateEntropy10, isTestNetwork } from '../crypto/format_id';
import { packCells, serializePlaintextContainer, txCountForCtLen } from '../container/packer';
import { formatThtxs, parseThtxs } from '../container/thtxs';
import {
  AddressUtxo,
  ReservePreset,
  reserveForPreset,
  selectFundingUtxos,
  totalFees,
  totalRequired,
} from '../chain/cost';
import {
  BuiltVaultChain,
  FundingAccount,
  buildSignedCpfpChild,
  buildSignedVaultChain,
  decodeBitcoinRawTx,
  fundingKeyToAccount,
} from '../chain/tx_builder';
import { EsploraClient, EsploraHttpError } from '../network/esplora';

export interface DeterministicSealOverrides {
  entropy32: Uint8Array;
  salt16: Uint8Array;
}

export interface PreparedSealSession {
  readonly network: VaultNetwork;
  readonly words24: string;
  readonly account: FundingAccount;
  readonly fundingAddress: string;
  readonly serializedContainer: Uint8Array;
  readonly ciphertextAndTag: Uint8Array;
  readonly aad8: Uint8Array;
  readonly salt16: Uint8Array;
  readonly cells: Uint8Array[];
  readonly txCount: number;
  estimateInitialRequired(rateMilli: number, preset: ReservePreset): {
    txCount: number;
    fees: number;
    reserve: number;
    totalRequired: number;
  };
  selectUtxos(
    utxos: AddressUtxo[],
    rateMilli: number,
    preset: ReservePreset
  ): { selected: AddressUtxo[]; required: number; shortfall: number };
  buildSignedTransactions(params: {
    selectedUtxos: AddressUtxo[];
    rateMilli: number;
    preset: ReservePreset;
  }): BuiltVaultChain & { thtxsText: string; rootTxid: string };
}

/**
 * 封印セッションを新規作成し、24 単語・ファンディングアドレス・暗号文セル列を確定させる（DRAFT 7.3 5.1 手順 1〜4）。
 * Creates a new sealing session and fixes the 24 words, funding address, and ciphertext cell sequence (DRAFT 7.3 5.1 steps 1–4).
 * 平文はこの時点で 1 回だけ暗号化され、以後の再送・再開で再暗号化されることはない（2.3）。
 * The plaintext is encrypted exactly once at this point and is never re-encrypted on later resends or resumes (2.3).
 */
export async function prepareSealSession(params: {
  container: PlaintextContainer;
  network: VaultNetwork;
  deterministicOverrides?: DeterministicSealOverrides;
}): Promise<PreparedSealSession> {
  const { container, network, deterministicOverrides } = params;
  const serializedContainer = serializePlaintextContainer(container);

  let entropy32: Uint8Array;
  let salt16: Uint8Array;
  let fundingKey: Uint8Array;

  if (typeof __TH_TEST__ !== 'undefined' && __TH_TEST__ && deterministicOverrides) {
    entropy32 = deterministicOverrides.entropy32.slice();
    salt16 = deterministicOverrides.salt16.slice();
    await claimEntropyForSealSession(entropy32);
    fundingKey = await deriveFundingKey(entropy32);
  } else {
    if (deterministicOverrides) {
      throw new Error('Deterministic overrides are disabled in production builds');
    }
    // 先頭 1 バイトに形式識別子（本番 0x00 / テスト用 0x80）を書き込む（DRAFT 7.5 2.1.1）。
    // Writes the format identifier (real 0x00 / test 0x80) into the first byte (DRAFT 7.5 2.1.1).
    // 万一 secp256k1 範囲外の鍵が出た場合は、同じ識別子で新しいエントロピーを作り直す（2.2）
    // In the unlikely event that a key outside the secp256k1 range comes out, new entropy is created with the same identifier (2.2)
    while (true) {
      const candidate = generateEntropy10(isTestNetwork(network));
      try {
        fundingKey = await deriveFundingKey(candidate);
        entropy32 = candidate;
        break;
      } catch {
        // Retry with fresh CSPRNG entropy
      }
    }
    await claimEntropyForSealSession(entropy32);
    salt16 = generateSalt16();
  }

  const words24 = entropy32ToWords24(entropy32);
  const account = fundingKeyToAccount(fundingKey, network);

  const { key, nonce } = await deriveAead(entropy32, salt16);
  const { ciphertextAndTag, aad8 } = await encryptVault(serializedContainer, key, nonce);
  const cells = packCells(ciphertextAndTag, salt16);
  const txCount = txCountForCtLen(ciphertextAndTag.length);

  return {
    network,
    words24,
    account,
    fundingAddress: account.address,
    serializedContainer,
    ciphertextAndTag,
    aad8,
    salt16,
    cells,
    txCount,
    estimateInitialRequired(rateMilli: number, preset: ReservePreset) {
      const fees = totalFees(txCount, rateMilli, 1);
      const reserve = reserveForPreset(preset, rateMilli, txCount, 1);
      return {
        txCount,
        fees,
        reserve,
        totalRequired: fees + reserve,
      };
    },
    selectUtxos(utxos: AddressUtxo[], rateMilli: number, preset: ReservePreset) {
      return selectFundingUtxos(utxos, txCount, rateMilli, preset);
    },
    buildSignedTransactions({ selectedUtxos, rateMilli, preset }) {
      for (const u of selectedUtxos) {
        if (!u.confirmed) {
          throw new Error('All selected funding UTXOs must have at least 1 confirmation');
        }
      }
      const k = selectedUtxos.length;
      if (k < 1 || k > LIMITS.MAX_TX0_INPUTS) {
        throw new Error(`Invalid input count k=${k}`);
      }
      const req = totalRequired(txCount, rateMilli, preset, k);
      const sum = selectedUtxos.reduce((acc, u) => acc + u.value, 0);
      if (sum < req) {
        throw new Error(`Selected UTXO sum ${sum} is less than totalRequired ${req}`);
      }
      const built = buildSignedVaultChain({
        account,
        selectedUtxos,
        cells,
        rateMilli,
      });
      const rootTxid = built.txids[0];
      const thtxsText = formatThtxs(network, rootTxid, built.rawTxHex);
      return {
        ...built,
        rootTxid,
        thtxsText,
      };
    },
  };
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface BroadcastProgress {
  index: number;
  total: number;
  txid: string;
  action: 'broadcasted' | 'already_present';
}

/**
 * 署名済み生 TX 配列（または `.thtxs.txt`）を TX0 から順に冪等送信する（DRAFT 7.3 5.1 手順 8 / 5.4 再送・再開 / F-09）。
 * Broadcasts the array of signed raw TXs (or `.thtxs.txt`) idempotently in order from TX0 (DRAFT 7.3 5.1 step 8 / 5.4 resend and resume / F-09).
 * 既にブロック承認済みまたは mempool 内に存在する TX はスキップし、未到達の TX のみを順に POST する。
 * TXs already confirmed in a block or present in the mempool are skipped, and only the TXs not yet there are POSTed in order.
 */
export async function broadcastOrResumeRawTxs(params: {
  client: EsploraClient;
  rawTxHex: string[];
  interTxDelayMs?: number;
  checkExistingFirst?: boolean;
  onProgress?: (p: BroadcastProgress) => void;
}): Promise<{ txids: string[]; broadcastedCount: number; skippedExistingCount: number }> {
  const {
    client,
    rawTxHex,
    interTxDelayMs = 150,
    checkExistingFirst = false,
    onProgress,
  } = params;

  if (rawTxHex.length === 0) throw new Error('No raw transactions to broadcast');
  const decodedList = rawTxHex.map((h) => decodeBitcoinRawTx(h));
  const txids: string[] = [];
  let broadcastedCount = 0;
  let skippedExistingCount = 0;

  for (let i = 0; i < rawTxHex.length; i++) {
    const expectedTxid = decodedList[i].txid;

    if (checkExistingFirst) {
      const existing = await client.getTxOrNull(expectedTxid);
      if (existing) {
        txids.push(expectedTxid);
        skippedExistingCount++;
        onProgress?.({
          index: i,
          total: rawTxHex.length,
          txid: expectedTxid,
          action: 'already_present',
        });
        continue;
      }
    }

    try {
      const returnedTxid = await client.broadcastTx(rawTxHex[i]);
      if (returnedTxid.toLowerCase() !== expectedTxid) {
        throw new Error(`Broadcast returned unexpected txid ${returnedTxid} != ${expectedTxid}`);
      }
      txids.push(expectedTxid);
      broadcastedCount++;
      onProgress?.({
        index: i,
        total: rawTxHex.length,
        txid: expectedTxid,
        action: 'broadcasted',
      });
    } catch (err) {
      // 再送時に既に mempool / ブロックにあるエラー（HTTP 400 already known / in block chain 等）の場合は存在確認で吸収
      // On resend, errors meaning it is already in the mempool / a block (HTTP 400 already known / in block chain, etc.) are absorbed by an existence check
      if (err instanceof EsploraHttpError && err.status === 400) {
        const existing = await client.getTxOrNull(expectedTxid).catch(() => null);
        if (existing) {
          txids.push(expectedTxid);
          skippedExistingCount++;
          onProgress?.({
            index: i,
            total: rawTxHex.length,
            txid: expectedTxid,
            action: 'already_present',
          });
          continue;
        }
      }
      throw err;
    }

    if (i + 1 < rawTxHex.length && interTxDelayMs > 0) {
      await sleep(interTxDelayMs);
    }
  }

  return { txids, broadcastedCount, skippedExistingCount };
}

export async function resumeFromThtxsText(params: {
  client: EsploraClient;
  thtxsText: string;
  interTxDelayMs?: number;
  onProgress?: (p: BroadcastProgress) => void;
}): Promise<{
  hints: Record<string, string>;
  txids: string[];
  broadcastedCount: number;
  skippedExistingCount: number;
}> {
  const parsed = parseThtxs(params.thtxsText);
  const res = await broadcastOrResumeRawTxs({
    client: params.client,
    rawTxHex: parsed.rawTxHex,
    interTxDelayMs: params.interTxDelayMs,
    checkExistingFirst: true,
    onProgress: params.onProgress,
  });
  return {
    hints: parsed.hints,
    ...res,
  };
}

/**
 * 封印完了判定（6 承認以上: DRAFT 7.3 5.1 手順 9 / R-10 リオルグ追従）。
 * Sealing completion check (6 or more confirmations: DRAFT 7.3 5.1 step 9 / R-10 follow reorgs).
 */
export async function getChainConfirmationStatus(params: {
  client: EsploraClient;
  tailTxid: string;
}): Promise<{ confirmed: boolean; confirmations: number; blockHeight?: number; isComplete6Conf: boolean }> {
  const tx = await params.client.getTxOrNull(params.tailTxid);
  if (!tx || !tx.status.confirmed || tx.status.block_height === undefined) {
    return { confirmed: false, confirmations: 0, isComplete6Conf: false };
  }
  const tip = await params.client.getTipHeight();
  const confirmations = Math.max(0, tip - tx.status.block_height + 1);
  return {
    confirmed: confirmations >= 1,
    confirmations,
    blockHeight: tx.status.block_height,
    isComplete6Conf: confirmations >= 6,
  };
}

export { buildSignedCpfpChild };
