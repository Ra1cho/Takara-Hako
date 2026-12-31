// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 最小限の QR コード生成器（バイトモード・誤り訂正レベル M・バージョン 1〜10）。
 * Minimal QR code generator (byte mode, error correction level M, versions 1–10).
 * 入金先アドレスの表示（DRAFT 7.3 5.1 手順 4）専用。外部ライブラリを同梱しないための自前実装で、
 * Only for displaying the funding address (DRAFT 7.3 5.1 step 4). An in-house implementation to avoid bundling an external library,
 * ISO/IEC 18004 の手順（RS 符号・インターリーブ・8 種のマスクとペナルティ評価）に従う。
 * following the procedures in ISO/IEC 18004 (RS codes, interleaving, the 8 masks and penalty evaluation).
 * 正しさは、独立実装（Python の segno）の行列との一致でテストする（test/unit/qr.test.ts）。
 * Correctness is tested by matching the matrices from an independent implementation (Python's segno) (test/unit/qr.test.ts).
 */

const ECC_PER_BLOCK_M = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26]; // v1..v10
const NUM_BLOCKS_M = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const FORMAT_BITS_M = 0; // L=1, M=0, Q=3, H=2
export const QR_MAX_VERSION = 10;

function numRawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;
  }
  return result;
}

function numDataCodewords(ver: number): number {
  return Math.floor(numRawDataModules(ver) / 8) - ECC_PER_BLOCK_M[ver - 1] * NUM_BLOCKS_M[ver - 1];
}

function alignmentPositions(ver: number): number[] {
  if (ver === 1) return [];
  const size = ver * 4 + 17;
  const numAlign = Math.floor(ver / 7) + 2;
  const step = Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
  return result;
}

// ---- GF(256) と Reed-Solomon ----
// ---- GF(256) and Reed-Solomon ----
function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const result = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ (result.shift() as number);
    result.push(0);
    divisor.forEach((coef, i) => (result[i] ^= gfMul(coef, factor)));
  }
  return result;
}

function addEccAndInterleave(data: number[], ver: number): number[] {
  const numBlocks = NUM_BLOCKS_M[ver - 1];
  const blockEccLen = ECC_PER_BLOCK_M[ver - 1];
  const rawCodewords = Math.floor(numRawDataModules(ver) / 8);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);
  const blocks: number[][] = [];
  const divisor = rsDivisor(blockEccLen);
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = data.slice(k, k + shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1));
    k += dat.length;
    const ecc = rsRemainder(dat, divisor);
    if (i < numShortBlocks) dat.push(0);
    blocks.push(dat.concat(ecc));
  }
  const result: number[] = [];
  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) result.push(block[i]);
    });
  }
  return result;
}

// ---- 行列の構築 ----
// ---- Building the matrix ----
class Matrix {
  readonly size: number;
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];
  constructor(readonly version: number) {
    this.size = version * 4 + 17;
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.isFunction = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }
  set(x: number, y: number, dark: boolean) {
    this.modules[y][x] = dark;
    this.isFunction[y][x] = true;
  }
}

function drawFinder(m: Matrix, x: number, y: number) {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      const xx = x + dx;
      const yy = y + dy;
      if (xx >= 0 && xx < m.size && yy >= 0 && yy < m.size) m.set(xx, yy, dist !== 2 && dist !== 4);
    }
  }
}

function drawAlignment(m: Matrix, x: number, y: number) {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) m.set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
}

function drawFormatBits(m: Matrix, mask: number) {
  const data = (FORMAT_BITS_M << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = (i: number) => ((bits >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i++) m.set(8, i, bit(i));
  m.set(8, 7, bit(6));
  m.set(8, 8, bit(7));
  m.set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) m.set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) m.set(m.size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) m.set(8, m.size - 15 + i, bit(i));
  m.set(8, m.size - 8, true); // 常に黒のモジュール
                              // Module that is always dark
}

function drawVersion(m: Matrix) {
  if (m.version < 7) return;
  let rem = m.version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  const bits = (m.version << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) !== 0;
    const a = m.size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    m.set(a, b, dark);
    m.set(b, a, dark);
  }
}

function drawFunctionPatterns(m: Matrix) {
  for (let i = 0; i < m.size; i++) {
    m.set(6, i, i % 2 === 0);
    m.set(i, 6, i % 2 === 0);
  }
  drawFinder(m, 3, 3);
  drawFinder(m, m.size - 4, 3);
  drawFinder(m, 3, m.size - 4);
  const pos = alignmentPositions(m.version);
  const n = pos.length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (!((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0))) {
        drawAlignment(m, pos[i], pos[j]);
      }
    }
  }
  drawFormatBits(m, 0); // 仮置き（マスク決定後に上書き）
                        // Placeholder (overwritten after the mask is chosen)
  drawVersion(m);
}

function drawCodewords(m: Matrix, data: number[]) {
  let i = 0;
  for (let right = m.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < m.size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? m.size - 1 - vert : vert;
        if (!m.isFunction[y][x] && i < data.length * 8) {
          m.modules[y][x] = ((data[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
          i++;
        }
      }
    }
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: throw new Error('bad mask');
  }
}

function applyMask(m: Matrix, mask: number) {
  for (let y = 0; y < m.size; y++) {
    for (let x = 0; x < m.size; x++) {
      if (!m.isFunction[y][x] && maskBit(mask, x, y)) m.modules[y][x] = !m.modules[y][x];
    }
  }
}

function penaltyScore(m: Matrix): number {
  const size = m.size;
  const mod = m.modules;
  let result = 0;
  const finderLike = (run: boolean[]) => {
    // 1:1:3:1:1 のパターン（前後 4 モジュールの白を伴う）を数える
    // Count 1:1:3:1:1 patterns (with 4 light modules before or after)
    let count = 0;
    const s = run.map((b) => (b ? '1' : '0')).join('');
    const re = /(?=(00001011101|10111010000))/g;
    while (re.exec(s)) {
      count++;
      re.lastIndex++;
    }
    return count;
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < size; a++) {
      const line: boolean[] = [];
      for (let b = 0; b < size; b++) line.push(pass === 0 ? mod[a][b] : mod[b][a]);
      // 規則 1: 同色の連続 5 以上
      // Rule 1: runs of 5 or more of the same color
      let runColor = line[0];
      let runLen = 1;
      for (let b = 1; b <= size; b++) {
        if (b < size && line[b] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) result += 3 + (runLen - 5);
          if (b < size) {
            runColor = line[b];
            runLen = 1;
          }
        }
      }
      // 規則 3: ファインダー類似パターン（周囲の静穏域を白として扱う）
      // Rule 3: finder-like patterns (the surrounding quiet zone is treated as light)
      const padded = [false, false, false, false, ...line, false, false, false, false];
      result += finderLike(padded) * 40;
    }
  }
  // 規則 2: 2x2 の同色ブロック
  // Rule 2: 2x2 blocks of the same color
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = mod[y][x];
      if (c === mod[y][x + 1] && c === mod[y + 1][x] && c === mod[y + 1][x + 1]) result += 3;
    }
  }
  // 規則 4: 黒の比率
  // Rule 4: proportion of dark modules
  let dark = 0;
  for (const row of mod) for (const c of row) if (c) dark++;
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  result += k * 10;
  return result;
}

export interface QrCode {
  version: number;
  mask: number;
  size: number;
  modules: boolean[][];
}

/** UTF-8 テキストを QR コード（誤り訂正 M）にする。forceMask はテスト用 */
/** Turns UTF-8 text into a QR code (error correction M). forceMask is for tests */
export function encodeQr(text: string, forceMask?: number): QrCode {
  const bytes = new TextEncoder().encode(text);
  let ver = 1;
  for (; ver <= QR_MAX_VERSION; ver++) {
    const countBits = ver <= 9 ? 8 : 16;
    if (4 + countBits + bytes.length * 8 <= numDataCodewords(ver) * 8) break;
  }
  if (ver > QR_MAX_VERSION) throw new Error('Text too long for QR (version 1-10)');

  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  push(0x4, 4); // バイトモード
                // Byte mode
  push(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capacity = numDataCodewords(ver) * 8;
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }

  const m = new Matrix(ver);
  drawFunctionPatterns(m);
  drawCodewords(m, addEccAndInterleave(data, ver));

  let mask = forceMask ?? -1;
  if (mask < 0) {
    let best = Infinity;
    for (let i = 0; i < 8; i++) {
      applyMask(m, i);
      drawFormatBits(m, i);
      const p = penaltyScore(m);
      if (p < best) {
        best = p;
        mask = i;
      }
      applyMask(m, i); // 元に戻す（XOR）
                       // Undo (XOR)
    }
  }
  applyMask(m, mask);
  drawFormatBits(m, mask);
  return { version: ver, mask, size: m.size, modules: m.modules };
}
