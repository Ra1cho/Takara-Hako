# Design rationale

This document explains why Takara-Hako 1.0 works the way it does. It is written for people who review the design or reimplement it, perhaps many years from now. The rules themselves are in the [format specification](format/). If the two disagree, the specification is correct.

## The one requirement

**24 words on paper must be enough to find the record and decrypt it.**

Most of the decisions below follow from this. Anything else that a person had to keep, such as a file, a transaction ID or the name of a service, would be one more thing to lose.

## The 24 words

**A standard BIP-39 list.** The words are widely supported, easy to write by hand, and include a checksum that catches most copying mistakes.

**Not a standard wallet seed.** The app uses the 32 bytes behind the words directly as key material. It does not use the usual BIP-39 seed derivation. The same words entered in an ordinary wallet therefore show an empty wallet, which keeps the funds and the record apart from everyday money. An empty wallet does not mean the record is gone.

**The app always creates the words.** Sealing offers no way to enter your own. Words that people choose are easy to guess, and the encrypted data is public, so an attacker could keep guessing for as long as they like.

**No extra passphrase.** A passphrase would be a second thing to lose, and a weak one would add little protection.

**The first byte says where to look.** It records whether the box is on the real network or a test network, the generation of the search method, and the chain. The remaining 248 bits are random. That is still far more than anyone could search, so the secrecy of the contents is not weakened in practice. The money at the box's address is protected by the secp256k1 curve, whose strength is about 128 bits. That limit does not apply to the contents: someone who worked out the funding key could spend the money, but could not derive the encryption key or the 24 words from it.

The first byte is only a hint. If it is unknown or misleading, an opening tool must still search the other networks. A record is confirmed only by the chain rules and the authentication tag. Testnet4, signet and regtest share one value, because test networks come and go and a fixed table would become outdated.

## Keys and encryption

**Two independent keys from HKDF.** The Bitcoin key and the encryption key are derived with different labels. Learning one does not reveal the other. HKDF is enough because the input is already random. A slow password hash is only needed for guessable input.

**AES-256-GCM.** Browsers provide it natively, so no encryption code has to be bundled. It detects a wrong key or altered data, instead of returning garbage.

**One set of words, one seal.** The nonce is derived along with the key, and GCM fails badly if the same key and nonce encrypt two different messages. Each seal uses new words and a new random salt. An interrupted seal is resumed by sending the transactions that were already signed. The contents are never encrypted a second time.

**The header is authenticated.** The first 8 bytes of the header, including the version and the length, are covered by the tag.

## The record on Bitcoin

**One chain of transactions.** Each transaction spends an output of the one before it. The chain gives the order and the location of the pieces, and the authentication tag proves that they are complete. No separate file ID, piece count or checksum is needed.

**At most 80 bytes in each `OP_RETURN`.** Recent versions of Bitcoin Core relay more by default, but older versions and some other nodes do not. We chose the size that the widest range of nodes will relay.

**At most 15 transactions.** Older versions of Bitcoin Core limit a chain of unconfirmed transactions to 25. Version 31 and later limit a cluster to 64. Fifteen, plus one more to raise the fee, fits both. This is where the 1,024-byte limit on the contents comes from.

**Exactly one valid encoding.** The specification allows only one way to encode each cell. Without this rule, two correct programs could produce different transactions from the same input, and test vectors would not be able to compare them.

**One address for everything.** All the change returns to the same address. This is worse for privacy than using a new address each time, but one address history is then enough to find the record.

**Strict checks against fake records.** Anyone can send a payment to the address with data that looks like a record. A header is accepted only if every input was spent from the box's own address, which requires its key. Each later piece must spend the previous transaction in the chain.

**A recognizable marker.** Records begin with `TH`. This makes them easy to find for a future tool, but it also lets anyone recognize them.

## Fees

**A reserve is kept in the last output.** If fees rise while the chain is waiting, the reserve pays for a child transaction that raises the fee of the whole chain. The first transaction is never replaced, because that would change its ID and every transaction after it. An unused reserve can be recovered. While a seal is unfinished, the same output pays for the transactions that are still to be sent, so the app first checks that the box can be opened with the 24 words. If it cannot, the app asks the user to resume the seal, or to give it up explicitly, before it moves the money. It does not refuse outright, because a user who has lost the send backup file could otherwise never get the money back.

**Fixed size estimates and whole-number arithmetic.** Fees are calculated from a fixed upper limit on transaction size, in thousandths of a satoshi per vbyte. This overpays slightly, but every implementation gets the same result.

## Opening

**Strict when sealing, tolerant when opening.** The sealing side rejects unusual input. The opening side must never withhold data that passed authentication. If the text encoding or file name is wrong, it shows a warning and still lets the user save the raw bytes. A formatting mistake must not cost someone the contents.

**Do not claim to know why decryption failed.** Wrong words, a different record and damaged data all look the same. The app lists the possibilities instead of naming one.

**File names are encrypted.** A name such as `will.txt` can reveal as much as the contents.

## The app

**A single HTML file.** It can be copied, stored and checked with one hash. It needs no installer, account or server run by this project. All the libraries are included, so nothing is loaded from elsewhere when it starts.

**No storage of secrets.** The 24 words and the keys are not written to browser storage, cookies, logs or the clipboard. The app can print the words when asked, because copying by hand causes mistakes. Printing has its own risks, which the app explains next to the button.

**Few dependencies.** The app uses the browser's own cryptography where it can, and a few small libraries for the rest.

**No promise that the app will last.** Browsers will change. The specification, the test vectors and this document are what should last.

## Left out of version 1.0

| Feature | Reason |
|---|---|
| Contents over 1,024 bytes | Needs longer chains than older nodes accept |
| Splitting the key between several people | Valuable, because the paper is a single point of failure, but it needs a careful design of its own |
| Opening at a set date | Not possible with this design: whoever has the words can open the box at any time |
| Proof of who sealed a record | Needs a reliable link between a key and a person |
| Post-quantum signatures | Not yet available on Bitcoin |
| Other blockchains | Their long-term survival has to be judged separately |

## Changes to the format

Takara-hako Format 1 will not change. A different format will use a different version number, and a value that has been assigned will never be given a new meaning.
