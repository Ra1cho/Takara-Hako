# Takara-hako Format 1: specification, test vectors, recovery tool

| File | Content |
|---|---|
| `FORMAT-1.md` | The specification (authoritative, English) |
| `FORMAT-1.ja.md` | Japanese translation |
| `vectors/format-1-vectors.json` | Test vectors. Their words are public: never use them for a real record |
| `tool/takara_recover.py` | Minimal recovery tool; Python 3.8 or later, standard library only |
| `tool/english.txt` | BIP-39 English word list, required by the tool |
| `tool/check_vectors.py` | Checks the tool against the test vectors |

```text
python tool/check_vectors.py
python tool/takara_recover.py address
python tool/takara_recover.py recover --raw transactions.txt
python tool/takara_recover.py recover --esplora https://HOST/api --network mainnet
```

The tool asks for the 24 words on the terminal. `--raw` works without a network; the file format is described in Appendix B of the specification. `--esplora` takes the base URL of any server offering the Esplora HTTP API. That server learns the address being looked up, but never the words.

License: the specification, its translation, the test vectors and the code are under the MIT license, Copyright (c) 2026 Ra1cho; see `LICENSE`. `english.txt` is taken unmodified from BIP-39, which is under the MIT license.
