// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { LIMITS } from '../types/container';

export const VSIZE_UPPER = 205;        // 1 TX の設計上の上限（vB）
                                       // Design upper limit for one TX (vB)
export const VSIZE_PER_EXTRA_INPUT = 68;
export const CPFP_CHILD_VSIZE = 110;
export const DUST_P2WPKH = 294;
export const MIN_RATE_MILLI = 1000;    // 1 sat/vB
export const MAX_RATE_MILLI = 10_000_000; // 10,000 sat/vB (異常値防御上限)
                                          // 10,000 sat/vB (upper limit to guard against abnormal values)

/** 整数の切り上げ除算 */
/** Integer ceiling division */
export function ceilDiv(a: number, b: number): number {
  return Math.floor((a + b - 1) / b);
}

/** ユーザー入力（文字列）→ milli-sat/vB。小数点以下 3 桁まで。1 sat/vB 未満は拒否 */
/** User input (string) → milli-sat/vB. Up to 3 decimal places. Rejects values below 1 sat/vB */
export function parseRateMilli(text: string): number {
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) throw new Error('Invalid fee rate (up to 3 decimal places)');
  const frac = (m[2] ?? '').padEnd(3, '0');
  const milli = parseInt(m[1], 10) * 1000 + parseInt(frac, 10);
  if (!Number.isSafeInteger(milli) || milli < MIN_RATE_MILLI || milli > MAX_RATE_MILLI) {
    throw new Error('Fee rate must be between 1 and 10000 sat/vB');
  }
  return milli;
}

/** 外部 API の浮動小数 → milli-sat/vB（切り上げ。1 sat/vB を下回る場合は下限に丸める） */
/** Floating-point value from an external API → milli-sat/vB (rounded up; values below 1 sat/vB are raised to the minimum) */
export function rateMilliFromNumber(satPerVb: number): number {
  if (!Number.isFinite(satPerVb) || satPerVb <= 0) throw new Error('Invalid fee rate');
  const milli = Math.ceil(Math.round(satPerVb * 1_000_000) / 1000);
  if (milli > MAX_RATE_MILLI) throw new Error('Fee rate exceeds maximum safe limit');
  return Math.max(MIN_RATE_MILLI, milli);
}

export function feeForTx(rateMilli: number, extraInputs = 0): number {
  const vsize = VSIZE_UPPER + VSIZE_PER_EXTRA_INPUT * extraInputs;
  return ceilDiv(vsize * rateMilli, 1000);
}

export function totalFees(txCount: number, rateMilli: number, tx0Inputs = 1): number {
  if (txCount < 1 || txCount > LIMITS.MAX_TX) {
    throw new Error('txCount out of range');
  }
  if (tx0Inputs < 1 || tx0Inputs > LIMITS.MAX_TX0_INPUTS) {
    throw new Error('tx0Inputs out of range');
  }
  let sum = feeForTx(rateMilli, tx0Inputs - 1);
  for (let i = 1; i < txCount; i++) sum += feeForTx(rateMilli);
  return sum;
}

/**
 * R = 294 + max(0, ceil(rT × (chain_vsize + 110)) - paid_fees)
 * tx0Inputs > 1 の追加 vsize (68 × (k - 1)) も反映する。
 * Also accounts for the extra vsize when tx0Inputs > 1 (68 × (k - 1)).
 */
export function reserveForCpfp(
  r0Milli: number,
  txCount: number,
  rTargetMilli: number,
  tx0Inputs = 1
): number {
  const chainVsize = txCount * VSIZE_UPPER + VSIZE_PER_EXTRA_INPUT * (tx0Inputs - 1);
  const paid = totalFees(txCount, r0Milli, tx0Inputs);
  const pkgVsize = chainVsize + CPFP_CHILD_VSIZE;
  const childFee = Math.max(0, ceilDiv(rTargetMilli * pkgVsize, 1000) - paid);
  return DUST_P2WPKH + childFee;
}

export type ReservePreset = 'none' | 'standard' | 'high';

export function reserveForPreset(
  preset: ReservePreset,
  r0Milli: number,
  txCount: number,
  tx0Inputs = 1
): number {
  switch (preset) {
    case 'none':
      return DUST_P2WPKH;
    case 'standard':
      return reserveForCpfp(r0Milli, txCount, Math.max(3 * r0Milli, 5000), tx0Inputs);
    case 'high':
      return reserveForCpfp(r0Milli, txCount, Math.max(6 * r0Milli, 20000), tx0Inputs);
  }
}

export function totalRequired(
  txCount: number,
  r0Milli: number,
  preset: ReservePreset,
  tx0Inputs = 1
): number {
  return totalFees(txCount, r0Milli, tx0Inputs) + reserveForPreset(preset, r0Milli, txCount, tx0Inputs);
}

export interface AddressUtxo {
  txid: string;
  vout: number;
  value: number;
  confirmed: boolean;
}

/**
 * 確認済み UTXO のみから、追加コストを上回るものを大きい順に必要額まで選択する。
 * From confirmed UTXOs only, picks those worth more than their added cost, largest first, until the required amount is reached.
 * 未承認ダストや赤字ダストの巻き込みを防ぐ（DRAFT 7.3 5.1 / 11.5）。
 * Avoids pulling in unconfirmed dust or loss-making dust (DRAFT 7.3 5.1 / 11.5).
 */
export function selectFundingUtxos(
  utxos: AddressUtxo[],
  txCount: number,
  r0Milli: number,
  preset: ReservePreset
): { selected: AddressUtxo[]; required: number; shortfall: number } {
  const confirmedSorted = utxos
    .filter((u) => u.confirmed && u.value > 0)
    .sort((a, b) => {
      if (b.value !== a.value) return b.value - a.value;
      if (a.txid !== b.txid) return a.txid.localeCompare(b.txid);
      return a.vout - b.vout;
    });

  const selected: AddressUtxo[] = [];
  let sum = 0;

  for (const u of confirmedSorted) {
    if (selected.length >= LIMITS.MAX_TX0_INPUTS) break;
    const nextK = selected.length + 1;
    if (nextK > 1) {
      const prevReq = totalRequired(txCount, r0Milli, preset, nextK - 1);
      const nextReq = totalRequired(txCount, r0Milli, preset, nextK);
      // 追加入力による必要増分以下のダスト UTXO は赤字になるため除外
      // Dust UTXOs worth no more than the extra cost of adding an input would be a net loss, so exclude them
      if (u.value <= nextReq - prevReq) continue;
    } else {
      // 1 個目であっても、単独で k=1 必要額に満たず、かつ 2 入力化時の増分コスト以下の赤字ダストは除外
      // Even as the first one, exclude loss-making dust that alone falls short of the k=1 requirement and is worth no more than the extra cost of going to 2 inputs
      const req1 = totalRequired(txCount, r0Milli, preset, 1);
      const req2 = totalRequired(txCount, r0Milli, preset, 2);
      if (u.value < req1 && u.value <= req2 - req1) continue;
    }
    selected.push(u);
    sum += u.value;
    const req = totalRequired(txCount, r0Milli, preset, nextK);
    if (sum >= req) {
      return { selected, required: req, shortfall: 0 };
    }
  }

  // 不足: 追加入金（新しい UTXO 1 つ）を加えた入力数で必要額を計算して表示する
  // Shortfall: compute and show the required amount with the input count including an additional deposit (one new UTXO)
  if (selected.length >= LIMITS.MAX_TX0_INPUTS) {
    const reqMax = totalRequired(txCount, r0Milli, preset, LIMITS.MAX_TX0_INPUTS);
    const evicted = selected[selected.length - 1].value;
    return {
      selected,
      required: reqMax,
      shortfall: Math.max(DUST_P2WPKH, reqMax - (sum - evicted)),
    };
  }
  const kWithTopUp = Math.min(selected.length + 1, LIMITS.MAX_TX0_INPUTS);
  const req = totalRequired(txCount, r0Milli, preset, kWithTopUp);
  const rawShortfall = Math.max(0, req - sum);
  return {
    selected,
    required: req,
    shortfall: rawShortfall > 0 ? Math.max(DUST_P2WPKH, rawShortfall) : 0,
  };
}

/** milli-sat/vB → 入力欄用の文字列（例: 1500 → "1.5"、1001 → "1.001"）。parseRateMilli と往復する */
/** milli-sat/vB → string for the input field (e.g. 1500 → "1.5", 1001 → "1.001"). Round-trips with parseRateMilli */
export function formatRateMilli(rateMilli: number): string {
  if (!Number.isSafeInteger(rateMilli) || rateMilli < 0) throw new Error('Invalid rateMilli');
  const whole = Math.floor(rateMilli / 1000);
  const frac = String(rateMilli % 1000).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}
