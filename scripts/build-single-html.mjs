// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HTML_NOTICE } from './license-info.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const testBuild = process.argv.includes('--test-build');
// --public: 一般公開版の画面（src/ui-public）。エンジン等のモジュールはテスト用 UI と共用する
// --public: the public edition UI (src/ui-public). Engine and other modules are shared with the test UI
const publicApp = process.argv.includes('--public');
const uiDir = publicApp ? 'src/ui-public' : 'src/ui';
const outDir = resolve(root, 'dist');
mkdirSync(outDir, { recursive: true });

const result = await build({
  entryPoints: [resolve(root, uiDir, 'app.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  define: { __TH_TEST__: testBuild ? 'true' : 'false' },
  logLevel: 'error',
  // 再現可能ビルド: タイムスタンプ等の非決定要素を埋め込まない
  // Reproducible build: do not embed non-deterministic elements such as timestamps
  metafile: false,
});

let js = result.outputFiles[0].text;
// </script> による HTML 破壊を防ぐ
// Prevent </script> from breaking the HTML
js = js.replace(/<\/script/gi, '<\\/script');

// 接続先はユーザーが追加・変更できる（DRAFT 7.4 4.5）。アプリが実際に通信するのは
// Endpoints can be added or changed by the user (DRAFT 7.4 4.5). The app only actually talks to
// 設定された Esplora のみで、https:// とローカルの http://localhost / 127.0.0.1 に限って許可する
// the configured Esplora, and only https:// and local http://localhost / 127.0.0.1 are allowed
// （parseCustomEndpoints の検証と一致させる）。
// (kept consistent with the validation in parseCustomEndpoints).
const connectSrc = 'https: http://127.0.0.1:* http://localhost:*';
void testBuild;
const csp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ${connectSrc}; img-src data:; base-uri 'none'; form-action 'none'`;

const tpl = readFileSync(resolve(root, uiDir, 'index.template.html'), 'utf-8');
// 配布する HTML に、宝箱と同梱ライブラリの著作権表示を入れる
// Include the copyright notices of Takara-Hako and the bundled libraries in the distributed HTML
const html = `${tpl.replace('__CSP__', () => csp).replace('__BUNDLE__', () => js).trimEnd()}\n${HTML_NOTICE}`;

const base = publicApp ? 'takara-hako-public' : 'takara-hako';
const name = testBuild ? `${base}.test.html` : `${base}.html`;
writeFileSync(resolve(outDir, name), html, 'utf-8');
const sha = createHash('sha256').update(html).digest('hex');
console.log(`${name}  ${Buffer.byteLength(html)} bytes  sha256=${sha}`);
