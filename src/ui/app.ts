// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import {
  ContentType,
  VaultNetwork,
} from '../types/container';
import { entropy32ToWords24, normalizeMnemonicInput, words24ToEntropy32 } from '../crypto/mnemonic';
import { EsploraClient, EsploraClientOptions, resolveEndpoints } from '../network/esplora';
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
import { formatRateMilli, parseRateMilli, ReservePreset, reserveForPreset, totalFees } from '../chain/cost';
import { serializePlaintextContainer, txCountForCtLen } from '../container/packer';
import { AddressUtxo } from '../chain/cost';
import { certificatePdf, SealCertificate } from './certificate';
import { friendlyError } from './errors';
import { accountFromWords, planAndSendSweep, planCpfp, sendCpfp, CpfpPlan } from '../engine/maintenance';
import { download, printWords, renderQr, satsToBtcString } from './shared';

declare const __TH_TEST__: boolean;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function networksForUi(): VaultNetwork[] {
  const base: VaultNetwork[] = ['mainnet', 'testnet4', 'signet'];
  if (typeof __TH_TEST__ !== 'undefined' && __TH_TEST__) base.push('regtest');
  return base;
}

/** 接続先欄（カンマ・空白区切りで複数可）と「既定も予備に使う」チェックから EsploraClient を作る */
/** Creates the EsploraClient from the endpoint field (multiple allowed, separated by commas or spaces) and the "Also use defaults as fallback" checkbox */
function makeClient(network: VaultNetwork, prefix: 'seal' | 'rec' | 'mt', onRetry?: EsploraClientOptions['onRetry']): EsploraClient {
  const custom = $<HTMLInputElement>(`${prefix}-endpoint`).value;
  const includeDefaults = $<HTMLInputElement>(`${prefix}-endpoint-defaults`).checked;
  return new EsploraClient({ baseUrls: resolveEndpoints(network, custom, includeDefaults), onRetry });
}

function setStatus(el: HTMLElement, msg: string, kind: 'info' | 'ok' | 'err' | 'warn' = 'info') {
  el.textContent = msg;
  el.className = `status ${kind}`;
}

/**
 * 非同期ボタンの共通処理: 処理中はボタンを無効にして二度押しを防ぐ。
 * Common handling for async buttons: disables the button while working to prevent double clicks.
 * 終わったら enabledAfter（省略時は true）で有効・無効を決め直す。
 * When finished, re-decides enabled/disabled with enabledAfter (true if omitted).
 */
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

// ---------------------------------------------------------------- 封印
// ---------------------------------------------------------------- Seal
let session: PreparedSealSession | null = null;
let builtThtxs: { text: string; rawTxHex: string[]; rootTxid: string; tailTxid: string } | null = null;
let wordsConfirmed = false;
let broadcastDone = false;
let mainnetConfirmPending = false;
/** 封印証明書の材料（署名時と承認確認時に埋める） */
/** Material for the seal certificate (filled in at signing and at confirmation check) */
let certInfo: Omit<SealCertificate, 'issuedAt'> | null = null;

const SEAL_LOCK_IDS = ['seal-text', 'seal-file', 'btn-clear-file', 'seal-filename', 'seal-network', 'btn-generate'];
function setSealInputsLocked(locked: boolean) {
  for (const id of SEAL_LOCK_IDS) ($(id) as HTMLInputElement).disabled = locked;
}

/** 封印の途中状態をすべて捨てて、入力欄を編集できる状態に戻す */
/** Discards all in-progress sealing state and returns the input fields to an editable state */
function resetSealState() {
  session = null;
  builtThtxs = null;
  certInfo = null;
  wordsConfirmed = false;
  broadcastDone = false;
  mainnetConfirmPending = false;
  $('words-box').textContent = '';
  $('words-area').hidden = false;
  document.getElementById('print-words')?.remove();
  $('btn-show-words').hidden = true;
  $<HTMLTextAreaElement>('words-retype').value = '';
  $('fund-qr').textContent = '';
  $('quote').textContent = '';
  $<HTMLInputElement>('chk-saved').checked = false;
  $<HTMLButtonElement>('btn-broadcast').disabled = true;
  $<HTMLButtonElement>('btn-broadcast').textContent = '送信';
  $<HTMLInputElement>('chk-card').checked = false;
  $<HTMLButtonElement>('btn-close-done').disabled = true;
  for (const id of ['fund-status', 'broadcast-status', 'done-status']) setStatus($(id), '', 'info');
  for (const id of ['step-words', 'step-fund', 'step-backup', 'step-done']) $(id).hidden = true;
  setSealInputsLocked(false);
}

/** 本文（またはファイル）のバイト数と、おおよその TX 数・必要額をその場で示す */
/** Shows on the spot the byte count of the text (or file), and the approximate number of TXs and required amount */
async function currentSealPayload(): Promise<{ payload: Uint8Array; contentType: ContentType; fromFile: boolean }> {
  const file = $<HTMLInputElement>('seal-file').files?.[0];
  if (file) return { payload: new Uint8Array(await file.arrayBuffer()), contentType: ContentType.BINARY, fromFile: true };
  return {
    payload: new TextEncoder().encode($<HTMLTextAreaElement>('seal-text').value),
    contentType: ContentType.UTF8_TEXT,
    fromFile: false,
  };
}

async function refreshByteCounter() {
  const el = $('seal-bytes');
  try {
    const file = $<HTMLInputElement>('seal-file').files?.[0];
    const n = file ? file.size : new TextEncoder().encode($<HTMLTextAreaElement>('seal-text').value).length;
    const src = file ? 'ファイル' : '本文';
    if (n === 0 && !file) {
      el.textContent = '';
      el.className = 'bytes';
      return;
    }
    if (n > 1024 || n < 1) {
      el.textContent = `${src}: ${n.toLocaleString('en-US')} / 1,024 バイト（上限を超えています）`;
      el.className = 'bytes over';
      return;
    }
    let extra = '';
    try {
      const { payload, contentType } = await currentSealPayload();
      const ser = serializePlaintextContainer({ contentType, filename: $<HTMLInputElement>('seal-filename').value, payload });
      const txCount = txCountForCtLen(ser.length + 16);
      const rate = parseRateMilli($<HTMLInputElement>('seal-rate').value);
      const preset = $<HTMLSelectElement>('seal-preset').value as ReservePreset;
      const need = totalFees(txCount, rate, 1) + reserveForPreset(preset, rate, txCount, 1);
      extra = `／TX 数 ${txCount}・必要入金額の目安 ${need.toLocaleString('en-US')} sats（手数料率 ${formatRateMilli(rate)} sat/vB）`;
    } catch {
      extra = '';
    }
    el.textContent = `${src}: ${n.toLocaleString('en-US')} / 1,024 バイト${extra}`;
    el.className = 'bytes';
  } catch {
    el.textContent = '';
  }
}

function initSeal() {
  const netSel = $<HTMLSelectElement>('seal-network');
  for (const n of networksForUi()) {
    netSel.add(new Option(n, n, false, n === 'mainnet'));
    $<HTMLSelectElement>('mt-network').add(new Option(n, n, false, n === 'mainnet'));
  }

  $('seal-file').addEventListener('change', () => {
    const f = $<HTMLInputElement>('seal-file').files?.[0];
    if (f) $<HTMLInputElement>('seal-filename').value = f.name.normalize('NFC');
    void refreshByteCounter();
  });
  $('btn-clear-file').addEventListener('click', () => {
    $<HTMLInputElement>('seal-file').value = '';
    void refreshByteCounter();
  });
  for (const id of ['seal-text', 'seal-filename', 'seal-rate']) $(id).addEventListener('input', () => void refreshByteCounter());
  $('seal-preset').addEventListener('change', () => void refreshByteCounter());

  // 生成後〜送信完了前にページを閉じようとしたら警告する（入金済みなら資金が宙に浮くため）
  // Warn when the user tries to close the page after generation and before sending finishes (if already funded, the money would be left in limbo)
  window.addEventListener('beforeunload', (ev) => {
    if (session && !broadcastDone) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });

  let resetArmed = false;
  $('btn-reset-seal').addEventListener('click', () => {
    const st = $('seal-status');
    if (wordsConfirmed && !resetArmed) {
      resetArmed = true;
      setStatus(
        st,
        'もう一度押すと最初からやり直します。すでに入金した場合は、この 24 単語で「封印後の保守」のスイープから回収できます。24 単語を書いた紙は捨てないでください。',
        'warn'
      );
      return;
    }
    resetArmed = false;
    resetSealState();
    setStatus(st, 'やり直します。本文と設定を確認して「24 単語を生成」を押してください。', 'info');
  });
  $('btn-print-words').addEventListener('click', () => {
    if (session) printWords(session.words24);
  });
  $('btn-show-words').addEventListener('click', () => {
    const box = $('words-area');
    box.hidden = !box.hidden;
    $('btn-show-words').textContent = box.hidden ? '24 単語をもう一度表示' : '24 単語を隠す';
  });

  onAsync('btn-generate', async () => {
    const st = $('seal-status');
    try {
      const file = $<HTMLInputElement>('seal-file').files?.[0];
      if (file && (file.size < 1 || file.size > 1024)) throw new Error(`ファイルは 1〜1,024 バイトにしてください（${file.size} バイト）`);
      const { payload, contentType } = await currentSealPayload();
      const filename = $<HTMLInputElement>('seal-filename').value;
      session = await prepareSealSession({
        container: { contentType, filename, payload },
        network: netSel.value as VaultNetwork,
      });
      // 番号は CSS の ::before で表示し、選択・コピーの対象にしない（単語だけを手で選んで写せるように）。
      // Numbers are shown with CSS ::before so they are not selected or copied (so that only the words can be selected and copied by hand).
      // クリップボードへの書き込みはしない（仕様 6 章の安全規則）。
      // Nothing is written to the clipboard (safety rule in chapter 6 of the spec).
      const box = $('words-box');
      box.textContent = '';
      session.words24.split(' ').forEach((w, i) => {
        const span = document.createElement('span');
        span.className = 'w';
        span.dataset.n = `${String(i + 1).padStart(2, ' ')}. `;
        span.textContent = w;
        box.append(span, '\n');
      });
      $('step-words').hidden = false;
      $('step-fund').hidden = true;
      wordsConfirmed = false;
      builtThtxs = null;
      certInfo = null;
      broadcastDone = false;
      setSealInputsLocked(true);
      setStatus(st, '24 単語を紙に書き写し、下の欄に再入力してください。この単語は暗号資産ウォレットでは使えません。', 'warn');
    } catch (e) {
      session = null;
      setStatus(st, `入力エラー: ${(e as Error).message.startsWith('ファイルは') ? (e as Error).message : friendlyError(e)}`, 'err');
    }
  }, () => !session);

  $('btn-confirm-words').addEventListener('click', () => {
    const st = $('seal-status');
    if (!session) return;
    const typed = normalizeMnemonicInput($<HTMLTextAreaElement>('words-retype').value);
    if (typed !== session.words24) {
      setStatus(st, '再入力が一致しません。単語と順序を確認してください。', 'err');
      return;
    }
    wordsConfirmed = true;
    $<HTMLTextAreaElement>('words-retype').value = '';
    $('words-area').hidden = true;
    $('btn-show-words').hidden = false;
    $('btn-show-words').textContent = '24 単語をもう一度表示';
    $('step-fund').hidden = false;
    $('fund-address').textContent = session.fundingAddress;
    setStatus(st, '確認できました。次に入金してください。', 'ok');
    void refreshQuote();
  });

  async function refreshQuote() {
    if (!session || !wordsConfirmed) return;
    const st = $('fund-status');
    try {
      const rate = parseRateMilli($<HTMLInputElement>('seal-rate').value);
      const preset = $<HTMLSelectElement>('seal-preset').value as ReservePreset;
      const q = session.estimateInitialRequired(rate, preset);
      $('quote').textContent = `TX 数 ${q.txCount} / 手数料 ${q.fees} sats / 予備残高 ${q.reserve} sats / 必要入金額 ${q.totalRequired} sats（${satsToBtcString(q.totalRequired)} BTC）`;
      renderQr($('fund-qr'), `bitcoin:${session.fundingAddress}?amount=${satsToBtcString(q.totalRequired)}`);
      setStatus(st, '', 'info');
    } catch (e) {
      setStatus(st, friendlyError(e), 'err');
    }
  }
  onAsync('btn-fee-estimate', async () => {
    const st = $('fee-status');
    setStatus(st, '推奨手数料率を取得中…', 'info');
    try {
      const client = makeClient(netSel.value as VaultNetwork, 'seal');
      const milli = await client.estimateFeeRateMilli();
      $<HTMLInputElement>('seal-rate').value = formatRateMilli(milli);
      setStatus(st, `推奨手数料率 ${formatRateMilli(milli)} sat/vB を入力しました（30 分程度の目安。1 sat/vB 未満は 1 に切り上げ）。`, 'ok');
      void refreshQuote();
      void refreshByteCounter();
    } catch (e) {
      setStatus(st, `推奨手数料率を取得できませんでした。${friendlyError(e)} 手数料率は手入力もできます。`, 'warn');
    }
  });
  $('seal-rate').addEventListener('input', () => void refreshQuote());
  $('seal-preset').addEventListener('change', () => void refreshQuote());

  onAsync('btn-check-fund', async () => {
    const st = $('fund-status');
    if (!session || !wordsConfirmed) return;
    try {
      const rate = parseRateMilli($<HTMLInputElement>('seal-rate').value);
      const preset = $<HTMLSelectElement>('seal-preset').value as ReservePreset;
      const client = makeClient(session.network, 'seal');
      const utxos = await client.getAddressUtxos(session.fundingAddress);
      const sel = session.selectUtxos(utxos, rate, preset);
      if (sel.shortfall > 0) {
        setStatus(st, `入金不足です（1 承認済みの入金のみ数えます）。追加入金の目安: ${sel.shortfall} sats`, 'warn');
        return;
      }
      const built = session.buildSignedTransactions({ selectedUtxos: sel.selected, rateMilli: rate, preset });
      const changed = builtThtxs !== null && builtThtxs.rootTxid !== built.rootTxid;
      if (!builtThtxs || changed) {
        // 内容が変わったら、古い送信用バックアップのまま送信できないように確認をやり直させる
        // When the content changes, require the confirmation again so that sending cannot proceed with an old send backup
        $<HTMLInputElement>('chk-saved').checked = false;
        $<HTMLButtonElement>('btn-broadcast').disabled = true;
        mainnetConfirmPending = false;
        $<HTMLButtonElement>('btn-broadcast').textContent = '送信';
      }
      certInfo = {
        network: session.network,
        fundingAddress: session.fundingAddress,
        rootTxid: built.rootTxid,
        txids: built.txids.slice(),
        fundingInputs: sel.selected.map((u: AddressUtxo) => ({ txid: u.txid, vout: u.vout, value: u.value })),
        ciphertextBytes: session.ciphertextAndTag.length,
        totalPaidFees: built.totalPaidFees,
        reserveValue: built.finalReserveValue,
        rateMilli: rate,
      };
      builtThtxs = {
        text: built.thtxsText,
        rawTxHex: built.rawTxHex,
        rootTxid: built.rootTxid,
        tailTxid: built.txids[built.txids.length - 1],
      };
      $('step-backup').hidden = false;
      setStatus(
        st,
        changed
          ? `内容が変わったため、署名済み ${built.rawTxHex.length} TX を作り直しました。送信用バックアップを保存し直してください（前のファイルは使えません）。`
          : `署名済み ${built.rawTxHex.length} TX を構築しました。送信用バックアップを保存してください。`,
        changed ? 'warn' : 'ok'
      );
    } catch (e) {
      setStatus(st, friendlyError(e), 'err');
    }
  }, () => !broadcastDone);

  $('btn-save-thtxs').addEventListener('click', () => {
    if (!builtThtxs) return;
    download(`takara-hako-${builtThtxs.rootTxid.slice(0, 8)}.thtxs.txt`, builtThtxs.text, 'text/plain');
  });
  $<HTMLInputElement>('chk-saved').addEventListener('change', (ev) => {
    $<HTMLButtonElement>('btn-broadcast').disabled = !(ev.target as HTMLInputElement).checked || broadcastDone;
  });

  onAsync('btn-broadcast', async () => {
    const st = $('broadcast-status');
    if (!session || !builtThtxs || !certInfo) return;
    // mainnet では取り消せない送信の前に、内容を並べてもう一度押してもらう
    // On mainnet, before an irreversible send, lay out the details and ask the user to press once more
    if (session.network === 'mainnet' && !mainnetConfirmPending) {
      mainnetConfirmPending = true;
      setStatus(
        st,
        `送信内容の確認（mainnet・取り消せません）\n` +
          `TX 数 ${certInfo.txids.length} / 暗号文 ${certInfo.ciphertextBytes} バイト / 手数料率 ${formatRateMilli(certInfo.rateMilli)} sat/vB\n` +
          `手数料の合計 ${certInfo.totalPaidFees} sats / 予備残高 R ${certInfo.reserveValue} sats\n` +
          `Root TXID ${certInfo.rootTxid}\n` +
          'よければ「mainnet に送信する」を押してください。',
        'warn'
      );
      $('btn-broadcast').textContent = 'mainnet に送信する';
      return;
    }
    try {
      const client = makeClient(session.network, 'seal');
      const res = await broadcastOrResumeRawTxs({
        client,
        rawTxHex: builtThtxs.rawTxHex,
        checkExistingFirst: true,
        onProgress: (p) => setStatus(st, `送信中 ${p.index + 1}/${p.total} (${p.action})`, 'info'),
      });
      broadcastDone = true;
      $('step-done').hidden = false;
      $('root-txid').textContent = builtThtxs.rootTxid;
      setStatus(st, `送信完了（新規 ${res.broadcastedCount} / 既存 ${res.skippedExistingCount}）。6 承認で封印完了です。`, 'ok');
    } catch (e) {
      setStatus(st, `送信エラー: ${friendlyError(e)} もう一度「送信」を押すか、送信用バックアップから再開できます。`, 'err');
    }
  }, () => !broadcastDone && $<HTMLInputElement>('chk-saved').checked);

  onAsync('btn-confirmations', async () => {
    const st = $('done-status');
    if (!session || !builtThtxs) return;
    try {
      const client = makeClient(session.network, 'seal');
      const s = await getChainConfirmationStatus({ client, tailTxid: builtThtxs.tailTxid });
      const root = await client.getTxOrNull(builtThtxs.rootTxid);
      const firstBlockHeight = root?.status.confirmed ? root.status.block_height : undefined;
      if (certInfo) {
        certInfo.firstBlockHeight = firstBlockHeight;
        certInfo.tailBlockHeight = s.blockHeight;
        certInfo.confirmations = s.confirmations;
      }
      const heightNote = firstBlockHeight !== undefined ? ` / 最初の承認ブロック高 ${firstBlockHeight}` : '';
      setStatus(
        st,
        (s.isComplete6Conf ? `封印完了（${s.confirmations} 承認）` : `承認数 ${s.confirmations}（6 承認で完了）`) + heightNote,
        s.isComplete6Conf ? 'ok' : 'info'
      );
    } catch (e) {
      setStatus(st, friendlyError(e), 'err');
    }
  });

  $('btn-certificate').addEventListener('click', () => {
    const st = $('done-status');
    if (!certInfo) return;
    try {
      const pdf = certificatePdf({ ...certInfo, issuedAt: new Date() });
      download(`takara-hako-certificate-${certInfo.rootTxid.slice(0, 8)}.pdf`, pdf, 'application/pdf');
      setStatus(st, '封印証明書（PDF）を保存しました。A4 で印刷できます。', 'ok');
    } catch (e) {
      setStatus(st, `封印証明書を作れませんでした: ${friendlyError(e)}`, 'err');
    }
  });

  $<HTMLInputElement>('chk-card').addEventListener('change', (ev) => {
    $<HTMLButtonElement>('btn-close-done').disabled = !(ev.target as HTMLInputElement).checked;
  });
  $('btn-close-done').addEventListener('click', () => {
    resetSealState();
    $<HTMLTextAreaElement>('seal-text').value = '';
    $<HTMLInputElement>('seal-file').value = '';
    $<HTMLInputElement>('seal-filename').value = '';
    void refreshByteCounter();
    setStatus($('seal-status'), '完了画面を閉じました。メモリ上の秘密情報を破棄しました。', 'info');
  });
}

// ---------------------------------------------------------------- 送信の再開
// ---------------------------------------------------------------- Resume sending
let resumeTailTxid: string | null = null;

let resumeNetwork: VaultNetwork | null = null;

function initResume() {
  // 送信の再開のネットワーク。「自動」なら控えファイルのヒントを使い、選んだときはそれを優先する（5.4。ヒントは既定値としてだけ使う）。
  // Network for resuming sending. "Auto" uses the hint in the backup file; an explicit choice takes precedence (5.4; hints are used only as defaults).
  // 封印欄のネットワーク選択（24 単語の生成後は固定）には触れない（DRAFT 8.10）
  // Does not touch the network selection in the sealing section (fixed after the 24 words are generated) (DRAFT 8.10)
  const netSel = $<HTMLSelectElement>('resume-network');
  for (const n of networksForUi()) netSel.add(new Option(n, n));
  onAsync('btn-resume', async () => {
    const st = $('resume-status');
    resumeTailTxid = null;
    resumeNetwork = null;
    try {
      const file = $<HTMLInputElement>('resume-file').files?.[0];
      if (!file) {
        setStatus(st, '送信用バックアップ（.thtxs.txt）を選んでください。', 'warn');
        return;
      }
      const text = await file.text();
      const parsed = parseThtxs(text);
      if (parsed.rawTxHex.length === 0) throw new Error('生 TX がありません');
      // ヒントは UI の既定値としてのみ使う（DRAFT 7.3 5.1 手順 7）
      // Hints are used only as UI defaults (DRAFT 7.3 5.1 step 7)
      const hinted = parsed.hints.network;
      const network: VaultNetwork =
        netSel.value !== 'auto'
          ? (netSel.value as VaultNetwork)
          : hinted && networksForUi().includes(hinted as VaultNetwork)
            ? (hinted as VaultNetwork)
            : 'mainnet';
      const client = makeClient(network, 'seal');
      const res = await resumeFromThtxsText({
        client,
        thtxsText: text,
        onProgress: (p) =>
          setStatus(st, `確認・送信中 ${p.index + 1}/${p.total}（${p.action === 'already_present' ? '到達済み' : '送信'}）`, 'info'),
      });
      resumeTailTxid = decodeBitcoinRawTx(parsed.rawTxHex[parsed.rawTxHex.length - 1]).txid;
      resumeNetwork = network;
      setStatus(
        st,
        `再開しました（${network}）。新規送信 ${res.broadcastedCount} / 到達済み ${res.skippedExistingCount}。Root TXID: ${res.txids[0]}`,
        'ok'
      );
    } catch (e) {
      setStatus(st, `再開できませんでした: ${friendlyError(e)} ネットワークとエンドポイントも確認してください。`, 'err');
    }
  });
  onAsync('btn-resume-confirmations', async () => {
    const st = $('resume-status');
    if (!resumeTailTxid || !resumeNetwork) {
      setStatus(st, '先に再開を実行してください。', 'warn');
      return;
    }
    try {
      const client = makeClient(resumeNetwork, 'seal');
      const s = await getChainConfirmationStatus({ client, tailTxid: resumeTailTxid });
      setStatus(
        st,
        s.isComplete6Conf ? `封印完了（最終 TX が ${s.confirmations} 承認）` : `最終 TX の承認数 ${s.confirmations}（6 承認で完了）`,
        s.isComplete6Conf ? 'ok' : 'info'
      );
    } catch (e) {
      setStatus(st, friendlyError(e), 'err');
    }
  });
}

// ---------------------------------------------------------------- 封印後の保守
// ---------------------------------------------------------------- Post-sealing maintenance
let cpfpPlan: { plan: CpfpPlan; network: VaultNetwork } | null = null;

function initMaintenance() {
  const mtNet = () => $<HTMLSelectElement>('mt-network').value as VaultNetwork;
  const words = () => $<HTMLTextAreaElement>('mt-words').value;
  const resetCpfp = () => {
    cpfpPlan = null;
    $<HTMLButtonElement>('btn-cpfp-send').disabled = true;
  };
  for (const id of ['mt-words', 'mt-network', 'mt-file', 'mt-target']) $(id).addEventListener('change', resetCpfp);

  onAsync('btn-cpfp-plan', async () => {
    const st = $('cpfp-status');
    resetCpfp();
    try {
      const file = $<HTMLInputElement>('mt-file').files?.[0];
      if (!file) {
        setStatus(st, '送信用バックアップ（.thtxs.txt）を選んでください。', 'warn');
        return;
      }
      const network = mtNet();
      const account = await accountFromWords(words(), network);
      const rT = parseRateMilli($<HTMLInputElement>('mt-target').value);
      const plan = await planCpfp({
        client: makeClient(network, 'mt'),
        thtxsText: await file.text(),
        fundingSpkHex: account.scriptPubKeyHex,
        rTargetMilli: rT,
      });
      const enough = plan.parentValue - plan.childFee >= 294;
      setStatus(
        st,
        `未承認 ${plan.unconfirmedCount} TX（実測 ${plan.unconfirmedVsize} vB、支払済み ${plan.unconfirmedPaidFees} sats）。` +
          `目標 ${formatRateMilli(rT)} sat/vB に必要な子 TX の手数料: ${plan.childFee} sats / 予備残高 R: ${plan.parentValue} sats。` +
          (enough ? '' : ' R が足りません。目標を下げてください。'),
        enough ? 'info' : 'warn'
      );
      if (enough) {
        cpfpPlan = { plan, network };
        $<HTMLButtonElement>('btn-cpfp-send').disabled = false;
      }
    } catch (e) {
      setStatus(st, `計算できませんでした: ${friendlyError(e)}`, 'err');
    }
  });

  onAsync('btn-cpfp-send', async () => {
    const st = $('cpfp-status');
    if (!cpfpPlan) return;
    try {
      const { plan, network } = cpfpPlan;
      const account = await accountFromWords(words(), network);
      const r = await sendCpfp({ client: makeClient(network, 'mt'), account, network, plan });
      setStatus(st, `CPFP 子 TX を送信しました: ${r.txid}（手数料 ${r.fee} sats、残り ${r.outputValue} sats は同じアドレスに戻ります）。Root TXID は変わりません。`, 'ok');
      resetCpfp();
    } catch (e) {
      setStatus(st, `送信できませんでした: ${friendlyError(e)}`, 'err');
    }
  }, () => cpfpPlan !== null);

  // 送る前に入力数・手数料・受取額を表示する（4.4）。「内容を確認」が成功するまで確認のチェックは押せない（DRAFT 8.10）
  // Show the input count, fee and amount received before sending (4.4). The confirmation checkbox cannot be checked until "Check details" succeeds (DRAFT 8.10)
  let sweepRisky = false;
  const updateSweepSend = () => {
    $<HTMLButtonElement>('btn-sweep-send').disabled =
      !$<HTMLInputElement>('chk-sweep').checked || (sweepRisky && !$<HTMLInputElement>('chk-sweep-abandon').checked);
  };
  const resetSweep = () => {
    sweepRisky = false;
    $('sweep-abandon-area').hidden = true;
    $<HTMLInputElement>('chk-sweep-abandon').checked = false;
    $<HTMLInputElement>('chk-sweep').checked = false;
    $<HTMLInputElement>('chk-sweep').disabled = true;
    $<HTMLButtonElement>('btn-sweep-send').disabled = true;
  };
  for (const id of ['mt-words', 'mt-network', 'mt-recipient', 'mt-sweep-rate']) $(id).addEventListener('input', resetSweep);
  $('mt-network').addEventListener('change', resetSweep);

  const runSweep = async (dryRun: boolean) => {
    const st = $('sweep-status');
    try {
      const network = mtNet();
      const recipient = $<HTMLInputElement>('mt-recipient').value.trim();
      if (!recipient) throw new Error('宛先アドレスを入力してください');
      const r = await planAndSendSweep({
        client: makeClient(network, 'mt'),
        words24: words(),
        network,
        recipientAddress: recipient,
        rateMilli: parseRateMilli($<HTMLInputElement>('mt-sweep-rate').value),
        dryRun,
        abandonUnfinishedSeal: !dryRun && sweepRisky && $<HTMLInputElement>('chk-sweep-abandon').checked,
      });
      const detail = `入力 ${r.inputCount} 個 / 手数料 ${r.fee} sats / 受取額 ${r.outputValue} sats（${satsToBtcString(r.outputValue)} BTC）→ ${recipient}` +
        (r.skippedUneconomic ? ` / 手数料に見合わない UTXO ${r.skippedUneconomic} 個は残します` : '') +
        (r.skippedUnconfirmed ? ` / 未承認の UTXO ${r.skippedUnconfirmed} 個は残します` : '');
      if (dryRun) {
        sweepRisky = r.risk !== 'none';
        $('sweep-abandon-area').hidden = !sweepRisky;
        setStatus(
          st,
          (sweepRisky
            ? `注意: この宝箱の封印は完成していません（${r.risk}）。いまスイープすると、残りの TX を送れなくなり、24 単語で復元できなくなることがあります。続ける場合は再送信を先に試してください。\n`
            : '') + `確認: ${detail}`,
          sweepRisky ? 'warn' : 'info'
        );
        $<HTMLInputElement>('chk-sweep').disabled = false;
      } else {
        setStatus(st, `スイープを送信しました: ${r.txid}。${detail}`, 'ok');
        resetSweep();
      }
    } catch (e) {
      setStatus(st, `${dryRun ? '確認' : '送信'}できませんでした: ${friendlyError(e)}`, 'err');
      resetSweep();
    }
  };
  onAsync('btn-sweep-plan', async () => {
    resetSweep();
    await runSweep(true);
  });
  $('chk-sweep').addEventListener('change', updateSweepSend);
  $('chk-sweep-abandon').addEventListener('change', updateSweepSend);
  onAsync('btn-sweep-send', () => runSweep(false), () => $<HTMLInputElement>('chk-sweep').checked && (!sweepRisky || $<HTMLInputElement>('chk-sweep-abandon').checked));
}

// ---------------------------------------------------------------- 復元
// ---------------------------------------------------------------- Recovery
let lastRecovered: VaultRecoveryItem | null = null;

function showRecovered(item: VaultRecoveryItem) {
  lastRecovered = item;
  const c = item.container;
  $('rec-result').hidden = false;
  $('rec-filename').textContent = c.filename || '(名前なし)';
  $('rec-warnings').textContent = c.warnings.join('\n');
  $('rec-text').textContent =
    c.contentType === ContentType.UTF8_TEXT && c.warnings.length === 0
      ? new TextDecoder().decode(c.payload)
      : `(${c.payload.length} バイト。下のボタンで保存できます)`;
}

/** 自動判定で探すネットワークの順序（テストビルドでは regtest も最後に探す） */
/** Order of networks searched by auto-detection (test builds also search regtest last) */
function networksToSearch(): VaultNetwork[] {
  const sel = $<HTMLSelectElement>('rec-network').value;
  if (sel !== 'auto') return [sel as VaultNetwork];
  return networksForUi();
}

// ページ上限に達したときの続行用の状態（DRAFT 7.3 5.2 経路 A 手順 3）。画面では「続ける」「中止」だけを出す
// State for continuing when the page limit is reached (DRAFT 7.3 5.2 path A step 3). The UI shows only "Continue" and "Stop"
let pathAResume: { words: string; network: VaultNetwork; cursor: string; remaining: VaultNetwork[]; notice: string } | null = null;

/** 1 語目の形式識別子が 1.0 のものでないときの案内（探す順番はエンジンの autoOrder が決める） */
/** Guidance when the format identifier in the first word is not a 1.0 one (the search order is decided by the engine's autoOrder) */
const UNKNOWN_FORMAT_NOTICE =
  'この 24 単語は、新しい版の宝箱で作られた可能性があります（1 語目の形式識別子が 1.0 のものではありません）。1.0 の方法で探します。\n';

/**
 * 24 単語だけで復元する（経路 A）。ネットワークが「自動」なら順に探し、見つかったところで止める。
 * Recover from the 24 words alone (path A). If the network is "Auto", search in order and stop once found.
 * ページ上限に達したら、そのネットワークで続けるか中止するかを選んでもらう。
 * When the page limit is reached, let the user choose whether to continue on that network or stop.
 */
async function runPathA(params: { words: string; networks: VaultNetwork[]; autoOrder?: boolean; startCursor?: string; notice?: string }) {
  let notice = params.notice ?? '';
  const st = $('rec-status');
  $('rec-pagelimit').hidden = true;
  pathAResume = null;
  const auto = params.networks.length > 1;
  const label = (network: VaultNetwork) => (auto ? `${network} を探しています` : '履歴を走査中');
  // 複数のネットワークを順に探す（5.2.1 手順 2。エンジンの recoverByWordsAcrossNetworks）。1 つだけのときは例外をそのまま投げる
  // Search multiple networks in order (5.2.1 step 2; the engine's recoverByWordsAcrossNetworks). With only one, the exception is thrown as is
  const r = await recoverByWordsAcrossNetworks({
    words24: params.words,
    networks: params.networks,
    clientFor: (network) =>
      makeClient(network, 'rec', (info) => {
        // HTTP 429 で待っている間は、そのことを表示する（5.2.1 手順 3）。次の進捗で上書きされる
        // While waiting because of HTTP 429, show that (5.2.1 step 3). Overwritten by the next progress update
        if (info.status === 429)
          setStatus(st, `${label(network)}: 接続先が混み合っているため ${Math.ceil(info.waitMs / 1000)} 秒待っています（HTTP 429・${info.attempt} 回目）…`, 'info');
      }),
    autoOrder: params.autoOrder,
    onPlan: (_order, formatKnown) => {
      if (!formatKnown) notice = UNKNOWN_FORMAT_NOTICE + notice;
    },
    startCursorConfirmedTxid: params.startCursor,
    onNetworkStart: (network) => setStatus(st, `${label(network)}…`, 'info'),
    onProgress: (network, p) =>
      setStatus(
        st,
        `${label(network)}: ${p.pagesFetched} ページ / 確認済み ${p.confirmedTxScanned} 件 / ${(p.elapsedMs / 1000).toFixed(1)} 秒` +
          (p.lowestBlockHeightSeen !== undefined ? ` / 到達ブロック高 ${p.lowestBlockHeightSeen}` : ''),
        'info'
      ),
  });
  const failed = r.failed.map((f) => `${f.network}（${friendlyError(f.error)}）`);
  if (r.status === 'recovered') {
    showRecovered(r.outcome.primary);
    setStatus(
      st,
      `${notice}復元に成功しました（${r.network}、${r.outcome.allRecovered.length} 件の候補）。` +
        (failed.length ? `\n接続できなかったネットワーク: ${failed.join(' / ')}` : ''),
      'ok'
    );
    return;
  }
  if (r.status === 'page_limit_reached') {
    const out = r.outcome;
    const network = r.network;
    pathAResume = { words: params.words, network, cursor: out.nextCursorConfirmedTxid, remaining: r.remaining, notice };
    $('rec-pagelimit').hidden = false;
    setStatus(
      st,
      `${notice}ページ上限に達しました（${network}: ${out.progress.pagesFetched} ページ / 確認済み ${out.progress.confirmedTxScanned} 件` +
        (out.progress.lowestBlockHeightSeen !== undefined ? ` / 到達ブロック高 ${out.progress.lowestBlockHeightSeen}` : '') +
        '）。入金アドレスに多くの送金が届いているため、探すのに時間がかかっています。「さらに 40 ページ続ける」で最後まで探せます。',
      'warn'
    );
    return;
  }
  if (r.status === 'fetch_failed') {
    setStatus(
      st,
      `${notice}記録は見つかりましたが、続きの取得で通信に失敗しました（${r.network}、Root TXID ${r.error.rootTxid}）: ${friendlyError(r.error)}`,
      'err'
    );
    return;
  }
  if (r.status === 'not_found' && r.incomplete.length) {
    setStatus(
      st,
      `${notice}封印の書き込みが途中の記録があります（${r.incomplete.join('、')}）。スイープはせず、送信用バックアップ（.thtxs.txt）から再送信してください。`,
      'warn'
    );
    return;
  }
  setStatus(
    st,
    notice + (failed.length ? '探しきれませんでした。接続できなかったネットワークがあるため、記録がないとは言えません。' : '見つかりませんでした。') + '単語違い・承認待ち・接続先の障害・ネットワーク違いなどが考えられ、原因は断定できません。' +
      (failed.length ? `\n接続できなかったネットワーク: ${failed.join(' / ')}` : ''),
    'warn'
  );
}

function initRestore() {
  const recNet = $<HTMLSelectElement>('rec-network');
  for (const n of networksForUi()) recNet.add(new Option(n, n));

  onAsync('btn-pl-continue', async () => {
    const st = $('rec-status');
    if (!pathAResume) return;
    try {
      const { words, network, cursor, remaining, notice } = pathAResume;
      await runPathA({ words, networks: [network, ...remaining], startCursor: cursor, notice });
    } catch (e) {
      setStatus(st, `復元できませんでした: ${friendlyError(e)} 原因は断定できません。`, 'err');
    }
  });
  $('btn-pl-abort').addEventListener('click', () => {
    $('rec-pagelimit').hidden = true;
    pathAResume = null;
    setStatus($('rec-status'), '中止しました。', 'info');
  });

  onAsync('btn-recover', async () => {
    const st = $('rec-status');
    $('rec-result').hidden = true;
    $('rec-pagelimit').hidden = true;
    pathAResume = null;
    try {
      const words = $<HTMLTextAreaElement>('rec-words').value;
      words24ToEntropy32(words); // 事前検証（単語数・辞書・チェックサム）
                                 // Pre-validation (word count, dictionary, checksum)
      if (recNet.value === 'auto' && $<HTMLInputElement>('rec-endpoint').value.trim()) {
        setStatus(st, 'エンドポイントを指定したときは、詳細設定でネットワークも選んでください。', 'warn');
        return;
      }
      // 自動のときは、形式識別子（1 語目）をヒントに探す順番をエンジンが決める。未知の形式でも 1.0 / Bitcoin の探し方は必ず試す（5.2）
      // In auto mode, the engine decides the search order using the format identifier (first word) as a hint. Even for an unknown format, the 1.0 / Bitcoin search is always tried (5.2)
      await runPathA({ words: normalizeMnemonicInput(words), networks: networksToSearch(), autoOrder: recNet.value === 'auto' });
    } catch (e) {
      const msg = (e as Error).message;
      if (/endpoint/i.test(msg)) {
        setStatus(st, friendlyError(e), 'err');
        return;
      }
      setStatus(st, `復元できませんでした: ${friendlyError(e)} 原因は断定できません。`, 'err');
    }
  });

  $('btn-save-raw').addEventListener('click', () => {
    if (lastRecovered) download('takara-hako-raw-decrypted.bin', lastRecovered.container.rawDecrypted);
  });
  $('btn-save-file').addEventListener('click', () => {
    if (lastRecovered) download(lastRecovered.container.sanitizedFilename, lastRecovered.container.payload);
  });
}

export function initApp() {
  if (typeof __TH_TEST__ !== 'undefined' && __TH_TEST__) {
    $('test-banner').hidden = false;
  }
  initSeal();
  initResume();
  initMaintenance();
  initRestore();
  void entropy32ToWords24;
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', initApp);
}
