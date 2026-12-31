// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
// 全ソースコードの先頭に、ライセンスと名義のコメントを入れる／確かめる
// Add or check the license and copyright comment at the top of every source file
//   node scripts/license-headers.mjs          入れる・差し替える / add or replace
//   node scripts/license-headers.mjs --check  確かめるだけ / check only
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join, relative, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HEADER_LINES } from './license-info.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const SKIP = new Set(['node_modules', 'dist', '.git', '.claude', 'Notebook', 'test-results', 'playwright-report', 'data', 'coverage', 'release', '.venv', '__pycache__']);
const wrap = {
  '.ts': (l) => `// ${l}`,
  '.mjs': (l) => `// ${l}`,
  '.py': (l) => `# ${l}`,
  '.html': (l) => `<!-- ${l} -->`,
};
const OLD = /^(?:\/\/|#|<!--) (?:SPDX-License-Identifier: |Copyright \(c\) ).*\n/;

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (wrap[extname(e.name)]) yield p;
  }
}

let bad = 0;
let count = 0;
for (const f of walk(root)) {
  count++;
  const src = readFileSync(f, 'utf-8');
  // shebang と DOCTYPE は 1 行目に残す
  // Keep a shebang or DOCTYPE on the first line
  const first = /^(?:#!.*|<!DOCTYPE[^>]*>)\n/i.exec(src)?.[0] ?? '';
  let rest = src.slice(first.length);
  while (OLD.test(rest)) rest = rest.replace(OLD, '');
  const out = first + HEADER_LINES.map(wrap[extname(f)]).join('\n') + '\n' + rest;
  if (out === src) continue;
  bad++;
  console.log(`${check ? 'NG' : 'updated'} ${relative(root, f)}`);
  if (!check) writeFileSync(f, out, 'utf-8');
}
console.log(`${count} files, ${bad} ${check ? 'without the current header' : 'updated'}`);
if (check && bad) process.exit(1);
