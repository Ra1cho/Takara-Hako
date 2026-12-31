// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** 一般公開版（dist/takara-hako-public.html）のビルド検査。テスト用 UI の N-01・N-02・N-05 と同じ基準 */
/** Build checks for the public edition (dist/takara-hako-public.html). Same criteria as N-01, N-02 and N-05 for the test UI */
const root = resolve(__dirname, '../..');

function build(testBuild = false): string {
  execFileSync(process.execPath, ['scripts/build-single-html.mjs', '--public', ...(testBuild ? ['--test-build'] : [])], { cwd: root, stdio: 'pipe' });
  return readFileSync(resolve(root, testBuild ? 'dist/takara-hako-public.test.html' : 'dist/takara-hako-public.html'), 'utf-8');
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('一般公開版のビルド', () => {
  it('N-01 再現性（2 回ビルドして SHA-256 が一致）', () => {
    expect(sha(build())).toBe(sha(build()));
  }, 60_000);
  it('N-02 500 KB 以下', () => {
    expect(Buffer.byteLength(build())).toBeLessThanOrEqual(500 * 1024);
  }, 60_000);
  it('N-05 テスト専用識別子・regtest の選択肢が本番に含まれない（テストビルドには含まれる）', () => {
    const prod = build(false);
    for (const w of ['__TH_TEST__', 'deriveRawOverride', 'bcrt']) expect(prod.includes(w), w).toBe(false);
    expect(prod.includes('"regtest"') || prod.includes("'regtest'")).toBe(false);
    expect(build(true).includes('bcrt')).toBe(true);
    build(false);
  }, 60_000);
  it('CSP と外部リソースなし（既存と同じ方針）', () => {
    const html = build();
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('connect-src https: http://127.0.0.1:* http://localhost:*');
    expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)=["']https?:/i);
  }, 60_000);
});
