#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Ra1cho
"""Checks takara_recover.py against the Format 1 test vectors.

  python check_vectors.py [../vectors/format-1-vectors.json ...]

For every vault it recomputes keys, address, cells, scripts and TXIDs from the inputs,
then recovers the record from transactions and the 24 words alone.
"""
import json
import os
import sys
import unicodedata

import takara_recover as t

FEE_KEYS = {"total_fees", "reserve_r"}  # not part of the format


def build_cells(ct, salt):
    cells = [b"TH\x01\x01" + len(ct).to_bytes(2, "little") + b"\x00\x00" + salt + ct[:56]]
    for i, off in enumerate(range(56, len(ct), 76), 1):
        cells.append(b"TH\x02" + bytes([i]) + ct[off:off + 76])
    return cells


def build_script(cell):
    return (b"\x6a" if len(cell) <= 75 else b"\x6a\x4c") + bytes([len(cell)]) + cell


def build_tx(outpoints, script, change, spk, pubkey):
    """Serialized transaction with a placeholder signature. The TXID does not cover the witness."""
    ins = b"".join(bytes.fromhex(txid)[::-1] + vout.to_bytes(4, "little") + b"\x00" + b"\xfd\xff\xff\xff"
                   for txid, vout in outpoints)
    outs = bytes(8) + bytes([len(script)]) + script + change.to_bytes(8, "little") + bytes([len(spk)]) + spk
    witness = (b"\x02\x01\x00\x21" + pubkey) * len(outpoints)
    return (b"\x02\x00\x00\x00\x00\x01" + bytes([len(outpoints)]) + ins + b"\x02" + outs
            + witness + bytes(4))


def check_vault(v):
    i, e = v["input"], v["expected"]
    entropy, salt = bytes.fromhex(i["entropy_hex"]), bytes.fromhex(i["salt_hex"])
    c = i["container"]
    name = unicodedata.normalize("NFC", c["filename"]).encode("utf-8")
    payload = bytes.fromhex(c["payload_hex"])
    container = bytes([c["content_type"], len(name)]) + name + payload
    secret = t.funding_key(entropy)
    pubkey, spk = t.public_key(secret), t.funding_script(entropy)
    key, nonce = t.aead_key_nonce(entropy, salt)
    ct_len = len(container) + 16
    aad = b"TH\x01\x01" + ct_len.to_bytes(2, "little") + b"\x00\x00"
    ct = b"".join(t._gcm(key, nonce, aad, container, False))
    cells = build_cells(ct, salt)
    scripts = [build_script(cell) for cell in cells]
    changes = i.get("change_values", e.get("change_values"))
    raws, outpoints = [], [(u["txid"], u["vout"]) for u in i["funding_utxos"]]
    for script, change in zip(scripts, changes):
        raws.append(build_tx(outpoints, script, change, spk, pubkey))
        outpoints = [(t.parse_raw_tx(raws[-1]).txid, 1)]
    txids = [t.parse_raw_tx(r).txid for r in raws]
    got = {
        "funding_secret_key_hex": secret.hex(), "funding_pubkey33_hex": pubkey.hex(),
        "funding_script_pubkey_hex": spk.hex(), "funding_address": t.p2wpkh_address(spk, i["network"]),
        "aead_key_hex": key.hex(), "aead_nonce_hex": nonce.hex(), "aad8_hex": aad.hex(),
        "container_hex": container.hex(), "ct_hex": ct.hex(), "ct_len": ct_len, "tx_count": len(cells),
        "cells_hex": [x.hex() for x in cells], "op_return_scripts_hex": [x.hex() for x in scripts],
        "txids": txids, "change_values": changes,
    }
    for k, want in e.items():
        if k not in FEE_KEYS and k not in ("mnemonic", "raw_tx_hex"):
            assert got[k] == want, "%s differs" % k
    assert t.words_to_entropy(e["mnemonic"]) == entropy, "words"

    # Recovery from the words and transactions only.
    for source in ([bytes.fromhex(r) for r in e["raw_tx_hex"]] if "raw_tx_hex" in e else raws), raws[::-1]:
        records, _ = t.recover_from_list(t.words_to_entropy(e["mnemonic"]), [t.parse_raw_tx(r) for r in source])
        assert len(records) == 1, "not recovered"
        r = records[0]
        assert r.txids == txids and r.container == container and r.payload == payload, "recovered data differs"
        assert r.content_type == c["content_type"] and r.filename.encode("utf-8") == name and not r.warnings


def check_recovery(v):
    entropy = t.words_to_entropy(v["mnemonic"])
    records, _ = t.recover_from_list(entropy, [t.parse_raw_tx(bytes.fromhex(r)) for r in v["raw_tx_hex"]])
    e = v["expected"]
    if e["result"] == "not_recovered":
        assert not records, "must not be recovered"
        return
    assert len(records) == 1, "must be recovered"
    r = records[0]
    assert r.container.hex() == e["container_hex"] and r.payload.hex() == e["payload_hex"], "data differs"
    assert (r.content_type, r.filename, r.saved_filename) == (
        e["content_type"], e["filename"], e["saved_filename"]), "type or name differs"
    assert bool(r.warnings) == e["warn"], "warning differs"


def sealed_name(name):
    """Section 10.2 for file names: the accepted form, or None."""
    name = unicodedata.normalize("NFC", name)
    bad = (any(map(t.is_forbidden, name)) or name in (".", "..") or name[-1:] in tuple("." + t.WHITE_SPACE)
           or name.split(".")[0].lower() in t.RESERVED_NAMES or len(name.encode("utf-8")) > 32)
    return None if bad else name


def check_filename(v):
    assert t.safe_filename(v["name"]) == v["saved"], "saved name differs"
    assert sealed_name(v["name"]) == v["sealed"], "writer rule differs"


def check_hkdf(v):
    assert v.get("info", "takara-hako/v1/funding-key") == "takara-hako/v1/funding-key"
    assert t.funding_key(bytes.fromhex(v["ikm_hex"])).hex() == v["okm_hex"]


SECTIONS = [("hkdf_zero_salt", check_hkdf), ("hkdf_zero_salt_vectors", check_hkdf), ("vaults", check_vault),
            ("vectors", check_vault), ("recovery", check_recovery), ("filenames", check_filename)]


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    paths = sys.argv[1:] or [os.path.join(here, "..", "vectors", "format-1-vectors.json")]
    failed = total = 0
    for path in paths:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        for section, check in SECTIONS:
            for n, v in enumerate(data.get(section, [])):
                total += 1
                try:
                    check(v)
                except Exception as e:  # report every failure, then continue
                    failed += 1
                    print("FAIL %s %s: %s" % (section, v.get("id", n), e or type(e).__name__))
            if data.get(section):
                print("%-24s %d checked" % (section, len(data[section])))
    print("%d of %d passed" % (total - failed, total))
    return 1 if failed or not total else 0


if __name__ == "__main__":
    sys.exit(main())
