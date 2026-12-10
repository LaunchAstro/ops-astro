// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
const EGRESS = '../../scripts/ops/egress.mjs';
const { allowList } = (await import(/* @vite-ignore */ EGRESS)) as {
  allowList: (env: Readonly<Record<string, string>>) => readonly (readonly [string, number])[];
};
const env = {
  OPS_ASTRO_API_URL: 'https://api.example.com',
  OPS_EGRESS_POOLER_HOST: 'db.example.com',
  OPS_EGRESS_POOLER_PORT: '6543',
  OPS_EGRESS_HEARTBEAT_HOST: 'heartbeat.example.com',
  OPS_EGRESS_SINK_HOST: 'sink.example.com',
  OPS_EGRESS_AUTH_HOST: 'auth.example.com',
};
it('only the research custody relay gains the fixed Brave host', () => {
  expect(allowList(env).some(([host]) => host === 'api.search.brave.com')).toBe(false);
  expect(allowList({ ...env, OPS_EGRESS_RESEARCH: 'brave' }).at(-1)).toEqual([
    'api.search.brave.com',
    443,
  ]);
  expect(() => allowList({ ...env, OPS_EGRESS_RESEARCH: 'example.com' })).toThrow();
});
