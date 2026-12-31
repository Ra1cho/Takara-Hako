// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import {
  deriveAead,
  deriveFundingKey,
  encryptVault,
  HKDF_INFO_FUNDING,
  HKDF_ZERO_SALT_32,
} from '../../src/crypto/vault';
import { entropy32ToWords24 } from '../../src/crypto/mnemonic';
import { buildOpReturnScript, packCells, serializePlaintextContainer, txCountForCtLen } from '../../src/container/packer';
import { reserveForPreset, totalFees } from '../../src/chain/cost';
import { buildSignedVaultChain, decodeBitcoinRawTx, fundingKeyToAccount } from '../../src/chain/tx_builder';
import { bytesToHex, hexToBytes } from '../../src/chain/verify';
import { ContentType } from '../../src/types/container';

interface Vec {
  id: string;
  input: {
    entropy_hex: string;
    salt_hex: string;
    container: { content_type: number; filename: string; payload_hex: string };
    network: 'mainnet' | 'testnet4' | 'signet' | 'regtest';
    funding_utxos: { txid: string; vout: number; value: number }[];
    fee_rate_milli: number;
    reserve_preset: 'none' | 'standard' | 'high';
  };
  expected: {
    mnemonic: string;
    funding_secret_key_hex: string;
    funding_pubkey33_hex: string;
    funding_script_pubkey_hex: string;
    funding_address: string;
    aead_key_hex: string;
    aead_nonce_hex: string;
    aad8_hex: string;
    ct_hex: string;
    ct_len: number;
    tx_count: number;
    cells_hex: string[];
    op_return_scripts_hex: string[];
    total_fees: number;
    reserve_r: number;
    change_values: number[];
    txids: string[];
  };
}

function load(name: string): any {
  return JSON.parse(readFileSync(resolve(__dirname, name), 'utf-8'));
}

async function checkVector(v: Vec) {
  const ent = hexToBytes(v.input.entropy_hex);
  const salt = hexToBytes(v.input.salt_hex);
  const e = v.expected;

  expect(entropy32ToWords24(ent)).toBe(e.mnemonic);

  const sk = await deriveFundingKey(ent);
  expect(bytesToHex(sk)).toBe(e.funding_secret_key_hex);
  const account = fundingKeyToAccount(sk, v.input.network);
  expect(bytesToHex(account.pubkey33)).toBe(e.funding_pubkey33_hex);
  expect(account.scriptPubKeyHex).toBe(e.funding_script_pubkey_hex);
  expect(account.address).toBe(e.funding_address);

  const { rawKey32, nonce, key } = await deriveAead(ent, salt);
  expect(bytesToHex(rawKey32)).toBe(e.aead_key_hex);
  expect(bytesToHex(nonce)).toBe(e.aead_nonce_hex);

  const container = serializePlaintextContainer({
    contentType: v.input.container.content_type as ContentType,
    filename: v.input.container.filename,
    payload: hexToBytes(v.input.container.payload_hex),
  });
  const { ciphertextAndTag, aad8 } = await encryptVault(container, key, nonce);
  expect(bytesToHex(aad8)).toBe(e.aad8_hex);
  expect(bytesToHex(ciphertextAndTag)).toBe(e.ct_hex);
  expect(ciphertextAndTag.length).toBe(e.ct_len);

  const cells = packCells(ciphertextAndTag, salt);
  expect(cells.length).toBe(e.tx_count);
  expect(txCountForCtLen(e.ct_len)).toBe(e.tx_count);
  expect(cells.map(bytesToHex)).toEqual(e.cells_hex);
  expect(cells.map((c) => bytesToHex(buildOpReturnScript(c)))).toEqual(e.op_return_scripts_hex);

  expect(totalFees(cells.length, v.input.fee_rate_milli, v.input.funding_utxos.length)).toBe(e.total_fees);
  expect(
    reserveForPreset(v.input.reserve_preset, v.input.fee_rate_milli, cells.length, v.input.funding_utxos.length)
  ).toBe(e.reserve_r);

  const built = buildSignedVaultChain({
    account,
    selectedUtxos: v.input.funding_utxos.map((u) => ({ ...u, confirmed: true })),
    cells,
    rateMilli: v.input.fee_rate_milli,
  });
  expect(built.txids).toEqual(e.txids);
  expect(built.changeValues).toEqual(e.change_values);
  // 独立デコーダーで再計算した TXID も一致すること
  // The TXID recomputed with the independent decoder must also match
  expect(built.rawTxHex.map((h) => decodeBitcoinRawTx(h).txid)).toEqual(e.txids);
}

describe('V-01 固定ベクタ（Python 参照実装との一致）', () => {
  const data = load('../vectors/boundary_vectors_v1.json');
  for (const v of data.vectors as Vec[]) {
    it(v.id, async () => {
      await checkVector(v);
    });
  }
});

describe('V-05 形式識別子つきの固定ベクタ（先頭 0x00 / 0x80。DRAFT 7.6 第 7 章 14）', () => {
  const data = load('../vectors/format_id_vectors_v1.json');
  for (const v of data.vectors as Vec[]) {
    it(v.id, async () => {
      const first = parseInt(v.input.entropy_hex.slice(0, 2), 16);
      expect(first).toBe(v.input.network === 'mainnet' ? 0x00 : 0x80);
      await checkVector(v);
    });
  }
});

describe('U-14 HKDF 32B ゼロ salt の一致', () => {
  const data = load('../vectors/boundary_vectors_v1.json');
  for (const [i, h] of (data.hkdf_zero_salt_vectors as any[]).entries()) {
    it(`WebCrypto == @noble/hashes == Python #${i}`, async () => {
      const ikm = hexToBytes(h.ikm_hex);
      const noble = hkdf(sha256, ikm, HKDF_ZERO_SALT_32, HKDF_INFO_FUNDING, 32);
      expect(bytesToHex(noble)).toBe(h.okm_hex);
      const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: HKDF_ZERO_SALT_32, info: HKDF_INFO_FUNDING },
        key,
        256
      );
      expect(bytesToHex(new Uint8Array(bits))).toBe(h.okm_hex);
      // 長さ 0 の salt とも等価（RFC 5869）
      // Also equivalent to a zero-length salt (RFC 5869)
      const emptySalt = hkdf(sha256, ikm, new Uint8Array(0), HKDF_INFO_FUNDING, 32);
      expect(bytesToHex(emptySalt)).toBe(h.okm_hex);
    });
  }
});

describe('V-02 差分テスト（ランダム 1,000 ケース）', () => {
  const data = load('../vectors/random_1000_v1.json');
  it('全 1,000 ケースで Python 参照実装と全項目（全 TXID 含む）が一致', async () => {
    expect(data.vectors.length).toBe(1000);
    for (const v of data.vectors as Vec[]) {
      try {
        await checkVector(v);
      } catch (e) {
        throw new Error(`Vector ${v.id} mismatch: ${(e as Error).message}`);
      }
    }
  }, 300_000);
});
