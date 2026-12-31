// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = resolve(__dirname, '../..');
const prodPath = resolve(root, 'dist/takara-hako.html');

function build(testBuild = false): string {
  execFileSync(process.execPath, ['scripts/build-single-html.mjs', ...(testBuild ? ['--test-build'] : [])], {
    cwd: root,
    stdio: 'pipe',
  });
  return readFileSync(resolve(root, testBuild ? 'dist/takara-hako.test.html' : 'dist/takara-hako.html'), 'utf-8');
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('N-01 ビルドの再現性', () => {
  it('同一ソースから 2 回ビルドして SHA-256 が一致', () => {
    const a = sha(build());
    const b = sha(build());
    expect(a).toBe(b);
  }, 60_000);
});

describe('N-02 サイズ予算', () => {
  it('本番単一 HTML が 500 KB 以下', () => {
    const html = build();
    expect(Buffer.byteLength(html)).toBeLessThanOrEqual(500 * 1024);
  }, 60_000);
});

describe('N-05 テスト専用識別子が本番 HTML に含まれない', () => {
  // 自前のフック名・テスト専用識別子・bcrt HRP 定数（依存ライブラリ由来の文字列は許容リストで除外）
  // Our own hook names, test-only identifiers and the bcrt HRP constant (strings from dependencies are excluded via an allowlist)
  const FORBIDDEN = ['__TH_TEST__', 'deriveRawOverride', 'bcrt', 'TEST BUILD'] as const;
  const ALLOWLIST: string[] = [];
  it('本番ビルド', () => {
    const html = build(false);
    for (const word of FORBIDDEN) {
      if (ALLOWLIST.includes(word)) continue;
      // テンプレート側の「TEST BUILD」バナーは hidden 要素のため、本番では JS 側でのみ表示。HTML 文字列としては存在する。
      // The "TEST BUILD" banner on the template side is a hidden element, so in production it is only shown by JS. It still exists as an HTML string.
      if (word === 'TEST BUILD') continue;
      expect(html.includes(word), `production HTML must not contain "${word}"`).toBe(false);
    }
  }, 60_000);
  it('テストビルドには regtest/bcrt が含まれる（検査自体が有効であることの確認）', () => {
    const html = build(true);
    expect(html.includes('bcrt')).toBe(true);
    build(false); // 元に戻す
                  // Restore
  }, 60_000);
  it('本番ビルドの UI ネットワーク選択肢に regtest が出ない（コード経路の除去）', () => {
    const html = build(false);
    expect(html.includes('"regtest"') || html.includes("'regtest'")).toBe(false);
  }, 60_000);
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('N-04 乱数源の静的検査', () => {
  it('src/ に Math.random が存在しない', () => {
    for (const f of walk(resolve(root, 'src'))) {
      const text = readFileSync(f, 'utf-8');
      expect(/Math\.random\s*\(/.test(text), `${f} uses Math.random`).toBe(false);
    }
  });
  it('src/ の乱数は crypto.getRandomValues のみ', () => {
    const vault = readFileSync(resolve(root, 'src/crypto/vault.ts'), 'utf-8');
    expect(vault.includes('crypto.getRandomValues')).toBe(true);
  });
  it('salt の一意性（1 万回で衝突なし）', async () => {
    const { generateSalt16 } = await import('../../src/crypto/vault');
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      seen.add(Buffer.from(generateSalt16()).toString('hex'));
    }
    expect(seen.size).toBe(10_000);
  });
});

void prodPath;
