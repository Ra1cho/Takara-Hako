// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
export type TestNetworkName = 'regtest' | 'signet' | 'testnet4';

const ALLOWED_TEST_ADDR_RE = /^(tb1|bcrt1)[ac-hj-np-z02-9]+$/i;

// 許可リスト方式。既定以外は TH_ALLOWED_ENDPOINTS（カンマ区切りの URL 接頭辞）で明示的に追加する。
// Allowlist approach. Anything beyond the defaults is added explicitly with TH_ALLOWED_ENDPOINTS (comma-separated URL prefixes).
const DEFAULT_ALLOWED_ENDPOINT_PREFIXES = [
  'https://mempool.space/testnet4/api',
  'https://mempool.space/signet/api',
  'http://127.0.0.1',
  'http://localhost',
];
const ALLOWED_ENDPOINT_HOST_RE = /^https?:\/\/[a-z0-9.-]+\.local(:\d+)?(\/|$)/i;

/** ホワイトリスト方式のテスト用アドレス検査（tb1 / bcrt1 以外はすべて即拒否） */
/** Allowlist-based test address check (anything other than tb1 / bcrt1 is rejected immediately) */
export function assertTestAddress(addr: string): void {
  if (!ALLOWED_TEST_ADDR_RE.test(addr)) {
    throw new Error(`Non-test address refused by test harness: ${addr}`);
  }
}

/** 許可リスト外の接続先（mainnet を含む）を送信前に遮断するガード */
/** Guard that blocks endpoints outside the allowlist (including mainnet) before sending */
export function assertTestEndpointUrl(url: string, extraAllowed: string[] = []): void {
  const prefixes = [...DEFAULT_ALLOWED_ENDPOINT_PREFIXES, ...extraAllowed];
  const ok =
    prefixes.some((p) => url === p || url.startsWith(p + '/') || url.startsWith(p + ':')) ||
    ALLOWED_ENDPOINT_HOST_RE.test(url);
  if (!ok) throw new Error(`Endpoint not in allowlist, refused by test harness: ${url}`);
}

/** TH_NETWORK_ALLOW を検査する。mainnet が含まれていたら起動拒否 */
/** Checks TH_NETWORK_ALLOW. Refuses to start if it contains mainnet */
export function assertNetworkAllowList(env: string | undefined = process.env.TH_NETWORK_ALLOW): string[] {
  const list = (env ?? 'regtest,testnet4,signet')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.includes('mainnet')) {
    throw new Error('mainnet is forbidden in TH_NETWORK_ALLOW for the test harness');
  }
  return list;
}

/** fetch をラップして、許可リスト外 URL への送信を事前に遮断する */
/** Wraps fetch to block requests to URLs outside the allowlist in advance */
export function guardedFetch(inner: typeof fetch, extraAllowed: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    assertTestEndpointUrl(url, extraAllowed);
    return inner(input, init);
  }) as typeof fetch;
}

/**
 * T-13（テスト計画 v1.3 4.4・6.6）: mainnet の公開 Esplora を「読み取りだけ」でプローブするための専用ガード。
 * T-13 (test plan v1.3 4.4 and 6.6): dedicated guard for probing the public mainnet Esplora "read-only".
 * 許可するのは、次の接頭辞への GET（と HEAD）だけ。POST（/tx への送信を含む）・それ以外のメソッド・それ以外の URL は、
 * Only GET (and HEAD) to the following prefixes are allowed. POST (including sending to /tx), other methods and other URLs
 * 送信する前に例外で遮断する。資金・秘密情報は使わない。
 * are blocked with an exception before sending. No funds or secrets are used.
 */
export const MAINNET_READONLY_PREFIXES = ['https://mempool.space/api', 'https://blockstream.info/api'] as const;

export function assertMainnetReadOnly(url: string, method: string | undefined): void {
  const m = (method ?? 'GET').toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') throw new Error(`Only GET is allowed for the mainnet read-only probe (refused ${m} ${url})`);
  if (!MAINNET_READONLY_PREFIXES.some((p) => url === p || url.startsWith(p + '/'))) {
    throw new Error(`Endpoint not in the mainnet read-only allowlist: ${url}`);
  }
  if (/\/tx\/?$/.test(new URL(url).pathname)) throw new Error(`Broadcast endpoint refused: ${url}`);
}

export function mainnetReadOnlyFetch(inner: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET');
    assertMainnetReadOnly(url, method);
    return inner(input, init);
  }) as typeof fetch;
}
