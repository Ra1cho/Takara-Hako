// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * regtest の bitcoind を起動・停止し、JSON-RPC を呼ぶ（テスト計画 v1.2 4.2・6.4）。
 * Starts and stops a regtest bitcoind and calls JSON-RPC (test plan v1.2 4.2 and 6.4).
 * バイナリは TH_BITCOIN_DIR（既定はホームの下の bitcoin）の `<版>/bitcoin-<版>/bin/bitcoind(.exe)` を使う。
 * The binary is `<version>/bitcoin-<version>/bin/bitcoind(.exe)` under TH_BITCOIN_DIR (default: bitcoin under the home directory).
 * データは一時フォルダに作り、stop() で消す。mainnet・testnet には一切つながない（-regtest、-listen=0、-connect=0）。
 * Data is created in a temporary folder and deleted by stop(). Never connects to mainnet or testnet (-regtest, -listen=0, -connect=0).
 */
import { spawn, ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

/** OS に空きポートを選ばせる（前回の実行の残りや並行実行とぶつからないように） */
/** Let the OS choose a free port (so as not to clash with leftovers from a previous run or parallel runs) */
function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => (a && typeof a !== 'string' ? res(a.port) : rej(new Error('no port'))));
    });
  });
}

export const BITCOIN_DIR = process.env.TH_BITCOIN_DIR ?? join(homedir(), 'bitcoin');

export interface NodeSpec {
  /** 記号（N-A など）と説明。実行台帳に残す */
  /** Symbol (N-A etc.) and description. Recorded in the run ledger */
  label: string;
  version: string;
  args: string[];
}

/** 手元にある版から、テスト計画 6.4 のマトリクスを組む（N-C の Core 31 は未リリースのため含めない） */
/** Builds the matrix of test plan 6.4 from the versions available locally (Core 31 for N-C is not included because it is unreleased) */
export function availableMatrix(): NodeSpec[] {
  const have = existsSync(BITCOIN_DIR) ? readdirSync(BITCOIN_DIR).filter((d) => /^\d+\.\d+$/.test(d)) : [];
  const latest = (major: number) =>
    have
      .filter((v) => v.startsWith(`${major}.`))
      .sort((a, b) => Number(b.split('.')[1]) - Number(a.split('.')[1]))[0];
  const out: NodeSpec[] = [];
  const v30 = latest(30);
  if (v30) {
    out.push({ label: 'N-A', version: v30, args: [] });
    out.push({ label: 'N-B', version: v30, args: ['-datacarriersize=83'] });
  }
  // N-C: クラスター mempool の版（31.x）。より新しい 32.x も、計画 8.3 に従い同じ扱いで追加する
  // N-C: cluster mempool versions (31.x). Newer 32.x versions are added the same way, per plan 8.3
  for (const major of [31, 32]) {
    const v = latest(major);
    if (v) out.push({ label: major === 31 ? 'N-C' : `N-C(${major})`, version: v, args: [] });
  }
  for (const major of [29, 28, 27]) {
    const v = latest(major);
    if (v) out.push({ label: `N-D(${major})`, version: v, args: [] });
  }
  const only = process.env.TH_NODES?.split(',').map((s) => s.trim());
  return only ? out.filter((n) => only.includes(n.label) || only.includes(n.version)) : out;
}

export function bitcoindPath(version: string): string {
  const exe = process.platform === 'win32' ? 'bitcoind.exe' : 'bitcoind';
  return join(BITCOIN_DIR, version, `bitcoin-${version}`, 'bin', exe);
}

export class RegtestNode {
  readonly datadir: string;
  rpcPort = 0;
  private proc: ChildProcess | null = null;
  private stderr = '';
  private readonly auth = 'Basic ' + Buffer.from('th:th').toString('base64');

  constructor(readonly spec: NodeSpec, extraArgs: string[] = []) {
    this.datadir = mkdtempSync(join(tmpdir(), `th-regtest-${spec.version}-`));
    this.extraArgs = extraArgs;
  }
  private extraArgs: string[];

  get args(): string[] {
    return [
      '-regtest',
      `-datadir=${this.datadir}`,
      `-rpcport=${this.rpcPort}`,
      '-rpcuser=th',
      '-rpcpassword=th',
      '-rpcbind=127.0.0.1',
      '-rpcallowip=127.0.0.1',
      '-server=1',
      '-listen=0',
      '-connect=0',
      '-dnsseed=0',
      '-fixedseeds=0',
      '-acceptnonstdtxn=0',
      '-fallbackfee=0.0001',
      '-txindex=0',
      '-printtoconsole=0',
      ...this.spec.args,
      ...this.extraArgs,
    ];
  }

  async start(): Promise<void> {
    if (!this.rpcPort) this.rpcPort = await freePort();
    this.proc = spawn(bitcoindPath(this.spec.version), this.args, { stdio: ['ignore', 'ignore', 'pipe'] });
    this.proc.stderr!.on('data', (b) => (this.stderr += String(b)));
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        await this.rpc('getblockchaininfo');
        return;
      } catch (e) {
        if (this.proc.exitCode !== null) throw new Error(`bitcoind exited: ${this.stderr}`);
        if (Date.now() > deadline) throw new Error(`bitcoind did not start: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  }

  /** 停止して、追加の引数で再起動する（データは残す） */
  /** Stop and restart with extra arguments (data is kept) */
  async restart(extraArgs: string[]): Promise<void> {
    await this.shutdown();
    this.extraArgs = extraArgs;
    await this.start();
    if (this.walletReady) await this.rpc('loadwallet', ['miner']);
  }

  private async shutdown(): Promise<void> {
    if (!this.proc) return;
    const p = this.proc;
    const exited = new Promise<void>((r) => (p.exitCode !== null ? r() : p.once('exit', () => r())));
    try {
      await this.rpc('stop');
    } catch {
      p.kill();
    }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 30_000))]);
    if (p.exitCode === null) p.kill();
    this.proc = null;
  }

  async stop(): Promise<void> {
    await this.shutdown();
    for (let i = 0; i < 10; i++) {
      try {
        rmSync(this.datadir, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  async rpc<T = any>(method: string, params: unknown[] = [], wallet?: string): Promise<T> {
    const url = `http://127.0.0.1:${this.rpcPort}/` + (wallet ? `wallet/${wallet}` : '');
    const resp = await fetch(url, {
      method: 'POST',
      headers: { authorization: this.auth, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '1.0', id: method, method, params }),
    });
    const text = await resp.text();
    let body: { result: T; error: { code: number; message: string } | null };
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`RPC ${method}: HTTP ${resp.status} ${text.slice(0, 200)}`);
    }
    if (body.error) throw new RpcError(method, body.error.code, body.error.message);
    return body.result;
  }

  // ---------------------------------------------------------------- 便利関数
  // ---------------------------------------------------------------- Utility functions

  private walletReady = false;
  private minerAddr = '';

  /** 採掘用ウォレットを作り、101 ブロック掘って使える残高を作る */
  /** Create a mining wallet and mine 101 blocks to get a spendable balance */
  async ensureWallet(): Promise<void> {
    if (this.walletReady) return;
    await this.rpc('createwallet', ['miner']);
    this.minerAddr = await this.rpc('getnewaddress', [], 'miner');
    await this.rpc('generatetoaddress', [101, this.minerAddr]);
    this.walletReady = true;
  }

  async mine(n = 1): Promise<string[]> {
    await this.ensureWallet();
    return this.rpc('generatetoaddress', [n, this.minerAddr]);
  }

  /** ウォレットから address へ送金して、その UTXO を返す。confirm なら 1 ブロック掘る */
  /** Send from the wallet to address and return that UTXO. If confirm, mine 1 block */
  async fund(address: string, sats: number, confirm = true): Promise<{ txid: string; vout: number; value: number }> {
    await this.ensureWallet();
    const txid: string = await this.rpc('sendtoaddress', [address, sats / 1e8], 'miner');
    const tx = await this.rpc('getrawtransaction', [txid, true]);
    const vout = tx.vout.findIndex((o: any) => o.scriptPubKey.address === address && Math.round(o.value * 1e8) === sats);
    if (confirm) await this.mine(1);
    return { txid, vout, value: sats };
  }

  async height(): Promise<number> {
    return this.rpc('getblockcount');
  }
}

export class RpcError extends Error {
  constructor(readonly method: string, readonly code: number, readonly rpcMessage: string) {
    super(`RPC ${method} error ${code}: ${rpcMessage}`);
  }
}

/** 文字列 BTC 値を sats に（浮動小数の誤差を丸める） */
/** String BTC value to sats (rounding off floating-point error) */
export function btcToSats(v: number): number {
  return Math.round(v * 1e8);
}
