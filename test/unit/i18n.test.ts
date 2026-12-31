// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 一般公開版の英語対応（DRAFT 8.3 7.9、9 章 17）の単体試験。
 * Unit tests for English support in the public edition (DRAFT 8.3 7.9, chapter 9 item 17).
 * - テンプレートの鍵と英語の文言の一覧が過不足なく対応すること
 * - The template keys and the list of English text correspond exactly
 * - 英語の文言に日本語が残っていないこと、装飾はテンプレートと同じものだけであること
 * - No Japanese remains in the English text, and only the same markup as the template is used
 * - 初期言語の判定
 * - Initial language detection
 * - エラー文（A5）・24 単語の印刷・封印証明書の英語
 * - English for error messages (A5), the 24-word printout and the seal certificate
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EN_TEMPLATE } from '../../src/ui-public/i18n-en';
import { detectLang } from '../../src/ui-public/i18n';
import { friendlyError, friendlyErrorMsg } from '../../src/ui/errors';
import { PRINT_WORDS_NOTES } from '../../src/ui/shared';
import { certificateRows, CERT_NOTES, CERT_NOTES_EN, SealCertificate } from '../../src/ui/certificate';
import { EsploraHttpError } from '../../src/network/esplora';

const JP = /[぀-ヿ一-鿿！-｠]/;
const TEMPLATE = readFileSync(resolve(__dirname, '../../src/ui-public/index.template.html'), 'utf-8');

function templateKeys(): { key: string; kind: string; ja: string }[] {
  const out: { key: string; kind: string; ja: string }[] = [];
  const re = /<(\w+)([^>]*?)\sdata-i18n(-html|-ph|-aria)?="([^"]+)"([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(TEMPLATE))) {
    const kind = m[3] ?? '';
    let ja = '';
    if (kind === '-ph') ja = /placeholder="([^"]*)"/.exec(m[0])![1];
    else if (kind === '-aria') ja = /aria-label="([^"]*)"/.exec(m[0])![1];
    else {
      const end = TEMPLATE.indexOf(`</${m[1]}>`, re.lastIndex);
      ja = TEMPLATE.slice(re.lastIndex, end);
    }
    out.push({ key: m[4], kind, ja });
  }
  return out;
}

const tags = (html: string) => [...html.matchAll(/<\/?([a-z]+)(?:\s+class="([^"]*)")?\s*>/g)].map((m) => `${m[1]}.${m[2] ?? ''}`).sort();

describe('英語の文言の一覧（テンプレート）', () => {
  const keys = templateKeys();

  it('テンプレートの鍵と英語の一覧が過不足なく対応し、鍵は重複しない', () => {
    const k = keys.map((x) => x.key);
    expect(new Set(k).size).toBe(k.length);
    expect([...k].sort()).toEqual(Object.keys(EN_TEMPLATE).sort());
    expect(k.length).toBeGreaterThan(100);
  });

  it('英語の文言に日本語が残っていない。空の文言はない', () => {
    for (const [k, v] of Object.entries(EN_TEMPLATE)) {
      expect(JP.test(v), `${k}: ${v}`).toBe(false);
      expect(v.trim().length, k).toBeGreaterThan(0);
    }
  });

  it('data-i18n-html の英語は、日本語と同じ装飾（タグと class）だけを使う。ほかの鍵は装飾を持たない', () => {
    for (const { key, kind, ja } of keys) {
      if (kind === '-html') expect(tags(EN_TEMPLATE[key]), key).toEqual(tags(ja));
      else expect(EN_TEMPLATE[key], key).not.toMatch(/<[a-z/]/i);
    }
  });

  it('テンプレートで日本語が残るのは、鍵を付けた要素と、スクリプトが書き換える要素だけ', () => {
    const body = TEMPLATE.slice(TEMPLATE.indexOf('<body'));
    const scriptOwned = [
      'seal-bytes', 'retype-count', 'fund-title', 'fund-amount-label', 'fund-address-label', 'btn-copy-address',
      'btn-show-words', 'bc-sub', 'btn-broadcast', 'conf-count', 'rec-searching-text', 'btn-lang',
    ];
    let rest = body.replace(/<(\w+)[^>]*\sdata-i18n(?:-html)?="[^"]+"[^>]*>[\s\S]*?<\/\1>/g, '');
    rest = rest.replace(/(placeholder|aria-label)="[^"]*"(?=[^>]*data-i18n-(?:ph|aria))/g, '');
    rest = rest.replace(/<!--[\s\S]*?-->/g, '');
    for (const id of scriptOwned) rest = rest.replace(new RegExp(`<(\\w+)[^>]*id="${id}"[^>]*>[\\s\\S]*?</\\1>`), '');
    const left = rest.split('\n').filter((l) => JP.test(l.replace(/[　]/g, '')));
    expect(left).toEqual([]);
  });
});

describe('初期言語の判定', () => {
  it('?lang= と #lang= が最優先', () => {
    expect(detectLang('?lang=en', '', ['ja-JP'])).toBe('en');
    expect(detectLang('?x=1&lang=ja', '', ['en-US'])).toBe('ja');
    expect(detectLang('', '#lang=ja', ['en-US'])).toBe('ja');
    expect(detectLang('?lang=EN', '', ['ja'])).toBe('en');
  });
  it('なければブラウザの言語を先頭から見る。日本語でも英語でもなければ英語', () => {
    expect(detectLang('', '', ['ja-JP', 'en-US'])).toBe('ja');
    expect(detectLang('', '', ['ja'])).toBe('ja');
    expect(detectLang('', '', ['en-GB', 'ja'])).toBe('en');
    expect(detectLang('', '', ['fr-FR', 'ja-JP'])).toBe('ja');
    expect(detectLang('', '', ['fr-FR', 'de'])).toBe('en');
    expect(detectLang('', '', [])).toBe('en');
    expect(detectLang('?lang=de', '', ['jav'])).toBe('en'); // 未対応の値と、ja で始まる別の言語（ジャワ語）
                                                            // Unsupported values, and another language starting with ja (Javanese)
  });
});

describe('エラー文（A5）の英語', () => {
  const cases: unknown[] = [
    new EsploraHttpError('HTTP 429', 429),
    new EsploraHttpError('HTTP 503', 503),
    new Error('Failed to fetch'),
    new Error('24 words are required'),
    new Error('Expected exactly 24 words, got 23'),
    new Error('Word #3 ("zzz") is not in the BIP-39 English wordlist'),
    new Error('BIP-39 checksum mismatch'),
    new Error('Invalid fee rate: x'),
    new Error('UTXO must have at least 1 confirmation'),
    new Error('Insufficient funds'),
    new Error('Payload must be 1..1024 bytes'),
    new Error('Filename exceeds 32 bytes'),
    new Error('Filename contains a forbidden character'),
    new Error('Invalid endpoint URL: ftp://x'),
    new Error('Recipient must be different from the funding address'),
    new Error('No confirmed UTXO worth sweeping'),
    new Error('Output below dust threshold'),
    new Error('Invalid address'),
    new Error('No raw transactions'),
    new Error('something unexpected'),
  ];
  it('どの例外も、英語では日本語を含まない案内になり、日本語は従来どおり', () => {
    for (const e of cases) {
      const m = friendlyErrorMsg(e);
      expect(JP.test(m.en), m.en).toBe(false);
      expect(m.en.length).toBeGreaterThan(10);
      expect(friendlyError(e)).toBe(m.ja);
      expect(JP.test(m.ja), m.ja).toBe(true);
    }
  });
  it('単語表にない単語は、英語でもその単語と番号を示す', () => {
    expect(friendlyErrorMsg(new Error('Word #3 ("zzz") is not in the BIP-39 English wordlist')).en).toBe(
      'Word 3 ("zzz") is not in the word list. Please check the spelling.'
    );
  });
});

describe('24 単語の印刷と封印証明書の英語', () => {
  it('印刷の注意書きは日英とも 2 つで、英語に日本語が残っていない', () => {
    expect(PRINT_WORDS_NOTES.ja).toHaveLength(2);
    expect(PRINT_WORDS_NOTES.en).toHaveLength(2);
    for (const t of PRINT_WORDS_NOTES.en) expect(JP.test(t)).toBe(false);
  });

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
  it('証明書の表は日英で同じ項目・同じ値（ラベルと承認状況の説明だけが違う）。24 単語・本文の欄はない', () => {
    for (const extra of [{}, { confirmations: 3 }, { confirmations: 6, firstBlockHeight: 100, tailBlockHeight: 101 }]) {
      const ja = certificateRows({ ...CERT, ...extra }, 'ja');
      const en = certificateRows({ ...CERT, ...extra }, 'en');
      expect(en).toHaveLength(ja.length);
      en.forEach(([k, v], i) => {
        expect(JP.test(k) || JP.test(v), `${k}: ${v}`).toBe(false);
        if (!/Confirmation status|Ciphertext size/.test(k)) expect(v).toBe(ja[i][1]);
      });
      expect(en.some(([k]) => /\bwords?\b|\btext\b|file name/i.test(k))).toBe(false);
    }
    expect(new Map(certificateRows(CERT, 'en')).get('Deposit address')).toBe(CERT.fundingAddress);
    expect(certificateRows(CERT)).toEqual(certificateRows(CERT, 'ja')); // 既定は日本語（テスト用 UI）
                                                                        // The default is Japanese (test UI)
  });
  it('証明書の注意書きは日英で同じ数で、英語に日本語が残っていない', () => {
    expect(CERT_NOTES_EN).toHaveLength(CERT_NOTES.length);
    for (const t of CERT_NOTES_EN) expect(JP.test(t)).toBe(false);
  });
});
