# Takara-hako Format 1

| | |
|---|---|
| Status | Published 2026-12-31 |
| Format version | 1 (header `version` byte `0x01`) |
| Author | Ra1cho |
| License | MIT. Copyright (c) 2026 Ra1cho |
| Authoritative language | English. Translations are provided for convenience; where they differ, this text prevails. |

Takara-hako Format 1 stores a short secret (1 to 1,024 bytes) in the Bitcoin block chain, encrypted, so that it can be found and read again with nothing but 24 words. This document contains everything needed to write an independent recovery program. It relies only on the public standards listed in Appendix C.

## 1. Conventions

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be interpreted as described in RFC 2119 and RFC 8174.

- A **writer** creates (seals) a record. A **reader** recovers one. Writers are strict; readers are lenient about everything that has already been authenticated.
- `0x` introduces hexadecimal. `‖` is concatenation. "Byte" means 8 bits.
- Multi-byte integers in cells are unsigned and **little-endian**.
- Bit 7 is the most significant bit of a byte.
- `HASH160(x)` = `RIPEMD-160(SHA-256(x))`.
- `HKDF(IKM, salt, info, L)` is HKDF with SHA-256 (RFC 5869), extract then expand, producing `L` bytes.
- Output *n* of a transaction is written `out[n]`; `out[0]` is the first.
- A TXID is written in the customary display order (the double SHA-256 digest with its bytes reversed).

## 2. Overview (informative)

```text
24 words ── BIP-39 ──► entropy (32 bytes)
                         │
                         ├─ HKDF(zero salt, "takara-hako/v1/funding-key") ─► secp256k1 key ─► P2WPKH address
                         │                                                     (where to look)
                         └─ HKDF(salt from chain, "takara-hako/v1/aead") ──► AES-256-GCM key and nonce
                                                                               (how to read)

TX0  out[0] OP_RETURN header cell       out[1] change ─┐
TX1  out[0] OP_RETURN data cell 1  ◄── spends ─────────┘  out[1] change ─┐
TX2  out[0] OP_RETURN data cell 2  ◄── spends ───────────────────────────┘  ...
```

The words determine one Bitcoin address. The record is a single chain of 1 to 15 transactions that starts from that address and always returns its change to it. Each transaction carries one *cell* of ciphertext.

## 3. Words and entropy

### 3.1 Encoding

The secret is 32 bytes of entropy, written as 24 words of the BIP-39 **English** word list with the standard 8-bit checksum.

To decode: look up the 11-bit index (0 to 2047) of each word, and concatenate the 24 indices, most significant bit first, into 264 bits. The first 256 bits are the entropy. The last 8 bits MUST equal the first byte of `SHA-256(entropy)`.

The word list is the file `english.txt` of BIP-39: 2,048 lines, each terminated by a line feed. Its SHA-256 is
`2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda`.

Before decoding, readers MUST convert the input to lower case, remove leading and trailing white space, and treat any run of white space as one separator. Readers MUST reject input that does not consist of exactly 24 listed words with a valid checksum.

**The BIP-39 seed is not used.** The PBKDF2 step of BIP-39, its passphrase, and BIP-32 derivation play no part in this format. The 32 bytes of entropy are used directly as HKDF input. An ordinary wallet given the same words will therefore show a different, unrelated and usually empty wallet. This does not mean that the record is lost.

### 3.2 Format identifier

The first byte of the entropy is a format identifier.

| Bits | Meaning | Values |
|---|---|---|
| 7 | Network class | `0` main network, `1` test network |
| 6–5 | Generation | `00` this generation; other values reserved |
| 4–3 | Reserved | `00` |
| 2–0 | Chain | `000` Bitcoin; other values reserved |

Writers of Format 1 MUST write `0x00` for mainnet and `0x80` for any test network (testnet4, signet, regtest). No other value is written by Format 1. The remaining 31 bytes are random (Section 10.1).

Because the first word encodes the first 11 bits, the identifier is visible in the first word:

| First byte | First word is one of |
|---|---|
| `0x00` | abandon, ability, able, about, above, absent, absorb, abstract |
| `0x80` | length, lens, leopard, lesson, letter, level, liar, liberty |

**The identifier is a hint, not proof.** Readers MAY use it to decide which network to search first, and SHOULD tell the user when it has a value unknown to them. Readers MUST NOT refuse to search because of it, and MUST NOT derive keys differently because of it. Records whose first byte is arbitrary are valid Format 1 records. What was found is confirmed only by the rules of Section 8 and by the authentication tag.

## 4. Key derivation

Both derivations use the entropy as IKM. They are two separate HKDF calls, each with its own extract step.

| Purpose | salt | info (ASCII, no terminator) | L |
|---|---|---|---|
| Funding key | 32 bytes of `0x00` | `takara-hako/v1/funding-key` | 32 |
| Encryption key and nonce | the 16-byte `salt` of the header cell | `takara-hako/v1/aead` | 44 |

**Funding key.** The 32 bytes are read as a big-endian integer *d*. It is valid if `1 <= d < n`, where *n* is the order of secp256k1. A writer that obtains an invalid value MUST start again with new entropy. A reader that obtains one MUST report that no record can exist for these words.

Let `P` be the 33-byte compressed public key of *d*. The **funding script** is the 22-byte P2WPKH script

```text
0x00 0x14 ‖ HASH160(P)
```

The funding address is its BIP-173 (Bech32, witness version 0) encoding, with prefix `bc` for mainnet, `tb` for testnet4 and signet, and `bcrt` for regtest. The funding script is the same on every network; only the address prefix differs.

**Encryption key and nonce.** Bytes 0–31 of the output are the AES-256 key. Bytes 32–43 are the 12-byte GCM nonce.

## 5. Plaintext container

| Offset | Length | Name | Content |
|---|---|---|---|
| 0 | 1 | `content_type` | `0x00` binary, `0x01` UTF-8 text |
| 1 | 1 | `name_len` | Length of the file name in bytes, 0–32 |
| 2 | `name_len` | `filename` | UTF-8, NFC; may be empty |
| 2 + `name_len` | 1–1,024 | `payload` | The secret itself |

The payload extends to the end of the container. File name and type are inside the encryption and are not visible on the chain. The container holds no date; the block time of the first transaction gives an approximate one.

## 6. Encryption

The container is encrypted with AES-256-GCM (NIST SP 800-38D) with a 12-byte nonce and a 128-bit tag. `ct` denotes `ciphertext ‖ tag`, and `ct_len` its length: `ct_len = container length + 16`, from 19 to 1,074.

The additional authenticated data is 8 bytes, identical to the first 8 bytes of the header cell:

```text
0x54 0x48 0x01 0x01 ‖ uint16_le(ct_len) ‖ 0x00 0x00
```

If the tag does not verify, readers MUST NOT output any decrypted data. They SHOULD NOT name one cause: wrong words, another record, and damaged data cannot be told apart.

## 7. Cells and transactions

### 7.1 Header cell (43–80 bytes)

| Offset | Length | Name | Value |
|---|---|---|---|
| 0 | 2 | `magic` | `0x54 0x48` ("TH") |
| 2 | 1 | `type` | `0x01` |
| 3 | 1 | `version` | `0x01` |
| 4 | 2 | `ct_len` | uint16, 19–1,074 |
| 6 | 2 | `reserved` | `0x00 0x00` |
| 8 | 16 | `salt` | Random |
| 24 | `min(ct_len, 56)` | `ct_head` | First bytes of `ct` |

### 7.2 Data cell (5–80 bytes)

| Offset | Length | Name | Value |
|---|---|---|---|
| 0 | 2 | `magic` | `0x54 0x48` ("TH") |
| 2 | 1 | `type` | `0x02` |
| 3 | 1 | `index` | 1 for TX1, 2 for TX2, … at most 14 |
| 4 | 1–76 | `ct_chunk` | Next bytes of `ct` |

### 7.3 Canonical packing

There is exactly one valid way to divide `ct` into cells. The header cell takes the first `min(ct_len, 56)` bytes. Each following data cell takes `min(76, remaining)` bytes until none remain. There is no padding. The number of cells, and of transactions, is

```text
N = 1 + ceil(max(0, ct_len − 56) / 76)        1 <= N <= 15
```

Cells carry no record identifier, no total count and no hash of the content, and writers MUST NOT add any. The order of cells is given by the transaction chain, and their integrity by the GCM tag.

### 7.4 Script encoding

A cell of length *L* is placed in an output script as one push:

| *L* | Script |
|---|---|
| 5–75 | `0x6a` ‖ uint8(*L*) ‖ cell |
| 76–80 | `0x6a 0x4c` ‖ uint8(*L*) ‖ cell |

This is the only valid encoding. Readers MUST ignore any other form: `OP_PUSHDATA1` with *L* below 76, more than one push, trailing bytes, or *L* above 80.

### 7.5 Transaction chain

| | Inputs | `out[0]` | `out[1]` |
|---|---|---|---|
| TX0 | 1–20 outputs, all locked by the funding script | Header cell | Funding script |
| TX*i*, 1 <= *i* < *N* | Exactly one: `out[1]` of TX(*i*−1) | Data cell with index *i* | Funding script |

Every transaction has exactly two outputs. The TXID of TX0 is called the **root TXID**.

Writers MUST use transaction version 2, lock time 0, `nSequence` `0xFFFFFFFD` on every input, and value 0 for `out[0]`. Inputs are ordinary P2WPKH spends signed with the funding key. Writers MUST NOT replace TX0 once it has been broadcast, because that would change every TXID of the chain. Readers MUST NOT reject a transaction because of its version, lock time, `nSequence` or output values.

The value of `out[1]` of the last transaction is not defined by this format. That output may later be spent; such later transactions are not part of the record.

## 8. Verification rules

Anyone can send coins to the funding address, so its history may contain foreign transactions, including imitations. Readers MUST ignore every transaction that fails the applicable rule.

**V1, header transaction**

1. It has 1 to 20 inputs, and every input spends an output locked by the funding script.
2. It has exactly two outputs.
3. `out[0]` is encoded as in Section 7.4, and its cell is a header cell with the `magic`, `type`, `version` and `reserved` values of Section 7.1, `ct_len` in 19–1,074, and length exactly `24 + min(ct_len, 56)`.
4. The script of `out[1]` is the funding script.

**V1-offline.** When only the raw transaction is available and the outputs it spends are not, condition 1 is replaced by: it has 1 to 20 inputs, and every input has an empty `scriptSig` and exactly two witness items, the second being a 33-byte public key `K` for which `0x00 0x14 ‖ HASH160(K)` is the funding script. This does not check signatures, so an imitation can pass. It will then fail the GCM tag, and the reader moves on to the next candidate.

**V2, data transaction** with expected index *i*

1. It has exactly one input, and that input spends `out[1]` of the previous transaction of the chain.
2. The output it spends is locked by the funding script. (This follows from V1.4 or V2.5 applied to the previous transaction.)
3. It has exactly two outputs.
4. `out[0]` is encoded as in Section 7.4, and its cell has the `magic` and `type` of Section 7.2, `index` equal to *i*, and length exactly `4 + min(76, remaining bytes of ct)`.
5. The script of `out[1]` is the funding script.

## 9. Recovery

1. Decode the 24 words (Section 3) and derive the funding key, script and address (Section 4).
2. Obtain the transactions that involve the funding address, from any source: an address index, a full scan of the blocks, or a saved list of raw transactions. If a root TXID is known, that single transaction can be used instead. If the network is not known, search each one; the identifier suggests which to try first.
3. Every transaction that passes V1 (or V1-offline) is a **candidate**. Try all candidates; do not stop at the first failure.
4. For each candidate, compute *N* from `ct_len`. For *i* = 1 to *N* − 1, find the transaction that spends `out[1]` of the previous one and check it with V2. If a source offers several such transactions, use one that passes. If any is missing, the candidate is incomplete.
5. Concatenate `ct_head` and the chunks to obtain `ct`. Derive the key and nonce from the header `salt`, and decrypt with the first 8 bytes of the header cell as additional data.
6. Parse the container as described below. If more than one candidate decrypts, readers SHOULD offer all results.

A long history makes step 2 slow but does not prevent recovery. Readers MUST NOT report that no record exists when the search was cut short or a source could not be reached.

### 9.1 Lenient parsing

Data that passed the tag was sealed by a holder of the words. Readers MUST always make it available, even if it breaks the rules for writers. Problems are reported as warnings and never prevent output.

| Condition | Result |
|---|---|
| `name_len` over 32, or extending past the end of the container | The whole container is the payload; type binary, name empty |
| Unknown `content_type` | Treated as binary |
| File name is not valid UTF-8 | Decoded with replacement characters (U+FFFD) |
| Type is text but the payload is not valid UTF-8 | Payload output unchanged |
| Payload empty or over 1,024 bytes | Payload output unchanged |

Readers MUST output the payload byte for byte. They SHOULD also offer the undivided decrypted container.

### 9.2 Safe file name

Before using the recovered name to save a file, readers MUST make it safe, in this order:

1. Normalize to NFC.
2. Replace each forbidden character (Section 10.2, items 1–3) with `_`.
3. Remove white space from both ends, then remove any trailing run of `.` and white space.
4. If the result is a reserved device name (Section 10.2, item 6), put `_` in front.
5. If the result is empty, `.` or `..`, use `takara-hako-output.bin`.

## 10. Requirements for writers

### 10.1 Randomness and single use

- Entropy MUST come from a cryptographically secure generator: 32 random bytes, of which the first is then overwritten with the format identifier. 248 random bits remain.
- `salt` MUST be 16 fresh random bytes from such a generator.
- **One set of 24 words MUST be used for one record only.** The nonce is derived from entropy and salt; encrypting two different containers under the same pair destroys the security of GCM.
- If broadcasting is interrupted, the writer MUST resume by sending the same signed transactions again. It MUST NOT encrypt again.
- Writers MUST generate the words themselves and MUST NOT accept words from the user, in particular those of an existing wallet.

### 10.2 Container

Writers MUST reject a payload outside 1–1,024 bytes, and a payload of type `0x01` that is not valid UTF-8. They MUST normalize the file name to NFC and then reject it if it is longer than 32 bytes in UTF-8, or if any of the following applies:

1. it contains `/` `\` `:` `*` `?` `"` `<` `>` or `|`;
2. it contains a control character, U+0000–U+001F or U+007F–U+009F;
3. it contains an invisible or directional character: U+061C, U+200B–U+200F, U+2028–U+202E, U+2066–U+2069 or U+FEFF;
4. it is `.` or `..`;
5. it ends with `.` or white space;
6. it is, ignoring ASCII case, `CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9` or `LPT1`–`LPT9`, alone or followed by `.` and anything.

An empty name is allowed. In this section and in 9.2, white space means U+0009–U+000D, U+0020, U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF.

### 10.3 Transactions

Writers MUST follow Section 7 exactly. They MUST spend only confirmed outputs in TX0.

## 11. Stability

**Takara-hako Format 1 is frozen.** Its byte layout, key derivation, packing and verification rules will not change. Errors in this document may be corrected, but only so that it describes the same format more clearly.

Any different format will use a different header `version`. If the interpretation of the 24 words or the way of finding the address changes, it will also use a different format identifier. Values, once assigned, are never reused with another meaning.

## 12. Security considerations

- **The 24 words are the only key.** Whoever has them can read the record. If they are lost, nobody can recover it.
- **Records are public and permanent.** They cannot be deleted, changed or revoked. The ciphertext remains available to any future attack.
- **Metadata is visible**: that a record exists (from the "TH" magic), its approximate size, its time, and the coins that paid for it.
- **Authorship is not proven.** A valid tag shows knowledge of the words and nothing more.
- **Availability of block data is not guaranteed.** Pruned nodes discard old blocks. Keeping a copy of the raw transactions removes this dependency; the copy is useless without the words.
- **Querying a third-party server** reveals the funding address to it, though not the words.
- Confidentiality rests on AES-256 and on 248 bits of entropy. The public key is revealed when TX0 is broadcast. An attacker who could compute the funding key from it could spend remaining coins, but could not derive the entropy or the encryption key from it without also inverting HKDF.

## 13. Test vectors

`vectors/format-1-vectors.json` accompanies this document. All byte strings are lower-case hexadecimal. **The words in it are public. Never use them for a real record.**

- `hkdf_zero_salt`: outputs of the funding-key derivation.
- `vaults`: complete records. `input` holds the entropy, salt, container fields, network, funding outputs and the value of `out[1]` of every transaction (`change_values`). `expected` holds every intermediate value, the cells, scripts, TXIDs and signed raw transactions. Identifiers starting with `F` use the format identifier of Section 3.2. Those starting with `B` use an arbitrary first byte and test sizes at the boundaries of Section 7.
- `recovery`: sets of raw transactions with the result a reader must give, including imitations, damaged records and non-conforming containers. `result` is `recovered` or `not_recovered`. `warn` tells whether Section 9.1 calls for a warning.
- `filenames`: for each `name`, the NFC form a writer accepts, or `null` if it must reject it (`sealed`), and the safe name of Section 9.2 (`saved`).

ECDSA signatures are not unique, so another writer may produce different raw transactions. TXIDs do not cover the witness and MUST match.

A reader conforms to Format 1 if it reproduces the results of `recovery` and recovers every entry of `vaults`. A writer conforms if it also reproduces every other value of `vaults` apart from the signatures.

## Appendix A. Summary for printing (informative)

This page can be kept together with the 24 words.

```text
TAKARA-HAKO FORMAT 1: how to read a record

entropy  = BIP-39 English, 24 words -> 32 bytes (no PBKDF2, no BIP-32)
fkey     = HKDF-SHA256(ikm=entropy, salt=32 zero bytes,
                       info="takara-hako/v1/funding-key", 32 bytes)
address  = Bitcoin P2WPKH of the secp256k1 public key of fkey
TX0      = transaction spending from this address whose first output is
           OP_RETURN 54 48 01 01 | ct_len (2, little-endian) | 00 00
                     | salt (16) | first min(ct_len,56) bytes of ct
TX1..    = each spends the second output of the previous one; first output
           OP_RETURN 54 48 02 | index (1) | next min(76,rest) bytes of ct
okm      = HKDF-SHA256(ikm=entropy, salt=salt,
                       info="takara-hako/v1/aead", 44 bytes)
key      = okm[0..31]     nonce = okm[32..43]
plain    = AES-256-GCM decrypt(key, nonce, aad=first 8 bytes of the TX0 cell,
                       ct = ciphertext | 16-byte tag)
plain    = type (1: 00 binary, 01 UTF-8) | name_len (1) | name | payload
```

## Appendix B. Raw transaction list (informative)

A record can be kept as a text file for recovery without a network. Each line holds one signed raw transaction in hexadecimal. Empty lines and lines starting with `#` are ignored; such comments may carry hints (`# network=mainnet`, `# root_txid=…`), which readers must not trust. Transactions may appear in any order. A line that is valid hexadecimal but not a transaction is skipped and reported.

To obtain a TXID, serialize the transaction without marker, flag and witness, hash it twice with SHA-256, and reverse the 32 bytes.

## Appendix C. References

- RFC 2119, RFC 8174: requirement key words
- RFC 5869: HKDF. RFC 2104: HMAC
- FIPS 180-4: SHA-256. FIPS 197: AES. NIST SP 800-38D: GCM
- RIPEMD-160: H. Dobbertin, A. Bosselaers, B. Preneel, 1996
- SEC 2: secp256k1
- BIP-39: word list and checksum
- BIP-141, BIP-143, BIP-144: segregated witness, signatures, serialization
- BIP-173: Bech32 addresses
- RFC 3629: UTF-8. Unicode Standard Annex #15: NFC
