# Takara-Hako (宝箱)

[日本語版 README](README.ja.md)

Takara-Hako ("treasure box" in Japanese) encrypts a short message or small file on your own device and records it on the Bitcoin blockchain. To open it again, you need 24 words written on paper, and nothing else: no account, no company, no backup file.

It is a single HTML file that you download and open in your browser. It is for small, important things, up to 1,024 bytes: a note to your family, the key points of a will, a hint that leads to something else.

> [!CAUTION]
> **Known problem in 1.0.0: do not use "Get your reserve funds back" while a seal is unfinished.**
>
> If the writing to the blockchain stopped partway, that button can spend the money the remaining writes depend on. The box then **cannot be completed, and the 24 words alone can no longer open it.** The app does not warn you about this.
>
> - Use the button only after sealing is complete (6 confirmations) and you have opened the box once with the 24 words.
> - If sealing stopped partway, choose **Need help?** → **Check sealing status / resume sending** and load your send backup file.
> - If you have already used the button on an unfinished box, keep the send backup file and the 24 words. If the file is complete, the contents can still be read from it with the [recovery tool](format/tool/takara_recover.py) (`recover --raw`).
>
> Boxes that finished sealing are not affected. A fix is being prepared.

> [!WARNING]
> **Read this before you seal anything.**
>
> - **The 24 words are the only key.** If you lose them, nobody can recover the contents, including the author. If someone else sees them, that person can read the contents.
> - **What you seal cannot be deleted or changed.** The encrypted data stays public. If the words leak in ten years, the contents leak in ten years.
> - **Sealing costs real bitcoin by default.** Fees cannot be refunded. Use Practice first.
> - **There is no warranty.** Takara-Hako does not promise that your data will be kept forever, that it is absolutely safe, or that it can always be recovered.
> - **It has not been audited by an independent third party.**
>
> The full list is in [Risks](#risks).

## Real money and practice

**The app seals on the real Bitcoin network (mainnet) unless you choose otherwise. This costs real bitcoin.** Network fees cannot be refunded, and a record cannot be taken back once it is written.

The author has not yet completed a seal on mainnet. Testing so far has used test networks and local nodes.

Start with **Practice** on the first screen. It uses testnet4, a test network whose coins have no value. Go all the way through, including opening what you sealed. Test networks can be reset or abandoned, so do not keep anything you need there.

## Get it and check it

1. Download `takara-hako-public.html` from the [releases page](https://github.com/Ra1cho/Takara-Hako/releases). This is the only official source.
2. Check that its SHA-256 matches:

   ```text
   9a78b720ecfd474ee7f98375752b5b08cb0e6fcef079d2fa2c37fa58f83d3aa7  takara-hako-public.html
   ```

   | System | Command |
   |---|---|
   | Windows (PowerShell) | `Get-FileHash takara-hako-public.html -Algorithm SHA256` |
   | macOS | `shasum -a 256 takara-hako-public.html` |
   | Linux | `sha256sum takara-hako-public.html` |

3. Open the file from your own device.

**Type your 24 words only into a file you downloaded and checked yourself.** Never type them into a website, a chat, a form or an email, even one that calls itself Takara-Hako. Nobody helping you will ever need them.

You do not have to trust the hash we publish. You can build the same file from source and compare: see [REPRODUCIBLE_BUILD.md](REPRODUCIBLE_BUILD.md).

## How it works

**Sealing**

1. Enter a message or choose a file (1 to 1,024 bytes).
2. Write down the 24 words the app creates, then type them back in to confirm.
3. Send the amount shown to the address the app displays. This pays the network fees, plus a reserve in case confirmation is slow. An unused reserve can be sent back to your own wallet.
4. Save the send backup file, then write to the blockchain. The file is only for resuming or speeding up an interrupted send. You do not need it to open the box.
5. Wait for 6 confirmations.
6. Practice opening it on another device or browser, using only the paper.

**Opening**

Enter the 24 words. The app works out where the record is, fetches it and decrypts it on your device.

The app is available in English and Japanese. Sealing and opening both need an internet connection.

## Risks

### Things nobody can undo

- **Lost words.** There is no reset and no recovery service.
- **Leaked words.** The encrypted data is public, so anyone with the words can open it at any time. Do not photograph them, store them on a computer or phone, or copy them to the clipboard. If you print them, use a printer at home. Do not use "Save as PDF", a shared printer or cloud printing.
- **Permanent publication.** A sealed record cannot be deleted, updated or revoked. Do not seal anything that is illegal to publish or that belongs to someone else.

### Things that may stop you from opening it

- **Data sources.** The app reads the blockchain through public servers that use the Esplora API. If those servers disappear, you will need another server or another tool. Many Bitcoin nodes discard old blocks.
- **Spam.** Anyone can send tiny payments to the address of a sealed record. This cannot damage the record, but it can make the search slower.
- **Browsers change.** We cannot promise that this file will run in browsers decades from now. That is why the [format specification](format/) is public: another program can be written from it.
- **Bugs.** This is new software. Practice opening every box you seal.

### Things others can see

- **That it is a Takara-Hako record.** Each one carries a recognizable marker.
- **Its size, its time, and where the payment came from.** If you pay directly from an exchange, the exchange can link the record to your identity. Pay from your own wallet.
- **Your lookups.** The server the app talks to can see your IP address and the address it is asked about. You can choose another server in the advanced settings.

The contents and the file name are encrypted and are not visible. Takara-Hako does not make you anonymous.

### Things that may change

- AES-256 is believed to withstand known quantum attacks with a wide margin, but nobody can guarantee the future.
- Bitcoin's relay rules may change so that new boxes cannot be sealed this way. Existing records are unlikely to be affected.
- If your browser or operating system produces weak random numbers, the 24 words will be weak too.

## What has been tested

Automated tests cover the cryptography, the record format, the screens (Chromium, Firefox and WebKit) and local Bitcoin nodes running several versions of Bitcoin Core. Records have been sealed and opened on testnet4 and signet.

Not yet done: a seal on mainnet, manual testing on Safari on a Mac, and an independent audit.

## If Takara-Hako disappears

Your record does not depend on this project. The repository contains what someone needs to write a new opening tool:

- [`format/`](format/): the Takara-hako Format 1 specification, test vectors for checking an implementation, and a small recovery tool in Python
- [DESIGN_RATIONALE.md](DESIGN_RATIONALE.md): why the format is the way it is

Keep a copy of these alongside the app if the record matters to you.

## Documents

| Document | Contents |
|---|---|
| [PHILOSOPHY.md](PHILOSOPHY.md) | Why Takara-Hako exists |
| [DESIGN_RATIONALE.md](DESIGN_RATIONALE.md) | Reasons behind the design |
| [REPRODUCIBLE_BUILD.md](REPRODUCIBLE_BUILD.md) | Building the same file from source |
| [SECURITY.md](SECURITY.md) | Reporting a vulnerability |
| [TRADEMARKS.md](TRADEMARKS.md) | Using the name |
| [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) | Libraries included in the app |

## License

| What | License |
|---|---|
| Source code, scripts, tests, format specification and test vectors | [MIT](LICENSE) |
| Philosophy and other documents | [CC BY 4.0](LICENSES/CC-BY-4.0.txt) |

Copyright (c) 2026 Ra1cho. When you share the CC BY 4.0 documents, credit "Ra1cho, Takara-Hako".

You may reimplement, modify and redistribute Takara-Hako without asking anyone, as long as you follow these licenses. Please use a different name for modified versions: see [TRADEMARKS.md](TRADEMARKS.md).

The author does not intend to patent Takara-Hako. The design is published so that it becomes public knowledge, for everyone.
