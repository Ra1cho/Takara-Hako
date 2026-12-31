// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ra1cho
/** R 系の観測記録（テスト計画 7.5「合否と観測の区別」）。test/reports/regtest-observations.json に追記する */
/** Observation records for group R (test plan 7.5 "distinguishing pass/fail from observations"). Appended to test/reports/regtest-observations.json */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { NodeSpec } from '../harness/regtest/node';

const FILE = resolve(process.cwd(), 'test/reports/regtest-observations.json');

export function record(spec: NodeSpec, id: string, value: unknown): void {
  const data: Record<string, Record<string, unknown>> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf-8')) : {};
  const key = `${spec.label} ${spec.version}${spec.args.length ? ' ' + spec.args.join(' ') : ''}`;
  data[key] = { ...(data[key] ?? {}), [id]: value, updatedAt: new Date().toISOString() };
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}
