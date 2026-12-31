// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * B-08: V-01 のベクタをブラウザの各エンジン（WebCrypto を含む）で計算するための入口。
 * B-08: entry point for computing the V-01 vectors in each browser engine (including WebCrypto).
 * test/e2e/vectors.spec.ts が esbuild で IIFE に束ね、`file://` で開いた本番 HTML に注入する。
 * test/e2e/vectors.spec.ts bundles it into an IIFE with esbuild and injects it into the production HTML opened via `file://`.
 * 本番ビルドには含まれない。
 * Not included in the production build.
 */
import { deriveAead, deriveFundingKey, encryptVault, HKDF_INFO_FUNDING, HKDF_ZERO_SALT_32 } from '../../src/crypto/vault';
import { entropy32ToWords24 } from '../../src/crypto/mnemonic';
import { buildOpReturnScript, packCells, serializePlaintextContainer, txCountForCtLen } from '../../src/container/packer';
import { reserveForPreset, totalFees } from '../../src/chain/cost';
import { buildSignedVaultChain, fundingKeyToAccount } from '../../src/chain/tx_builder';
import { bytesToHex, hexToBytes } from '../../src/chain/verify';
import type { ContentType } from '../../src/types/container';

async function computeVector(v: any) {
  const ent = hexToBytes(v.input.entropy_hex);
  const salt = hexToBytes(v.input.salt_hex);
  const sk = await deriveFundingKey(ent);
  const account = fundingKeyToAccount(sk, v.input.network);
  const { rawKey32, nonce, key } = await deriveAead(ent, salt);
  const container = serializePlaintextContainer({
    contentType: v.input.container.content_type as ContentType,
    filename: v.input.container.filename,
    payload: hexToBytes(v.input.container.payload_hex),
  });
  const { ciphertextAndTag, aad8 } = await encryptVault(container, key, nonce);
  const cells = packCells(ciphertextAndTag, salt);
  const nIn = v.input.funding_utxos.length;
  const built = buildSignedVaultChain({
    account,
    selectedUtxos: v.input.funding_utxos.map((u: any) => ({ ...u, confirmed: true })),
    cells,
    rateMilli: v.input.fee_rate_milli,
  });
  return {
    mnemonic: entropy32ToWords24(ent),
    funding_secret_key_hex: bytesToHex(sk),
    funding_pubkey33_hex: bytesToHex(account.pubkey33),
    funding_script_pubkey_hex: account.scriptPubKeyHex,
    funding_address: account.address,
    aead_key_hex: bytesToHex(rawKey32),
    aead_nonce_hex: bytesToHex(nonce),
    aad8_hex: bytesToHex(aad8),
    container_hex: bytesToHex(container),
    ct_hex: bytesToHex(ciphertextAndTag),
    ct_len: ciphertextAndTag.length,
    tx_count: txCountForCtLen(ciphertextAndTag.length),
    cells_hex: cells.map(bytesToHex),
    op_return_scripts_hex: cells.map((c) => bytesToHex(buildOpReturnScript(c))),
    total_fees: totalFees(cells.length, v.input.fee_rate_milli, nIn),
    reserve_r: reserveForPreset(v.input.reserve_preset, v.input.fee_rate_milli, cells.length, nIn),
    change_values: built.changeValues,
    txids: built.txids,
  };
}

/** HKDF（32B ゼロ salt）を WebCrypto で直接計算する（U-14 のブラウザ版） */
/** Compute HKDF (32B zero salt) directly with WebCrypto (browser version of U-14) */
async function webCryptoHkdf(ikmHex: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', hexToBytes(ikmHex), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_ZERO_SALT_32, info: HKDF_INFO_FUNDING },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

(globalThis as any).__thB08 = { computeVector, webCryptoHkdf };
