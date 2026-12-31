// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/** T-13 の前提（テスト計画 v1.3 4.4）: mainnet の読み取りプローブは GET だけ。POST /tx は送信前に遮断する */
/** Premise of T-13 (test plan v1.3 4.4): the mainnet read-only probe is GET only. POST /tx is blocked before sending */
import { describe, it, expect, vi } from 'vitest';
import { assertMainnetReadOnly, mainnetReadOnlyFetch } from '../harness/guards/networkGuard';

describe('T-13 mainnet 読み取りプローブのガード', () => {
  it('許可するのは 2 つの接続先への GET だけ', () => {
    expect(() => assertMainnetReadOnly('https://mempool.space/api/v1/fees/recommended', 'GET')).not.toThrow();
    expect(() => assertMainnetReadOnly('https://blockstream.info/api/fee-estimates', undefined)).not.toThrow();
    expect(() => assertMainnetReadOnly('https://mempool.space/api/tx', 'POST')).toThrow(/Only GET/);
    expect(() => assertMainnetReadOnly('https://mempool.space/api/tx', 'GET')).toThrow(/Broadcast/);
    expect(() => assertMainnetReadOnly('https://blockstream.info/api/tx', 'PUT')).toThrow(/Only GET/);
    expect(() => assertMainnetReadOnly('https://mempool.space/testnet4/api/blocks/tip/height', 'GET')).toThrow(/allowlist/);
    expect(() => assertMainnetReadOnly('https://evil.example/api', 'GET')).toThrow(/allowlist/);
    expect(() => assertMainnetReadOnly('https://mempool.space.evil.example/api', 'GET')).toThrow(/allowlist/);
  });
  it('fetch のラッパーは、遮断する要求を下の fetch に渡さない', async () => {
    const inner = vi.fn(async () => new Response('ok'));
    const f = mainnetReadOnlyFetch(inner as unknown as typeof fetch);
    await expect(f('https://mempool.space/api/tx', { method: 'POST', body: '00' })).rejects.toThrow(/Only GET/);
    await expect(f(new Request('https://blockstream.info/api/tx', { method: 'POST', body: '00' }))).rejects.toThrow(/Only GET/);
    expect(inner).not.toHaveBeenCalled();
    await f('https://mempool.space/api/blocks/tip/height');
    expect(inner).toHaveBeenCalledTimes(1);
  });
});
