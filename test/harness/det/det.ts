// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
import { sha256 } from '@noble/hashes/sha2';
import { ContentType, PlaintextContainer, VaultNetwork } from '../../../src/types/container';
import { EsploraClient } from '../../../src/network/esplora';
import { FakeEsplora } from '../backend/FakeEsplora';
import { ReservePreset } from '../../../src/chain/cost';
import { broadcastOrResumeRawTxs, prepareSealSession } from '../../../src/engine/sealer';

let detCounter = 0;

/** セッション内で重複しない決定論的エントロピー/salt を返す（テスト専用） */
/** Returns deterministic entropy/salt that does not repeat within a session (test only) */
export function nextDeterministicSecrets(label = 'det'): { entropy32: Uint8Array; salt16: Uint8Array } {
  const n = detCounter++;
  const entropy32 = sha256(new TextEncoder().encode(`takara-test-entropy:${label}:${n}:${Math.random()}`));
  const salt16 = sha256(new TextEncoder().encode(`takara-test-salt:${label}:${n}:${Math.random()}`)).slice(0, 16);
  return { entropy32, salt16 };
}

export function makeClient(fake: FakeEsplora, extra: Partial<ConstructorParameters<typeof EsploraClient>[0]> = {}) {
  return new EsploraClient({
    baseUrls: [fake.baseUrl],
    fetchImpl: fake.fetch,
    baseBackoffMs: 0,
    ...extra,
  });
}

export interface SealedOnFake {
  words: string;
  fundingAddress: string;
  fundingSpkHex: string;
  container: Uint8Array;
  rootTxid: string;
  txids: string[];
  rawTxHex: string[];
  thtxsText: string;
  cells: Uint8Array[];
  salt16: Uint8Array;
  tailChange: number;
}

export async function sealDeterministic(
  fake: FakeEsplora,
  client: EsploraClient,
  params: {
    payload: Uint8Array;
    name?: string;
    contentType?: ContentType;
    network?: VaultNetwork;
    rateMilli?: number;
    preset?: ReservePreset;
    fundValue?: number;
    broadcast?: boolean;
    mine?: boolean;
    secrets?: { entropy32: Uint8Array; salt16: Uint8Array };
    container?: PlaintextContainer;
  }
): Promise<SealedOnFake> {
  const network = params.network ?? fake.network;
  const rateMilli = params.rateMilli ?? 1000;
  const preset = params.preset ?? 'standard';
  const container: PlaintextContainer = params.container ?? {
    contentType: params.contentType ?? ContentType.BINARY,
    filename: params.name ?? '',
    payload: params.payload,
  };
  const secrets = params.secrets ?? nextDeterministicSecrets();
  const session = await prepareSealSession({
    container,
    network,
    deterministicOverrides: secrets,
  });
  const need = session.estimateInitialRequired(rateMilli, preset).totalRequired;
  fake.fund(session.account.scriptPubKeyHex, params.fundValue ?? need + 1000, true);
  const utxos = await client.getAddressUtxos(session.fundingAddress);
  const sel = session.selectUtxos(utxos, rateMilli, preset);
  if (sel.shortfall > 0) throw new Error(`test setup: shortfall ${sel.shortfall}`);
  const built = session.buildSignedTransactions({ selectedUtxos: sel.selected, rateMilli, preset });
  if (params.broadcast !== false) {
    await broadcastOrResumeRawTxs({ client, rawTxHex: built.rawTxHex, interTxDelayMs: 0 });
    if (params.mine !== false) fake.mine(1);
  }
  return {
    words: session.words24,
    fundingAddress: session.fundingAddress,
    fundingSpkHex: session.account.scriptPubKeyHex,
    container: session.serializedContainer,
    rootTxid: built.rootTxid,
    txids: built.txids,
    rawTxHex: built.rawTxHex,
    thtxsText: built.thtxsText,
    cells: session.cells,
    salt16: session.salt16,
    tailChange: built.finalReserveValue,
  };
}
