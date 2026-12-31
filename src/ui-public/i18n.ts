// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/**
 * 一般公開版の言語の切り替え（DRAFT 8.3 7.9）。
 * Language switching for the public edition (DRAFT 8.3 7.9).
 * - 画面の固定の文言: テンプレートの data-i18n / data-i18n-html / data-i18n-ph / data-i18n-aria に鍵を付け、
 * - Fixed UI text: keys are attached to the template via data-i18n / data-i18n-html / data-i18n-ph / data-i18n-aria;
 *   日本語は最初の HTML から読み取り、英語は EN_TEMPLATE から入れる。
 *   Japanese is read from the initial HTML and English is filled in from EN_TEMPLATE.
 * - スクリプトが出す文言: 日本語と英語の組（Msg）で持ち、setText で要素に結びつけておく。
 * - Text produced by scripts: held as Japanese/English pairs (Msg) and bound to elements with setText.
 *   言語を切り替えると、結びついた要素を新しい言語で書き直す（入力内容・ステージ・秘密情報には触れない）。
 *   When the language is switched, the bound elements are rewritten in the new language (inputs, the stage and secrets are not touched).
 * - 選んだ言語は保存しない（localStorage・Cookie を使わない。6.1）。
 * - The chosen language is not saved (no localStorage or cookies. 6.1).
 */
import { Lang, Msg } from '../ui/msg';
import { EN_TEMPLATE } from './i18n-en';

export type { Lang, Msg };
export { L, cat } from '../ui/msg';

let lang: Lang = 'ja';
export const getLang = (): Lang => lang;

/** Msg を今の言語の文字列にする（文字列はそのまま） */
/** Turns a Msg into a string in the current language (strings are returned as is) */
export const S = (m: Msg | string): string => (typeof m === 'string' ? m : m[lang]);

/**
 * 初期言語。URL の ?lang= / #lang= を最優先し、なければブラウザの言語設定を先頭から見る。
 * Initial language. URL ?lang= / #lang= takes top priority; otherwise the browser's language settings are checked from the top.
 * 日本語でも英語でもないときは英語。
 * If it is neither Japanese nor English, English is used.
 */
export function detectLang(search: string, hash: string, languages: readonly string[]): Lang {
  const m = /(?:^|[?&#])lang=(ja|en)(?![\w-])/i.exec(`${search}&${hash}`);
  if (m) return m[1].toLowerCase() as Lang;
  for (const l of languages) {
    const p = l.toLowerCase();
    if (p === 'ja' || p.startsWith('ja-')) return 'ja';
    if (p === 'en' || p.startsWith('en-')) return 'en';
  }
  return 'en';
}

// ------------------------------------------------------------------ スクリプトが出す文言
// ------------------------------------------------------------------ Text produced by scripts

const bound = new Map<HTMLElement, Msg>();

/** 要素の文言を設定する。Msg なら言語の切り替えに追従する。文字列（値など）は追従しない */
/** Sets an element's text. A Msg follows language switches; plain strings (values, etc.) do not */
export function setText(el: HTMLElement, m: Msg | string) {
  if (typeof m === 'string') {
    bound.delete(el);
    el.textContent = m;
  } else {
    bound.set(el, m);
    el.textContent = m[lang];
  }
}

// ------------------------------------------------------------------ 画面の固定の文言
// ------------------------------------------------------------------ Fixed UI text

type StaticKind = 'text' | 'html' | 'ph' | 'aria';
const KINDS: [StaticKind, string][] = [
  ['text', 'data-i18n'],
  ['html', 'data-i18n-html'],
  ['ph', 'data-i18n-ph'],
  ['aria', 'data-i18n-aria'],
];
const jaOriginal = new Map<string, string>();

function read(el: HTMLElement, kind: StaticKind): string {
  if (kind === 'text') return el.textContent ?? '';
  if (kind === 'html') return el.innerHTML;
  if (kind === 'ph') return el.getAttribute('placeholder') ?? '';
  return el.getAttribute('aria-label') ?? '';
}
function write(el: HTMLElement, kind: StaticKind, v: string) {
  if (kind === 'text') el.textContent = v;
  // EN_TEMPLATE はビルドに同梱した固定の文言だけ（利用者の入力や通信の内容は入らない）
  // EN_TEMPLATE contains only fixed text bundled into the build (no user input or network content)
  else if (kind === 'html') el.innerHTML = v;
  else if (kind === 'ph') el.setAttribute('placeholder', v);
  else el.setAttribute('aria-label', v);
}

/** テンプレートの鍵の一覧（試験で使う） */
/** List of template keys (used in tests) */
export function staticKeys(root: ParentNode): string[] {
  const out: string[] = [];
  for (const [, attr] of KINDS) root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => out.push(el.getAttribute(attr)!));
  return out;
}

function applyStatic(root: ParentNode) {
  for (const [kind, attr] of KINDS) {
    root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => {
      const key = el.getAttribute(attr)!;
      if (!jaOriginal.has(key)) jaOriginal.set(key, read(el, kind));
      write(el, kind, lang === 'en' ? (EN_TEMPLATE[key] ?? jaOriginal.get(key)!) : jaOriginal.get(key)!);
    });
  }
}

// ------------------------------------------------------------------ 切り替え
// ------------------------------------------------------------------ Switching

const hooks: (() => void)[] = [];
/** 言語を切り替えたときに呼ぶ処理（ステージ表示など、スクリプトが組み立てる部分の描き直し） */
/** Handlers called when the language is switched (redrawing parts built by scripts, such as the stage display) */
export function onLangChange(fn: () => void) {
  hooks.push(fn);
}

export function setLang(l: Lang) {
  lang = l;
  document.documentElement.lang = l;
  applyStatic(document);
  for (const [el, m] of bound) {
    if (el.isConnected) el.textContent = m[lang];
    else bound.delete(el); // 画面から外れた要素（作り直したスピナーなど）
                           // Elements no longer on the page (such as recreated spinners)
  }
  for (const h of hooks) h();
}
