// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { VaultNetwork } from '../types/container';
import { words24ToEntropy32 } from '../crypto/mnemonic';
import { deriveFundingKey } from '../crypto/vault';
import { parseThtxs } from '../container/thtxs';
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
 * child_fee = max(0, ceil(rT × (未承認 TX の vsize 合計 + 110)) − 未承認 TX の支払済み手数料)
 * child_fee = max(0, ceil(rT × (total vsize of unconfirmed TXs + 110)) − fees already paid by unconfirmed TXs)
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

  const childFee = Math.max(
    0,
    ceilDiv(rTargetMilli * (unconfirmedVsize + CPFP_CHILD_VSIZE), 1000) - unconfirmedPaidFees
  );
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
 * ファンディングアドレスの確認済み UTXO を、手数料に見合うものだけまとめて宛先へスイープする。
 * Sweeps the funding address's confirmed UTXOs, only those worth the fee, together to the destination.
 * 未承認の UTXO は使わない（第三者の差し替えや、未承認の鎖を巻き込むのを避ける）。
 * Unconfirmed UTXOs are not used (to avoid third-party replacement or pulling in an unconfirmed chain).
 */
export async function planAndSendSweep(params: {
  client: EsploraClient;
  account: FundingAccount;
  network: VaultNetwork;
  recipientAddress: string;
  rateMilli: number;
  dryRun?: boolean;
}): Promise<{ txid?: string; inputCount: number; skippedUneconomic: number; skippedUnconfirmed: number; fee: number; outputValue: number }> {
  const { client, account, network, recipientAddress, rateMilli, dryRun } = params;
  const utxos = await client.getAddressUtxos(account.address);
  const perInputFee = ceilDiv(68 * rateMilli, 1000);
  const confirmed = utxos.filter((u) => u.confirmed);
  const usable = confirmed.filter((u) => u.value > perInputFee);
  if (usable.length === 0) throw new Error('No confirmed UTXO worth sweeping at this address');
  const built = buildSignedSweep({ account, utxos: usable, recipientAddress, rateMilli, network });
  const txid = dryRun ? undefined : await client.broadcastTx(built.rawHex);
  return {
    txid,
    inputCount: usable.length,
    skippedUneconomic: confirmed.length - usable.length,
    skippedUnconfirmed: utxos.length - confirmed.length,
    fee: built.fee,
    outputValue: built.outputValue,
  };
}
