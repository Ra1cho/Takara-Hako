// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * B 系で使う `.thtxs.txt`（testnet4・`tb1`）を Node 側で作る。本番ビルドは regtest を扱えないため、
 * Creates the `.thtxs.txt` (testnet4, `tb1`) used by group B on the Node side. The production build cannot handle regtest, so
 * テスト計画 6.7 B-02 のとおり `tb` で作る。
 * it is created with `tb` as described in test plan 6.7 B-02.
 */
import { deriveAead, deriveFundingKey, encryptVault } from '../../src/crypto/vault';
import { entropy32ToWords24 } from '../../src/crypto/mnemonic';
import { packCells, serializePlaintextContainer } from '../../src/container/packer';
import { buildSignedVaultChain, fundingKeyToAccount } from '../../src/chain/tx_builder';
import { formatThtxs } from '../../src/container/thtxs';
import { bytesToHex, hexToBytes } from '../../src/chain/verify';
import { ContentType } from '../../src/types/container';

export interface ThtxsFixture {
  words: string;
  entropyHex: string;
  fundingSecretHex: string;
  thtxs: string;
  rootTxid: string;
}

/**
 * containerBytes を直接与えて封印する（封印側の検証を通らない「警告付き」の内容も作れる）。
 * Seals with containerBytes given directly (can also create "with warnings" content that would not pass sealing-side validation).
 * 例: UTF-8 として不正な本文 → 復元側は警告付きで生バイトを渡す（B-07）。
 * Example: contents that are invalid UTF-8 → the recovery side passes the raw bytes with a warning (B-07).
 */
export async function makeThtxsFixture(params: {
  entropyHex: string;
  saltHex: string;
  containerBytes: Uint8Array;
  /** 入金に使う UTXO（FakeEsplora に実在させるとき）。省略時は架空の UTXO */
  /** UTXO used for funding (when it should actually exist in FakeEsplora). A fictitious UTXO if omitted */
  fundingUtxo?: { txid: string; vout: number; value: number };
}): Promise<ThtxsFixture & { rawTxHex: string[] }> {
  const ent = hexToBytes(params.entropyHex);
  const salt = hexToBytes(params.saltHex);
  const sk = await deriveFundingKey(ent);
  const account = fundingKeyToAccount(sk, 'testnet4');
  const { key, nonce } = await deriveAead(ent, salt);
  const { ciphertextAndTag } = await encryptVault(params.containerBytes, key, nonce);
  const cells = packCells(ciphertextAndTag, salt);
  const built = buildSignedVaultChain({
    account,
    selectedUtxos: [{ ...(params.fundingUtxo ?? { txid: 'ab'.repeat(32), vout: 0, value: 200_000 }), confirmed: true }],
    cells,
    rateMilli: 1000,
  });
  return {
    words: entropy32ToWords24(ent),
    entropyHex: params.entropyHex,
    fundingSecretHex: bytesToHex(sk),
    thtxs: formatThtxs('testnet4', built.txids[0], built.rawTxHex),
    rootTxid: built.txids[0],
    rawTxHex: built.rawTxHex,
  };
}

/** FakeEsplora 上に封印を実在させる（入金 → 鎖の送信 → 承認）。24 単語だけの復元の試験用 */
/** Makes the seal actually exist on FakeEsplora (funding → sending the chain → confirmation). For testing recovery from the 24 words alone */
export async function sealIntoFake(
  fake: { fund(spkHex: string, value: number, confirmed?: boolean): { txid: string; vout: number }; fetch: typeof fetch; mine(n?: number): void },
  params: {
    entropyHex: string;
    saltHex: string;
    containerBytes: Uint8Array;
    /** 先頭から何件だけ送るか（書き込みが途中の封印を作る）。省略時は全件 */
    /** How many TXs to send from the start (to create an unfinished seal). All of them if omitted */
    sendCount?: number;
  }
) {
  const sk = await deriveFundingKey(hexToBytes(params.entropyHex));
  const account = fundingKeyToAccount(sk, 'testnet4');
  const value = 200_000;
  const pt = fake.fund(account.scriptPubKeyHex, value, true);
  const fx = await makeThtxsFixture({ ...params, fundingUtxo: { ...pt, value } });
  for (const hex of fx.rawTxHex.slice(0, params.sendCount)) {
    const r = await fake.fetch('https://fake.testnet4.local/api/tx', { method: 'POST', body: hex });
    if (!r.ok) throw new Error(`fake broadcast failed: ${r.status} ${await r.text()}`);
  }
  fake.mine(1);
  return fx;
}

export function textContainer(text: string): Uint8Array {
  return serializePlaintextContainer({
    contentType: ContentType.UTF8_TEXT,
    filename: '',
    payload: new TextEncoder().encode(text),
  });
}

/** content_type=UTF-8 だが本文が UTF-8 として不正（0xff 0xfe 0x41）。封印側の検証を迂回して作る */
/** content_type=UTF-8 but the contents are invalid UTF-8 (0xff 0xfe 0x41). Created by bypassing sealing-side validation */
export function invalidUtf8Container(): Uint8Array {
  return new Uint8Array([ContentType.UTF8_TEXT, 0, 0xff, 0xfe, 0x41]);
}
