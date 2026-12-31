// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import { certificateRows, CERT_NOTES, jpegToA4Pdf, SealCertificate } from '../../src/ui/certificate';
import { friendlyError } from '../../src/ui/errors';
import { EsploraHttpError } from '../../src/network/esplora';

const CERT: SealCertificate = {
  network: 'testnet4',
  fundingAddress: 'tb1qexampleexampleexampleexampleexampleexa',
  rootTxid: 'a'.repeat(64),
  txids: ['a'.repeat(64), 'b'.repeat(64)],
  fundingInputs: [{ txid: 'c'.repeat(64), vout: 1, value: 5000 }],
  ciphertextBytes: 140,
  totalPaidFees: 400,
  reserveValue: 1664,
  rateMilli: 1500,
  issuedAt: new Date('2026-12-11T08:00:00Z'),
};

describe('封印証明書', () => {
  it('表に記録項目が入り、24 単語・本文の欄はない', () => {
    const rows = certificateRows(CERT);
    const m = new Map(rows);
    expect(m.get('ネットワーク')).toBe('testnet4');
    expect(m.get('入金アドレス')).toBe(CERT.fundingAddress);
    expect(m.get('Root TXID')).toBe(CERT.rootTxid);
    expect(m.get('TX 数')).toBe('2');
    expect(m.get('手数料率')).toBe('1.5 sat/vB');
    expect(m.get('支払った手数料の合計')).toBe('400 sats');
    expect(m.get('承認状況')).toContain('未確認');
    expect(rows.some(([k]) => /単語|本文|ファイル名/.test(k))).toBe(false);
    expect(CERT_NOTES.join('')).toContain('24 単語はこの証明書に書き込まず');
  });

  it('承認を確認した後はブロック高が入る', () => {
    const m = new Map(certificateRows({ ...CERT, confirmations: 6, firstBlockHeight: 100, tailBlockHeight: 101 }));
    expect(m.get('承認状況')).toContain('封印完了');
    expect(m.get('最初の承認ブロック高')).toBe('100');
    expect(m.get('最終 TX の承認ブロック高')).toBe('101');
  });

  it('JPEG を包んだ PDF の構造（xref の位置が各オブジェクトを指す）', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
    const pdf = jpegToA4Pdf(jpeg, 1240, 1754);
    const text = Buffer.from(pdf).toString('latin1');
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(text).toContain('/Width 1240 /Height 1754');
    expect(text).toContain(`/Length ${jpeg.length} >>`);
    const startxref = Number(/startxref\n(\d+)\n/.exec(text)![1]);
    expect(text.slice(startxref, startxref + 4)).toBe('xref');
    const entries = text.slice(startxref).split('\n').slice(3, 9);
    entries.forEach((e, i) => {
      const off = Number(e.slice(0, 10));
      expect(text.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    });
    // 同じ入力からは同じバイト列（作成日時を入れない）
    // The same input gives the same bytes (no creation date is included)
    expect(Buffer.from(jpegToA4Pdf(jpeg, 1240, 1754)).equals(Buffer.from(pdf))).toBe(true);
  });

  it('JPEG 以外は受け付けない', () => {
    expect(() => jpegToA4Pdf(new Uint8Array([1, 2, 3, 4]), 1, 1)).toThrow();
  });
});

describe('U-17 利用者向けのエラー文言', () => {
  it.each([
    [new EsploraHttpError('HTTP 429 from x', 429), '混み合っています'],
    [new EsploraHttpError('HTTP 503 from x', 503), 'HTTP 503'],
    [new TypeError('Failed to fetch'), '接続できませんでした'],
    [new Error('Expected exactly 24 words, got 23'), '入力は 23 単語'],
    [new Error('Word #5 ("abcx") is not in the BIP-39 English wordlist'), '5 番目の単語「abcx」'],
    [new Error('Mnemonic checksum mismatch; please check word order and spelling'), '順序とつづり'],
    [new Error('All selected funding UTXOs must have at least 1 confirmation'), '承認されていません'],
    [new Error('Selected UTXO sum 10 is less than totalRequired 20'), '入金額が足りません'],
    [new Error('Payload must be 1..1024 bytes'), '1〜1,024 バイト'],
    [new Error('Fee rate must be between 1 and 10000 sat/vB'), '1〜10,000 sat/vB'],
    [new Error('Recipient must be different from the funding address'), '入金アドレスと同じ'],
    [new Error('something unexpected'), '処理できませんでした（something unexpected）'],
  ])('%s', (e, expected) => {
    expect(friendlyError(e)).toContain(expected);
  });
});
