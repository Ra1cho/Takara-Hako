#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Ra1cho
"""Minimal recovery tool for Takara-hako Format 1.

Follows FORMAT-1.md, whose section numbers are cited below. It shares no code with the
reference implementation.
Needs only Python 3.8+ and the BIP-39 word list (english.txt) next to this file.
It never sends anything except read requests for an address and transactions.

  python takara_recover.py address
  python takara_recover.py recover --raw transactions.txt
  python takara_recover.py recover --esplora https://HOST/api --network mainnet

The 24 words are asked for on the terminal, or read from a file with --words-file.
The cryptography here favours clarity over speed and is not constant-time:
use it on a computer you trust, and only for recovery.
"""
import argparse
import getpass
import hashlib
import hmac
import json
import os
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from collections import namedtuple


class FormatError(Exception):
    """The input is not what Format 1 requires."""


# ---------------------------------------------------------------- hashes

def sha256(b):
    return hashlib.sha256(b).digest()


def hkdf(ikm, salt, info, length):
    """RFC 5869 with SHA-256."""
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    okm, block, i = b"", b"", 1
    while len(okm) < length:
        block = hmac.new(prk, block + info + bytes([i]), hashlib.sha256).digest()
        okm += block
        i += 1
    return okm[:length]


def ripemd160(msg):
    """RIPEMD-160. Implemented here because many OpenSSL builds no longer offer it."""
    r1 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
          7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
          3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12,
          1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2,
          4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13]
    r2 = [5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12,
          6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
          15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13,
          8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14,
          12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11]
    s1 = [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8,
          7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12,
          11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5,
          11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12,
          9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6]
    s2 = [8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6,
          9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11,
          9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5,
          15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8,
          8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11]
    k1 = [0x00000000, 0x5A827999, 0x6ED9EBA1, 0x8F1BBCDC, 0xA953FD4E]
    k2 = [0x50A28BE6, 0x5C4DD124, 0x6D703EF3, 0x7A6D76E9, 0x00000000]
    mask = 0xFFFFFFFF
    f = [lambda x, y, z: x ^ y ^ z,
         lambda x, y, z: (x & y) | (~x & z),
         lambda x, y, z: (x | ~y) ^ z,
         lambda x, y, z: (x & z) | (y & ~z),
         lambda x, y, z: x ^ (y | ~z)]

    def rol(x, n):
        x &= mask
        return ((x << n) | (x >> (32 - n))) & mask

    h = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0]
    data = msg + b"\x80" + b"\x00" * ((55 - len(msg)) % 64) + (8 * len(msg)).to_bytes(8, "little")
    for off in range(0, len(data), 64):
        x = [int.from_bytes(data[off + 4 * i:off + 4 * i + 4], "little") for i in range(16)]
        a, b, c, d, e = h
        aa, bb, cc, dd, ee = h
        for j in range(80):
            q = j // 16
            t = rol(a + f[q](b, c, d) + x[r1[j]] + k1[q], s1[j]) + e & mask
            a, e, d, c, b = e, d, rol(c, 10), b, t
            t = rol(aa + f[4 - q](bb, cc, dd) + x[r2[j]] + k2[q], s2[j]) + ee & mask
            aa, ee, dd, cc, bb = ee, dd, rol(cc, 10), bb, t
        h = [(h[1] + c + dd) & mask, (h[2] + d + ee) & mask, (h[3] + e + aa) & mask,
             (h[4] + a + bb) & mask, (h[0] + b + cc) & mask]
    return b"".join(v.to_bytes(4, "little") for v in h)


def hash160(b):
    return ripemd160(sha256(b))


# ---------------------------------------------------------------- secp256k1 (SEC 2)

P = 2 ** 256 - 2 ** 32 - 977
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
     0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8)


def point_add(a, b):
    if a is None:
        return b
    if b is None:
        return a
    if a[0] == b[0]:
        if (a[1] + b[1]) % P == 0:
            return None
        m = 3 * a[0] * a[0] * pow(2 * a[1], P - 2, P) % P
    else:
        m = (b[1] - a[1]) * pow(b[0] - a[0], P - 2, P) % P
    x = (m * m - a[0] - b[0]) % P
    return x, (m * (a[0] - x) - a[1]) % P


def public_key(secret32):
    """33-byte compressed public key (Section 4)."""
    d = int.from_bytes(secret32, "big")
    if not 1 <= d < N:
        raise FormatError("these words give an invalid key; no record can exist for them")
    result, addend = None, G
    while d:
        if d & 1:
            result = point_add(result, addend)
        addend = point_add(addend, addend)
        d >>= 1
    return bytes([2 + (result[1] & 1)]) + result[0].to_bytes(32, "big")


# ---------------------------------------------------------------- AES-256-GCM (FIPS 197, SP 800-38D)

def _make_sbox():
    sbox, p, q = [0] * 256, 1, 1
    while True:
        p = p ^ (p << 1) & 0xFF ^ (0x1B if p & 0x80 else 0)
        q ^= q << 1
        q ^= q << 2
        q ^= q << 4
        q &= 0xFF
        if q & 0x80:
            q ^= 0x09
        x = q
        for n in range(1, 5):
            x ^= ((q << n) | (q >> (8 - n))) & 0xFF
        sbox[p] = x ^ 0x63
        if p == 1:
            sbox[0] = 0x63
            return sbox


SBOX = _make_sbox()


def aes256_round_keys(key):
    w = [list(key[i:i + 4]) for i in range(0, 32, 4)]
    rcon = 1
    for i in range(8, 60):
        t = list(w[i - 1])
        if i % 8 == 0:
            t = [SBOX[b] for b in t[1:] + t[:1]]
            t[0] ^= rcon
            rcon <<= 1
        elif i % 8 == 4:
            t = [SBOX[b] for b in t]
        w.append([a ^ b for a, b in zip(w[i - 8], t)])
    return [sum(w[i:i + 4], []) for i in range(0, 60, 4)]


def aes_encrypt_block(round_keys, block):
    def xtime(b):
        return (b << 1) ^ (0x11B if b & 0x80 else 0)

    s = [a ^ b for a, b in zip(block, round_keys[0])]
    for r in range(1, 15):
        s = [SBOX[s[(i + 4 * (i % 4)) % 16]] for i in range(16)]  # SubBytes, ShiftRows
        if r < 14:
            mixed = []
            for c in range(0, 16, 4):
                col = s[c:c + 4]
                t = col[0] ^ col[1] ^ col[2] ^ col[3]
                mixed += [col[i] ^ t ^ xtime(col[i] ^ col[(i + 1) % 4]) for i in range(4)]
            s = mixed
        s = [a ^ b for a, b in zip(s, round_keys[r])]
    return bytes(s)


def _gcm(key, nonce12, aad, data, data_is_ciphertext):
    rk = aes256_round_keys(key)
    h = int.from_bytes(aes_encrypt_block(rk, bytes(16)), "big")

    def keystream(counter):
        return aes_encrypt_block(rk, nonce12 + counter.to_bytes(4, "big"))

    out = b"".join(
        bytes(a ^ b for a, b in zip(data[i:i + 16], keystream(2 + i // 16)))
        for i in range(0, len(data), 16))
    ct = data if data_is_ciphertext else out

    def pad(b):
        return b + bytes(-len(b) % 16)

    y = 0
    blocks = pad(aad) + pad(ct) + (8 * len(aad)).to_bytes(8, "big") + (8 * len(ct)).to_bytes(8, "big")
    for i in range(0, len(blocks), 16):
        x, v, y = y ^ int.from_bytes(blocks[i:i + 16], "big"), h, 0
        for bit in range(127, -1, -1):
            if x >> bit & 1:
                y ^= v
            v = v >> 1 ^ (0xE1 << 120 if v & 1 else 0)
    tag = bytes(a ^ b for a, b in zip(y.to_bytes(16, "big"), keystream(1)))
    return out, tag


def gcm_decrypt(key, nonce12, aad, ct):
    plain, tag = _gcm(key, nonce12, aad, ct[:-16], True)
    if not hmac.compare_digest(tag, ct[-16:]):
        raise FormatError("authentication tag does not match")
    return plain


# ---------------------------------------------------------------- Section 3: words

WORDLIST_SHA256 = "2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda"


def load_wordlist():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "english.txt")
    with open(path, "rb") as fh:
        data = fh.read().replace(b"\r\n", b"\n")
    if hashlib.sha256(data).hexdigest() != WORDLIST_SHA256:
        raise FormatError("english.txt is not the BIP-39 English word list")
    return data.decode("ascii").split()


def words_to_entropy(text):
    index = {w: i for i, w in enumerate(load_wordlist())}
    words = text.lower().split()
    if len(words) != 24:
        raise FormatError("expected 24 words, got %d" % len(words))
    bits = 0
    for n, w in enumerate(words, 1):
        if w not in index:
            raise FormatError("word %d is not in the BIP-39 English word list" % n)
        bits = bits << 11 | index[w]
    entropy = (bits >> 8).to_bytes(32, "big")
    if sha256(entropy)[0] != bits & 0xFF:
        raise FormatError("checksum mismatch; check the spelling and order of the words")
    return entropy


# ---------------------------------------------------------------- Section 4: keys and address

BECH32_PREFIX = {"mainnet": "bc", "testnet4": "tb", "signet": "tb", "regtest": "bcrt"}


def funding_key(entropy):
    return hkdf(entropy, bytes(32), b"takara-hako/v1/funding-key", 32)


def funding_script(entropy):
    return b"\x00\x14" + hash160(public_key(funding_key(entropy)))


def aead_key_nonce(entropy, salt):
    okm = hkdf(entropy, salt, b"takara-hako/v1/aead", 44)
    return okm[:32], okm[32:]


def p2wpkh_address(script, network):
    """BIP-173 encoding of a witness version 0 program."""
    charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
    hrp = BECH32_PREFIX[network]
    n = int.from_bytes(script[2:], "big")
    data = [0] + [n >> 5 * i & 31 for i in range(31, -1, -1)]

    def polymod(values):
        chk = 1
        for v in values:
            top = chk >> 25
            chk = (chk & 0x1FFFFFF) << 5 ^ v
            for i, g in enumerate((0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)):
                chk ^= g if top >> i & 1 else 0
        return chk

    expanded = [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]
    chk = polymod(expanded + data + [0] * 6) ^ 1
    data += [chk >> 5 * (5 - i) & 31 for i in range(6)]
    return hrp + "1" + "".join(charset[d] for d in data)


# ---------------------------------------------------------------- transactions

# prev_script is None when the spent output is unknown (raw transactions).
TxIn = namedtuple("TxIn", "txid vout prev_script script_sig witness")
Tx = namedtuple("Tx", "txid inputs scripts")


def parse_raw_tx(raw):
    """Decode a serialized transaction (BIP-144) and compute its TXID."""
    pos = 0

    def take(n):
        nonlocal pos
        if pos + n > len(raw):
            raise FormatError("truncated transaction")
        pos += n
        return raw[pos - n:pos]

    def varint():
        first = take(1)[0]
        if first < 0xFD:
            return first
        return int.from_bytes(take({0xFD: 2, 0xFE: 4, 0xFF: 8}[first]), "little")

    version = take(4)
    segwit = raw[4:6] == b"\x00\x01"
    if segwit:
        take(2)
    start = pos
    inputs = []
    for _ in range(varint()):
        prev_txid = take(32)[::-1].hex()
        vout = int.from_bytes(take(4), "little")
        script_sig = take(varint())
        take(4)
        inputs.append([prev_txid, vout, None, script_sig, []])
    scripts = []
    for _ in range(varint()):
        take(8)
        scripts.append(take(varint()))
    body = raw[start:pos]
    if segwit:
        for i in inputs:
            i[4] = [take(varint()) for _ in range(varint())]
    lock_time = take(4)
    if pos != len(raw) or not inputs or not scripts:
        raise FormatError("not a transaction")
    txid = sha256(sha256(version + body + lock_time))[::-1].hex()
    return Tx(txid, [TxIn(*i) for i in inputs], scripts)


# ---------------------------------------------------------------- Sections 7 and 8: cells and rules

def read_cell(script):
    """Return the cell in a canonical OP_RETURN script, else None (Section 7.4)."""
    if len(script) >= 2 and script[0] == 0x6A and 5 <= script[1] <= 75:
        cell = script[2:]
        return cell if len(cell) == script[1] else None
    if len(script) >= 3 and script[:2] == b"\x6a\x4c" and 76 <= script[2] <= 80:
        cell = script[3:]
        return cell if len(cell) == script[2] else None
    return None


def check_header(tx, spk):
    """Rules V1 and V1-offline. Returns the header cell or None."""
    if not 1 <= len(tx.inputs) <= 20 or len(tx.scripts) != 2 or tx.scripts[1] != spk:
        return None
    for i in tx.inputs:
        if i.prev_script is not None:
            if i.prev_script != spk:
                return None
        elif (i.script_sig or len(i.witness) != 2 or len(i.witness[1]) != 33
              or b"\x00\x14" + hash160(i.witness[1]) != spk):
            return None
    cell = read_cell(tx.scripts[0])
    if cell is None or len(cell) < 43 or cell[:4] != b"TH\x01\x01" or cell[6:8] != b"\x00\x00":
        return None
    ct_len = int.from_bytes(cell[4:6], "little")
    if not 19 <= ct_len <= 1074 or len(cell) != 24 + min(ct_len, 56):
        return None
    return cell


def check_data(tx, prev_txid, spk, index, chunk_len):
    """Rule V2. Returns the data cell or None."""
    if len(tx.inputs) != 1 or len(tx.scripts) != 2 or tx.scripts[1] != spk:
        return None
    i = tx.inputs[0]
    if (i.txid, i.vout) != (prev_txid, 1) or i.prev_script not in (None, spk):
        return None
    cell = read_cell(tx.scripts[0])
    if cell is None or cell[:4] != b"TH\x02" + bytes([index]) or len(cell) != 4 + chunk_len:
        return None
    return cell


# ---------------------------------------------------------------- Section 9: recovery

Record = namedtuple("Record", "txids container content_type filename saved_filename payload warnings")


def recover_candidate(entropy, spk, tx0, header, spenders):
    """Follow the chain from one header and decrypt it. spenders(txid) yields what spends out[1]."""
    ct_len = int.from_bytes(header[4:6], "little")
    ct, txids = header[24:], [tx0.txid]
    while len(ct) < ct_len:
        index, want = len(txids), min(76, ct_len - len(ct))
        for tx in spenders(txids[-1]):
            cell = check_data(tx, txids[-1], spk, index, want)
            if cell is not None:
                ct += cell[4:]
                txids.append(tx.txid)
                break
        else:
            raise FormatError("incomplete: transaction %d of the chain is missing" % index)
    key, nonce = aead_key_nonce(entropy, header[8:24])
    return parse_container(gcm_decrypt(key, nonce, header[:8], ct), txids)


def recover_from_list(entropy, txs):
    """Offline recovery from decoded transactions. Returns (records, problems)."""
    spk = funding_script(entropy)
    by_outpoint = {}
    for tx in txs:
        for i in tx.inputs:
            by_outpoint.setdefault((i.txid, i.vout), []).append(tx)
    records, problems, seen = [], [], set()
    for tx in txs:
        header = None if tx.txid in seen else check_header(tx, spk)
        seen.add(tx.txid)
        if header is None:
            continue
        try:
            records.append(recover_candidate(
                entropy, spk, tx, header, lambda txid: by_outpoint.get((txid, 1), [])))
        except FormatError as e:
            problems.append("%s: %s" % (tx.txid, e))
    return records, problems


def parse_container(raw, txids=()):
    """Lenient parsing (Section 9.1): never fails, reports problems as warnings."""
    warnings = []
    if len(raw) < 2 or raw[1] > 32 or 2 + raw[1] > len(raw):
        warnings.append("invalid name length; the whole container is the payload")
        content_type, name, payload = 0, "", raw
    else:
        content_type, name_bytes, payload = raw[0], raw[2:2 + raw[1]], raw[2 + raw[1]:]
        if content_type not in (0, 1):
            warnings.append("unknown content type 0x%02x; treated as binary" % content_type)
            content_type = 0
        name = name_bytes.decode("utf-8", "replace")
        if name.encode("utf-8") != name_bytes:
            warnings.append("the file name is not valid UTF-8")
        if not 1 <= len(payload) <= 1024:
            warnings.append("unusual payload length %d" % len(payload))
        if content_type == 1:
            try:
                payload.decode("utf-8")
            except UnicodeDecodeError:
                warnings.append("the payload is marked as text but is not valid UTF-8")
    return Record(list(txids), raw, content_type, name, safe_filename(name), payload, warnings)


WHITE_SPACE = ("\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008"
               "\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")
RESERVED_NAMES = {"con", "prn", "aux", "nul"} | {p + d for p in ("com", "lpt") for d in "123456789"}


def is_forbidden(ch):
    c = ord(ch)
    return (ch in '/\\:*?"<>|' or c <= 0x1F or 0x7F <= c <= 0x9F or c in (0x061C, 0xFEFF)
            or 0x200B <= c <= 0x200F or 0x2028 <= c <= 0x202E or 0x2066 <= c <= 0x2069)


def safe_filename(name):
    """Section 9.2."""
    name = "".join("_" if is_forbidden(c) else c for c in unicodedata.normalize("NFC", name))
    name = name.strip(WHITE_SPACE).rstrip("." + WHITE_SPACE)
    if name.split(".")[0].lower() in RESERVED_NAMES:
        name = "_" + name
    return name if name not in ("", ".", "..") else "takara-hako-output.bin"


# ---------------------------------------------------------------- sources of transactions

def read_raw_list(path):
    """Appendix B. Returns (transactions, number of lines skipped)."""
    txs, skipped = [], 0
    with open(path, encoding="utf-8-sig") as fh:
        for number, line in enumerate(fh, 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            try:
                raw = bytes.fromhex(line)
            except ValueError:
                raise FormatError("line %d is not hexadecimal" % number)
            try:
                txs.append(parse_raw_tx(raw))
            except FormatError:
                skipped += 1
    return txs, skipped


class Esplora:
    """Read-only client for servers that offer the Esplora HTTP API."""

    def __init__(self, base):
        self.base = base.rstrip("/")

    def get(self, path):
        for attempt in range(6):
            try:
                with urllib.request.urlopen(self.base + path, timeout=30) as r:
                    return json.load(r)
            except urllib.error.HTTPError as e:
                if attempt == 5 or not (e.code == 429 or e.code >= 500):
                    raise
            except (urllib.error.URLError, TimeoutError):
                if attempt == 5:
                    raise
            time.sleep(2 ** attempt)

    @staticmethod
    def to_tx(j):
        inputs = [TxIn(i["txid"], i["vout"], bytes.fromhex((i.get("prevout") or {}).get("scriptpubkey", "")),
                       b"", []) for i in j["vin"]]
        return Tx(j["txid"], inputs, [bytes.fromhex(o["scriptpubkey"]) for o in j["vout"]])

    def history(self, address):
        """All transactions of an address, page by page."""
        path, cursors, count = "/address/%s/txs" % address, set(), 0
        while True:
            page = self.get(path)
            count += len(page)
            print("  %d transactions read" % count, file=sys.stderr)
            for j in page:
                yield self.to_tx(j)
            confirmed = [j["txid"] for j in page if j["status"]["confirmed"]]
            if len(confirmed) < 25 or confirmed[-1] in cursors:
                return
            cursors.add(confirmed[-1])
            path = "/address/%s/txs/chain/%s" % (address, confirmed[-1])

    def spenders(self, txid):
        spend = self.get("/tx/%s/outspends" % txid)[1]
        return [self.to_tx(self.get("/tx/" + spend["txid"]))] if spend.get("spent") else []


def recover_online(entropy, server, network):
    spk = funding_script(entropy)
    records, problems, seen = [], [], set()
    for tx in server.history(p2wpkh_address(spk, network)):
        header = None if tx.txid in seen else check_header(tx, spk)
        seen.add(tx.txid)
        if header is None:
            continue
        try:
            records.append(recover_candidate(entropy, spk, tx, header, server.spenders))
        except FormatError as e:
            problems.append("%s: %s" % (tx.txid, e))
    return records, problems


# ---------------------------------------------------------------- command line

def save(directory, name, data):
    """Write without ever overwriting an existing file."""
    stem, ext = os.path.splitext(name)
    for n in range(1, 10000):
        path = os.path.join(directory, name if n == 1 else "%s (%d)%s" % (stem, n, ext))
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
        except FileExistsError:
            continue
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        return path
    raise FormatError("too many files named %s" % name)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Recover a Takara-hako Format 1 record from its 24 words.")
    sub = ap.add_subparsers(dest="command", required=True)
    rec = sub.add_parser("recover", help="find, decrypt and save a record")
    adr = sub.add_parser("address", help="show the funding address for the words")
    for p in (rec, adr):
        p.add_argument("--words-file", help="read the 24 words from this file instead of asking")
    src = rec.add_mutually_exclusive_group(required=True)
    src.add_argument("--raw", help="text file with one raw transaction in hex per line (offline)")
    src.add_argument("--esplora", help="base URL of an Esplora-compatible server")
    rec.add_argument("--network", choices=sorted(BECH32_PREFIX), default="mainnet",
                     help="network served by --esplora (default: mainnet)")
    rec.add_argument("--out", default=".", help="directory for the recovered file (default: current)")
    rec.add_argument("--container", action="store_true", help="also save the undivided decrypted container")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):  # never fail on a name the terminal cannot show
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")

    try:
        if args.words_file:
            with open(args.words_file, encoding="utf-8-sig") as fh:
                text = fh.read()
        else:
            text = getpass.getpass("24 words (not shown while typing): ")
        entropy = words_to_entropy(text)
        if args.command == "address":
            for network in BECH32_PREFIX:
                print("%-9s %s" % (network, p2wpkh_address(funding_script(entropy), network)))
            return 0

        if entropy[0] & 0x7F:
            print("Note: these words do not carry a Format 1 identifier. They may belong to another "
                  "format; searching anyway.", file=sys.stderr)
        elif args.esplora and (entropy[0] == 0) != (args.network == "mainnet"):
            print("Note: the first word suggests %s." % ("mainnet" if entropy[0] == 0 else "a test network"),
                  file=sys.stderr)
        if args.raw:
            txs, skipped = read_raw_list(args.raw)
            if skipped:
                print("Note: %d line(s) are not transactions and were skipped." % skipped, file=sys.stderr)
            records, problems = recover_from_list(entropy, txs)
        else:
            records, problems = recover_online(entropy, Esplora(args.esplora), args.network)

        for r in records:
            print("Record %s" % r.txids[0])
            print("  type %s, %d bytes, %d transaction(s)"
                  % ("text" if r.content_type else "binary", len(r.payload), len(r.txids)))
            for w in r.warnings:
                print("  warning: %s" % w)
            print("  saved to %s" % save(args.out, r.saved_filename, r.payload))
            if args.container:
                print("  container saved to %s" % save(args.out, "container.bin", r.container))
        if not records:
            print("No record was recovered.", file=sys.stderr)
            for p in problems:
                print("  candidate %s" % p, file=sys.stderr)
            print("  Possible reasons: other words, another network, a missing transaction, or damaged data.",
                  file=sys.stderr)
        return 0 if records else 1
    except (FormatError, OSError, ValueError, KeyError, IndexError) as e:
        print("Error: %s" % e, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
