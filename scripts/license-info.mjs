// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
// ライセンスと名義の唯一の定義。変えるときはここを直して `npm run license:apply` を実行する
// The single definition of the license and copyright holder. To change them, edit this file and run `npm run license:apply`
export const LICENSE_ID = 'MIT';
export const COPYRIGHT = 'Copyright (c) 2026 Ra1cho';
export const HEADER_LINES = [`SPDX-License-Identifier: ${LICENSE_ID}`, COPYRIGHT];

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.`;

/**
 * 単一 HTML の末尾に入れる著作権表示。同梱する依存（すべて MIT）は、表示と許諾文を写しに含めることを求めている
 * Copyright notices placed at the end of the single HTML. The bundled dependencies (all MIT) require the notice and permission text in copies
 */
export const HTML_NOTICE = `<!--
Takara-Hako
${HEADER_LINES.join('\n')}

This file bundles the following third-party software, licensed under the MIT License:
  @noble/curves, @noble/hashes, @scure/base, @scure/btc-signer, micro-packed
    Copyright (c) 2022 Paul Miller (https://paulmillr.com)
  @scure/bip39
    Copyright (c) 2022 Patricio Palladino, Paul Miller (paulmillr.com)

The MIT License (MIT)

${MIT_TEXT}
-->
`;
