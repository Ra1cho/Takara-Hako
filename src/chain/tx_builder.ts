// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { Transaction, p2wpkh, NETWORK, TEST_NETWORK, Address, OutScript } from '@scure/btc-signer';

type BTC_NETWORK = typeof NETWORK;
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { ripemd160 } from '@noble/hashes/legacy';
import { LIMITS, VaultNetwork } from '../types/container';
import { buildOpReturnScript } from '../container/packer';
import {
  AddressUtxo,
  CPFP_CHILD_VSIZE,
  DUST_P2WPKH,
  VSIZE_PER_EXTRA_INPUT,
  VSIZE_UPPER,
  ceilDiv,
  feeForTx,
} from './cost';
import { OfflineRawTx, bytesToHex, hexToBytes } from './verify';

export const TX_VERSION = 2;
export const TX_LOCKTIME = 0;
export const TX_SEQUENCE_RBF = 0xfffffffd;

export function getBtcNetwork(network: VaultNetwork): BTC_NETWORK {
  if (network === 'mainnet') return NETWORK;
  if (network === 'testnet4' || network === 'signet') return TEST_NETWORK;
  if (typeof __TH_TEST__ !== 'undefined' && __TH_TEST__ && network === 'regtest') {
    // __TH_TEST__ === false の本番ビルドではデッドコード除去により完全に消去される（N-05）
    // Completely removed by dead-code elimination in production builds where __TH_TEST__ === false (N-05)
    return { ...TEST_NETWORK, bech32: 'bcrt' };
  }
  throw new Error(`Unsupported network: ${network}`);
}

export interface FundingAccount {
  secretKey: Uint8Array;
  pubkey33: Uint8Array;
  hash160: Uint8Array;
  scriptPubKey: Uint8Array;
  scriptPubKeyHex: string;
  address: string;
}

export function fundingKeyToAccount(secretKey32: Uint8Array, network: VaultNetwork): FundingAccount {
  if (secretKey32.length !== 32) throw new Error('Secret key must be 32 bytes');
  const btcNet = getBtcNetwork(network);
  const pubkey33 = secp256k1.getPublicKey(secretKey32, true);
  const h160 = ripemd160(sha256(pubkey33));
  const pay = p2wpkh(pubkey33, btcNet);
  if (!pay.script || !pay.address) {
    throw new Error('Failed to derive P2WPKH payment script');
  }
  return {
    secretKey: secretKey32,
    pubkey33,
    hash160: h160,
    scriptPubKey: pay.script,
    scriptPubKeyHex: bytesToHex(pay.script),
    address: pay.address,
  };
}

/**
 * 33B 圧縮公開鍵 hex から P2WPKH scriptPubKey (`0014{HASH160}`) を計算する（V1-offline 用）。
 * Computes the P2WPKH scriptPubKey (`0014{HASH160}`) from a 33B compressed public key hex (for V1-offline).
 * 不正な楕円曲線点や非圧縮鍵の場合は null を返す。
 * Returns null for invalid elliptic curve points or uncompressed keys.
 */
export function p2wpkhSpkFromPubkeyHex(pubkeyHex: string): string | null {
  if (pubkeyHex.length !== 66) return null;
  try {
    const pubBytes = hexToBytes(pubkeyHex);
    if (pubBytes[0] !== 0x02 && pubBytes[0] !== 0x03) return null;
    secp256k1.ProjectivePoint.fromHex(pubBytes); // 曲線上の有効点であることを検査
                                                 // Check that it is a valid point on the curve
    const h160 = ripemd160(sha256(pubBytes));
    return '0014' + bytesToHex(h160);
  } catch {
    return null;
  }
}

export interface BuiltVaultChain {
  txids: string[];
  rawTxHex: string[];
  vsizes: number[];
  changeValues: number[];
  totalPaidFees: number;
  finalReserveValue: number;
}

/**
 * TX0 から TX(N-1) までの一本鎖を構築・署名し、各 TX の vsize 上限を検査する（DRAFT 7.3 4.1〜4.3 / 5.1 手順 6）。
 * Builds and signs the single chain from TX0 to TX(N-1), and checks each TX against the vsize limit (DRAFT 7.3 4.1–4.3 / 5.1 step 6).
 */
export function buildSignedVaultChain(params: {
  account: FundingAccount;
  selectedUtxos: AddressUtxo[];
  cells: Uint8Array[];
  rateMilli: number;
}): BuiltVaultChain {
  const { account, selectedUtxos, cells, rateMilli } = params;
  if (cells.length < 1 || cells.length > LIMITS.MAX_TX) {
    throw new Error(`Invalid cell count: ${cells.length}`);
  }
  if (selectedUtxos.length < 1 || selectedUtxos.length > LIMITS.MAX_TX0_INPUTS) {
    throw new Error(`Invalid TX0 input count: ${selectedUtxos.length}`);
  }

  const txids: string[] = [];
  const rawTxHex: string[] = [];
  const vsizes: number[] = [];
  const changeValues: number[] = [];
  let totalPaidFees = 0;

  // --- TX0 ---
  const k = selectedUtxos.length;
  const inTotal0 = selectedUtxos.reduce((acc, u) => acc + u.value, 0);
  const fee0 = feeForTx(rateMilli, k - 1);
  const change0 = inTotal0 - fee0;
  if (change0 < DUST_P2WPKH) {
    throw new Error(`Insufficient funds for TX0 change: ${change0} < ${DUST_P2WPKH}`);
  }

  const tx0 = new Transaction({
    version: TX_VERSION,
    lockTime: TX_LOCKTIME,
    allowUnknownOutputs: true,
  });
  for (const u of selectedUtxos) {
    tx0.addInput({
      txid: u.txid,
      index: u.vout,
      sequence: TX_SEQUENCE_RBF,
      witnessUtxo: {
        script: account.scriptPubKey,
        amount: BigInt(u.value),
      },
    });
  }
  tx0.addOutput({ script: buildOpReturnScript(cells[0]), amount: 0n });
  tx0.addOutput({ script: account.scriptPubKey, amount: BigInt(change0) });
  tx0.sign(account.secretKey);
  tx0.finalize();

  const maxTx0Vsize = VSIZE_UPPER + VSIZE_PER_EXTRA_INPUT * (k - 1);
  if (tx0.vsize > maxTx0Vsize) {
    throw new Error(`TX0 vsize ${tx0.vsize} exceeds design upper bound ${maxTx0Vsize}`);
  }

  txids.push(tx0.id);
  rawTxHex.push(tx0.hex);
  vsizes.push(tx0.vsize);
  changeValues.push(change0);
  totalPaidFees += fee0;

  // --- TX1 .. TX(N-1) ---
  let prevTxid = tx0.id;
  let prevChange = change0;

  for (let i = 1; i < cells.length; i++) {
    const feeI = feeForTx(rateMilli, 0);
    const changeI = prevChange - feeI;
    if (changeI < DUST_P2WPKH) {
      throw new Error(`Insufficient funds at TX${i}: change ${changeI} < ${DUST_P2WPKH}`);
    }

    const txi = new Transaction({
      version: TX_VERSION,
      lockTime: TX_LOCKTIME,
      allowUnknownOutputs: true,
    });
    txi.addInput({
      txid: prevTxid,
      index: 1,
      sequence: TX_SEQUENCE_RBF,
      witnessUtxo: {
        script: account.scriptPubKey,
        amount: BigInt(prevChange),
      },
    });
    txi.addOutput({ script: buildOpReturnScript(cells[i]), amount: 0n });
    txi.addOutput({ script: account.scriptPubKey, amount: BigInt(changeI) });
    txi.sign(account.secretKey);
    txi.finalize();

    if (txi.vsize > VSIZE_UPPER) {
      throw new Error(`TX${i} vsize ${txi.vsize} exceeds design upper bound ${VSIZE_UPPER}`);
    }

    txids.push(txi.id);
    rawTxHex.push(txi.hex);
    vsizes.push(txi.vsize);
    changeValues.push(changeI);
    totalPaidFees += feeI;

    prevTxid = txi.id;
    prevChange = changeI;
  }

  return {
    txids,
    rawTxHex,
    vsizes,
    changeValues,
    totalPaidFees,
    finalReserveValue: prevChange,
  };
}

/**
 * 最終 TX の予備残高 R（out1）を消費して鎖全体の平均手数料率を引き上げる CPFP 子 TX を構築・署名する（DRAFT 7.3 4.4）。
 * Builds and signs a CPFP child TX that spends the reserve balance R (out1) of the final TX to raise the average fee rate of the whole chain (DRAFT 7.3 4.4).
 */
export function buildSignedCpfpChild(params: {
  account: FundingAccount;
  parentTxid: string;
  parentVout?: number;
  parentValue: number;
  childFee: number;
  recipientAddress?: string;
  network: VaultNetwork;
}): { txid: string; rawHex: string; vsize: number; outputValue: number; fee: number } {
  const {
    account,
    parentTxid,
    parentVout = 1,
    parentValue,
    childFee,
    recipientAddress,
    network,
  } = params;

  if (childFee < 0) throw new Error('Negative childFee');
  const outputValue = parentValue - childFee;
  if (outputValue < DUST_P2WPKH) {
    throw new Error(`CPFP output ${outputValue} is below dust threshold ${DUST_P2WPKH}`);
  }

  const btcNet = getBtcNetwork(network);
  const tx = new Transaction({
    version: TX_VERSION,
    lockTime: TX_LOCKTIME,
  });
  tx.addInput({
    txid: parentTxid,
    index: parentVout,
    sequence: TX_SEQUENCE_RBF,
    witnessUtxo: {
      script: account.scriptPubKey,
      amount: BigInt(parentValue),
    },
  });
  if (recipientAddress) {
    tx.addOutputAddress(recipientAddress, BigInt(outputValue), btcNet);
  } else {
    tx.addOutput({ script: account.scriptPubKey, amount: BigInt(outputValue) });
  }
  tx.sign(account.secretKey);
  tx.finalize();

  if (tx.vsize > CPFP_CHILD_VSIZE) {
    throw new Error(`CPFP child vsize ${tx.vsize} exceeds design upper bound ${CPFP_CHILD_VSIZE}`);
  }

  return {
    txid: tx.id,
    rawHex: tx.hex,
    vsize: tx.vsize,
    outputValue,
    fee: childFee,
  };
}

/** スイープ TX の設計 vsize（入力 n 個・出力 1 個）。出力スクリプト長で変わる（P2WPKH 22B、P2TR 34B など） */
/** Design vsize of a sweep TX (n inputs, 1 output). Depends on the output script length (P2WPKH 22B, P2TR 34B, etc.) */
export function sweepDesignVsize(inputCount: number, outputScriptLen: number): number {
  // 固定部 10.5 vB（version・locktime・個数・marker/flag）を 11 に切り上げ、入力 68 vB、出力 8 + 1 + スクリプト長
  // Fixed part 10.5 vB (version, locktime, counts, marker/flag) rounded up to 11, 68 vB per input, output 8 + 1 + script length
  return 11 + VSIZE_PER_EXTRA_INPUT * inputCount + 9 + outputScriptLen;
}

/**
 * ファンディングアドレスの UTXO を、ユーザーの通常ウォレットのアドレスへまとめて送るスイープ TX（DRAFT 7.3 4.4 末尾）。
 * Sweep TX that sends the funding address's UTXOs together to an address in the user's regular wallet (end of DRAFT 7.3 4.4).
 * 公開鍵は露出するが、残高がゼロになるため影響は小さい。
 * The public key is exposed, but the impact is small because the balance becomes zero.
 */
export function buildSignedSweep(params: {
  account: FundingAccount;
  utxos: { txid: string; vout: number; value: number }[];
  recipientAddress: string;
  rateMilli: number;
  network: VaultNetwork;
}): { txid: string; rawHex: string; vsize: number; outputValue: number; fee: number } {
  const { account, utxos, recipientAddress, rateMilli, network } = params;
  if (utxos.length < 1) throw new Error('No UTXOs to sweep');
  if (utxos.length > 200) throw new Error('Too many UTXOs to sweep at once (max 200)');
  const btcNet = getBtcNetwork(network);
  const tx = new Transaction({ version: TX_VERSION, lockTime: TX_LOCKTIME });
  let inTotal = 0;
  for (const u of utxos) {
    tx.addInput({
      txid: u.txid,
      index: u.vout,
      sequence: TX_SEQUENCE_RBF,
      witnessUtxo: { script: account.scriptPubKey, amount: BigInt(u.value) },
    });
    inTotal += u.value;
  }
  // 宛先のネットワーク違い・不正なアドレスはここで例外になる
  // A destination on the wrong network or an invalid address throws here
  const outScript = OutScript.encode(Address(btcNet).decode(recipientAddress));
  if (bytesToHex(outScript) === account.scriptPubKeyHex) {
    throw new Error('Recipient must be different from the funding address');
  }
  const designVsize = sweepDesignVsize(utxos.length, outScript.length);
  const fee = ceilDiv(designVsize * rateMilli, 1000);
  const outputValue = inTotal - fee;
  if (outputValue < DUST_P2WPKH) {
    throw new Error(`Sweep output ${outputValue} is below dust threshold ${DUST_P2WPKH}`);
  }
  tx.addOutput({ script: outScript, amount: BigInt(outputValue) });
  tx.sign(account.secretKey);
  tx.finalize();
  if (tx.vsize > designVsize) {
    throw new Error(`Sweep vsize ${tx.vsize} exceeds design bound ${designVsize}`);
  }
  return { txid: tx.id, rawHex: tx.hex, vsize: tx.vsize, outputValue, fee };
}

// ---- オフライン・ファジング耐性付きの厳密な Bitcoin Raw TX デコーダー ----
// ---- Strict, fuzzing-resistant offline Bitcoin raw TX decoder ----

export interface DecodedBitcoinTx extends OfflineRawTx {
  version: number;
  lockTime: number;
  weight: number;
  vsize: number;
  vin: {
    txid: string;
    vout: number;
    sequence: number;
    scriptSigHex: string;
    witnessHex: string[];
  }[];
  vout: {
    value: number;
    scriptPubKeyHex: string;
  }[];
}

function readVarInt(b: Uint8Array, pos: number): { val: number; next: number } {
  if (pos >= b.length) throw new Error('Unexpected EOF reading CompactSize');
  const first = b[pos];
  if (first < 0xfd) return { val: first, next: pos + 1 };
  if (first === 0xfd) {
    if (pos + 3 > b.length) throw new Error('Unexpected EOF in uint16 CompactSize');
    const val = b[pos + 1] | (b[pos + 2] << 8);
    if (val < 0xfd) throw new Error('Non-canonical CompactSize');
    return { val, next: pos + 3 };
  }
  if (first === 0xfe) {
    if (pos + 5 > b.length) throw new Error('Unexpected EOF in uint32 CompactSize');
    const view = new DataView(b.buffer, b.byteOffset + pos + 1, 4);
    const val = view.getUint32(0, true);
    if (val <= 0xffff) throw new Error('Non-canonical CompactSize');
    return { val, next: pos + 5 };
  }
  throw new Error('CompactSize uint64 unsupported for tx counts/lengths');
}

function readSlice(b: Uint8Array, pos: number, len: number): { slice: Uint8Array; next: number } {
  if (len < 0 || pos + len > b.length) throw new Error('Unexpected EOF in raw transaction');
  return { slice: b.subarray(pos, pos + len), next: pos + len };
}

/**
 * 任意の署名済み／未署名 Bitcoin 生 TX hex を厳密にデコードし、TXID・weight・vsize・witness を返す。
 * Strictly decodes any signed/unsigned Bitcoin raw TX hex and returns the TXID, weight, vsize, and witness.
 * 異常なバイト列（ファジング入力: N-07）に対してもメモリ暴走せず確定的に例外を投げる。
 * Even on malformed byte sequences (fuzzing input: N-07) it throws deterministically without runaway memory use.
 */
export function decodeBitcoinRawTx(rawHex: string): DecodedBitcoinTx {
  if (rawHex.length > 2_000_000) throw new Error('Raw transaction exceeds max size limit');
  const b = hexToBytes(rawHex.trim());
  if (b.length < 10) throw new Error('Raw transaction too short');

  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const version = dv.getInt32(0, true);
  let pos = 4;

  let isSegWit = false;
  if (b[pos] === 0x00) {
    if (pos + 2 > b.length || b[pos + 1] !== 0x01) {
      throw new Error('Invalid SegWit marker/flag');
    }
    isSegWit = true;
    pos += 2;
  }

  const inStart = pos;
  const inCountRes = readVarInt(b, pos);
  pos = inCountRes.next;
  if (inCountRes.val < 1 || inCountRes.val > 10_000) {
    throw new Error(`Invalid input count: ${inCountRes.val}`);
  }

  const vin: DecodedBitcoinTx['vin'] = [];
  for (let i = 0; i < inCountRes.val; i++) {
    const txidSlice = readSlice(b, pos, 32);
    pos = txidSlice.next;
    const revTxid = Uint8Array.from(txidSlice.slice).reverse();
    if (pos + 4 > b.length) throw new Error('EOF reading vout');
    const vout = dv.getUint32(pos, true);
    pos += 4;

    const sLen = readVarInt(b, pos);
    const sSlice = readSlice(b, sLen.next, sLen.val);
    pos = sSlice.next;

    if (pos + 4 > b.length) throw new Error('EOF reading sequence');
    const sequence = dv.getUint32(pos, true);
    pos += 4;

    vin.push({
      txid: bytesToHex(revTxid),
      vout,
      sequence,
      scriptSigHex: bytesToHex(sSlice.slice),
      witnessHex: [],
    });
  }

  const outCountRes = readVarInt(b, pos);
  pos = outCountRes.next;
  if (outCountRes.val < 1 || outCountRes.val > 10_000) {
    throw new Error(`Invalid output count: ${outCountRes.val}`);
  }

  const voutList: DecodedBitcoinTx['vout'] = [];
  for (let i = 0; i < outCountRes.val; i++) {
    if (pos + 8 > b.length) throw new Error('EOF reading output value');
    const amountBig = dv.getBigUint64(pos, true);
    if (amountBig > 2_100_000_000_000_000n) throw new Error('Output value exceeds max money');
    pos += 8;

    const pkLen = readVarInt(b, pos);
    const pkSlice = readSlice(b, pkLen.next, pkLen.val);
    pos = pkSlice.next;

    voutList.push({
      value: Number(amountBig),
      scriptPubKeyHex: bytesToHex(pkSlice.slice),
    });
  }
  const inOutEnd = pos;

  if (isSegWit) {
    let anyNonEmptyWitness = false;
    for (let i = 0; i < vin.length; i++) {
      const wCount = readVarInt(b, pos);
      pos = wCount.next;
      if (wCount.val > 10_000) throw new Error('Too many witness items');
      const items: string[] = [];
      for (let j = 0; j < wCount.val; j++) {
        const itemLen = readVarInt(b, pos);
        const itemSlice = readSlice(b, itemLen.next, itemLen.val);
        pos = itemSlice.next;
        items.push(bytesToHex(itemSlice.slice));
      }
      if (items.length > 0) anyNonEmptyWitness = true;
      vin[i].witnessHex = items;
    }
    if (!anyNonEmptyWitness) {
      throw new Error('SegWit flag present with completely empty witness');
    }
  }

  if (pos + 4 !== b.length) {
    throw new Error('Trailing or missing bytes around locktime');
  }
  const lockTime = dv.getUint32(pos, true);
  const locktimeSlice = b.subarray(pos, pos + 4);

  // Non-witness serialization for TXID calculation
  const baseLen = 4 + (inOutEnd - inStart) + 4;
  const nonWitness = new Uint8Array(baseLen);
  nonWitness.set(b.subarray(0, 4), 0);
  nonWitness.set(b.subarray(inStart, inOutEnd), 4);
  nonWitness.set(locktimeSlice, 4 + (inOutEnd - inStart));

  const dhash = sha256(sha256(nonWitness));
  const txid = bytesToHex(Uint8Array.from(dhash).reverse());

  const witnessBytesLen = b.length - baseLen; // includes 2-byte marker+flag if SegWit
  const weight = baseLen * 4 + witnessBytesLen;
  const vsize = Math.ceil(weight / 4);

  return {
    txid,
    version,
    lockTime,
    weight,
    vsize,
    vin,
    vout: voutList,
  };
}
