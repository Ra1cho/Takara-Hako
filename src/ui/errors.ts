// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { EsploraHttpError } from '../network/esplora';
import { RecordFetchError } from '../engine/recoverer';
import { L, Msg } from './msg';

/**
 * エンジン層の例外（英語）を、利用者向けの文言（原因と次にすること）に置き換える（A5）。
 * Replaces engine-layer exceptions (in English) with user-facing messages (the cause and what to do next) (A5).
 * 日本語と英語の組で返す（一般公開版の英語対応。DRAFT 8.3）。テスト用 UI は friendlyError（日本語）を使う。
 * Returns a Japanese/English pair (English support in the public edition. DRAFT 8.3). The test UI uses friendlyError (Japanese).
 * 対応表にないものは元の文言を括弧内に残す（原因の調査に使えるように）。
 * For anything not in the mapping table, the original message is kept in parentheses (so it can be used to investigate the cause).
 * 秘密情報（24 単語など）はエンジンの例外に含まれないが、単語表にない単語だけはその単語を示す。
 * Secrets (such as the 24 words) are not included in engine exceptions, but a word that is not in the word list is shown.
 */
export function friendlyError(e: unknown): string {
  return friendlyErrorMsg(e).ja;
}

export function friendlyErrorMsg(e: unknown): Msg {
  // 記録は見つかったが続きを取得できなかったとき: 通信の失敗の理由を示す
  // Record found but the rest could not be fetched: show the reason for the communication failure
  if (e instanceof RecordFetchError) return friendlyErrorMsg(e.cause);
  const msg = e instanceof Error ? e.message : String(e);
  const status = e instanceof EsploraHttpError ? e.status : /HTTP (\d{3})/.exec(msg)?.[1] ? Number(/HTTP (\d{3})/.exec(msg)![1]) : undefined;

  if (status === 429) return L('接続先が混み合っています（HTTP 429）。しばらく待ってから、もう一度お試しください。', 'The server is busy (HTTP 429). Please wait a while and try again.');
  if (status !== undefined && status >= 500)
    return L(
      `接続先でエラーが起きました（HTTP ${status}）。しばらく待つか、詳細設定で別の接続先を指定してください。`,
      `The server returned an error (HTTP ${status}). Please wait a while, or set a different server in Advanced settings.`
    );
  if (/fetch failed|Failed to fetch|NetworkError|Load failed|network error|aborted|timed? ?out|ECONN/i.test(msg))
    return L(
      '接続先に接続できませんでした。インターネット接続を確認するか、詳細設定で別の接続先を指定してください。',
      'Could not connect to the server. Check your internet connection, or set a different server in Advanced settings.'
    );

  let m: RegExpExecArray | null;
  if (msg === '24 words are required') return L('24 単語を入力してください。', 'Please enter the 24 words.');
  if ((m = /^Expected exactly 24 words, got (\d+)/.exec(msg))) return L(`24 単語が必要です（入力は ${m[1]} 単語）。`, `24 words are needed (you entered ${m[1]}).`);
  if ((m = /^Word #(\d+) \("(.*)"\) is not in the BIP-39/.exec(msg)))
    return L(
      `${m[1]} 番目の単語「${m[2]}」は単語表にありません。つづりを確認してください。`,
      `Word ${m[1]} ("${m[2]}") is not in the word list. Please check the spelling.`
    );
  if (/checksum mismatch/i.test(msg)) return L('24 単語の検査に合いません。単語の順序とつづりを確認してください。', 'The 24 words did not pass the check. Please check their order and spelling.');

  if (/Invalid fee rate|Fee rate must be between|Fee rate exceeds/.test(msg))
    return L(
      '手数料率は 1〜10,000 sat/vB、小数点以下 3 桁までの数で入力してください。',
      'Enter a fee rate from 1 to 10,000 sat/vB, with up to 3 decimal places.'
    );
  if (/must have at least 1 confirmation/.test(msg))
    return L(
      '入金がまだ承認されていません。1 承認されてから、もう一度押してください。',
      'The deposit is not confirmed yet. Please press again after it has 1 confirmation.'
    );
  if (/is less than totalRequired|Insufficient funds/.test(msg)) return L('入金額が足りません。追加で入金してから、もう一度押してください。', 'The deposit is not enough. Please send more, then press again.');
  if (/^Payload must be/.test(msg)) return L('本文は 1〜1,024 バイト（日本語で約 340 文字）までにしてください。', 'The text must be 1–1,024 bytes (about 1,000 English characters).');
  if (/^Filename exceeds 32 bytes/.test(msg)) return L('ファイル名は 32 バイト（日本語で約 10 文字）までにしてください。', 'The file name must be 32 bytes or less (32 English characters).');
  if (/^Filename/.test(msg))
    return L(
      'ファイル名に使えない文字が含まれています（/ \\ : * ? " < > | や制御文字、末尾の点・空白、CON などの予約名は使えません）。',
      'The file name contains characters that cannot be used (/ \\ : * ? " < > |, control characters, a trailing dot or space, and reserved names such as CON are not allowed).'
    );

  if (/^(Invalid endpoint URL|Endpoint must)/.test(msg))
    return L(
      '接続先の指定が正しくありません。https:// で始まる URL をカンマ区切りで入力してください。',
      'The server setting is not valid. Enter URLs starting with https://, separated by commas.'
    );

  if (/Recipient must be different from the funding address/.test(msg))
    return L(
      '宛先が宝箱の入金アドレスと同じです。通常のウォレットのアドレスを指定してください。',
      "The destination is the vault's own deposit address. Please enter an address from your regular wallet."
    );
  if (/already pay the target fee rate/.test(msg))
    return L(
      'いまの手数料は、すでに目標の手数料率に届いています。早める必要はありません。',
      'The current fee already meets the target fee rate. There is no need to speed up.'
    );
  if (/may make this seal impossible to complete/.test(msg))
    return L(
      '封印が終わっていないため、送金しませんでした。もう一度「内容を確認」を押してください。',
      'Nothing was sent, because the seal is not finished. Please press "Review" again.'
    );
  if (/No confirmed UTXO worth sweeping|No UTXOs to sweep/.test(msg))
    return L('回収できる残高（承認済みで手数料に見合うもの）がありません。', 'There is no balance to get back (confirmed and worth the fee).');
  if (/below dust threshold/.test(msg))
    return L(
      '手数料を引くと残りが少なすぎて送れません（294 sats 未満）。手数料率を下げてください。',
      'After the fee, the amount left is too small to send (under 294 sats). Please lower the fee rate.'
    );
  if (/(Invalid address|Unknown (letter|version)|bech32|checksum)/i.test(msg))
    return L(
      '宛先アドレスが正しくありません。ネットワーク（mainnet・testnet4・signet）が合っているかも確認してください。',
      'The destination address is not valid. Also check that the network (mainnet, testnet4, signet) matches.'
    );

  if (/No raw transactions|Invalid raw transaction line/.test(msg))
    return L(
      '送信用バックアップ（.thtxs.txt）を読み取れませんでした。保存したファイルを選んでいるか確認してください。',
      'Could not read the send backup file (.thtxs.txt). Please check that you chose the file you saved.'
    );

  return L(`処理できませんでした（${msg}）。`, `Could not complete the operation (${msg}).`);
}
