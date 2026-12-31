# Security

[日本語](#日本語)

## Reporting a vulnerability

Please report privately through GitHub: **[Report a vulnerability](https://github.com/Ra1cho/Takara-Hako/security/advisories/new)**. Do not open a public issue.

**Never send your 24 words, a private key, or the contents of a real box.** Reproduce the problem with a new box on testnet4.

Please include:

- the SHA-256 of the HTML file, or the commit you used
- your browser and operating system
- the steps to reproduce the problem and what an attacker could gain

This project is maintained on a best-effort basis. We aim to reply within 7 days, but cannot guarantee it. Please give us a chance to publish a fix before you disclose the problem.

## What matters most

In order of priority:

1. A sealed record that cannot be opened with the correct 24 words, or a change that would break records already sealed
2. Anything that reveals the 24 words, the keys or the contents
3. Loss of the funds deposited for sealing
4. A published file that does not match the source code

Takara-hako Format 1 is fixed. If a flaw is found in the format itself, we will publish the flaw and define a new format version, because records already on the blockchain cannot be changed.

## Known limitations

These are known and described in the [README](README.md#risks), so they do not need a report:

- Anyone who has the 24 words can open the box.
- Records can be recognized as Takara-Hako records, and their size and time are public.
- Small payments sent to an address by others can slow down the search.
- The server the app uses can see the IP address and the address being looked up.
- Text left in browser memory, the clipboard, or a printer cannot be reliably erased by the app.

## Supported versions

Only the latest release receives fixes.

## Fake versions

A copy that steals the 24 words is the most likely attack on users. If you find one, please report it through the same link.

---

## 日本語

脆弱性を見つけた方は、公開の Issue ではなく、GitHub の非公開の窓口からご連絡ください: **[脆弱性を報告する](https://github.com/Ra1cho/Takara-Hako/security/advisories/new)**

**24 単語、秘密鍵、実際に使っている宝箱の中身は、絶対に送らないでください。** testnet4 で新しく作った宝箱で再現してください。

次の内容を書いてください。

- 使った HTML ファイルの SHA-256、またはコミット
- ブラウザと OS
- 再現の手順と、攻撃者に何ができるか

保守はできる範囲で行っています。7 日以内の返信を目標にしていますが、保証はできません。修正版を出すまで、公表をお待ちいただけると助かります。

24 単語を盗む偽物を見つけたときも、同じ窓口からお知らせください。
