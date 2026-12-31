#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Ra1cho
"""
Generates deterministic test vectors for Takara-hako Format 1 (V-01, V-02, U-14):
1. test/vectors/boundary_vectors_v1.json: All boundary sizes from Test Plan Section 5.1,
   networks (mainnet, testnet4, signet, regtest), k = 1 / 2 / 20 inputs, NFC filenames, etc.
2. test/vectors/random_1000_v1.json: 1,000 deterministic PRNG-seeded vectors for differential testing (V-02).
"""

from __future__ import annotations

import hashlib
import json
import random
import sys
from pathlib import Path

from ref_impl import build_vector, hkdf_sha256, reserve_for_preset, total_fees, tx_count_for_ct_len


def det_bytes(label: str, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        out.extend(hashlib.sha256(f"{label}:{counter}".encode("utf-8")).digest())
        counter += 1
    return bytes(out[:length])


def make_utxos(seed_label: str, k: int, min_sum: int, extra: int = 0) -> list[dict]:
    target = min_sum + extra
    base_val = target // k
    rem = target - base_val * k
    utxos = []
    for i in range(k):
        val = base_val + (rem if i == 0 else 0)
        utxos.append({
            "txid": det_bytes(f"utxo:{seed_label}:{i}", 32).hex(),
            "vout": i % 3,
            "value": val,
        })
    return utxos


def generate_boundary_vectors() -> list[dict]:
    # Section 5.1 boundary cases: (id_suffix, description, name, payload_len, content_type, network, k, rate_milli, preset)
    cases = [
        ("B01_ct19_min", "Minimum ct_len=19 (1B payload, empty name, header 43B)", "", 1, 0x00, "mainnet", 1, 1000, "standard"),
        ("B02_ct51_push75", "Header direct push upper bound (75B cell, ct_len=51)", "", 33, 0x00, "testnet4", 1, 1000, "standard"),
        ("B03_ct52_pushdata1_76", "Header OP_PUSHDATA1 lower bound (76B cell, ct_len=52)", "", 34, 0x00, "testnet4", 1, 1000, "standard"),
        ("B04_ct56_header_full", "Header full (80B cell, 56B ct in header)", "", 38, 0x00, "signet", 1, 1000, "standard"),
        ("B05_ct57_data_min", "Minimum 2-TX chain (data cell 5B = 1B ct)", "", 39, 0x00, "regtest", 1, 1000, "standard"),
        ("B06_ct127_data_push75", "Data cell direct push upper bound (75B cell, ct_len=127)", "", 109, 0x00, "testnet4", 1, 1250, "standard"),
        ("B07_ct128_data_pushdata1", "Data cell OP_PUSHDATA1 lower bound (76B cell, ct_len=128)", "", 110, 0x00, "testnet4", 1, 1250, "standard"),
        ("B08_ct132_data_full", "Data cell full (80B cell, 76B ct, ct_len=132)", "", 114, 0x00, "mainnet", 1, 2500, "standard"),
        ("B09_ct133_tx3_rollover", "Rollover to 3rd TX (ct_len=133)", "", 115, 0x00, "mainnet", 2, 1100, "standard"),
        ("B10_ct1054_std_max", "Standard max payload 1024B + 12B filename (N=15, ct_len=1054)", "secret12.txt", 1024, 0x01, "testnet4", 1, 1000, "standard"),
        ("B11_ct1074_abs_max_k1", "Spec max payload 1024B + 32B filename (N=15, ct_len=1074, k=1, high)", "a" * 28 + ".bin", 1024, 0x00, "mainnet", 1, 1000, "high"),
        ("B12_ct1074_abs_max_k20", "Spec max ct_len=1074 with max k=20 inputs and surplus", "遺言メモ_2026.txt", 1024, 0x01, "testnet4", 20, 3333, "none"),
        ("B13_nfc_filename", "Decomposed NFD input filename normalized to NFC ('が.txt')", "か\u3099.txt", 64, 0x01, "signet", 2, 1001, "standard"),
    ]

    vectors = []
    for cid, desc, fname, plen, ctype, net, k, rate_milli, preset in cases:
        ent = det_bytes(f"ent:{cid}", 32)
        salt = det_bytes(f"salt:{cid}", 16)
        if ctype == 0x01:
            base_str = ("Takara-hako 宝箱 1.0 Format 1 UTF-8 Payload! " * 40).encode("utf-8")
            payload = bytearray(base_str[:plen])
            fix_idx = len(payload) - 1
            while fix_idx >= 0:
                try:
                    bytes(payload).decode("utf-8", errors="strict")
                    break
                except UnicodeDecodeError:
                    payload[fix_idx] = ord("X")
                    fix_idx -= 1
            payload_bytes = bytes(payload)
        else:
            payload_bytes = det_bytes(f"pay:{cid}", plen)

        norm_fname_len = len(fname.encode("utf-8")) if cid != "B13_nfc_filename" else len("が.txt".encode("utf-8"))
        ct_len = 2 + norm_fname_len + plen + 16
        n_tx = tx_count_for_ct_len(ct_len)
        min_req = total_fees(n_tx, rate_milli, k) + reserve_for_preset(preset, rate_milli, n_tx, k)
        extra = 777 if k == 20 else 0
        utxos = make_utxos(cid, k, min_req, extra=extra)

        vec = build_vector(
            case_id=cid,
            description=desc,
            entropy32=ent,
            salt16=salt,
            content_type=ctype,
            filename=fname,
            payload=payload_bytes,
            network=net,
            funding_utxos=utxos,
            fee_rate_milli=rate_milli,
            reserve_preset=preset,
        )
        vectors.append(vec)
    return vectors


def generate_random_vectors(count: int = 1000) -> list[dict]:
    rng = random.Random(20261206)
    networks = ["mainnet", "testnet4", "signet", "regtest"]
    presets = ["none", "standard", "high"]
    vectors = []

    for i in range(count):
        cid = f"RND_{i:04d}"
        ent = rng.randbytes(32)
        salt = rng.randbytes(16)
        net = rng.choice(networks)
        preset = rng.choice(presets)
        rate_milli = rng.choice([1000, 1001, 1100, 2500, 5000, 12345, rng.randint(1000, 50000)])
        k = rng.choice([1, 1, 1, 2, 3, 5, 20])
        ctype = rng.choice([0x00, 0x01])
        name_len_choice = rng.choice([0, 1, 8, 16, 32])
        if name_len_choice == 0:
            fname = ""
        else:
            alphabet = "abcdefghijklmnopqrstuvwxyz0123456789_-"
            fname = "".join(rng.choice(alphabet) for _ in range(name_len_choice))

        plen = rng.randint(1, 1024)
        if ctype == 0x01:
            chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 \n"
            payload_bytes = "".join(rng.choice(chars) for _ in range(plen)).encode("utf-8")
        else:
            payload_bytes = rng.randbytes(plen)

        ct_len = 2 + len(fname.encode("utf-8")) + len(payload_bytes) + 16
        n_tx = tx_count_for_ct_len(ct_len)
        min_req = total_fees(n_tx, rate_milli, k) + reserve_for_preset(preset, rate_milli, n_tx, k)
        surplus = rng.choice([0, 0, 1, 500, 10000])
        utxos = make_utxos(cid, k, min_req, extra=surplus)

        vectors.append(
            build_vector(
                case_id=cid,
                description=f"Seeded random differential vector #{i}",
                entropy32=ent,
                salt16=salt,
                content_type=ctype,
                filename=fname,
                payload=payload_bytes,
                network=net,
                funding_utxos=utxos,
                fee_rate_milli=rate_milli,
                reserve_preset=preset,
            )
        )
    return vectors


def generate_hkdf_zero_salt_vectors() -> list[dict]:
    out = []
    for i in range(5):
        ikm = det_bytes(f"hkdf-zero:{i}", 32)
        okm = hkdf_sha256(ikm, bytes(32), b"takara-hako/v1/funding-key", 32)
        out.append({"ikm_hex": ikm.hex(), "info": "takara-hako/v1/funding-key", "okm_hex": okm.hex()})
    return out


# DRAFT 7.5 2.1.1: 1.0 が封印時に書き込む形式識別子（エントロピーの先頭 1 バイト）
# DRAFT 7.5 2.1.1: format identifier written by 1.0 at sealing (first byte of the entropy)
FORMAT_ID_10 = {"mainnet": 0x00, "testnet4": 0x80, "signet": 0x80, "regtest": 0x80}
# 1 単語目の候補（先頭 1 バイト 0x00 / 0x80 のとき。英語単語表の 0..7 番目と 1024..1031 番目）
# Candidates for the first word (when the first byte is 0x00 / 0x80: entries 0..7 and 1024..1031 of the English word list)
FIRST_WORDS = {
    0x00: ["abandon", "ability", "able", "about", "above", "absent", "absorb", "abstract"],
    0x80: ["length", "lens", "leopard", "lesson", "letter", "level", "liar", "liberty"],
}


def generate_format_id_vectors() -> list[dict]:
    """形式識別子つき（先頭 0x00 / 0x80）の固定ベクタ（DRAFT 7.6 第 7 章 14）。旧形式のベクタはそのまま残す
    Fixed vectors with a format identifier (first byte 0x00 / 0x80) (DRAFT 7.6 chapter 7 item 14). Vectors in the old format are kept as is"""
    cases = [
        ("F01_id00_mainnet_1tx", "Format id 0x00 (1.0/mainnet/Bitcoin), 1 TX", "", 20, 0x01, "mainnet", 1, 1000, "standard"),
        ("F02_id80_testnet4_2tx", "Format id 0x80 (1.0/test/Bitcoin), testnet4, 2 TX", "memo.txt", 100, 0x01, "testnet4", 1, 1500, "standard"),
        ("F03_id80_signet_15tx", "Format id 0x80, signet, max 15 TX", "a" * 28 + ".bin", 1024, 0x00, "signet", 1, 1000, "high"),
        ("F04_id00_mainnet_k2", "Format id 0x00, mainnet, k=2", "", 300, 0x00, "mainnet", 2, 2500, "none"),
        ("F05_id80_regtest", "Format id 0x80, regtest", "", 1, 0x00, "regtest", 1, 1000, "standard"),
    ]
    vectors = []
    for cid, desc, fname, plen, ctype, net, k, rate_milli, preset in cases:
        ent = bytearray(det_bytes(f"ent:{cid}", 32))
        ent[0] = FORMAT_ID_10[net]
        ent = bytes(ent)
        salt = det_bytes(f"salt:{cid}", 16)
        if ctype == 0x01:
            payload_bytes = ("宝箱 format id " * 200).encode("utf-8")[:plen]
            while True:
                try:
                    payload_bytes.decode("utf-8", errors="strict")
                    break
                except UnicodeDecodeError:
                    payload_bytes = payload_bytes[:-1] + b"X"
        else:
            payload_bytes = det_bytes(f"pay:{cid}", plen)
        ct_len = 2 + len(fname.encode("utf-8")) + plen + 16
        n_tx = tx_count_for_ct_len(ct_len)
        min_req = total_fees(n_tx, rate_milli, k) + reserve_for_preset(preset, rate_milli, n_tx, k)
        utxos = make_utxos(cid, k, min_req, extra=0)
        vec = build_vector(
            case_id=cid,
            description=desc,
            entropy32=ent,
            salt16=salt,
            content_type=ctype,
            filename=fname,
            payload=payload_bytes,
            network=net,
            funding_utxos=utxos,
            fee_rate_milli=rate_milli,
            reserve_preset=preset,
        )
        first = vec["expected"]["mnemonic"].split(" ")[0]
        assert first in FIRST_WORDS[ent[0]], (cid, first)
        vectors.append(vec)
    return vectors


def write_format_id_vectors(out_dir: Path) -> int:
    data = {
        "schema": "takara-hako-vectors-v1",
        "format_version": 1,
        "description": "Vectors whose entropy starts with the 1.0 format id byte (0x00 mainnet / 0x80 test). DRAFT 7.5 2.1.1",
        "vectors": generate_format_id_vectors(),
    }
    (out_dir / "format_id_vectors_v1.json").write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return len(data["vectors"])


def main() -> int:
    out_dir = Path(__file__).resolve().parents[1]
    if "--format-id-only" in sys.argv:
        n = write_format_id_vectors(out_dir)
        print(f"Generated {n} format id vectors in {out_dir}")
        return 0
    write_format_id_vectors(out_dir)
    boundary = {
        "schema": "takara-hako-vectors-v1",
        "format_version": 1,
        "hkdf_zero_salt_vectors": generate_hkdf_zero_salt_vectors(),
        "vectors": generate_boundary_vectors(),
    }
    (out_dir / "boundary_vectors_v1.json").write_text(
        json.dumps(boundary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    rnd = {
        "schema": "takara-hako-random-vectors-v1",
        "format_version": 1,
        "seed": 20261206,
        "count": 1000,
        "vectors": generate_random_vectors(1000),
    }
    (out_dir / "random_1000_v1.json").write_text(
        json.dumps(rnd, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"Generated {len(boundary['vectors'])} boundary vectors and {len(rnd['vectors'])} random vectors in {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
