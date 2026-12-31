// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import {
  ChainTx,
  OfflineRawTx,
  bytesToHex,
  checkDataTx,
  checkHeaderTx,
  checkHeaderTxOffline,
  hexToBytes,
  offlineToChainTx,
} from '../../src/chain/verify';
import { buildOpReturnScript, packCells } from '../../src/container/packer';
import {
  entropy32ToWords24,
  normalizeMnemonicInput,
  words24ToEntropy32,
} from '../../src/crypto/mnemonic';
import { deriveFundingKey } from '../../src/crypto/vault';
import { fundingKeyToAccount, p2wpkhSpkFromPubkeyHex } from '../../src/chain/tx_builder';
import {
  assertNetworkAllowList,
  assertTestAddress,
  assertTestEndpointUrl,
} from '../harness/guards/networkGuard';

const FUNDING_SPK = '0014' + '11'.repeat(20);
const OTHER_SPK = '0014' + '22'.repeat(20);
const PREV_TXID = 'aa'.repeat(32);

function validHeaderOpHex(): string {
  const cells = packCells(new Uint8Array(100).fill(5), new Uint8Array(16).fill(3));
  return bytesToHex(buildOpReturnScript(cells[0]));
}

function validDataOpHex(index = 1, payloadLen = 44): string {
  const cell = new Uint8Array(4 + payloadLen);
  cell[0] = 0x54;
  cell[1] = 0x48;
  cell[2] = 0x02;
  cell[3] = index;
  return bytesToHex(buildOpReturnScript(cell));
}

describe('U-10 V1・V2 検証規則（各条件を 1 つずつ破る）', () => {
  const baseHeaderTx = (): ChainTx => ({
    txid: 'bb'.repeat(32),
    vin: [{ txid: PREV_TXID, vout: 0, prevoutScriptPubKeyHex: FUNDING_SPK }],
    vout: [{ scriptPubKeyHex: validHeaderOpHex() }, { scriptPubKeyHex: FUNDING_SPK }],
  });

  it('正常な V1 は通過する', () => {
    expect(checkHeaderTx(baseHeaderTx(), FUNDING_SPK)).not.toBeNull();
  });

  it('V1 の各条件違反はすべて null', () => {
    // vin が 0 個
    // 0 vins
    const t0 = baseHeaderTx();
    t0.vin = [];
    expect(checkHeaderTx(t0, FUNDING_SPK)).toBeNull();

    // vin が 21 個（上限 20 超過）
    // 21 vins (exceeds the limit of 20)
    const t21 = baseHeaderTx();
    t21.vin = Array.from({ length: 21 }, (_, i) => ({
      txid: PREV_TXID,
      vout: i,
      prevoutScriptPubKeyHex: FUNDING_SPK,
    }));
    expect(checkHeaderTx(t21, FUNDING_SPK)).toBeNull();

    // 入力アドレス違い
    // Wrong input address
    const tIn = baseHeaderTx();
    tIn.vin[0].prevoutScriptPubKeyHex = OTHER_SPK;
    expect(checkHeaderTx(tIn, FUNDING_SPK)).toBeNull();

    // vout が 3 個
    // 3 vouts
    const tVout3 = baseHeaderTx();
    tVout3.vout.push({ scriptPubKeyHex: FUNDING_SPK });
    expect(checkHeaderTx(tVout3, FUNDING_SPK)).toBeNull();

    // out1 が別アドレス
    // out1 goes to another address
    const tOut1 = baseHeaderTx();
    tOut1.vout[1].scriptPubKeyHex = OTHER_SPK;
    expect(checkHeaderTx(tOut1, FUNDING_SPK)).toBeNull();

    // OP_RETURN の形が不正（非最小プッシュ）
    // Invalid OP_RETURN form (non-minimal push)
    const tNonMin = baseHeaderTx();
    const shortCell = packCells(new Uint8Array(20).fill(1), new Uint8Array(16))[0];
    tNonMin.vout[0].scriptPubKeyHex = '6a4c' + shortCell.length.toString(16).padStart(2, '0') + bytesToHex(shortCell);
    expect(checkHeaderTx(tNonMin, FUNDING_SPK)).toBeNull();

    // reserved != 0
    const tRes = baseHeaderTx();
    const resCell = packCells(new Uint8Array(100).fill(5), new Uint8Array(16).fill(3))[0];
    resCell[7] = 1;
    tRes.vout[0].scriptPubKeyHex = bytesToHex(buildOpReturnScript(resCell));
    expect(checkHeaderTx(tRes, FUNDING_SPK)).toBeNull();

    // ct_len 不整合
    // ct_len mismatch
    const tCt = baseHeaderTx();
    const ctCell = packCells(new Uint8Array(20).fill(5), new Uint8Array(16).fill(3))[0];
    ctCell[4] = 21; // セル長 44 と不一致
                    // Does not match the cell length of 44
    tCt.vout[0].scriptPubKeyHex = bytesToHex(buildOpReturnScript(ctCell));
    expect(checkHeaderTx(tCt, FUNDING_SPK)).toBeNull();
  });

  const baseDataTx = (): ChainTx => ({
    txid: 'cc'.repeat(32),
    vin: [{ txid: PREV_TXID, vout: 1, prevoutScriptPubKeyHex: FUNDING_SPK }],
    vout: [{ scriptPubKeyHex: validDataOpHex(1, 44) }, { scriptPubKeyHex: FUNDING_SPK }],
  });

  it('正常な V2 は通過する', () => {
    expect(checkDataTx(baseDataTx(), PREV_TXID, FUNDING_SPK, 1, 44)).not.toBeNull();
  });

  it('V2 の各条件違反はすべて null', () => {
    // vin 2 個
    // 2 vins
    const tVin2 = baseDataTx();
    tVin2.vin.push({ txid: PREV_TXID, vout: 0, prevoutScriptPubKeyHex: FUNDING_SPK });
    expect(checkDataTx(tVin2, PREV_TXID, FUNDING_SPK, 1, 44)).toBeNull();

    // 直前 TXID 不一致
    // Previous TXID mismatch
    expect(checkDataTx(baseDataTx(), 'dd'.repeat(32), FUNDING_SPK, 1, 44)).toBeNull();

    // vout 番号が 1 以外
    // vout number other than 1
    const tVout0 = baseDataTx();
    tVout0.vin[0].vout = 0;
    expect(checkDataTx(tVout0, PREV_TXID, FUNDING_SPK, 1, 44)).toBeNull();

    // prevout アドレス不一致
    // prevout address mismatch
    const tPrev = baseDataTx();
    tPrev.vin[0].prevoutScriptPubKeyHex = OTHER_SPK;
    expect(checkDataTx(tPrev, PREV_TXID, FUNDING_SPK, 1, 44)).toBeNull();

    // out1 アドレス不一致
    // out1 address mismatch
    const tOut1 = baseDataTx();
    tOut1.vout[1].scriptPubKeyHex = OTHER_SPK;
    expect(checkDataTx(tOut1, PREV_TXID, FUNDING_SPK, 1, 44)).toBeNull();

    // index 不一致
    // index mismatch
    expect(checkDataTx(baseDataTx(), PREV_TXID, FUNDING_SPK, 2, 44)).toBeNull();

    // ペイロード長不一致
    // Payload length mismatch
    expect(checkDataTx(baseDataTx(), PREV_TXID, FUNDING_SPK, 1, 43)).toBeNull();
  });
});

describe('U-11 checkHeaderTxOffline と offlineToChainTx', () => {
  it('V1-offline の正常系と各異常系', () => {
    const sk = new Uint8Array(32).fill(9);
    const acc = fundingKeyToAccount(sk, 'testnet4');
    const pubHex = bytesToHex(acc.pubkey33);

    const mkTx = (): OfflineRawTx => ({
      txid: 'bb'.repeat(32),
      vin: [{ txid: PREV_TXID, vout: 0, scriptSigHex: '', witnessHex: ['3044', pubHex] }],
      vout: [{ scriptPubKeyHex: validHeaderOpHex() }, { scriptPubKeyHex: acc.scriptPubKeyHex }],
    });

    expect(checkHeaderTxOffline(mkTx(), acc.scriptPubKeyHex, p2wpkhSpkFromPubkeyHex)).not.toBeNull();

    // scriptSig が空でない
    // scriptSig is not empty
    const badSig = mkTx();
    badSig.vin[0].scriptSigHex = '00';
    expect(checkHeaderTxOffline(badSig, acc.scriptPubKeyHex, p2wpkhSpkFromPubkeyHex)).toBeNull();

    // witness 要素数が 2 以外
    // Number of witness elements other than 2
    const badWit = mkTx();
    badWit.vin[0].witnessHex = ['3044'];
    expect(checkHeaderTxOffline(badWit, acc.scriptPubKeyHex, p2wpkhSpkFromPubkeyHex)).toBeNull();

    // 公開鍵長が 33B 以外
    // Public key length other than 33B
    const badLen = mkTx();
    badLen.vin[0].witnessHex = ['3044', '02'.repeat(32)];
    expect(checkHeaderTxOffline(badLen, acc.scriptPubKeyHex, p2wpkhSpkFromPubkeyHex)).toBeNull();

    // HASH160 不一致（別鍵の公開鍵）
    // HASH160 mismatch (public key of another key)
    const otherAcc = fundingKeyToAccount(new Uint8Array(32).fill(10), 'testnet4');
    const badPub = mkTx();
    badPub.vin[0].witnessHex = ['3044', bytesToHex(otherAcc.pubkey33)];
    expect(checkHeaderTxOffline(badPub, acc.scriptPubKeyHex, p2wpkhSpkFromPubkeyHex)).toBeNull();
  });

  it('offlineToChainTx: 親ありは変換、親なしは null', () => {
    const parent: OfflineRawTx = {
      txid: PREV_TXID,
      vin: [],
      vout: [{ scriptPubKeyHex: validHeaderOpHex() }, { scriptPubKeyHex: FUNDING_SPK }],
    };
    const child: OfflineRawTx = {
      txid: 'cc'.repeat(32),
      vin: [{ txid: PREV_TXID, vout: 1, scriptSigHex: '', witnessHex: [] }],
      vout: [{ scriptPubKeyHex: validDataOpHex() }, { scriptPubKeyHex: FUNDING_SPK }],
    };
    const map = new Map<string, OfflineRawTx>([[PREV_TXID, parent]]);
    const converted = offlineToChainTx(child, map);
    expect(converted?.vin[0].prevoutScriptPubKeyHex).toBe(FUNDING_SPK);
    expect(offlineToChainTx(child, new Map())).toBeNull();
  });
});

describe('U-12 BIP-39 公式ベクタ・正規化・チェックサム', () => {
  it('公式 256bit テストベクタ（00..00 と ff..ff）が往復一致', () => {
    const zWords = entropy32ToWords24(new Uint8Array(32));
    expect(zWords).toBe('abandon '.repeat(23) + 'art');
    expect(words24ToEntropy32(zWords)).toEqual(new Uint8Array(32));

    const fWords = entropy32ToWords24(new Uint8Array(32).fill(0xff));
    expect(fWords).toBe('zoo '.repeat(23) + 'vote');
    expect(words24ToEntropy32(fWords)).toEqual(new Uint8Array(32).fill(0xff));
  });

  it('大文字・余分な空白の正規化を受け付け、23語・未知語・チェックサム不一致を拒否', () => {
    const valid = '  ABANDON   ' + 'abandon '.repeat(22) + 'ART\n';
    expect(normalizeMnemonicInput(valid)).toBe('abandon '.repeat(23) + 'art');
    expect(words24ToEntropy32(valid)).toEqual(new Uint8Array(32));
    expect(() => words24ToEntropy32('abandon '.repeat(23).trim())).toThrow(/24 words/);
    expect(() => words24ToEntropy32('notaword ' + 'abandon '.repeat(22) + 'art')).toThrow(/wordlist/);
    // 24 語目だけ変える（100% チェックサム不一致）
    // Change only the 24th word (100% checksum mismatch)
    expect(() => words24ToEntropy32('abandon '.repeat(23) + 'zoo')).toThrow(/checksum/i);
  });
});

describe('U-13 deriveFundingKey の範囲検査（0, n, n+1）', () => {
  const dummyEnt = new Uint8Array(32).fill(1);
  const N_HEX = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141';
  const N_PLUS_1_HEX = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364142';

  it('0, n, n+1 は例外を投げる', async () => {
    await expect(deriveFundingKey(dummyEnt, () => new Uint8Array(32))).rejects.toThrow(/out of range/);
    await expect(deriveFundingKey(dummyEnt, () => hexToBytes(N_HEX))).rejects.toThrow(/out of range/);
    await expect(deriveFundingKey(dummyEnt, () => hexToBytes(N_PLUS_1_HEX))).rejects.toThrow(/out of range/);
  });
});

describe('テストハーネス ネットワーク・URL 許可リストガード（4.4）', () => {
  it('アドレスホワイトリスト: tb1 / bcrt1 のみ許可、bc1 / 1... / 3... は拒否', () => {
    expect(() => assertTestAddress('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).not.toThrow();
    expect(() => assertTestAddress('bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080')).not.toThrow();
    expect(() => assertTestAddress('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')).toThrow();
    expect(() => assertTestAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toThrow();
    expect(() => assertTestAddress('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toThrow();
  });

  it('URL 許可リスト: testnet4/signet/localhost/*.local のみ許可、mainnet は拒否', () => {
    expect(() => assertTestEndpointUrl('https://mempool.space/testnet4/api/tx')).not.toThrow();
    expect(() => assertTestEndpointUrl('https://mempool.space/signet/api/tx')).not.toThrow();
    expect(() => assertTestEndpointUrl('http://127.0.0.1:3002/tx')).not.toThrow();
    expect(() => assertTestEndpointUrl('https://fake.testnet4.local/api/tx')).not.toThrow();
    expect(() => assertTestEndpointUrl('https://mempool.space/api/tx')).toThrow();
    expect(() => assertTestEndpointUrl('https://blockstream.info/api/tx')).toThrow();
    expect(() => assertTestEndpointUrl('https://evil.example.com/api/tx')).toThrow();
  });

  it('TH_NETWORK_ALLOW に mainnet が含まれていたら起動拒否', () => {
    expect(() => assertNetworkAllowList('regtest,testnet4,signet')).not.toThrow();
    expect(() => assertNetworkAllowList('mainnet,testnet4')).toThrow(/mainnet is forbidden/);
  });
});
