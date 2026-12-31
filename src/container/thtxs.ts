// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/** 署名済み生 TX 一覧のバックアップ形式（DRAFT 7.3 5.1 手順 7 / 11.6）。1 行 1 hex、`#` はコメント */
/** Backup format for the list of signed raw TXs (DRAFT 7.3 5.1 step 7 / 11.6). One hex per line; `#` starts a comment */
export function formatThtxs(network: string, rootTxid: string, rawTxHex: string[]): string {
  const lines = [
    '# takara-hako thtxs v1',
    `# network=${network}`,
    `# root_txid=${rootTxid}`,
    `# tx_count=${rawTxHex.length}`,
    ...rawTxHex.map((h) => h.toLowerCase()),
  ];
  return lines.join('\n') + '\n';
}

/**
 * 読み込み。`# key=value` のコメントは「ヒント」として返す。
 * Reading. `# key=value` comments are returned as "hints".
 * ヒントは信頼せず、UI の既定値にのみ使う（検証は V1・V2 と AEAD が行う）。
 * Hints are not trusted and are used only as UI defaults (validation is done by V1, V2 and AEAD).
 */
export function parseThtxs(text: string): {
  hints: Record<string, string>;
  rawTxHex: string[];
} {
  const hints: Record<string, string> = {};
  const rawTxHex: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.replace(/^\uFEFF/, '').trim();
    if (t === '') continue;
    if (t.startsWith('#')) {
      const m = /^#\s*([a-z_]+)=(.*)$/.exec(t);
      if (m) hints[m[1]] = m[2].trim();
      continue;
    }
    if (t.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(t)) {
      throw new Error('Invalid raw transaction line in .thtxs.txt');
    }
    rawTxHex.push(t.toLowerCase());
  }
  return { hints, rawTxHex };
}
