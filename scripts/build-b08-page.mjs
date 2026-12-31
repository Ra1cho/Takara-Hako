// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
// B-08 の手動版: 任意のブラウザで開くだけで、V-01 ベクタと HKDF ゼロ salt の一致を表示する単一 HTML を作る。
// Manual version of B-08: builds a single HTML that, just by opening it in any browser, shows whether the V-01 vectors and HKDF zero salt match.
// Playwright のエンジンが動かない環境（このPCの Firefox など）で、実ブラウザの WebCrypto を確かめるため。
// For checking the real browser's WebCrypto in environments where Playwright's engine does not run (such as Firefox on this PC).
// 出力: dist/b08-vectors.html（通信なし）
// Output: dist/b08-vectors.html (no network access)
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const data = readFileSync(resolve(root, 'test/vectors/boundary_vectors_v1.json'), 'utf-8');
const r = await build({
  entryPoints: [resolve(root, 'test/e2e/browser_vectors_entry.ts')],
  bundle: true, write: false, format: 'iife', target: 'es2022',
  define: { __TH_TEST__: 'true' }, logLevel: 'error',
});
const runner = `
(async () => {
  const out = document.getElementById('out'); const sum = document.getElementById('sum');
  const data = JSON.parse(document.getElementById('data').textContent);
  let pass = 0, fail = 0; const lines = [];
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    ok ? pass++ : fail++;
    if (!ok) lines.push('NG ' + name + '\\n  want ' + JSON.stringify(want) + '\\n  got  ' + JSON.stringify(got));
  };
  try {
    for (const h of data.hkdf_zero_salt_vectors) check('HKDF ' + h.ikm_hex.slice(0, 8), await __thB08.webCryptoHkdf(h.ikm_hex), h.okm_hex);
    for (const v of data.vectors) {
      const got = await __thB08.computeVector(v);
      for (const [k, want] of Object.entries(v.expected)) check(v.id + '.' + k, got[k], want);
    }
  } catch (e) { fail++; lines.push('例外: ' + (e && e.stack || e)); }
  sum.textContent = (fail === 0 ? '合格' : '不合格') + '（一致 ' + pass + ' 件、不一致 ' + fail + ' 件）';
  sum.style.color = fail === 0 ? '#060' : '#b00';
  out.textContent = navigator.userAgent + '\\n\\n' + lines.join('\\n');
})();`;
const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>B-08 ベクタ照合（試験用）</title></head><body style="font-family:sans-serif">
<h1>B-08 ベクタ照合（試験用・通信なし）</h1><p id="sum" style="font-size:1.6em">計算中…</p><pre id="out"></pre>
<script type="application/json" id="data">${data.replace(/</g, '\\u003c')}</script>
<script>${r.outputFiles[0].text}</script><script>${runner}</script></body></html>`;
writeFileSync(resolve(root, 'dist/b08-vectors.html'), html);
console.log('dist/b08-vectors.html', html.length, 'bytes');
