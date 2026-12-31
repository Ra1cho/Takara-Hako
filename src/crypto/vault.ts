// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { FORMAT_VERSION, MAGIC_BYTES, CellType, LIMITS } from '../types/container';

export const HKDF_INFO_FUNDING = new TextEncoder().encode('takara-hako/v1/funding-key');
export const HKDF_INFO_AEAD = new TextEncoder().encode('takara-hako/v1/aead');

// RFC 5869 Section 2.2: SHA-256 における空 salt は 32 バイトのゼロ列と等価。
// RFC 5869 Section 2.2: an empty salt for SHA-256 is equivalent to 32 zero bytes.
// 実装間の差を排除するため、明示的に 32 バイトのゼロを渡す。
// To eliminate differences between implementations, 32 zero bytes are passed explicitly.
export const HKDF_ZERO_SALT_32 = new Uint8Array(32);

const SECP256K1_N =
  0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;

// セッション内での同一エントロピーによる 2 回目の封印を拒否する（DRAFT 7.3 2.3 / N-08）
// Rejects a second sealing with the same entropy within a session (DRAFT 7.3 2.3 / N-08)
const sealedEntropyDigestsInSession = new Set<string>();

function bytesToBigInt(b: Uint8Array): bigint {
  let x = 0n;
  for (const v of b) x = (x << 8n) | BigInt(v);
  return x;
}

function bytesToHex(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i++) out += b[i].toString(16).padStart(2, '0');
  return out;
}

async function importIkm(entropy32: Uint8Array): Promise<CryptoKey> {
  if (entropy32.length !== 32) throw new Error('Entropy must be 32 bytes');
  return crypto.subtle.importKey('raw', entropy32 as BufferSource, 'HKDF', false, ['deriveBits']);
}

export function generateEntropy32(): Uint8Array {
  const out = new Uint8Array(32);
  crypto.getRandomValues(out);
  return out;
}

export function generateSalt16(): Uint8Array {
  const out = new Uint8Array(16);
  crypto.getRandomValues(out);
  return out;
}

/**
 * セッション内で同一エントロピーが既に封印に使われていないかを検査し、使用済みとして記録する（N-08）。
 * Checks whether the same entropy has already been used for sealing in this session, and records it as used (N-08).
 * 生のエントロピーを保持しないよう SHA-256 ダイジェストのみを Set に記録する。
 * To avoid keeping the raw entropy, only its SHA-256 digest is recorded in the Set.
 */
export async function claimEntropyForSealSession(entropy32: Uint8Array): Promise<void> {
  if (entropy32.length !== 32) throw new Error('Entropy must be 32 bytes');
  const digestBuf = await crypto.subtle.digest('SHA-256', entropy32 as BufferSource);
  const digestHex = bytesToHex(new Uint8Array(digestBuf));
  if (sealedEntropyDigestsInSession.has(digestHex)) {
    throw new Error('Entropy reuse in the same session is prohibited (Section 2.3)');
  }
  sealedEntropyDigestsInSession.add(digestHex);
}

/**
 * ファンディング秘密鍵 = HKDF(IKM=entropy, salt=zeros(32), info=funding-key, L=32)
 * Funding private key = HKDF(IKM=entropy, salt=zeros(32), info=funding-key, L=32)
 * 範囲外（0 または n 以上）の場合は例外。封印時は新しいエントロピーでやり直す。
 * Throws if out of range (0 or n or more). At sealing, retry with new entropy.
 */
export async function deriveFundingKey(
  entropy32: Uint8Array,
  deriveRawOverride?: (entropy32: Uint8Array) => Promise<Uint8Array> | Uint8Array
): Promise<Uint8Array> {
  if (entropy32.length !== 32) throw new Error('Entropy must be 32 bytes');
  let key: Uint8Array;
  if (typeof __TH_TEST__ !== 'undefined' && __TH_TEST__ && deriveRawOverride) {
    key = await deriveRawOverride(entropy32);
  } else {
    const ikm = await importIkm(entropy32);
    const bits = await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_ZERO_SALT_32 as BufferSource,
        info: HKDF_INFO_FUNDING as BufferSource,
      },
      ikm,
      256
    );
    key = new Uint8Array(bits);
  }
  const k = bytesToBigInt(key);
  if (k === 0n || k >= SECP256K1_N) {
    throw new Error('Funding key out of range; regenerate entropy');
  }
  return key;
}

/**
 * AEAD 鍵とノンス = HKDF(IKM=entropy, salt=salt16, info=aead, L=44)
 * AEAD key and nonce = HKDF(IKM=entropy, salt=salt16, info=aead, L=44)
 */
export async function deriveAead(
  entropy32: Uint8Array,
  salt16: Uint8Array
): Promise<{ key: CryptoKey; rawKey32: Uint8Array; nonce: Uint8Array }> {
  if (salt16.length !== 16) throw new Error('Salt must be 16 bytes');
  const ikm = await importIkm(entropy32);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: salt16 as BufferSource,
      info: HKDF_INFO_AEAD as BufferSource,
    },
    ikm,
    44 * 8
  );
  const okm = new Uint8Array(bits);
  const rawKey32 = okm.slice(0, 32);
  const key = await crypto.subtle.importKey(
    'raw',
    rawKey32 as BufferSource,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
  return { key, rawKey32, nonce: okm.slice(32, 44) };
}

/**
 * AAD = ヘッダーセル先頭 8 バイト。暗号化の前に ct_len から組み立てる。
 * AAD = first 8 bytes of the header cell. Assembled from ct_len before encryption.
 */
export function buildAad8(ctLen: number): Uint8Array {
  if (ctLen < LIMITS.MIN_CT || ctLen > LIMITS.MAX_CT) throw new Error('ct_len out of range');
  const aad = new Uint8Array(8);
  aad.set(MAGIC_BYTES, 0);
  aad[2] = CellType.HEADER;
  aad[3] = FORMAT_VERSION;
  aad[4] = ctLen & 0xff;
  aad[5] = (ctLen >> 8) & 0xff;
  aad[6] = 0x00;
  aad[7] = 0x00;
  return aad;
}

export async function encryptVault(
  plaintextContainer: Uint8Array,
  key: CryptoKey,
  nonce12: Uint8Array
): Promise<{ ciphertextAndTag: Uint8Array; aad8: Uint8Array }> {
  const ctLen = plaintextContainer.length + 16;
  const aad8 = buildAad8(ctLen);
  const buf = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: nonce12 as BufferSource,
      additionalData: aad8 as BufferSource,
      tagLength: 128,
    },
    key,
    plaintextContainer as BufferSource
  );
  return { ciphertextAndTag: new Uint8Array(buf), aad8 };
}

/** タグ検証に失敗すると例外（原因は断定しないこと） */
/** Throws if tag verification fails (do not assert the cause) */
export async function decryptVault(
  ciphertextAndTag: Uint8Array,
  key: CryptoKey,
  nonce12: Uint8Array,
  aad8: Uint8Array
): Promise<Uint8Array> {
  const buf = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: nonce12 as BufferSource,
      additionalData: aad8 as BufferSource,
      tagLength: 128,
    },
    key,
    ciphertextAndTag as BufferSource
  );
  return new Uint8Array(buf);
}
