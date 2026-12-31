// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * R 系で使う封印・TX 組み立ての部品。本番のエンジン関数（暗号化・セル分割・鎖の構築）をそのまま使う。
 * Sealing and TX assembly components used by group R. Uses the production engine functions (encryption, cell splitting, chain building) as is.
 */
import { Transaction } from '@scure/btc-signer';
import { deriveAead, deriveFundingKey, encryptVault } from '../../../src/crypto/vault';
import { entropy32ToWords24 } from '../../../src/crypto/mnemonic';
import { packCells, serializePlaintextContainer } from '../../../src/container/packer';
import { formatThtxs } from '../../../src/container/thtxs';
import { buildSignedVaultChain, BuiltVaultChain, FundingAccount, fundingKeyToAccount, TX_SEQUENCE_RBF } from '../../../src/chain/tx_builder';
import { ReservePreset, totalRequired } from '../../../src/chain/cost';
import { ContentType } from '../../../src/types/container';
import { RegtestNode } from './node';

export interface TestVault {
  words: string;
  account: FundingAccount;
  cells: Uint8Array[];
  payload: Uint8Array;
  filename: string;
}

export async function newVault(payloadLen: number, nameLen = 0): Promise<TestVault> {
  const ent = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const payload = new TextEncoder().encode('R'.repeat(payloadLen));
  const filename = 'n'.repeat(nameLen);
  const container = serializePlaintextContainer({ contentType: ContentType.UTF8_TEXT, filename, payload });
  const { key, nonce } = await deriveAead(ent, salt);
  const { ciphertextAndTag } = await encryptVault(container, key, nonce);
  const account = fundingKeyToAccount(await deriveFundingKey(ent), 'regtest');
  return { words: entropy32ToWords24(ent), account, cells: packCells(ciphertextAndTag, salt), payload, filename };
}

/** 必要入金額を k 個の UTXO に分けて入金し、1 承認させてから鎖を構築する */
/** Funds the required amount split across k UTXOs, waits for 1 confirmation, then builds the chain */
export async function fundAndBuild(
  node: RegtestNode,
  v: TestVault,
  opts: { rateMilli?: number; preset?: ReservePreset; k?: number } = {}
): Promise<{ built: BuiltVaultChain; thtxs: string; required: number }> {
  const rate = opts.rateMilli ?? 1000;
  const k = opts.k ?? 1;
  const required = totalRequired(v.cells.length, rate, opts.preset ?? 'standard', k);
  const each = Math.ceil(required / k);
  const utxos = [];
  for (let i = 0; i < k; i++) utxos.push({ ...(await node.fund(v.account.address, each, false)), confirmed: true });
  await node.mine(1);
  const built = buildSignedVaultChain({ account: v.account, selectedUtxos: utxos, cells: v.cells, rateMilli: rate });
  return { built, thtxs: formatThtxs('regtest', built.txids[0], built.rawTxHex), required };
}

/** 任意の出力を持つ P2WPKH 支払い TX を署名する（R-03〜R-06 のネガティブ・境界テスト用） */
/** Signs a P2WPKH payment TX with arbitrary outputs (for negative and boundary tests R-03 to R-06) */
export function signRaw(
  account: FundingAccount,
  inputs: { txid: string; vout: number; value: number }[],
  outputs: { script: Uint8Array; value: number }[]
): { hex: string; txid: string; vsize: number } {
  const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true, allowUnknownInputs: true });
  for (const i of inputs) {
    tx.addInput({ txid: i.txid, index: i.vout, sequence: TX_SEQUENCE_RBF, witnessUtxo: { script: account.scriptPubKey, amount: BigInt(i.value) } });
  }
  for (const o of outputs) tx.addOutput({ script: o.script, amount: BigInt(o.value) });
  tx.sign(account.secretKey);
  tx.finalize();
  return { hex: tx.hex, txid: tx.id, vsize: tx.vsize };
}

/** OP_RETURN スクリプトを手で組む（正準形・非最小形・規格外の長さ） */
/** Assemble OP_RETURN scripts by hand (canonical, non-minimal, and non-standard lengths) */
export function opReturn(dataLen: number, form: 'minimal' | 'pushdata1' = 'minimal'): Uint8Array {
  const data = new Uint8Array(dataLen).fill(0x5a);
  if (form === 'minimal' && dataLen <= 75) return Uint8Array.from([0x6a, dataLen, ...data]);
  return Uint8Array.from([0x6a, 0x4c, dataLen, ...data]);
}
