// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { VaultNetwork } from '../types/container';
import { words24ToEntropy32 } from '../crypto/mnemonic';
import { deriveFundingKey } from '../crypto/vault';
import { parseThtxs } from '../container/thtxs';
import { recoverByWords } from './recoverer';
import { CPFP_CHILD_VSIZE, DUST_P2WPKH, ceilDiv } from '../chain/cost';
import {
  FundingAccount,
  buildSignedCpfpChild,
  buildSignedSweep,
  decodeBitcoinRawTx,
  fundingKeyToAccount,
} from '../chain/tx_builder';
import { EsploraClient } from '../network/esplora';

/** 封印後の保守（CPFP・スイープ）。24 単語からファンディング鍵を再導出する */
/** Post-sealing maintenance (CPFP and sweep). Re-derives the funding key from the 24 words */
export async function accountFromWords(words24: string, network: VaultNetwork): Promise<FundingAccount> {
  const entropy32 = words24ToEntropy32(words24);
  const key = await deriveFundingKey(entropy32);
  return fundingKeyToAccount(key, network);
}

/** CPFP 子 TX の手数料の下限（1 sat/vB × 110 vB） */
/** Minimum fee of the CPFP child TX (1 sat/vB × 110 vB) */
export const CPFP_MIN_CHILD_FEE = CPFP_CHILD_VSIZE;

export interface CpfpPlan {
  parentTxid: string;
  parentValue: number;
  unconfirmedCount: number;
  unconfirmedVsize: number;
  unconfirmedPaidFees: number;
  childFee: number;
}

/**
 * CPFP 子 TX の手数料を、実際に未承認の鎖 TX の実測値から計算する（DRAFT 7.3 4.4）。
 * Computes the CPFP child TX fee from the actual values of the chain TXs that are still unconfirmed (DRAFT 7.3 4.4).
 * child_fee = max(110, ceil(rT × (未承認 TX の vsize 合計 + 110)) − 未承認 TX の支払済み手数料)。差が 0 以下なら CPFP は不要
 * child_fee = max(110, ceil(rT × (total vsize of unconfirmed TXs + 110)) − fees already paid by unconfirmed TXs). If the difference is 0 or less, CPFP is not needed
 * 封印時の R は設計値（205 vB/TX）で見積もっているため、実測で計算すれば R の範囲内に収まる。
 * R at sealing is estimated with the design value (205 vB/TX), so computing from actual values keeps it within R.
 */
export async function planCpfp(params: {
  client: EsploraClient;
  thtxsText: string;
  fundingSpkHex: string;
  rTargetMilli: number;
}): Promise<CpfpPlan> {
  const { client, thtxsText, fundingSpkHex, rTargetMilli } = params;
  const { rawTxHex } = parseThtxs(thtxsText);
  if (rawTxHex.length === 0) throw new Error('No raw transactions in .thtxs.txt');
  const decoded = rawTxHex.map((h) => decodeBitcoinRawTx(h));
  const tail = decoded[decoded.length - 1];
  if (tail.vout.length !== 2 || tail.vout[1].scriptPubKeyHex.toLowerCase() !== fundingSpkHex.toLowerCase()) {
    throw new Error('The last transaction does not pay change to this funding address (check words and network)');
  }

  let unconfirmedCount = 0;
  let unconfirmedVsize = 0;
  let unconfirmedPaidFees = 0;
  for (const d of decoded) {
    const tx = await client.getTxOrNull(d.txid);
    if (!tx) throw new Error(`Transaction ${d.txid} is not known to the node; resume broadcasting first`);
    if (tx.status.confirmed) continue;
    let inSum = 0;
    for (const i of tx.vin) {
      if (!i.prevout) throw new Error('Missing prevout value in node response');
      inSum += i.prevout.value;
    }
    const outSum = tx.vout.reduce((a, o) => a + o.value, 0);
    unconfirmedCount++;
    unconfirmedVsize += d.vsize;
    unconfirmedPaidFees += inSum - outSum;
  }
  if (unconfirmedCount === 0) throw new Error('All vault transactions are already confirmed; CPFP is not needed');

  const outspends = await client.getOutspends(tail.txid);
  if (outspends[1]?.spent) {
    throw new Error(`The reserve output is already spent by ${outspends[1].txid ?? 'another transaction'}`);
  }

  const computed = ceilDiv(rTargetMilli * (unconfirmedVsize + CPFP_CHILD_VSIZE), 1000) - unconfirmedPaidFees;
  if (computed <= 0) throw new Error('The unconfirmed transactions already pay the target fee rate; CPFP is not needed');
  // 子 TX 自身が 1 sat/vB に満たないと、それを求めるノードに中継されない。不足分は下限まで引き上げる
  // A child TX that itself pays under 1 sat/vB is not relayed by nodes that require it. Raise it to that minimum
  const childFee = Math.max(CPFP_MIN_CHILD_FEE, computed);
  return {
    parentTxid: tail.txid,
    parentValue: tail.vout[1].value,
    unconfirmedCount,
    unconfirmedVsize,
    unconfirmedPaidFees,
    childFee,
  };
}

/** CPFP 子 TX を構築・署名して送信する。出力は同じファンディングアドレスへ戻す（R の残りは後でスイープできる） */
/** Builds, signs and broadcasts the CPFP child TX. The output goes back to the same funding address (what is left of R can be swept later) */
export async function sendCpfp(params: {
  client: EsploraClient;
  account: FundingAccount;
  network: VaultNetwork;
  plan: CpfpPlan;
}): Promise<{ txid: string; fee: number; outputValue: number }> {
  const { client, account, network, plan } = params;
  if (plan.childFee < CPFP_MIN_CHILD_FEE) {
    throw new Error(`CPFP child fee ${plan.childFee} is below the minimum ${CPFP_MIN_CHILD_FEE}`);
  }
  if (plan.parentValue - plan.childFee < DUST_P2WPKH) {
    throw new Error(
      `Reserve R (${plan.parentValue} sats) is not enough for the target fee (${plan.childFee} sats). Choose a lower target.`
    );
  }
  const child = buildSignedCpfpChild({
    account,
    parentTxid: plan.parentTxid,
    parentValue: plan.parentValue,
    childFee: plan.childFee,
    network,
  });
  const txid = await client.broadcastTx(child.rawHex);
  return { txid, fee: child.fee, outputValue: child.outputValue };
}

/**
 * スイープ前の確認の結果。'none' 以外でスイープすると、封印を完成できなくなるおそれがある。
 * Result of the check before a sweep. Sweeping with anything other than 'none' may make the seal impossible to complete.
 * - none: 24 単語で中身を取り出せる記録がある（封印は書き込み済み）
 * - none: a record that opens with the 24 words exists (the seal has been written)
 * - incomplete: 記録の書き込みが途中で止まっている
 * - incomplete: writing of the record stopped partway
 * - no_record: 記録が見つからない（まだ何も書き込んでいない、または書き込みが届いていない）
 * - no_record: no record found (nothing written yet, or the writes have not arrived)
 * - unknown: 履歴が多すぎて確かめきれない
 * - unknown: too much history to check
 */
export type SweepRisk = 'none' | 'incomplete' | 'no_record' | 'unknown';

export class UnfinishedSealError extends Error {
  constructor(readonly risk: SweepRisk) {
    super(`Sweeping now may make this seal impossible to complete (${risk})`);
    this.name = 'UnfinishedSealError';
  }
}

/** スイープで使う UTXO が、未完成の封印に必要なものでないかを、24 単語で実際に取り出して確かめる */
/** Checks that the UTXOs to be swept are not needed by an unfinished seal, by actually opening the record with the 24 words */
export async function assessSweepRisk(params: {
  client: EsploraClient;
  words24: string;
  network: VaultNetwork;
  utxos: { txid: string; vout: number }[];
}): Promise<SweepRisk> {
  const r = await recoverByWords({ client: params.client, words24: params.words24, network: params.network });
  if (r.status === 'page_limit_reached') return 'unknown';
  if (r.status === 'not_found') return r.hasIncompleteChain ? 'incomplete' : 'no_record';
  // 接続先の間のずれへの備え: 末尾以外の鎖の出力が未使用と出ていれば、完成とみなさない
  // Guard against servers disagreeing: if a non-final chain output is listed as unspent, do not treat the chain as complete
  const inner = new Set(r.allRecovered.flatMap((i) => i.txids.slice(0, -1)));
  return params.utxos.some((u) => u.vout === 1 && inner.has(u.txid)) ? 'incomplete' : 'none';
}

/**
 * ファンディングアドレスの確認済み UTXO を、手数料に見合うものだけまとめて宛先へスイープする。
 * Sweeps the funding address's confirmed UTXOs, only those worth the fee, together to the destination.
 * 未承認の UTXO は使わない（第三者の差し替えや、未承認の鎖を巻き込むのを避ける）。
 * Unconfirmed UTXOs are not used (to avoid third-party replacement or pulling in an unconfirmed chain).
 * 送信のたびに assessSweepRisk で確かめ、封印が完成していなければ、abandonUnfinishedSeal なしでは送らない。
 * Every send is checked with assessSweepRisk; if the seal is not finished, nothing is sent without abandonUnfinishedSeal.
 */
export async function planAndSendSweep(params: {
  client: EsploraClient;
  words24: string;
  network: VaultNetwork;
  recipientAddress: string;
  rateMilli: number;
  dryRun?: boolean;
  /** 封印の完成をあきらめて取り戻す（利用者が明示したときだけ true にする） */
  /** Give up finishing the seal and take the funds back (true only when the user said so explicitly) */
  abandonUnfinishedSeal?: boolean;
}): Promise<{ risk: SweepRisk; txid?: string; inputCount: number; skippedUneconomic: number; skippedUnconfirmed: number; fee: number; outputValue: number }> {
  const { client, words24, network, recipientAddress, rateMilli, dryRun, abandonUnfinishedSeal } = params;
  const account = await accountFromWords(words24, network);
  const utxos = await client.getAddressUtxos(account.address);
  const perInputFee = ceilDiv(68 * rateMilli, 1000);
  const confirmed = utxos.filter((u) => u.confirmed);
  const usable = confirmed.filter((u) => u.value > perInputFee);
  if (usable.length === 0) throw new Error('No confirmed UTXO worth sweeping at this address');
  const built = buildSignedSweep({ account, utxos: usable, recipientAddress, rateMilli, network });
  const risk = await assessSweepRisk({ client, words24, network, utxos: usable });
  if (!dryRun && risk !== 'none' && !abandonUnfinishedSeal) throw new UnfinishedSealError(risk);
  const txid = dryRun ? undefined : await client.broadcastTx(built.rawHex);
  return {
    risk,
    txid,
    inputCount: usable.length,
    skippedUneconomic: confirmed.length - usable.length,
    skippedUnconfirmed: utxos.length - confirmed.length,
    fee: built.fee,
    outputValue: built.outputValue,
  };
}
