#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Ra1cho
"""
Independent Python Reference Implementation of Takara-hako 1.0 (DRAFT 7.3 / Format 1).
Shares ZERO code with the TypeScript implementation.
Self-tests RIPEMD-160, Bech32 (BIP-173), and BIP-39 against official standard vectors on import.
"""

from __future__ import annotations

import hashlib
import struct
import unicodedata
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
FORMAT_VERSION = 0x01
MAGIC = b"TH"

VSIZE_UPPER = 205
VSIZE_PER_EXTRA_INPUT = 68
CPFP_CHILD_VSIZE = 110
DUST_P2WPKH = 294
MIN_RATE_MILLI = 1000

TX_VERSION = 2
TX_LOCKTIME = 0
TX_SEQUENCE = 0xFFFFFFFD

WORDLIST_PATH = Path(__file__).resolve().parent / "bip39_english.txt"
BIP39_WORDS = [w.strip() for w in WORDLIST_PATH.read_text(encoding="utf-8").splitlines() if w.strip()]
assert len(BIP39_WORDS) == 2048, f"Expected 2048 BIP-39 words, got {len(BIP39_WORDS)}"


# ---------------------------------------------------------------------------
# 1. Pure-Python RIPEMD-160 (ISO/IEC 10118-3 specification)
# ---------------------------------------------------------------------------
def _rol32(x: int, n: int) -> int:
    return ((x << n) | (x >> (32 - n))) & 0xFFFFFFFF


def ripemd160(data: bytes) -> bytes:
    rl = [
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
        7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
        3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12,
        1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2,
        4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13,
    ]
    rr = [
        5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12,
        6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
        15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13,
        8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14,
        12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11,
    ]
    sl = [
        11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8,
        7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12,
        11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5,
        11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12,
        9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6,
    ]
    sr = [
        8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6,
        9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11,
        9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5,
        15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8,
        8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11,
    ]
    kl = [0x00000000, 0x5A827999, 0x6ED9EBA1, 0x8F1BBCDC, 0xA953FD4E]
    kr = [0x50A28BE6, 0x5C4DD124, 0x6D703EF3, 0x7A6D76E9, 0x00000000]

    def f(j: int, x: int, y: int, z: int) -> int:
        if j < 16:
            return x ^ y ^ z
        if j < 32:
            return (x & y) | ((~x & 0xFFFFFFFF) & z)
        if j < 48:
            return (x | (~y & 0xFFFFFFFF)) ^ z
        if j < 64:
            return (x & z) | (y & (~z & 0xFFFFFFFF))
        return x ^ (y | (~z & 0xFFFFFFFF))

    msg_len = len(data)
    bit_len = (msg_len * 8) & 0xFFFFFFFFFFFFFFFF
    pad_len = (56 - (msg_len + 1) % 64) % 64
    padded = data + b"\x80" + (b"\x00" * pad_len) + struct.pack("<Q", bit_len)

    h0, h1, h2, h3, h4 = 0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0

    for off in range(0, len(padded), 64):
        x = struct.unpack("<16I", padded[off : off + 64])
        al, bl, cl, dl, el = h0, h1, h2, h3, h4
        ar, br, cr, dr, er = h0, h1, h2, h3, h4
        for j in range(80):
            rnd = j >> 4
            tl = (al + f(j, bl, cl, dl) + x[rl[j]] + kl[rnd]) & 0xFFFFFFFF
            tl = (_rol32(tl, sl[j]) + el) & 0xFFFFFFFF
            al, el, dl, cl, bl = el, dl, _rol32(cl, 10), bl, tl

            tr = (ar + f(79 - j, br, cr, dr) + x[rr[j]] + kr[rnd]) & 0xFFFFFFFF
            tr = (_rol32(tr, sr[j]) + er) & 0xFFFFFFFF
            ar, er, dr, cr, br = er, dr, _rol32(cr, 10), br, tr

        t = (h1 + cl + dr) & 0xFFFFFFFF
        h1 = (h2 + dl + er) & 0xFFFFFFFF
        h2 = (h3 + el + ar) & 0xFFFFFFFF
        h3 = (h4 + al + br) & 0xFFFFFFFF
        h4 = (h0 + bl + cr) & 0xFFFFFFFF
        h0 = t

    return struct.pack("<5I", h0, h1, h2, h3, h4)


def hash160(data: bytes) -> bytes:
    return ripemd160(hashlib.sha256(data).digest())


# ---------------------------------------------------------------------------
# 2. Pure-Python Bech32 SegWit v0 (BIP-173)
# ---------------------------------------------------------------------------
BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _bech32_polymod(values: list[int]) -> int:
    gen = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    chk = 1
    for v in values:
        b = chk >> 25
        chk = ((chk & 0x1FFFFFF) << 5) ^ v
        for i in range(5):
            if (b >> i) & 1:
                chk ^= gen[i]
    return chk


def _bech32_hrp_expand(hrp: str) -> list[int]:
    return [ord(x) >> 5 for x in hrp] + [0] + [ord(x) & 31 for x in hrp]


def _convertbits(data: bytes, frombits: int, tobits: int, pad: bool = True) -> list[int]:
    acc = 0
    bits = 0
    ret: list[int] = []
    maxv = (1 << tobits) - 1
    for value in data:
        acc = (acc << frombits) | value
        bits += frombits
        while bits >= tobits:
            bits -= tobits
            ret.append((acc >> bits) & maxv)
    if pad and bits:
        ret.append((acc << (tobits - bits)) & maxv)
    return ret


def encode_p2wpkh_address(hrp: str, pubkey_hash20: bytes) -> str:
    assert len(pubkey_hash20) == 20
    data = [0] + _convertbits(pubkey_hash20, 8, 5, True)
    polymod = _bech32_polymod(_bech32_hrp_expand(hrp) + data + [0, 0, 0, 0, 0, 0]) ^ 1
    checksum = [(polymod >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(BECH32_CHARSET[d] for d in data + checksum)


def hrp_for_network(network: str) -> str:
    if network == "mainnet":
        return "bc"
    if network in ("testnet4", "signet"):
        return "tb"
    if network == "regtest":
        return "bcrt"
    raise ValueError(f"Unknown network: {network}")


# ---------------------------------------------------------------------------
# 3. BIP-39 Entropy <-> 24 Words (No PBKDF2 per DRAFT 7.3 Section 2.1)
# ---------------------------------------------------------------------------
def entropy_to_mnemonic24(entropy32: bytes) -> str:
    if len(entropy32) != 32:
        raise ValueError("Entropy must be 32 bytes")
    checksum_byte = hashlib.sha256(entropy32).digest()[0]
    bits = (int.from_bytes(entropy32, "big") << 8) | checksum_byte
    words: list[str] = []
    for i in range(24):
        idx = (bits >> (264 - 11 * (i + 1))) & 0x7FF
        words.append(BIP39_WORDS[idx])
    return " ".join(words)


# ---------------------------------------------------------------------------
# 4. HKDF, AEAD, Container & Canonical Cells (DRAFT 7.3 Ch. 2 & 3)
# ---------------------------------------------------------------------------
def hkdf_sha256(ikm: bytes, salt: bytes, info: bytes, length: int) -> bytes:
    return HKDF(
        algorithm=hashes.SHA256(),
        length=length,
        salt=salt,
        info=info,
    ).derive(ikm)


def derive_funding_material(entropy32: bytes, network: str) -> dict[str, Any]:
    sk = hkdf_sha256(entropy32, bytes(32), b"takara-hako/v1/funding-key", 32)
    k_int = int.from_bytes(sk, "big")
    if k_int == 0 or k_int >= SECP256K1_N:
        raise ValueError("Funding key out of secp256k1 range")
    priv = ec.derive_private_key(k_int, ec.SECP256K1())
    pubkey33 = priv.public_key().public_bytes(Encoding.X962, PublicFormat.CompressedPoint)
    h160 = hash160(pubkey33)
    spk = b"\x00\x14" + h160
    addr = encode_p2wpkh_address(hrp_for_network(network), h160)
    return {
        "secret_key": sk,
        "pubkey33": pubkey33,
        "hash160": h160,
        "script_pubkey": spk,
        "address": addr,
    }


def derive_aead_material(entropy32: bytes, salt16: bytes) -> tuple[bytes, bytes]:
    assert len(salt16) == 16
    okm = hkdf_sha256(entropy32, salt16, b"takara-hako/v1/aead", 44)
    return okm[:32], okm[32:44]


def serialize_plaintext_container(content_type: int, filename: str, payload: bytes) -> bytes:
    norm_name = unicodedata.normalize("NFC", filename)
    name_bytes = norm_name.encode("utf-8")
    if len(name_bytes) > 32:
        raise ValueError("Filename exceeds 32 bytes")
    if not (1 <= len(payload) <= 1024):
        raise ValueError("Payload out of range 1..1024")
    if content_type == 0x01:
        payload.decode("utf-8", errors="strict")
    return bytes([content_type, len(name_bytes)]) + name_bytes + payload


def build_aad8(ct_len: int) -> bytes:
    if not (19 <= ct_len <= 1074):
        raise ValueError(f"ct_len out of range: {ct_len}")
    return MAGIC + bytes([0x01, FORMAT_VERSION]) + struct.pack("<H", ct_len) + b"\x00\x00"


def tx_count_for_ct_len(ct_len: int) -> int:
    rem = max(0, ct_len - 56)
    return 1 + (rem + 75) // 76


def pack_cells(ct: bytes, salt16: bytes) -> list[bytes]:
    ct_len = len(ct)
    aad8 = build_aad8(ct_len)
    head_len = min(ct_len, 56)
    cells = [aad8 + salt16 + ct[:head_len]]
    off = head_len
    idx = 1
    while off < ct_len:
        chunk = ct[off : off + 76]
        cells.append(MAGIC + bytes([0x02, idx]) + chunk)
        off += len(chunk)
        idx += 1
    assert len(cells) == tx_count_for_ct_len(ct_len) <= 15
    return cells


def build_op_return_script(cell: bytes) -> bytes:
    n = len(cell)
    assert 5 <= n <= 80
    if n <= 0x4B:
        return b"\x6a" + bytes([n]) + cell
    return b"\x6a\x4c" + bytes([n]) + cell


# ---------------------------------------------------------------------------
# 5. Cost, Reserve R & Non-Witness Transaction Serialization -> TXID
# ---------------------------------------------------------------------------
def ceil_div(a: int, b: int) -> int:
    return (a + b - 1) // b


def fee_for_tx(rate_milli: int, extra_inputs: int = 0) -> int:
    vsize = VSIZE_UPPER + VSIZE_PER_EXTRA_INPUT * extra_inputs
    return ceil_div(vsize * rate_milli, 1000)


def total_fees(tx_count: int, rate_milli: int, tx0_inputs: int = 1) -> int:
    return fee_for_tx(rate_milli, tx0_inputs - 1) + (tx_count - 1) * fee_for_tx(rate_milli, 0)


def reserve_for_preset(preset: str, r0_milli: int, tx_count: int, tx0_inputs: int = 1) -> int:
    if preset == "none":
        return DUST_P2WPKH
    r_target = max(3 * r0_milli, 5000) if preset == "standard" else max(6 * r0_milli, 20000)
    chain_vsize = tx_count * VSIZE_UPPER + VSIZE_PER_EXTRA_INPUT * (tx0_inputs - 1)
    paid = total_fees(tx_count, r0_milli, tx0_inputs)
    pkg_vsize = chain_vsize + CPFP_CHILD_VSIZE
    child_fee = max(0, ceil_div(r_target * pkg_vsize, 1000) - paid)
    return DUST_P2WPKH + child_fee


def _encode_varint(n: int) -> bytes:
    if n < 0xFD:
        return bytes([n])
    if n <= 0xFFFF:
        return b"\xfd" + struct.pack("<H", n)
    if n <= 0xFFFFFFFF:
        return b"\xfe" + struct.pack("<I", n)
    return b"\xff" + struct.pack("<Q", n)


def compute_non_witness_txid(
    inputs: list[tuple[str, int]],
    outputs: list[tuple[int, bytes]],
) -> str:
    parts = [struct.pack("<i", TX_VERSION), _encode_varint(len(inputs))]
    for prev_txid_hex, prev_vout in inputs:
        prev_hash_internal = bytes.fromhex(prev_txid_hex)[::-1]
        assert len(prev_hash_internal) == 32
        parts.append(prev_hash_internal)
        parts.append(struct.pack("<I", prev_vout))
        parts.append(b"\x00")  # empty scriptSig for P2WPKH
        parts.append(struct.pack("<I", TX_SEQUENCE))
    parts.append(_encode_varint(len(outputs)))
    for val, spk in outputs:
        assert val >= 0
        parts.append(struct.pack("<Q", val))
        parts.append(_encode_varint(len(spk)))
        parts.append(spk)
    parts.append(struct.pack("<I", TX_LOCKTIME))
    raw_no_witness = b"".join(parts)
    dhash = hashlib.sha256(hashlib.sha256(raw_no_witness).digest()).digest()
    return dhash[::-1].hex()


def build_vector(
    case_id: str,
    description: str,
    entropy32: bytes,
    salt16: bytes,
    content_type: int,
    filename: str,
    payload: bytes,
    network: str,
    funding_utxos: list[dict[str, Any]],
    fee_rate_milli: int,
    reserve_preset: str,
) -> dict[str, Any]:
    mnemonic = entropy_to_mnemonic24(entropy32)
    funding = derive_funding_material(entropy32, network)
    aead_key, aead_nonce = derive_aead_material(entropy32, salt16)

    container_bytes = serialize_plaintext_container(content_type, filename, payload)
    ct_len = len(container_bytes) + 16
    aad8 = build_aad8(ct_len)
    ct = AESGCM(aead_key).encrypt(aead_nonce, container_bytes, aad8)
    assert len(ct) == ct_len

    cells = pack_cells(ct, salt16)
    op_return_scripts = [build_op_return_script(c) for c in cells]
    n_tx = len(cells)
    k_inputs = len(funding_utxos)

    tot_fee = total_fees(n_tx, fee_rate_milli, k_inputs)
    reserve_r = reserve_for_preset(reserve_preset, fee_rate_milli, n_tx, k_inputs)
    in_total = sum(int(u["value"]) for u in funding_utxos)
    assert in_total >= tot_fee + reserve_r, f"Insufficient input sum {in_total} < {tot_fee + reserve_r}"

    txids: list[str] = []
    change_values: list[int] = []

    # TX0
    fee0 = fee_for_tx(fee_rate_milli, k_inputs - 1)
    change0 = in_total - fee0
    tx0_inputs_tuples = [(u["txid"], int(u["vout"])) for u in funding_utxos]
    tx0_outputs = [
        (0, op_return_scripts[0]),
        (change0, funding["script_pubkey"]),
    ]
    txid0 = compute_non_witness_txid(tx0_inputs_tuples, tx0_outputs)
    txids.append(txid0)
    change_values.append(change0)

    prev_txid = txid0
    prev_change = change0
    for i in range(1, n_tx):
        fee_i = fee_for_tx(fee_rate_milli, 0)
        change_i = prev_change - fee_i
        assert change_i >= DUST_P2WPKH
        txi_id = compute_non_witness_txid(
            [(prev_txid, 1)],
            [(0, op_return_scripts[i]), (change_i, funding["script_pubkey"])],
        )
        txids.append(txi_id)
        change_values.append(change_i)
        prev_txid = txi_id
        prev_change = change_i

    return {
        "id": case_id,
        "description": description,
        "input": {
            "entropy_hex": entropy32.hex(),
            "salt_hex": salt16.hex(),
            "container": {
                "content_type": content_type,
                "filename": filename,
                "payload_hex": payload.hex(),
            },
            "network": network,
            "funding_utxos": funding_utxos,
            "fee_rate_milli": fee_rate_milli,
            "reserve_preset": reserve_preset,
        },
        "expected": {
            "mnemonic": mnemonic,
            "funding_secret_key_hex": funding["secret_key"].hex(),
            "funding_pubkey33_hex": funding["pubkey33"].hex(),
            "funding_script_pubkey_hex": funding["script_pubkey"].hex(),
            "funding_address": funding["address"],
            "aead_key_hex": aead_key.hex(),
            "aead_nonce_hex": aead_nonce.hex(),
            "aad8_hex": aad8.hex(),
            "container_hex": container_bytes.hex(),
            "ct_hex": ct.hex(),
            "ct_len": ct_len,
            "tx_count": n_tx,
            "cells_hex": [c.hex() for c in cells],
            "op_return_scripts_hex": [s.hex() for s in op_return_scripts],
            "total_fees": tot_fee,
            "reserve_r": reserve_r,
            "change_values": change_values,
            "txids": txids,
        },
    }


def _self_test() -> None:
    # RIPEMD-160 standard vectors
    assert ripemd160(b"").hex() == "9c1185a5c5e9fc54612808977ee8f548b2258d31"
    assert ripemd160(b"abc").hex() == "8eb208f7e05d987a9b044a8e98c6b087f15a0bfc"
    assert (
        ripemd160(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq").hex()
        == "12a053384a9c0c88e405a06c27dcf49ada62eb2b"
    )
    # BIP-173 official P2WPKH vector (secp256k1 generator G)
    g_pub = bytes.fromhex("0279BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798")
    g_h160 = hash160(g_pub)
    assert g_h160.hex() == "751e76e8199196d454941c45d1b3a323f1433bd6"
    assert encode_p2wpkh_address("bc", g_h160) == "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"
    assert encode_p2wpkh_address("tb", g_h160) == "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"
    # BIP-39 official 256-bit vectors
    assert (
        entropy_to_mnemonic24(bytes(32))
        == "abandon " * 23 + "art"
    )
    assert (
        entropy_to_mnemonic24(b"\xff" * 32)
        == "zoo " * 23 + "vote"
    )


_self_test()
