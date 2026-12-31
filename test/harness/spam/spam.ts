// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { FakeEsplora } from '../backend/FakeEsplora';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '../../../src/chain/verify';
import { buildOpReturnScript } from '../../../src/container/packer';

/** ファンディングアドレスへ確認済みダスト TX を count 件送る（履歴を膨らませる） */
/** Send count confirmed dust TXs to the funding address (to bloat the history) */
export function dustHistory(fake: FakeEsplora, fundingSpkHex: string, count: number, confirmed = true): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const other = bytesToHex(sha256(new TextEncoder().encode(`spammer:${i}`)));
    const id = fake.injectSyntheticTx({
      inputs: [{ spkHex: '0014' + other.slice(0, 40), value: 10_000 }],
      outputs: [{ spkHex: fundingSpkHex, value: 294 + (i % 7) }],
      confirmed,
      tag: `dust-${i}`,
    });
    ids.push(id);
  }
  return ids;
}

/**
 * 検証規則 V1 の各条件を 1 つずつ破る偽ヘッダー TX を注入する（F-02）。
 * Injects fake header TXs that each break one condition of validation rule V1 (F-02).
 * validHeaderCell は正しいヘッダーセル（コピーして一部だけ破る）。
 * validHeaderCell is a correct header cell (copied and partially broken).
 */
export function injectFakeHeaders(
  fake: FakeEsplora,
  fundingSpkHex: string,
  validHeaderCell: Uint8Array
): string[] {
  const otherSpk = '0014' + 'ab'.repeat(20);
  const ids: string[] = [];
  const op = (cell: Uint8Array) => bytesToHex(buildOpReturnScript(cell));

  // 1. 他アドレスの入力
  // 1. Input from another address
  ids.push(
    fake.injectSyntheticTx({
      inputs: [{ spkHex: otherSpk, value: 50_000 }],
      outputs: [{ spkHex: op(validHeaderCell), value: 0 }, { spkHex: fundingSpkHex, value: 40_000 }],
      tag: 'fake-hdr-other-input',
    })
  );
  // 2. out1 が別アドレス
  // 2. out1 goes to another address
  ids.push(
    fake.injectSyntheticTx({
      inputs: [{ spkHex: fundingSpkHex, value: 50_000 }],
      outputs: [{ spkHex: op(validHeaderCell), value: 0 }, { spkHex: otherSpk, value: 40_000 }],
      tag: 'fake-hdr-out1-other',
    })
  );
  // 3. vout が 3 個
  // 3. 3 vouts
  ids.push(
    fake.injectSyntheticTx({
      inputs: [{ spkHex: fundingSpkHex, value: 50_000 }],
      outputs: [
        { spkHex: op(validHeaderCell), value: 0 },
        { spkHex: fundingSpkHex, value: 40_000 },
        { spkHex: fundingSpkHex, value: 400 },
      ],
      tag: 'fake-hdr-3vout',
    })
  );
  // 4. reserved != 0
  const badReserved = validHeaderCell.slice();
  badReserved[6] = 1;
  ids.push(
    fake.injectSyntheticTx({
      inputs: [{ spkHex: fundingSpkHex, value: 50_000 }],
      outputs: [{ spkHex: op(badReserved), value: 0 }, { spkHex: fundingSpkHex, value: 40_000 }],
      tag: 'fake-hdr-reserved',
    })
  );
  // 5. ct_len 不整合（セル長と合わない）
  // 5. ct_len mismatch (does not match the cell length)
  const badLen = validHeaderCell.slice();
  badLen[4] = (badLen[4] + 1) & 0xff;
  ids.push(
    fake.injectSyntheticTx({
      inputs: [{ spkHex: fundingSpkHex, value: 50_000 }],
      outputs: [{ spkHex: op(badLen), value: 0 }, { spkHex: fundingSpkHex, value: 40_000 }],
      tag: 'fake-hdr-ctlen',
    })
  );
  return ids;
}
