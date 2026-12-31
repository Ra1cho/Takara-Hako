# Third-party licenses

## Included in the app

These libraries are bundled into `takara-hako-public.html` and `takara-hako.html`. All of them use the MIT license.

| Package | Version | Used for | Copyright |
|---|---|---|---|
| [`@noble/curves`](https://www.npmjs.com/package/@noble/curves/v/1.9.7) | 1.9.7 | secp256k1 keys and signatures | (c) 2022 Paul Miller (https://paulmillr.com) |
| [`@noble/hashes`](https://www.npmjs.com/package/@noble/hashes/v/1.8.0) | 1.8.0 | SHA-256, RIPEMD-160, HKDF | (c) 2022 Paul Miller (https://paulmillr.com) |
| [`@scure/base`](https://www.npmjs.com/package/@scure/base/v/1.2.6) | 1.2.6 | Bech32 and other encodings | (c) 2022 Paul Miller (https://paulmillr.com) |
| [`@scure/bip39`](https://www.npmjs.com/package/@scure/bip39/v/1.6.0) | 1.6.0 | 24-word encoding, English word list | (c) 2022 Patricio Palladino, Paul Miller (paulmillr.com) |
| [`@scure/btc-signer`](https://www.npmjs.com/package/@scure/btc-signer/v/1.8.1) | 1.8.1 | Building and signing Bitcoin transactions | (c) 2022 Paul Miller (https://paulmillr.com) |
| [`micro-packed`](https://www.npmjs.com/package/micro-packed/v/0.7.3) | 0.7.3 | Binary encoding, used by `@scure/btc-signer` | (c) 2022 Paul Miller (https://paulmillr.com) |

The English word list comes from [BIP-39](https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki) by Marek Palatinus, Pavol Rusnak, Aaron Voisine and Sean Bowe, which is published under the MIT license. A copy is also included as `test/vectors/gen/bip39_english.txt`.

### Copyright notices and license text

```text
Copyright (c) 2022 Paul Miller (https://paulmillr.com)   [@noble/curves, @noble/hashes, @scure/base, @scure/btc-signer, micro-packed]
Copyright (c) 2022 Patricio Palladino, Paul Miller (paulmillr.com)   [@scure/bip39]

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## Used for development only

These tools build and test the app. They are not part of the published files. npm downloads them when you run `npm ci`.

| Package | Version | License |
|---|---|---|
| `@playwright/test` | 1.65.2 | Apache-2.0 |
| `@types/node` | 22.20.8 | MIT |
| `esbuild` | 0.28.2 | MIT |
| `fast-check` | 3.22.0 | MIT |
| `typescript` | 5.7.2 | Apache-2.0 |
| `vite` | 8.4.2 | MIT |
| `vitest` | 5.1.2 | MIT |

The packages that these tools depend on use the MIT, Apache-2.0, BSD-3-Clause, ISC or MPL-2.0 license. The MPL-2.0 package is `lightningcss`, which Vite uses. `package-lock.json` lists every package and its license.

The Python scripts in `test/vectors/gen/` use [`cryptography`](https://pypi.org/project/cryptography/) (Apache-2.0 or BSD-3-Clause), which is installed separately.
