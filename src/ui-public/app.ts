// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 宝箱 一般公開版の画面（試作。仕様検討メモ public-ui-spec-20261211）。
 * Takara-Hako public edition UI (prototype; design notes public-ui-spec-20261211).
 * エンジン・暗号・ネットワーク・証明書・印刷はテスト用 UI（src/ui）と同じモジュールを使い、
 * The engine, crypto, network, certificate and printing use the same modules as the test UI (src/ui),
 * 見せ方（6 段階のステージ表示）と言葉だけを一般向けにする。
 * and only the presentation (a 6-stage progress display) and the wording are made for general users.
 */
import { ContentType, VaultNetwork } from '../types/container';
import { normalizeMnemonicInput, words24ToEntropy32 } from '../crypto/mnemonic';
import { EsploraClient, resolveEndpoints } from '../network/esplora';
import {
  prepareSealSession,
  broadcastOrResumeRawTxs,
  getChainConfirmationStatus,
  resumeFromThtxsText,
  PreparedSealSession,
} from '../engine/sealer';
import { parseThtxs } from '../container/thtxs';
import { decodeBitcoinRawTx } from '../chain/tx_builder';
import { recoverByWordsAcrossNetworks, VaultRecoveryItem } from '../engine/recoverer';
import { AddressUtxo, parseRateMilli, ReservePreset, reserveForPreset, totalFees } from '../chain/cost';
import { serializePlaintextContainer, txCountForCtLen } from '../container/packer';
import { accountFromWords, planAndSendSweep, planCpfp, sendCpfp, CpfpPlan, SweepRisk } from '../engine/maintenance';
import { readFormatId } from '../crypto/format_id';
import { certificatePdf, SealCertificate } from '../ui/certificate';
import { friendlyErrorMsg } from '../ui/errors';
import { download, printWords, renderQr, satsToBtcString } from '../ui/shared';
import { cat, detectLang, getLang, L, Msg, onLangChange, S, setLang, setText } from './i18n';

declare const __TH_TEST__: boolean;

// ------------------------------------------------------------------ 定数
// ------------------------------------------------------------------ Constants

/**
 * テスト用コイン（testnet4）の配布サイト。第三者が運営しており、止まったり条件が変わったりする。
 * Faucet sites for test coins (testnet4). They are run by third parties and may stop or change their terms.
 * 一覧はここ 1 か所にまとめる。公開版を出すたびに、各サイトが動いているか確かめること（2026-12-11 時点）。
 * Keep the list in this one place. Each time the public edition is released, check that each site is working (as of 2026-12-11).
 */
export const TESTNET4_FAUCETS: { name: Msg; url: string; note: Msg }[] = [
  // faucet.testnet4.dev は 2026-12-11 の確認で駐車ドメイン（ParkLogic）になっていたため外した
  // faucet.testnet4.dev was removed because it had become a parked domain (ParkLogic) when checked on 2026-12-11
  { name: L('coinfaucet.eu（testnet4）', 'coinfaucet.eu (testnet4)'), url: 'https://coinfaucet.eu/en/btc-testnet4/', note: L('登録不要', 'no sign-up') },
  {
    name: L('Eternity Bits の testnet4 faucet', 'Eternity Bits testnet4 faucet'),
    url: 'https://eternitybits.com/faucet/',
    note: L('登録不要・1 アドレスにつき 1 日 1 回', 'no sign-up; once a day per address'),
  },
  { name: L('mempool.space の testnet4 faucet', 'mempool.space testnet4 faucet'), url: 'https://mempool.space/testnet4/faucet', note: L('ログインが必要', 'login required') },
];

/** 入金の確認・承認数の確認の間隔（自動で進めるためのポーリング） */
/** Interval for checking funding and confirmation counts (polling so that things move forward automatically) */
const POLL_FUND_MS = 15_000;
const POLL_CONF_MS = 30_000;
/**
 * お試し（本番以外）で手数料の相場を取れなかったときの値（milli-sat/vB）。
 * Value used when the market fee rate cannot be fetched in trial mode (non-real) (milli-sat/vB).
 * 本番では使わず、詳しい設定での手入力を求める（4.5。DRAFT 8.1 での判断）
 * Not used on the real network, where manual entry in the advanced settings is required instead (4.5; decided in DRAFT 8.1)
 */
const FALLBACK_RATE_MILLI = 2_000;
/** 本番で相場を取れなかったときの案内（手入力を求めて先へ進めない） */
/** Guidance when the market fee rate cannot be fetched on the real network (asks for manual entry and does not proceed) */
const MAINNET_RATE_NEEDED = L(
  '手数料の相場を取得できませんでした。本番では、相場が分からないまま金額を決めません。',
  'Could not get the market fee rate. On Real, the amount is not set without knowing the market rate. '
);

/** 利用者向けの文言をそのまま出すエラー */
/** Errors whose messages are shown to the user as is */
class UiMessageError extends Error {
  constructor(readonly msg: Msg) {
    super(msg.ja);
  }
}
const uiError = (e: unknown): Msg => (e instanceof UiMessageError ? e.msg : friendlyErrorMsg(e));
const fe = friendlyErrorMsg;

interface StageDef {
  name: Msg;
  t: Msg;
  kind: 'work' | 'wait';
  /** 残り目安の計算に使う中央値（分） */
  /** Median (minutes) used to estimate the remaining time */
  mid: number;
}
const SEAL_STAGES: StageDef[] = [
  { name: L('中身を入れる', 'Enter contents'), t: L('2〜5分', '2–5 min'), kind: 'work', mid: 4 },
  { name: L('24単語を書く', 'Write 24 words'), t: L('10〜20分', '10–20 min'), kind: 'work', mid: 15 },
  { name: L('入金する', 'Deposit'), t: L('15〜40分', '15–40 min'), kind: 'work', mid: 25 },
  { name: L('書き込む', 'Write'), t: L('2〜5分', '2–5 min'), kind: 'work', mid: 4 },
  { name: L('確定を待つ', 'Wait to finalize'), t: L('約60分', '60 min'), kind: 'wait', mid: 60 },
  { name: L('完了', 'Done'), t: L('5分〜', '5+ min'), kind: 'work', mid: 5 },
];
const OPEN_STAGES: StageDef[] = [
  { name: L('24単語を入れる', 'Enter 24 words'), t: L('2〜5分', '2–5 min'), kind: 'work', mid: 4 },
  { name: L('探す', 'Search'), t: L('数秒〜数分', 'seconds to minutes'), kind: 'wait', mid: 1 },
  { name: L('中身を確認', 'Check contents'), t: L('1分', '1 min'), kind: 'work', mid: 1 },
];

// ------------------------------------------------------------------ 小道具
// ------------------------------------------------------------------ Helpers

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const inputVal = (id: string) => $<HTMLInputElement>(id).value;

function networksForUi(): VaultNetwork[] {
  const base: VaultNetwork[] = ['mainnet', 'testnet4', 'signet'];
  if (typeof __TH_TEST__ !== 'undefined' && __TH_TEST__) base.push('regtest');
  return base;
}

/** 画面に出すネットワーク名（mainnet・testnet4 は一般向けの言葉にする） */
/** Network name shown in the UI (mainnet and testnet4 use plain-language names) */
function netName(n: VaultNetwork): Msg {
  if (n === 'mainnet') return L('本番（ビットコイン）', 'Real (Bitcoin)');
  if (n === 'testnet4') return L('お試し（テスト用ネットワーク）', 'Practice (test network)');
  return L(n, n);
}
const isMain = (n: VaultNetwork) => n === 'mainnet';
const unit = (n: VaultNetwork) => (isMain(n) ? 'BTC' : 'tBTC');
const fmtSats = (v: number) => `${v.toLocaleString('en-US')} sats`;
const fmtSatsBtc = (v: number, n: VaultNetwork): Msg =>
  L(`${fmtSats(v)}（${satsToBtcString(v)} ${unit(n)}）`, `${fmtSats(v)} (${satsToBtcString(v)} ${unit(n)})`);

/**
 * 接続先が混み合っている（HTTP 429）ために待っているときの短い表示（5.2.1 手順 3）。
 * Short message shown while waiting because the endpoint is busy (HTTP 429) (5.2.1 step 3).
 * 一般向けには数字や理由を出さない（DRAFT 8.10）。
 * For general users, no numbers or reasons are shown (DRAFT 8.10).
 */
const BUSY_WAIT = L('混み合っているため、少し待っています…', 'The server is busy, so waiting a moment…');

/** onBusy は、HTTP 429 で待つたびに呼ばれる（待っていることを画面に出すため） */
/** onBusy is called each time we wait because of HTTP 429 (to show in the UI that we are waiting) */
function makeClient(network: VaultNetwork, prefix: 'seal' | 'rec' | 'help', onBusy?: () => void): EsploraClient {
  const custom = inputVal(`${prefix}-endpoint`);
  const includeDefaults = $<HTMLInputElement>(`${prefix}-endpoint-defaults`).checked;
  return new EsploraClient({
    baseUrls: resolveEndpoints(network, custom, includeDefaults),
    onRetry: onBusy ? (info) => info.status === 429 && onBusy() : undefined,
  });
}

function setMsg(el: HTMLElement, msg: Msg | string, kind: 'info' | 'ok' | 'warn' | 'err' = 'info') {
  setText(el, msg);
  el.className = `msg ${S(msg) ? kind : ''}`;
}

/** スピナー付きの状態表示（空文字で消す） */
/** Status display with a spinner (an empty string clears it) */
function setSpin(el: HTMLElement, msg: Msg | string) {
  el.textContent = '';
  if (!S(msg)) return;
  const s = document.createElement('span');
  s.className = 'spin';
  const t = document.createElement('span');
  setText(t, msg);
  el.append(s, t);
}

/** 非同期ボタンの共通処理（A3: 処理中はボタンを無効にして二度押しを防ぐ） */
/** Common handling for async buttons (A3: disables the button while working to prevent double clicks) */
function onAsync(id: string, fn: () => Promise<void>, enabledAfter?: () => boolean) {
  const b = $<HTMLButtonElement>(id);
  b.addEventListener('click', async () => {
    if (b.getAttribute('aria-busy') === 'true') return;
    b.setAttribute('aria-busy', 'true');
    b.disabled = true;
    try {
      await fn();
    } finally {
      b.removeAttribute('aria-busy');
      b.disabled = enabledAfter ? !enabledAfter() : false;
    }
  });
}

function formatRemain(min: number): Msg {
  if (min < 5) return L('あと少し', 'almost done');
  const m = Math.round(min / 5) * 5;
  if (m < 60) return L(`約 ${m} 分`, `about ${m} min`);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? L(`約 ${h} 時間 ${r} 分`, `about ${h} h ${r} min`) : L(`約 ${h} 時間`, `about ${h} h`);
}

/** 24 個の入力欄を作る。1 つ目（どこでも）に 24 単語をまとめて貼り付けると、順に振り分ける */
/** Creates 24 input fields. Pasting all 24 words into the first one (or any one) distributes them in order */
function buildWordGrid(container: HTMLElement, idPrefix: string, onChange: () => void): HTMLInputElement[] {
  container.textContent = '';
  const inputs: HTMLInputElement[] = [];
  for (let i = 0; i < 24; i++) {
    const label = document.createElement('label');
    const num = document.createElement('span');
    num.textContent = String(i + 1);
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.id = `${idPrefix}-${i + 1}`;
    inp.autocomplete = 'off';
    inp.spellcheck = false;
    inp.setAttribute('autocapitalize', 'off');
    inp.setAttribute('aria-label', S(L(`${i + 1} 番目の単語`, `Word ${i + 1}`)));
    inp.addEventListener('input', onChange);
    inp.addEventListener('paste', (ev) => {
      const text = ev.clipboardData?.getData('text') ?? '';
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length < 2) return;
      ev.preventDefault();
      for (let k = 0; k < parts.length && i + k < 24; k++) inputs[i + k].value = parts[k];
      onChange();
    });
    label.append(num, inp);
    container.appendChild(label);
    inputs.push(inp);
  }
  return inputs;
}

function renderWordsBox(box: HTMLElement, words24: string) {
  box.textContent = '';
  words24.split(' ').forEach((w, i) => {
    const d = document.createElement('div');
    d.className = 'w';
    d.dataset.n = String(i + 1);
    d.textContent = w;
    box.appendChild(d);
  });
}

// ------------------------------------------------------------------ 画面の状態
// ------------------------------------------------------------------ UI state

type Mode = 'seal' | 'open';
type HelpKind = 'resume' | 'cpfp' | 'sweep';
let mode: Mode = 'seal';
let sealStage = 0;
let openStage = 0;
let helpView: HelpKind | null = null;

// 封印の状態
// Sealing state
let session: PreparedSealSession | null = null;
let wordsConfirmed = false;
let fundRateMilli = 0;
let fundPreset: ReservePreset = 'standard';
let fundDetected = false;
let builtThtxs: { text: string; rawTxHex: string[]; rootTxid: string; tailTxid: string } | null = null;
let certInfo: Omit<SealCertificate, 'issuedAt'> | null = null;
let broadcastDone = false;
let mainnetConfirmPending = false;
let confirmations = 0;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let retypeInputs: HTMLInputElement[] = [];
let recInputs: HTMLInputElement[] = [];

function sealNetworkChoice(): VaultNetwork {
  const adv = $<HTMLSelectElement>('seal-network-adv').value;
  if (adv) return adv as VaultNetwork;
  const r = document.querySelector<HTMLInputElement>('input[name="seal-net"]:checked');
  return (r?.value ?? 'mainnet') as VaultNetwork;
}

// ------------------------------------------------------------------ ステージ表示
// ------------------------------------------------------------------ Stage display

function currentStageInfo(): { stages: StageDef[]; cur: number; kind: 'work' | 'wait'; now: Msg; remainMin: number } {
  if (mode === 'open') {
    const cur = openStage;
    const rest = OPEN_STAGES.slice(cur).reduce((a, s) => a + s.mid, 0);
    return {
      stages: OPEN_STAGES,
      cur,
      kind: OPEN_STAGES[cur].kind,
      now: cur === 1 ? L('ブロックチェーンを検索中', 'Searching the blockchain') : cat(L('目安 ', 'about '), OPEN_STAGES[cur].t),
      remainMin: rest,
    };
  }
  const cur = sealStage;
  const later = SEAL_STAGES.slice(cur + 1).reduce((a, s) => a + s.mid, 0);
  let kind = SEAL_STAGES[cur].kind;
  let now = cat(L('目安 ', 'about '), SEAL_STAGES[cur].t);
  let here = SEAL_STAGES[cur].mid;
  if (cur === 2 && fundDetected) {
    kind = 'wait';
    now = L('入金の承認待ち（平均 10 分）', 'Waiting for the deposit to confirm (10 min on average)');
    here = 10;
  }
  if (cur === 4) {
    now = L(`承認 ${confirmations}/6（ページを閉じても進みます）`, `${confirmations}/6 confirmations (continues even if you close the page)`);
    here = Math.max(0, 6 - confirmations) * 10;
  }
  return { stages: SEAL_STAGES, cur, kind, now, remainMin: here + later };
}

function renderStages() {
  const { stages, cur, kind, now, remainMin } = currentStageInfo();
  const ol = $('stages');
  ol.textContent = '';
  stages.forEach((s, i) => {
    const li = document.createElement('li');
    const state = i < cur ? 'done' : i === cur ? 'now' : '';
    li.className = `${state}${i === cur && kind === 'wait' ? ' wait' : ''}`;
    if (i === cur) li.setAttribute('aria-current', 'step');
    const dot = document.createElement('span');
    dot.className = `dot${i === cur && kind === 'wait' ? ' waiting' : ''}`;
    dot.textContent = i < cur ? '✓' : String(i + 1);
    const name = document.createElement('span');
    name.className = 'sname';
    name.textContent = S(s.name);
    const time = document.createElement('span');
    time.className = 'stime';
    time.textContent = i < cur ? S(L('済み', 'done')) : S(cat(L('目安 ', 'about '), s.t));
    li.append(dot, name, time);
    ol.appendChild(li);
  });

  const nl = $('nowline');
  nl.textContent = '';
  const b = document.createElement('b');
  b.textContent = S(L(`いま：ステップ ${cur + 1} / ${stages.length}「${stages[cur].name.ja}」`, `Now: step ${cur + 1} / ${stages.length} "${stages[cur].name.en}"`));
  const pill = document.createElement('span');
  pill.className = `pill ${kind}`;
  pill.textContent = S(kind === 'wait' ? L('待ち時間', 'Waiting') : L('あなたの作業', 'Your turn'));
  const nowSpan = document.createElement('span');
  nowSpan.textContent = S(now);
  const rem = document.createElement('span');
  rem.className = 'remain';
  rem.textContent = S(cat(L('全体の残り目安：', 'Time left overall: '), formatRemain(remainMin)));
  nl.append(b, pill, nowSpan, rem);

  const c = $('compact');
  c.textContent = '';
  const bar = document.createElement('div');
  bar.className = `bar${kind === 'wait' ? ' wait' : ''}`;
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', String(stages.length));
  bar.setAttribute('aria-valuenow', String(cur + 1));
  const fill = document.createElement('i');
  fill.style.width = `${((cur + 1) / stages.length) * 100}%`;
  bar.appendChild(fill);
  const lbl = document.createElement('div');
  lbl.className = 'compact-label';
  lbl.textContent = S(cat(L(`ステップ ${cur + 1} / ${stages.length} `, `Step ${cur + 1} / ${stages.length} `), stages[cur].name));
  c.append(bar, lbl);
}

function render() {
  for (const sec of document.querySelectorAll<HTMLElement>('section.screen')) {
    const stage = Number(sec.dataset.stage);
    const show = !helpView && sec.dataset.mode === mode && stage === (mode === 'seal' ? sealStage : openStage);
    sec.hidden = !show;
  }
  $('help-view').hidden = !helpView;
  for (const k of ['resume', 'cpfp', 'sweep'] as HelpKind[]) $(`hv-${k}`).hidden = helpView !== k;
  $('reset-area').hidden = !(mode === 'seal' && !helpView && sealStage >= 1 && sealStage <= 3 && !broadcastDone);
  $('mode-seal').classList.toggle('on', mode === 'seal');
  $('mode-open').classList.toggle('on', mode === 'open');
  $('mode-seal').setAttribute('aria-pressed', String(mode === 'seal'));
  $('mode-open').setAttribute('aria-pressed', String(mode === 'open'));
  renderStages();
}

function goSealStage(n: number) {
  sealStage = n;
  stopPolling();
  render();
  window.scrollTo(0, 0);
  if (n === 2) schedulePoll(POLL_FUND_MS);
  if (n === 4) schedulePoll(POLL_CONF_MS);
}

function goOpenStage(n: number) {
  openStage = n;
  render();
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ 自動の確認（ポーリング）
// ------------------------------------------------------------------ Automatic checks (polling)

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

function schedulePoll(ms: number) {
  stopPolling();
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    if (sealStage === 2) {
      await checkFunding();
      if (sealStage === 2) schedulePoll(POLL_FUND_MS);
    } else if (sealStage === 4) {
      await checkConfirmations();
      if (sealStage === 4) schedulePoll(POLL_CONF_MS);
    }
  }, ms);
}

// ------------------------------------------------------------------ 封印 1：中身を入れる
// ------------------------------------------------------------------ Seal 1: enter the contents

async function currentSealPayload(): Promise<{ payload: Uint8Array; contentType: ContentType }> {
  const file = $<HTMLInputElement>('seal-file').files?.[0];
  if (file) return { payload: new Uint8Array(await file.arrayBuffer()), contentType: ContentType.BINARY };
  return { payload: new TextEncoder().encode($<HTMLTextAreaElement>('seal-text').value), contentType: ContentType.UTF8_TEXT };
}

function manualRateMilli(id: string): number | null {
  const v = inputVal(id).trim();
  return v ? parseRateMilli(v) : null;
}

async function refreshCost() {
  const counter = $('seal-bytes');
  const file = $<HTMLInputElement>('seal-file').files?.[0];
  const n = file ? file.size : new TextEncoder().encode($<HTMLTextAreaElement>('seal-text').value).length;
  const over = n > 1024;
  setText(
    counter,
    L(
      `${file ? 'ファイル ' : ''}${n.toLocaleString('en-US')} / 1,024 バイト${over ? '（上限を超えています）' : ''}`,
      `${file ? 'File ' : ''}${n.toLocaleString('en-US')} / 1,024 bytes${over ? ' (over the limit)' : ''}`
    )
  );
  counter.className = `counter${over || (file && n < 1) ? ' over' : ''}`;
  const net = sealNetworkChoice();
  for (const id of ['cost-tx', 'cost-fee', 'cost-reserve']) setText($(id), '—');
  if (n < 1 || over) return;
  try {
    const { payload, contentType } = await currentSealPayload();
    const ser = serializePlaintextContainer({ contentType, filename: inputVal('seal-filename'), payload });
    const txCount = txCountForCtLen(ser.length + 16);
    let rate = FALLBACK_RATE_MILLI;
    try {
      rate = manualRateMilli('seal-rate') ?? FALLBACK_RATE_MILLI;
    } catch {
      /* 手入力の誤りは次へ進むときに知らせる */
      /* Errors in manual input are reported when moving to the next step */
    }
    const preset = $<HTMLSelectElement>('seal-preset').value as ReservePreset;
    const fees = totalFees(txCount, rate, 1);
    const reserve = reserveForPreset(preset, rate, txCount, 1);
    setText($('cost-tx'), L(`${txCount} 回（中身の大きさで決まります）`, `${txCount} (depends on the size of the contents)`));
    setText($('cost-fee'), cat(L('約 ', 'about '), fmtSatsBtc(fees, net)));
    setText($('cost-reserve'), L(`約 ${fmtSats(reserve)}`, `about ${fmtSats(reserve)}`));
  } catch {
    /* ファイル名の誤りなどは「次へ」で知らせる */
    /* Errors such as an invalid file name are reported on "Next" */
  }
}

const SEAL_LOCK_IDS = ['seal-text', 'seal-file', 'btn-clear-file', 'seal-filename', 'seal-network-adv', 'btn-generate', 'seal-rate', 'seal-preset'];
function setSealInputsLocked(locked: boolean) {
  for (const id of SEAL_LOCK_IDS) ($(id) as HTMLInputElement).disabled = locked;
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name="seal-net"]')) r.disabled = locked;
}

function syncNetOpts() {
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name="seal-net"]')) {
    r.closest('.opt')?.classList.toggle('on', r.checked);
  }
}

function initSealInput() {
  const advNet = $<HTMLSelectElement>('seal-network-adv');
  for (const n of networksForUi()) advNet.add(new Option(n, n));

  $('seal-file').addEventListener('change', () => {
    const f = $<HTMLInputElement>('seal-file').files?.[0];
    $('seal-file-info').hidden = !f;
    if (f) {
      setText($('seal-file-name'), L(`${f.name}（${f.size.toLocaleString('en-US')} バイト）`, `${f.name} (${f.size.toLocaleString('en-US')} bytes)`));
      $<HTMLInputElement>('seal-filename').value = f.name.normalize('NFC');
    }
    void refreshCost();
  });
  $('btn-clear-file').addEventListener('click', () => {
    $<HTMLInputElement>('seal-file').value = '';
    $<HTMLInputElement>('seal-filename').value = '';
    $('seal-file-info').hidden = true;
    void refreshCost();
  });
  for (const id of ['seal-text', 'seal-filename', 'seal-rate']) $(id).addEventListener('input', () => void refreshCost());
  for (const id of ['seal-preset', 'seal-network-adv']) $(id).addEventListener('change', () => void refreshCost());
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name="seal-net"]')) {
    r.addEventListener('change', () => {
      syncNetOpts();
      void refreshCost();
    });
  }
  syncNetOpts();
  void refreshCost();

  onAsync('btn-generate', async () => {
    const st = $('seal-status');
    try {
      const file = $<HTMLInputElement>('seal-file').files?.[0];
      if (file && (file.size < 1 || file.size > 1024)) {
        setMsg(
          st,
          L(
            `ファイルは 1〜1,024 バイトにしてください（${file.size.toLocaleString('en-US')} バイト）。`,
            `The file must be 1–1,024 bytes (it is ${file.size.toLocaleString('en-US')} bytes).`
          ),
          'err'
        );
        return;
      }
      manualRateMilli('seal-rate'); // 手入力の手数料率の誤りはここで知らせる
                                    // Errors in a manually entered fee rate are reported here
      const { payload, contentType } = await currentSealPayload();
      session = await prepareSealSession({
        container: { contentType, filename: inputVal('seal-filename'), payload },
        network: sealNetworkChoice(),
      });
      // 番号は CSS の ::before で表示し、選択・コピーの対象にしない。クリップボードへの書き込みはしない
      // Numbers are shown with CSS ::before so they are not selected or copied. Nothing is written to the clipboard
      renderWordsBox($('words-box'), session.words24);
      $('words-show').hidden = false;
      $('words-check').hidden = true;
      wordsConfirmed = false;
      builtThtxs = null;
      certInfo = null;
      broadcastDone = false;
      setSealInputsLocked(true); // A1
      setMsg(st, '');
      goSealStage(1);
    } catch (e) {
      session = null;
      setMsg(st, fe(e), 'err');
    }
  }, () => !session);
}

// ------------------------------------------------------------------ 封印 2：24 単語
// ------------------------------------------------------------------ Seal 2: the 24 words

function updateRetypeCount() {
  if (!session) return;
  const expected = session.words24.split(' ');
  let ok = 0;
  retypeInputs.forEach((inp, i) => {
    if (normalizeMnemonicInput(inp.value) === expected[i]) ok++;
    inp.parentElement!.classList.remove('bad');
  });
  setText($('retype-count'), L(`${ok} / 24 語 一致`, `${ok} / 24 words match`));
}

function initSealWords() {
  retypeInputs = buildWordGrid($('retype-grid'), 'retype', updateRetypeCount);
  $('btn-print-words').addEventListener('click', () => session && printWords(session.words24, getLang()));
  $('btn-print-words2').addEventListener('click', () => session && printWords(session.words24, getLang()));
  $('btn-words-written').addEventListener('click', () => {
    $('words-show').hidden = true;
    $('words-check').hidden = false;
    setMsg($('words-status'), '');
    updateRetypeCount();
    retypeInputs[0].focus();
  });
  $('btn-words-again').addEventListener('click', () => {
    $('words-show').hidden = false;
    $('words-check').hidden = true;
  });
  $('btn-confirm-words').addEventListener('click', () => {
    if (!session) return;
    const expected = session.words24.split(' ');
    const typed = normalizeMnemonicInput(retypeInputs.map((i) => i.value).join(' '));
    if (typed !== session.words24) {
      retypeInputs.forEach((inp, i) => inp.parentElement!.classList.toggle('bad', normalizeMnemonicInput(inp.value) !== expected[i]));
      setMsg(
        $('words-status'),
        L('一致しない単語があります（赤枠）。紙の単語と順番を確かめてください。', 'Some words do not match (red boxes). Check the words and their order against your paper.'),
        'err'
      );
      return;
    }
    wordsConfirmed = true;
    // 確認後は 24 単語を隠し、再入力欄も空にする（「もう一度見る」で再表示・印刷できる）
    // After confirmation, hide the 24 words and clear the re-entry fields too ("Show again" redisplays them and allows printing)
    for (const i of retypeInputs) i.value = '';
    $('words-box').textContent = '';
    setMsg($('words-status'), '');
    void enterFunding();
  });
}

// ------------------------------------------------------------------ 封印 3：入金
// ------------------------------------------------------------------ Seal 3: funding

async function enterFunding() {
  if (!session) return;
  const net = session.network;
  const test = !isMain(net);
  fundDetected = false;
  fundPreset = $<HTMLSelectElement>('seal-preset').value as ReservePreset;
  $('fund-test-pill').hidden = !test;
  setText($('fund-title'), test ? L('3. テスト用コインを入金する', '3. Deposit test coins') : L('3. 手数料を入金する', '3. Deposit the fees'));
  setText(
    $('fund-lead'),
    test
      ? L(
          'お試しでは、本物のお金は使いません。無料の「テスト用コイン」を、下の送り先に入れてください。',
          'Practice does not use real money. Send free "test coins" to the deposit address below.'
        )
      : L(
          'ご自身のウォレット（スマホやパソコンのビットコインウォレット）から、下の金額をこの宝箱専用の送り先に送ってください。',
          "From your own wallet (a bitcoin wallet on your phone or computer), send the amount below to this vault's own deposit address."
        )
  );
  $('fund-exchange-warn').hidden = !isMain(net);
  $('faucet-guide').hidden = net !== 'testnet4';
  setText($('fund-amount-label'), test ? L('必要な量', 'Amount needed') : L('送る金額', 'Amount to send'));
  setText(
    $('fund-address-label'),
    test ? L('送り先（この宝箱専用・テスト用）', "Deposit address (this vault's own, test)") : L('送り先（この宝箱専用）', "Deposit address (this vault's own)")
  );
  setText($('fund-address'), session.fundingAddress);
  setText($('fund-amount'), L('計算中…', 'Calculating…'));
  setText($('fund-breakdown'), '');
  $('fund-qr').textContent = '';
  $('words-again').hidden = true;
  setText($('btn-show-words'), L('24 単語をもう一度見る', 'Show the 24 words again'));
  setMsg($('fund-msg'), '');
  setSpin($('fund-status'), '');
  goSealStage(2);
  stopPolling();

  $('fund-advanced').hidden = true;
  await decideFundRate();
  void checkFunding().then(() => {
    if (sealStage === 2) schedulePoll(POLL_FUND_MS);
  });
}

/**
 * 入金の手数料率を 1 回だけ決めて、送る金額を表示する（表示した金額を送ってもらうため）。
 * Decide the funding fee rate once and show the amount to send (so that the user sends the amount shown).
 * 詳しい設定の手入力（入金ステージの欄、なければステージ 1 の欄）があればそれを使い、なければ相場を取得する。
 * Use the manual entry in the advanced settings (the field in the funding stage, or the one in stage 1 if absent) if present; otherwise fetch the market rate.
 * 相場を取れないとき: 本番は手入力を求め、金額を決めずに先へ進めない（入金の確認もしない）。
 * If the market rate cannot be fetched: on the real network, ask for manual entry and do not proceed without deciding the amount (no funding check either).
 * お試しは 2 sat/vB で計算し、その旨を表示する（4.5。DRAFT 8.1）。表には「標準の手数料」とだけ出し、
 * In trial mode, compute with 2 sat/vB and say so (4.5; DRAFT 8.1). The table shows only "standard fee", and
 * 数字は「詳しい設定」の中に出す（7.7。2026-12-12 の判断）。
 * the number appears inside "Advanced settings" (7.7; decided on 2026-12-12).
 */
async function decideFundRate() {
  if (!session) return;
  const net = session.network;
  const test = !isMain(net);
  fundRateMilli = 0;
  setText($('fund-amount'), L('計算中…', 'Calculating…'));
  setText($('fund-breakdown'), '');
  $('fund-qr').textContent = '';
  setMsg($('fund-msg'), '');
  setSpin($('fund-status'), '');
  $('fund-used').hidden = true;
  setText($('fund-used-rate'), '');
  let rateNote: Msg | '' = '';
  let rate = 0;
  try {
    const manual = manualRateMilli('fund-rate') ?? manualRateMilli('seal-rate');
    if (manual !== null) rate = manual;
    else {
      try {
        rate = await makeClient(net, 'seal').estimateFeeRateMilli();
      } catch {
        if (!test)
          throw new UiMessageError(
            cat(
              MAINNET_RATE_NEEDED,
              L(
                '下の「詳しい設定」に手数料率を入れて、「この手数料率で金額を計算する」を押してください。',
                'Enter a fee rate in "Advanced settings" below and press "Calculate the amount with this fee rate".'
              )
            )
          );
        rate = FALLBACK_RATE_MILLI;
        rateNote = L(
          '手数料の相場を取得できなかったため、標準の手数料で計算しました（お試しのため、このまま進めます）。',
          'Could not get the market fee rate, so a standard fee was used (this is Practice, so it continues).'
        );
      }
    }
    if (!session || session.network !== net) return;
    const q = session.estimateInitialRequired(rate, fundPreset);
    fundRateMilli = rate;
    setText(
      $('fund-amount'),
      L(`${satsToBtcString(q.totalRequired)} ${unit(net)}${test ? ' 以上' : ''}`, `${test ? 'at least ' : ''}${satsToBtcString(q.totalRequired)} ${unit(net)}`)
    );
    setText(
      $('fund-breakdown'),
      cat(
        L(
          `内訳：手数料 ${fmtSats(q.fees)} ＋ 予備 ${fmtSats(q.reserve)}（予備は最後に取り戻せます）。`,
          `Breakdown: fees ${fmtSats(q.fees)} + reserve ${fmtSats(q.reserve)} (you can get the reserve back at the end). `
        ),
        test ? '' : L('1 回の送金でまとめて送ってください。', 'Please send it all in a single payment.')
      )
    );
    renderQr($('fund-qr'), `bitcoin:${session.fundingAddress}?amount=${satsToBtcString(q.totalRequired)}`);
    if (rateNote) {
      setMsg($('fund-msg'), rateNote, 'info');
      setText($('fund-used-rate'), fallbackRateText());
      $('fund-used').hidden = false;
    }
    $('fund-advanced').hidden = true; // 金額は固定する（以後は変えない）
                                      // Fix the amount (it does not change afterwards)
    setSpin($('fund-status'), test ? L('テスト用コインの到着を待っています', 'Waiting for the test coins to arrive') : L('入金を待っています', 'Waiting for the deposit'));
  } catch (e) {
    fundRateMilli = 0;
    setText($('fund-amount'), '—');
    const adv = $<HTMLDetailsElement>('fund-advanced');
    adv.hidden = false;
    adv.open = true;
    setMsg($('fund-msg'), uiError(e), 'err');
  }
}

let fundChecking = false;
async function checkFunding() {
  if (!session || !wordsConfirmed || sealStage !== 2 || fundChecking || !fundRateMilli) return;
  fundChecking = true;
  const net = session.network;
  try {
    const utxos = await makeClient(net, 'seal').getAddressUtxos(session.fundingAddress);
    if (!session || sealStage !== 2) return;
    const sel = session.selectUtxos(utxos, fundRateMilli, fundPreset);
    const unconfirmed = utxos.filter((u) => !u.confirmed);
    const confirmedSum = utxos.filter((u) => u.confirmed).reduce((a, u) => a + u.value, 0);
    if (sel.shortfall > 0) {
      if (unconfirmed.length > 0) {
        fundDetected = true;
        setSpin($('fund-status'), L('入金が見つかりました。1 回目の承認を待っています', 'Deposit found. Waiting for the first confirmation'));
        setMsg($('fund-msg'), '');
      } else if (confirmedSum > 0) {
        fundDetected = false;
        setSpin($('fund-status'), L('追加の入金を待っています', 'Waiting for an additional deposit'));
        const short = fmtSatsBtc(sel.shortfall, net);
        setMsg(
          $('fund-msg'),
          L(
            `入金を確認しましたが、あと ${short.ja} 足りません。足りない分を送ってください。`,
            `The deposit was found, but ${short.en} more is needed. Please send the missing amount.`
          ),
          'warn'
        );
      } else {
        fundDetected = false;
        setSpin($('fund-status'), isMain(net) ? L('入金を待っています', 'Waiting for the deposit') : L('テスト用コインの到着を待っています', 'Waiting for the test coins to arrive'));
      }
      renderStages();
      return;
    }
    buildChain(sel.selected);
  } catch (e) {
    setMsg($('fund-msg'), cat(fe(e), L(' 自動で確認を続けます。', ' It will keep checking automatically.')), 'warn');
  } finally {
    fundChecking = false;
  }
}

/** 署名（鎖の構築）。A2: 鎖が変わったら控えの保存確認を外し、書き込みを無効にする */
/** Signing (building the chain). A2: if the chain changes, uncheck the backup-saved confirmation and disable writing */
function buildChain(selected: AddressUtxo[]) {
  if (!session) return;
  const built = session.buildSignedTransactions({ selectedUtxos: selected, rateMilli: fundRateMilli, preset: fundPreset });
  const changed = builtThtxs !== null && builtThtxs.rootTxid !== built.rootTxid;
  if (!builtThtxs || changed) {
    $<HTMLInputElement>('chk-saved').checked = false;
    $<HTMLButtonElement>('btn-broadcast').disabled = true;
    mainnetConfirmPending = false;
    setText($('btn-broadcast'), L('書き込む', 'Write'));
    setMsg($('bc-confirm'), '');
  }
  certInfo = {
    network: session.network,
    fundingAddress: session.fundingAddress,
    rootTxid: built.rootTxid,
    txids: built.txids.slice(),
    fundingInputs: selected.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })),
    ciphertextBytes: session.ciphertextAndTag.length,
    totalPaidFees: built.totalPaidFees,
    reserveValue: built.finalReserveValue,
    rateMilli: fundRateMilli,
  };
  builtThtxs = { text: built.thtxsText, rawTxHex: built.rawTxHex, rootTxid: built.rootTxid, tailTxid: built.txids[built.txids.length - 1] };
  const n = built.rawTxHex.length;
  setText(
    $('bc-lead'),
    n === 1
      ? L('入金を確認しました。暗号化した中身を 1 回で書き込みます。', 'The deposit is confirmed. The encrypted contents will be written in 1 write.')
      : L(`入金を確認しました。暗号化した中身を ${n} 回に分けて書き込みます。`, `The deposit is confirmed. The encrypted contents will be written in ${n} writes.`)
  );
  setText($('bc-tx'), L(`${n} 回`, `${n}`));
  setText($('bc-fee'), fmtSats(built.totalPaidFees));
  setText($('bc-reserve'), L(`${fmtSats(built.finalReserveValue)}（最後に取り戻せます）`, `${fmtSats(built.finalReserveValue)} (you can get it back at the end)`));
  setMsg(
    $('broadcast-status'),
    changed
      ? L(
          '内容が変わったため、書き込みの準備をやり直しました。控えファイルを保存し直してください（前のファイルは使えません）。',
          'The contents changed, so the writes were prepared again. Please save the backup file again (the previous file cannot be used).'
        )
      : '',
    'warn'
  );
  $('bc-prog').hidden = true;
  updateBcSub();
  goSealStage(3);
}

function initSealFund() {
  onAsync('btn-check-fund', async () => {
    await checkFunding();
  });
  onAsync('btn-fund-rate', async () => {
    if (!session || !wordsConfirmed || sealStage !== 2 || fundRateMilli) return;
    await decideFundRate();
    await checkFunding();
  });
  $('btn-show-words').addEventListener('click', () => {
    if (!session) return;
    const area = $('words-again');
    area.hidden = !area.hidden;
    if (area.hidden) $('words-box2').textContent = '';
    else renderWordsBox($('words-box2'), session.words24);
    setText($('btn-show-words'), area.hidden ? L('24 単語をもう一度見る', 'Show the 24 words again') : L('24 単語を隠す', 'Hide the 24 words'));
  });
  $('btn-copy-address').addEventListener('click', async () => {
    if (!session) return;
    // 送り先（公開してよい情報）だけをコピーする。24 単語はコピーしない
    // Copy only the destination (information that is safe to share). The 24 words are never copied
    try {
      await navigator.clipboard.writeText(session.fundingAddress);
      setText($('btn-copy-address'), L('コピーしました', 'Copied'));
      setTimeout(() => setText($('btn-copy-address'), L('送り先をコピー', 'Copy address')), 2000);
    } catch {
      const r = document.createRange();
      r.selectNodeContents($('fund-address'));
      const s = getSelection();
      s?.removeAllRanges();
      s?.addRange(r);
      setText($('btn-copy-address'), L('選択しました（Ctrl+C でコピー）', 'Selected (press Ctrl+C to copy)'));
    }
  });
}

// ------------------------------------------------------------------ 封印 4：書き込む
// ------------------------------------------------------------------ Seal 4: write

function updateBcSub() {
  const saved = $<HTMLInputElement>('chk-saved').checked;
  const spans = $('bc-sub').querySelectorAll('span');
  spans[1].className = saved ? 'ok' : 'on';
  spans[0].textContent = S(L('✓ 準備（署名）', '✓ Prepare (sign)'));
  spans[1].textContent = S(saved ? L('✓ 控えを保存', '✓ Save backup') : L('② 控えを保存', '② Save backup'));
  spans[2].textContent = S(L('③ 書き込む', '③ Write'));
  spans[2].className = saved ? 'on' : '';
}

function initSealBroadcast() {
  $('btn-save-thtxs').addEventListener('click', () => {
    if (builtThtxs) download(`takara-hako-${builtThtxs.rootTxid.slice(0, 8)}.thtxs.txt`, builtThtxs.text, 'text/plain');
  });
  $<HTMLInputElement>('chk-saved').addEventListener('change', (ev) => {
    $<HTMLButtonElement>('btn-broadcast').disabled = !(ev.target as HTMLInputElement).checked || broadcastDone;
    updateBcSub();
  });

  onAsync('btn-broadcast', async () => {
    const st = $('broadcast-status');
    if (!session || !builtThtxs || !certInfo) return;
    // A6: 本番では、取り消せない書き込みの前に内容を並べてもう一度押してもらう
    // A6: on the real network, before the irreversible write, lay out the details and ask the user to press once more
    if (isMain(session.network) && !mainnetConfirmPending) {
      mainnetConfirmPending = true;
      setMsg(
        $('bc-confirm'),
        L(
          `書き込む内容の確認（本番・取り消せません）\n` +
            `書き込み回数 ${certInfo.txids.length} 回 / 手数料 ${fmtSats(certInfo.totalPaidFees)} / 予備のお金 ${fmtSats(certInfo.reserveValue)}\n` +
            `記録の番号（Root TXID） ${certInfo.rootTxid}\n` +
            'よければ「内容を確認しました：書き込む」を押してください。',
          `Check what will be written (Real; cannot be undone)\n` +
            `Writes: ${certInfo.txids.length} / fees ${fmtSats(certInfo.totalPaidFees)} / reserve funds ${fmtSats(certInfo.reserveValue)}\n` +
            `Record ID (Root TXID) ${certInfo.rootTxid}\n` +
            'If this is correct, press "I checked it: write".'
        ),
        'warn'
      );
      setText($('btn-broadcast'), L('内容を確認しました：書き込む', 'I checked it: write'));
      return;
    }
    const prog = $('bc-prog');
    const fill = prog.querySelector('i') as HTMLElement;
    prog.hidden = false;
    const total = builtThtxs.rawTxHex.length;
    fill.style.width = '0%';
    try {
      await broadcastOrResumeRawTxs({
        client: makeClient(session.network, 'seal', () => setMsg(st, BUSY_WAIT, 'info')),
        rawTxHex: builtThtxs.rawTxHex,
        checkExistingFirst: true,
        onProgress: (p) => {
          setMsg(st, L(`${total} 件中 ${p.index + 1} 件 送信済み`, `${p.index + 1} of ${total} sent`), 'info');
          fill.style.width = `${((p.index + 1) / total) * 100}%`;
        },
      });
      broadcastDone = true; // A4 の離脱警告はここで解除
                            // Clear the A4 leave-page warning here
      setText($('root-txid'), builtThtxs.rootTxid);
      setText(
        $('conf-lead'),
        L(
          `${total} 回分の書き込みはすべて送信されました。あとは、ブロックが 6 つ積み重なって記録が確定するのを待つだけです。`,
          `All ${total} write(s) have been sent. Now just wait for 6 blocks to stack up so the record is finalized.`
        )
      );
      setText($('done-reserve'), fmtSats(certInfo.reserveValue));
      confirmations = 0;
      renderConfirmations();
      setMsg(st, '');
      goSealStage(4);
      void checkConfirmations();
    } catch (e) {
      setMsg(
        st,
        cat(
          L('書き込みが途中で止まりました：', 'Writing stopped partway: '),
          fe(e),
          L(
            '\nもう一度「書き込む」を押すか、後で「困ったとき」→「送信の再開」から控えファイルで続けられます。',
            '\nPress "Write" again, or continue later with the backup file from "Need help?" → "Resume sending".'
          )
        ),
        'err'
      );
    }
  }, () => !broadcastDone && $<HTMLInputElement>('chk-saved').checked);
}

// ------------------------------------------------------------------ 封印 5・6：確定と完了
// ------------------------------------------------------------------ Seal 5 and 6: confirmation and completion

function renderConfirmations() {
  const c = Math.min(6, confirmations);
  $('conf-blocks').querySelectorAll('i').forEach((el, i) => el.classList.toggle('ok', i < c));
  setText($('conf-count'), L(`承認 ${c} / 6`, `${c} / 6 confirmations`));
  setText(
    $('conf-remain'),
    c >= 6
      ? ''
      : c === 0
        ? L(
            '1 回目の承認を待っています。あと約 60 分（ブロックの間隔には大きなばらつきがあります）',
            'Waiting for the first confirmation. About 60 min left (block intervals vary widely)'
          )
        : L(`あと約 ${(6 - c) * 10} 分（ブロックの間隔には大きなばらつきがあります）`, `About ${(6 - c) * 10} min left (block intervals vary widely)`)
  );
}

let confChecking = false;
async function checkConfirmations() {
  if (!session || !builtThtxs || confChecking) return;
  confChecking = true;
  try {
    const client = makeClient(session.network, 'seal');
    const s = await getChainConfirmationStatus({ client, tailTxid: builtThtxs.tailTxid });
    const root = await client.getTxOrNull(builtThtxs.rootTxid);
    if (certInfo) {
      certInfo.firstBlockHeight = root?.status.confirmed ? root.status.block_height : undefined;
      certInfo.tailBlockHeight = s.blockHeight;
      certInfo.confirmations = s.confirmations;
    }
    confirmations = s.confirmations;
    renderConfirmations();
    setMsg($('conf-status'), '');
    if (s.isComplete6Conf && sealStage === 4) goSealStage(5);
    else renderStages();
  } catch (e) {
    setMsg($('conf-status'), cat(fe(e), L(' 自動で確認を続けます。', ' It will keep checking automatically.')), 'warn');
  } finally {
    confChecking = false;
  }
}

function saveCertificate(statusId: string) {
  if (!certInfo) return;
  try {
    const pdf = certificatePdf({ ...certInfo, issuedAt: new Date() }, getLang());
    download(`takara-hako-certificate-${certInfo.rootTxid.slice(0, 8)}.pdf`, pdf, 'application/pdf');
    setMsg($(statusId), L('封印証明書（PDF）を保存しました。A4 で印刷できます。', 'Saved the sealing certificate (PDF). You can print it on A4.'), 'ok');
  } catch (e) {
    setMsg($(statusId), cat(L('封印証明書を作れませんでした：', 'Could not create the sealing certificate: '), fe(e)), 'err');
  }
}

function resetSealState(clearInputs: boolean) {
  stopPolling();
  session = null;
  wordsConfirmed = false;
  fundRateMilli = 0;
  fundDetected = false;
  builtThtxs = null;
  certInfo = null;
  broadcastDone = false;
  mainnetConfirmPending = false;
  confirmations = 0;
  resetArmed = false;
  for (const id of ['words-box', 'words-box2', 'fund-qr', 'fund-address', 'root-txid']) setText($(id), '');
  for (const i of retypeInputs) i.value = '';
  $<HTMLInputElement>('fund-rate').value = '';
  $('fund-advanced').hidden = true;
  document.getElementById('print-words')?.remove();
  $<HTMLInputElement>('chk-saved').checked = false;
  $<HTMLInputElement>('chk-card').checked = false;
  $<HTMLButtonElement>('btn-broadcast').disabled = true;
  setText($('btn-broadcast'), L('書き込む', 'Write'));
  $<HTMLButtonElement>('btn-close-done').disabled = true;
  for (const id of ['words-status', 'fund-msg', 'bc-confirm', 'broadcast-status', 'conf-status', 'done-status', 'reset-status']) setMsg($(id), '');
  setSealInputsLocked(false);
  if (clearInputs) {
    $<HTMLTextAreaElement>('seal-text').value = '';
    $<HTMLInputElement>('seal-file').value = '';
    $<HTMLInputElement>('seal-filename').value = '';
    $('seal-file-info').hidden = true;
  }
  void refreshCost();
  goSealStage(0);
}

let resetArmed = false;

function initSealDone() {
  onAsync('btn-check-conf', checkConfirmations);
  $('btn-cert-5').addEventListener('click', () => saveCertificate('conf-status'));
  $('btn-cert-6').addEventListener('click', () => saveCertificate('done-status'));
  $('btn-rehearse').addEventListener('click', () => {
    setMode('open');
    setMsg(
      $('rec-input-status'),
      L(
        '取り出しの練習：できれば別のパソコンやブラウザでこのファイルを開いて試してください。ここで試す場合は、紙を見ながら 24 単語を入れて「探す」を押します。',
        'Practice opening: if possible, open this file on another computer or browser and try it there. To try it here, enter the 24 words from your paper and press "Search".'
      ),
      'info'
    );
  });
  $('btn-sweep-open').addEventListener('click', () => openHelp('sweep', true));
  $<HTMLInputElement>('chk-card').addEventListener('change', (ev) => {
    $<HTMLButtonElement>('btn-close-done').disabled = !(ev.target as HTMLInputElement).checked;
  });
  $('btn-close-done').addEventListener('click', () => {
    resetSealState(true);
    setMsg($('seal-status'), L('終了しました。画面から 24 単語と中身を消しました。', 'Finished. The 24 words and the contents were cleared from the screen.'), 'info');
  });

  // A1: やり直し。24 単語の確認後は 2 回押してもらう
  // A1: start over. After the 24 words are confirmed, require two presses
  $('btn-reset-seal').addEventListener('click', () => {
    if (wordsConfirmed && !resetArmed) {
      resetArmed = true;
      setMsg(
        $('reset-status'),
        L(
          'もう一度押すと最初からやり直します。すでに入金した場合は、この 24 単語で「困ったとき」→「予備のお金を取り戻す」から回収できます。24 単語を書いた紙は捨てないでください。',
          'Press again to start over. If you already made a deposit, you can recover it with these 24 words from "Need help?" → "Get your reserve funds back". Do not throw away the paper with the 24 words.'
        ),
        'warn'
      );
      return;
    }
    resetSealState(false);
    setMsg(
      $('seal-status'),
      L('やり直します。中身と設定を確かめて「次へ：24 単語を作る」を押してください。', 'Starting over. Check the contents and settings, then press "Next: make the 24 words".'),
      'info'
    );
  });

  // A4: 24 単語の生成後から送信完了までの間にページを閉じようとしたら警告する
  // A4: warn when the user tries to close the page between generating the 24 words and finishing sending
  window.addEventListener('beforeunload', (ev) => {
    if (session && !broadcastDone) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });
}

// ------------------------------------------------------------------ 取り出し
// ------------------------------------------------------------------ Open

let lastRecovered: VaultRecoveryItem | null = null;
let recRun = 0;
let pathAResume: { words: string; network: VaultNetwork; cursor: string; remaining: VaultNetwork[]; notice: Msg } | null = null;

function recWords(): string {
  return recInputs.map((i) => i.value.trim()).join(' ');
}

function showRecovered(item: VaultRecoveryItem, network: VaultNetwork, notice: Msg) {
  lastRecovered = item;
  const c = item.container;
  const nn = netName(network);
  setText(
    $('rec-found'),
    cat(notice, L(`見つかりました。暗号を解いて中身を取り出しました（${nn.ja}）。`, `Found. The contents were decrypted and opened (${nn.en}).`))
  );
  setMsg($('rec-warnings'), c.warnings.length ? L(`注意：${c.warnings.join(' / ')}`, `Note: ${c.warnings.join(' / ')}`) : '', 'warn');
  $('rec-filename-line').hidden = !c.filename;
  setText($('rec-filename'), c.filename);
  $<HTMLTextAreaElement>('rec-text').value =
    c.contentType === ContentType.UTF8_TEXT && c.warnings.length === 0
      ? new TextDecoder().decode(c.payload)
      : S(
          L(
            `（${c.payload.length.toLocaleString('en-US')} バイトのファイルです。「ファイルとして保存」で保存できます）`,
            `(This is a ${c.payload.length.toLocaleString('en-US')}-byte file. Use "Save as file" to save it.)`
          )
        );
  goOpenStage(2);
}

/** 1 語目の形式識別子が 1.0 のものでないときの案内（探す順番はエンジンの autoOrder が決める） */
/** Guidance when the format identifier in the first word is not a 1.0 one (the search order is decided by the engine's autoOrder) */
const UNKNOWN_FORMAT_NOTICE = L(
  'この 24 単語は、新しい版の宝箱で作られた可能性があります。1.0 の方法で探します。\n',
  'These 24 words may have been made with a newer version of Takara-Hako. Searching with the 1.0 method.\n'
);

async function runSearch(params: { words: string; networks: VaultNetwork[]; autoOrder?: boolean; startCursor?: string; notice?: Msg }) {
  const run = ++recRun;
  let notice: Msg = params.notice ?? L('', '');
  const st = $('rec-status');
  $('rec-pagelimit').hidden = true;
  $('rec-back-area').hidden = true;
  $('rec-searching').hidden = false;
  $('rec-cancel-area').hidden = false;
  setMsg(st, notice, 'info');
  pathAResume = null;
  // 探しているネットワークの表示。混み合って待つ間は BUSY_WAIT に替え、次の進捗で戻す
  // Display of the network being searched. While waiting because it is busy, switch to BUSY_WAIT and restore on the next progress update
  let searchLabel: Msg = L('探しています', 'Searching');
  // 複数のネットワークを順に探す（5.2.1 手順 2。エンジンの recoverByWordsAcrossNetworks）。見つかったところで止める
  // Search multiple networks in order (5.2.1 step 2; the engine's recoverByWordsAcrossNetworks). Stop once found
  let r: Awaited<ReturnType<typeof recoverByWordsAcrossNetworks>>;
  try {
    r = await recoverByWordsAcrossNetworks({
      words24: params.words,
      networks: params.networks,
      clientFor: (network) =>
        makeClient(network, 'rec', () => {
          if (run === recRun) setText($('rec-searching-text'), BUSY_WAIT);
        }),
      autoOrder: params.autoOrder,
      onPlan: (_order, formatKnown) => {
        if (formatKnown || run !== recRun) return;
        notice = cat(UNKNOWN_FORMAT_NOTICE, notice);
        setMsg(st, notice, 'info');
      },
      startCursorConfirmedTxid: params.startCursor,
      isCancelled: () => run !== recRun,
      onNetworkStart: (network) => {
        const nn = netName(network);
        searchLabel = L(`${nn.ja}を探しています`, `Searching ${nn.en}`);
        setText($('rec-searching-text'), searchLabel);
        setText($('rec-prog-pages'), '—');
        setText($('rec-prog-time'), '—');
      },
      onProgress: (_network, p) => {
        if (run !== recRun) return;
        setText($('rec-searching-text'), searchLabel);
        const n = p.confirmedTxScanned.toLocaleString('en-US');
        setText($('rec-prog-pages'), L(`${p.pagesFetched} ページ（${n} 件）`, `${p.pagesFetched} pages (${n} records)`));
        setText($('rec-prog-time'), L(`${Math.round(p.elapsedMs / 1000)} 秒`, `${Math.round(p.elapsedMs / 1000)} s`));
      },
    });
  } catch (e) {
    // 探すネットワークが 1 つだけのとき（詳しい設定で指定）
    // When there is only one network to search (specified in the advanced settings)
    if (run !== recRun) return;
    $('rec-searching').hidden = true;
    $('rec-cancel-area').hidden = true;
    setMsg(st, cat(notice, L('探せませんでした：', 'Could not search: '), fe(e), L(' 原因は断定できません。', ' The cause cannot be determined.')), 'err');
    $('rec-back-area').hidden = false;
    return;
  }
  if (run !== recRun || r.status === 'cancelled') return; // 中止された
                                                          // Cancelled
  const failed = r.failed.map((f) => {
    const nn = netName(f.network);
    const er = fe(f.error);
    return L(`${nn.ja}（${er.ja}）`, `${nn.en} (${er.en})`);
  });
  if (r.status === 'recovered') {
    $('rec-searching').hidden = true;
    $('rec-cancel-area').hidden = true;
    showRecovered(r.outcome.primary, r.network, notice);
    return;
  }
  if (r.status === 'page_limit_reached') {
    const out = r.outcome;
    const network = r.network;
    pathAResume = { words: params.words, network, cursor: out.nextCursorConfirmedTxid, remaining: r.remaining, notice };
    $('rec-searching').hidden = true;
    $('rec-cancel-area').hidden = true;
    $('rec-pagelimit').hidden = false;
    const nn = netName(network);
    const pages = out.progress.pagesFetched;
    const recs = out.progress.confirmedTxScanned.toLocaleString('en-US');
    setMsg(
      st,
      cat(
        notice,
        L(
          `記録がとても多いため、いったん止めました（${nn.ja}：${pages} ページ・${recs} 件を調べました）。「さらに続ける」で最後まで探せます。`,
          `There are very many records, so the search paused (${nn.en}: checked ${pages} pages, ${recs} records). Press "Keep searching" to search to the end.`
        )
      ),
      'warn'
    );
    return;
  }
  $('rec-searching').hidden = true;
  $('rec-cancel-area').hidden = true;
  if (r.status === 'fetch_failed') {
    const nn = netName(r.network);
    setMsg(
      st,
      cat(
        notice,
        L(
          `記録は見つかりましたが（${nn.ja}）、続きを読み込めませんでした。中身がなくなったわけではありません。少し時間をおいて、もう一度お試しください。\n理由：`,
          `A record was found (${nn.en}), but the rest of it could not be loaded. This does not mean the contents are gone. Please wait a while and try again.\nReason: `
        ),
        fe(r.error)
      ),
      'err'
    );
    $('rec-back-area').hidden = false;
    return;
  }
  if (r.incomplete.length) {
    setMsg(
      st,
      cat(
        notice,
        L(
          'この 24 単語の記録は、書き込みが途中で止まっています。「困ったとき」の「封印の状況を確認・送信の再開」で、送信の控えファイルを読み込んで続きを送ってください。終わるまで「予備のお金を取り戻す」は使わないでください。',
          'Writing of the record for these 24 words stopped partway. Open "Need help?", choose "Check sealing status / resume sending", and load your send backup file to send the rest. Do not use "Get your reserve funds back" until that is done.'
        )
      ),
      'warn'
    );
    $('rec-back-area').hidden = false;
    return;
  }
  setMsg(
    st,
    cat(
      notice,
      failed.length
        ? L(
            '探しきれませんでした。接続できなかったところがあるため、記録がないとは言えません。インターネット接続を確かめるか、少し時間をおいて試してください。単語の違いや、まだ承認されていないことも考えられ、原因は断定できません。',
            'The search could not be completed. Some places could not be reached, so this does not mean there is no record. Check your internet connection, or try again later. Wrong words or a missing confirmation are also possible; the cause cannot be determined.'
          )
        : L(
        '見つかりませんでした。単語の違い・まだ承認されていない・接続先の障害などが考えられ、原因は断定できません。少し時間をおいて試すか、24 単語を確かめてください。',
        'Nothing was found. Possible causes include wrong words, not yet confirmed, or a server problem; the cause cannot be determined. Try again later, or check the 24 words.'
      ),
      failed.length
        ? L(`\n接続できなかったところ：${failed.map((f) => f.ja).join(' / ')}`, `\nCould not connect to: ${failed.map((f) => f.en).join(' / ')}`)
        : ''
    ),
    'warn'
  );
  $('rec-back-area').hidden = false;
}

function initOpen() {
  const recNet = $<HTMLSelectElement>('rec-network');
  for (const n of networksForUi()) recNet.add(new Option(n, n));
  recInputs = buildWordGrid($('rec-grid'), 'rec-w', () => undefined);

  onAsync('btn-recover', async () => {
    const st = $('rec-input-status');
    lastRecovered = null;
    try {
      words24ToEntropy32(recWords()); // 事前検証（単語数・単語表・チェックサム）
                                      // Pre-validation (word count, word list, checksum)
    } catch (e) {
      setMsg(st, fe(e), 'err');
      return;
    }
    if (recNet.value === 'auto' && inputVal('rec-endpoint').trim()) {
      setMsg(st, L('接続先を指定したときは、詳しい設定でネットワークも選んでください。', 'When you set a server, also choose the network in Advanced settings.'), 'warn');
      return;
    }
    try {
      makeClient(recNet.value === 'auto' ? 'mainnet' : (recNet.value as VaultNetwork), 'rec');
    } catch (e) {
      setMsg(st, fe(e), 'err');
      return;
    }
    setMsg(st, '');
    const auto = recNet.value === 'auto';
    const networks: VaultNetwork[] = auto ? networksForUi() : [recNet.value as VaultNetwork];
    goOpenStage(1);
    // 自動のときは、探す順番をエンジン（形式識別子）に任せる（5.2.1 手順 2）
    // In auto mode, leave the search order to the engine (format identifier) (5.2.1 step 2)
    await runSearch({ words: normalizeMnemonicInput(recWords()), networks, autoOrder: auto });
  });

  onAsync('btn-pl-continue', async () => {
    if (!pathAResume) return;
    const { words, network, cursor, remaining, notice } = pathAResume;
    await runSearch({ words, networks: [network, ...remaining], startCursor: cursor, notice });
  });
  $('btn-pl-abort').addEventListener('click', () => {
    pathAResume = null;
    recRun++;
    $('rec-pagelimit').hidden = true;
    setMsg($('rec-status'), '');
    setMsg($('rec-input-status'), L('中止しました。', 'Cancelled.'), 'info');
    goOpenStage(0);
  });
  $('btn-rec-cancel').addEventListener('click', () => {
    recRun++; // 探索中の結果は捨てる
              // Discard the results from the search in progress
    pathAResume = null;
    setMsg($('rec-status'), '');
    setMsg($('rec-input-status'), L('中止しました。', 'Cancelled.'), 'info');
    goOpenStage(0);
  });
  $('btn-rec-back').addEventListener('click', () => {
    recRun++;
    setMsg($('rec-status'), '');
    goOpenStage(0);
  });
  $('btn-save-raw').addEventListener('click', () => {
    if (lastRecovered) download('takara-hako-raw-decrypted.bin', lastRecovered.container.rawDecrypted);
  });
  $('btn-save-file').addEventListener('click', () => {
    if (lastRecovered) download(lastRecovered.container.sanitizedFilename, lastRecovered.container.payload);
  });
  $('btn-rec-done').addEventListener('click', () => {
    lastRecovered = null;
    $<HTMLTextAreaElement>('rec-text').value = '';
    setText($('rec-found'), '');
    setText($('rec-filename'), '');
    setMsg($('rec-warnings'), '');
    for (const i of recInputs) i.value = '';
    setMsg($('rec-input-status'), L('終了しました。画面から中身と 24 単語を消しました。', 'Finished. The contents and the 24 words were cleared from the screen.'), 'info');
    goOpenStage(0);
  });
}

// ------------------------------------------------------------------ 困ったとき
// ------------------------------------------------------------------ Need help

let sweepFromSession = false;
/** 「内容を確認」の結果。'none' 以外なら、完成をあきらめる確認も要る */
/** Result of "Review". Anything other than 'none' also needs the confirmation to give up finishing */
let sweepRisk: SweepRisk = 'none';
let cpfpPlan: { plan: CpfpPlan; network: VaultNetwork; words: string } | null = null;

function setMode(m: Mode) {
  mode = m;
  helpView = null;
  closeHelpMenu();
  render();
  window.scrollTo(0, 0);
}

function closeHelpMenu() {
  $('help-menu').hidden = true;
  $('btn-help').setAttribute('aria-expanded', 'false');
}

function openHelp(kind: HelpKind, fromSession = false) {
  closeHelpMenu();
  helpView = kind;
  if (kind === 'sweep') {
    sweepFromSession = fromSession && !!session;
    $('sweep-words-area').hidden = sweepFromSession;
    $('sweep-session-note').hidden = !sweepFromSession;
    resetSweepConfirm();
  }
  render();
  window.scrollTo(0, 0);
}

/** 困ったときのネットワーク：詳しい設定 → 控えファイルのヒント → 24 単語の 1 語目（本番かお試しか）の順で決める */
/** Network for the help tools: decided in the order advanced settings → hint in the backup file → first of the 24 words (real or trial) */
function helpNetwork(hint?: { thtxs?: string; words?: string }): VaultNetwork {
  const sel = $<HTMLSelectElement>('help-network').value;
  if (sel !== 'auto') return sel as VaultNetwork;
  if (hint?.thtxs) {
    const h = parseThtxs(hint.thtxs).hints.network;
    if (h && networksForUi().includes(h as VaultNetwork)) return h as VaultNetwork;
  }
  if (hint?.words) {
    try {
      return readFormatId(words24ToEntropy32(hint.words)).isTest ? 'testnet4' : 'mainnet';
    } catch {
      /* 単語の誤りは後の処理で知らせる */
      /* Errors in the words are reported later in processing */
    }
  }
  return 'mainnet';
}

/**
 * 困ったとき（CPFP・スイープ）の手数料率。手入力があればそれを使い、なければ相場を取得する。
 * Fee rate for the help tools (CPFP and sweep). Use the manual entry if present; otherwise fetch the market rate.
 * 相場を取れないとき: 本番は詳しい設定を開いて手入力を求める。お試しは 2 sat/vB で計算し、その旨を返す（4.5）。
 * If the market rate cannot be fetched: on the real network, open the advanced settings and ask for manual entry. In trial mode, compute with 2 sat/vB and report that (4.5).
 * 表の注記は「標準の手数料」とだけ書き、数字は詳しい設定の中（`${advId}-used`）に出す（7.7）。
 * The table note says only "standard fee", and the number appears inside the advanced settings (`${advId}-used`) (7.7).
 */
/** お試しで相場が取れなかったときに使った手数料率の説明（詳しい設定の中だけに出す） */
/** Explanation of the fee rate used when the market rate could not be fetched in trial mode (shown only inside the advanced settings) */
function fallbackRateText(): Msg {
  const v = FALLBACK_RATE_MILLI / 1000;
  return L(`相場を取得できなかったため、${v} sat/vB で計算しました。`, `Could not get the market rate, so ${v} sat/vB was used.`);
}

async function helpRate(id: string, advId: string, network: VaultNetwork): Promise<{ rate: number; note: Msg | '' }> {
  const used = $(`${advId}-used`);
  used.hidden = true;
  setText(used, '');
  const manual = manualRateMilli(id);
  if (manual !== null) return { rate: manual, note: '' };
  try {
    return { rate: await makeClient(network, 'help').estimateFeeRateMilli(), note: '' };
  } catch {
    if (isMain(network)) {
      $<HTMLDetailsElement>(advId).open = true;
      throw new UiMessageError(
        cat(MAINNET_RATE_NEEDED, L('「詳しい設定」に手数料率を入れてから、もう一度押してください。', 'Enter a fee rate in "Advanced settings", then press again.'))
      );
    }
    setText(used, fallbackRateText());
    used.hidden = false;
    return {
      rate: FALLBACK_RATE_MILLI,
      note: L('\n（手数料の相場を取得できなかったため、標準の手数料で計算しました）', '\n(Could not get the market fee rate, so a standard fee was used.)'),
    };
  }
}

function resetSweepConfirm() {
  const chk = $<HTMLInputElement>('chk-sweep');
  chk.checked = false;
  chk.disabled = true;
  sweepRisk = 'none';
  $<HTMLInputElement>('chk-sweep-abandon').checked = false;
  $('sweep-abandon-area').hidden = true;
  $<HTMLButtonElement>('btn-sweep-send').disabled = true;
}

/** 送ってよい状態か：内容の確認と、封印が終わっていないときは完成をあきらめる確認 */
/** Whether sending is allowed: the details are confirmed and, if the seal is unfinished, giving up is confirmed too */
function sweepConfirmed(): boolean {
  return $<HTMLInputElement>('chk-sweep').checked && (sweepRisk === 'none' || $<HTMLInputElement>('chk-sweep-abandon').checked);
}

/** 封印が終わっていないときの注意（スイープの確認画面） */
/** Caution when the seal is not finished (sweep review) */
function sweepRiskNotice(risk: SweepRisk): Msg {
  if (risk === 'incomplete')
    return L(
      '【注意】この宝箱は、書き込みが途中で止まっています。いまお金を取り戻すと、残りを書き込めなくなり、24 単語で中身を取り出せなくなります。先に、送信の控えファイルで送信を再開してください。\n\n',
      'CAUTION: Writing of this vault stopped partway. If you take the money back now, the rest cannot be written and the 24 words will not open it. First, resume sending with your send backup file.\n\n'
    );
  if (risk === 'no_record')
    return L(
      '【注意】この 24 単語の記録は、まだ見つかりません。書き込みを始めている場合は、いまお金を取り戻すと、封印を完成できなくなることがあります。封印をやめて入金を取り戻すときだけ、続けてください。\n\n',
      'CAUTION: No record was found yet for these 24 words. If you have started writing, taking the money back now may make the seal impossible to complete. Continue only if you are giving up this seal and want your deposit back.\n\n'
    );
  if (risk === 'unknown')
    return L(
      '【注意】記録がとても多いため、封印が完了しているか確かめられませんでした。「取り出す」で中身を取り出せることを確かめてから、続けてください。\n\n',
      'CAUTION: There are too many records to check whether sealing is complete. Continue only after you have confirmed that "Open" shows the contents.\n\n'
    );
  return L('', '');
}

function initHelp() {
  const hn = $<HTMLSelectElement>('help-network');
  for (const n of networksForUi()) hn.add(new Option(n, n));

  $('mode-seal').addEventListener('click', () => setMode('seal'));
  $('mode-open').addEventListener('click', () => setMode('open'));
  $('btn-help').addEventListener('click', (ev) => {
    ev.stopPropagation();
    const m = $('help-menu');
    m.hidden = !m.hidden;
    $('btn-help').setAttribute('aria-expanded', String(!m.hidden));
  });
  document.addEventListener('click', (ev) => {
    if (!$('help-menu').hidden && !$('help-menu').contains(ev.target as Node)) closeHelpMenu();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeHelpMenu();
  });
  $('help-resume').addEventListener('click', () => openHelp('resume'));
  $('help-cpfp').addEventListener('click', () => openHelp('cpfp'));
  $('help-sweep').addEventListener('click', () => openHelp('sweep', sealStage === 5));
  $('btn-help-back').addEventListener('click', () => {
    helpView = null;
    render();
  });

  // ---- 状況の確認・送信の再開（5.4）
  // ---- Check status and resume sending (5.4)
  onAsync('btn-resume', async () => {
    const st = $('resume-status');
    const file = $<HTMLInputElement>('resume-file').files?.[0];
    if (!file) {
      setMsg(st, L('送信の控えファイル（.thtxs.txt）を選んでください。', 'Please choose the send backup file (.thtxs.txt).'), 'warn');
      return;
    }
    try {
      const text = await file.text();
      const parsed = parseThtxs(text);
      if (parsed.rawTxHex.length === 0) throw new Error('No raw transactions');
      const network = helpNetwork({ thtxs: text });
      const client = makeClient(network, 'help');
      const total = parsed.rawTxHex.length;
      const res = await resumeFromThtxsText({
        client,
        thtxsText: text,
        onProgress: (p) => setMsg(st, L(`確かめています：${total} 件中 ${p.index + 1} 件`, `Checking: ${p.index + 1} of ${total}`), 'info'),
      });
      const tail = decodeBitcoinRawTx(parsed.rawTxHex[total - 1]).txid;
      const s = await getChainConfirmationStatus({ client, tailTxid: tail });
      const sent = res.broadcastedCount
        ? L(`止まっていた ${res.broadcastedCount} 件を送りました。`, `Sent ${res.broadcastedCount} write(s) that had stopped.`)
        : L('すべての書き込みが届いています。', 'All writes have arrived.');
      const cf = Math.min(s.confirmations, 6);
      setMsg(
        st,
        cat(
          netName(network),
          L('：', ': '),
          sent,
          '\n',
          s.isComplete6Conf
            ? L(`封印は完了しています（承認 ${s.confirmations}）。`, `Sealing is complete (${s.confirmations} confirmations).`)
            : L(`承認 ${cf} / 6（6 で完了）。ページを閉じても進みます。`, `${cf} / 6 confirmations (complete at 6). It continues even if you close the page.`),
          L(`\n記録の番号（Root TXID）：${res.txids[0]}`, `\nRecord ID (Root TXID): ${res.txids[0]}`)
        ),
        s.isComplete6Conf ? 'ok' : 'info'
      );
    } catch (e) {
      setMsg(st, cat(L('確かめられませんでした：', 'Could not check: '), fe(e)), 'err');
    }
  });

  // ---- 承認を早める（CPFP。4.4）
  // ---- Speed up confirmation (CPFP. 4.4)
  const resetCpfp = () => {
    cpfpPlan = null;
    $<HTMLButtonElement>('btn-cpfp-send').disabled = true;
  };
  for (const id of ['cpfp-words', 'cpfp-file', 'cpfp-target', 'help-network', 'help-endpoint']) {
    $(id).addEventListener('input', resetCpfp);
    $(id).addEventListener('change', resetCpfp);
  }
  onAsync('btn-cpfp-plan', async () => {
    const st = $('cpfp-status');
    resetCpfp();
    const file = $<HTMLInputElement>('cpfp-file').files?.[0];
    if (!file) {
      setMsg(st, L('送信の控えファイル（.thtxs.txt）を選んでください。', 'Please choose the send backup file (.thtxs.txt).'), 'warn');
      return;
    }
    try {
      const words = $<HTMLTextAreaElement>('cpfp-words').value;
      const thtxs = await file.text();
      const network = helpNetwork({ thtxs, words });
      const account = await accountFromWords(words, network);
      const { rate: rT, note: rateNote } = await helpRate('cpfp-target', 'cpfp-advanced', network);
      const plan = await planCpfp({ client: makeClient(network, 'help'), thtxsText: thtxs, fundingSpkHex: account.scriptPubKeyHex, rTargetMilli: rT });
      const enough = plan.parentValue - plan.childFee >= 294;
      setMsg(
        st,
        cat(
          L(
            `まだ承認されていない書き込み：${plan.unconfirmedCount} 件\n` +
              `承認を早めるのに必要な費用：${fmtSats(plan.childFee)}（予備のお金 ${fmtSats(plan.parentValue)} から払います）`,
            `Writes not yet confirmed: ${plan.unconfirmedCount}\n` +
              `Cost to speed up confirmation: ${fmtSats(plan.childFee)} (paid from the reserve funds of ${fmtSats(plan.parentValue)})`
          ),
          enough
            ? L('\nよければ「承認を早める」を押してください。', '\nIf this is fine, press "Speed up confirmation".')
            : L('\n予備のお金が足りません。詳しい設定で目標の手数料率を下げてください。', '\nThe reserve funds are not enough. Lower the target fee rate in Advanced settings.'),
          rateNote
        ),
        enough ? 'info' : 'warn'
      );
      if (enough) {
        cpfpPlan = { plan, network, words };
        $<HTMLButtonElement>('btn-cpfp-send').disabled = false;
      }
    } catch (e) {
      const msg = (e as Error).message;
      if (/already confirmed/.test(msg))
        setMsg(st, L('すべての書き込みがすでに承認されています。早める必要はありません。', 'All writes are already confirmed. There is no need to speed up.'), 'ok');
      else setMsg(st, cat(L('調べられませんでした：', 'Could not check: '), uiError(e)), 'err');
    }
  });
  onAsync('btn-cpfp-send', async () => {
    const st = $('cpfp-status');
    if (!cpfpPlan) return;
    try {
      const { plan, network, words } = cpfpPlan;
      const account = await accountFromWords(words, network);
      const r = await sendCpfp({ client: makeClient(network, 'help'), account, network, plan });
      setMsg(
        st,
        L(
          `承認を早める送金をしました（手数料 ${fmtSats(r.fee)}。残り ${fmtSats(r.outputValue)} は同じ送り先に戻り、後で取り戻せます）。記録の番号は変わりません。`,
          `Sent a payment to speed up confirmation (fee ${fmtSats(r.fee)}; the remaining ${fmtSats(r.outputValue)} returns to the same deposit address and can be got back later). The record ID does not change.`
        ),
        'ok'
      );
      resetCpfp();
    } catch (e) {
      setMsg(st, cat(L('送れませんでした：', 'Could not send: '), fe(e)), 'err');
    }
  }, () => cpfpPlan !== null);

  // ---- 予備のお金を取り戻す（スイープ。4.4）
  // ---- Get the reserve funds back (sweep. 4.4)
  for (const id of ['sweep-words', 'sweep-recipient', 'sweep-rate', 'help-network', 'help-endpoint']) {
    $(id).addEventListener('input', resetSweepConfirm);
    $(id).addEventListener('change', resetSweepConfirm);
  }
  const runSweep = async (dryRun: boolean) => {
    const st = $(dryRun ? 'sweep-plan-status' : 'sweep-status');
    try {
      const words = sweepFromSession && session ? session.words24 : $<HTMLTextAreaElement>('sweep-words').value;
      const network = sweepFromSession && session ? session.network : helpNetwork({ words });
      const recipient = inputVal('sweep-recipient').trim();
      if (!recipient) {
        setMsg(st, L('受け取るアドレスを入力してください。', 'Please enter the receiving address.'), 'warn');
        return false;
      }
      const { rate, note: rateNote } = await helpRate('sweep-rate', 'sweep-advanced', network);
      const r = await planAndSendSweep({ client: makeClient(network, 'help'), words24: words, network, recipientAddress: recipient, rateMilli: rate, dryRun, abandonUnfinishedSeal: !dryRun && sweepRisk !== 'none' && sweepConfirmed() });
      const amt = fmtSatsBtc(r.outputValue, network);
      const detail = cat(
        L(
          `受け取る額：${amt.ja}（手数料 ${fmtSats(r.fee)}）\n受け取るアドレス：${recipient}`,
          `Amount received: ${amt.en} (fee ${fmtSats(r.fee)})\nReceiving address: ${recipient}`
        ),
        r.skippedUnconfirmed
          ? L(`\nまだ承認されていない ${r.skippedUnconfirmed} 件は残します。`, `\n${r.skippedUnconfirmed} unconfirmed item(s) are left as is.`)
          : '',
        r.skippedUneconomic
          ? L(`\n手数料に見合わない少額の ${r.skippedUneconomic} 件は残します。`, `\n${r.skippedUneconomic} small item(s) not worth the fee are left as is.`)
          : '',
        rateNote
      );
      if (dryRun) {
        sweepRisk = r.risk;
        $('sweep-abandon-area').hidden = r.risk === 'none';
        setMsg(st, cat(sweepRiskNotice(r.risk), netName(network), L('：\n', ':\n'), detail), r.risk === 'none' ? 'info' : 'warn');
      } else setMsg(st, cat(L('取り戻しました。\n', 'Got it back.\n'), detail), 'ok');
      return true;
    } catch (e) {
      setMsg(st, cat(dryRun ? L('確認できませんでした：', 'Could not review: ') : L('送金できませんでした：', 'Could not send: '), uiError(e)), 'err');
      return false;
    }
  };
  onAsync('btn-sweep-plan', async () => {
    resetSweepConfirm();
    setMsg($('sweep-status'), '');
    if (await runSweep(true)) $<HTMLInputElement>('chk-sweep').disabled = false;
  });
  for (const id of ['chk-sweep', 'chk-sweep-abandon'])
    $(id).addEventListener('change', () => {
      $<HTMLButtonElement>('btn-sweep-send').disabled = !sweepConfirmed();
    });
  $('btn-sweep-resume').addEventListener('click', () => openHelp('resume'));
  onAsync('btn-sweep-send', async () => {
    if (await runSweep(false)) resetSweepConfirm();
  }, sweepConfirmed);
}

// ------------------------------------------------------------------ 起動
// ------------------------------------------------------------------ Startup

export function initPublicApp() {
  if (typeof __TH_TEST__ !== 'undefined' && __TH_TEST__) $('test-banner').hidden = false;
  const list = $('faucet-list');
  for (const f of TESTNET4_FAUCETS) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = f.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    setText(a, f.name);
    const note = document.createElement('span');
    note.className = 'fineprint';
    setText(note, cat(L('　', ' — '), f.note));
    li.append(a, note);
    list.appendChild(li);
  }
  initSealInput();
  initSealWords();
  initSealFund();
  initSealBroadcast();
  initSealDone();
  initOpen();
  initHelp();
  initLang();
  render();
}

/** 言語の切り替え（DRAFT 8.3 7.9）。切り替えは文言だけを書き直し、入力内容・ステージ・24 単語には触れない */
/** Language switching (DRAFT 8.3 7.9). Switching rewrites only the text and does not touch the inputs, the stage or the 24 words */
function initLang() {
  const btn = $('btn-lang');
  const label = () => {
    // ボタンには切り替え先の言語名を、その言語で出す
    // The button shows the name of the language to switch to, written in that language
    btn.textContent = getLang() === 'ja' ? 'English' : '日本語';
    btn.setAttribute('lang', getLang() === 'ja' ? 'en' : 'ja');
  };
  onLangChange(() => {
    label();
    renderStages();
    for (const inp of [...retypeInputs, ...recInputs]) {
      const n = Number(inp.id.slice(inp.id.lastIndexOf('-') + 1));
      inp.setAttribute('aria-label', S(L(`${n} 番目の単語`, `Word ${n}`)));
    }
  });
  // テンプレートの中でスクリプトが書き換える要素（data-i18n を付けていない）の最初の文言
  // Initial text of the template elements that the script rewrites (those without data-i18n)
  setText($('btn-copy-address'), L('送り先をコピー', 'Copy address'));
  setText($('rec-searching-text'), L('探しています', 'Searching'));
  setText($('conf-count'), L('承認 0 / 6', '0 / 6 confirmations'));
  setText($('retype-count'), L('0 / 24 語 一致', '0 / 24 words match'));
  btn.addEventListener('click', () => setLang(getLang() === 'ja' ? 'en' : 'ja'));
  setLang(detectLang(location.search, location.hash, navigator.languages?.length ? navigator.languages : [navigator.language]));
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', initPublicApp);
}
