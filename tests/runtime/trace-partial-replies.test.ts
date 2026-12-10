// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable require-await -- deterministic async transport and query ports */

import { expect, it } from 'vitest';
import { exportOnce, type TraceDatabase } from '../../packages/core-runtime/src/trace-export.ts';
import {
  gapOf,
  type Delivered,
  type GapCode,
} from '../../packages/core-runtime/src/trace-delivery.ts';

/** Exercise classification through the exporter; persistence has separate real database proofs. */
async function reply(answer: Delivered) {
  const written: unknown[] = [];
  const database: TraceDatabase = {
    withBusiness: async (businessId, run) =>
      await run({
        businessId: businessId as never,
        query: async (sql, values) => {
          if (sql.includes('insert into public.trace_export_cursors'))
            return [{ tx: null, id: null, version: '1' }] as never;
          if (sql.includes('as past'))
            return [
              {
                id: '00000000-0000-4000-8000-000000000001',
                runId: '00000000-0000-4000-8000-000000000002',
                kind: 'claimed',
                position: 1,
                atMs: 1000,
                previousMs: null,
                cause: null,
                past: false,
                terminal: false,
              },
            ] as never;
          if (sql.includes('returning xmin')) return [{ version: '2' }] as never;
          written.push(values);
          return [] as never;
        },
      }),
  };
  return {
    outcome: await exportOnce(
      database,
      '00000000-0000-4000-8000-000000000003',
      Buffer.from('test-key'),
      async () => answer,
    ),
    written,
  };
}

it.each([1, '1', Number.MAX_SAFE_INTEGER, '9223372036854775807'])(
  'Trace replies: positive int64 count %s records partial rejection without target text',
  async (count) => {
    const result = await reply({
      ok: true,
      status: 200,
      body: JSON.stringify({
        partialSuccess: { rejectedSpans: count, errorMessage: 'private-reply-marker' },
      }),
    });
    expect(result.outcome).toMatchObject({ kind: 'gap', code: 'target_partial_rejection' });
    expect(JSON.stringify(result).includes('private-reply-marker')).toBe(false);
  },
);

it.each([
  {},
  { rejectedSpans: '0' },
  { rejectedSpans: 0, errorMessage: 'warning' },
  { errorMessage: 'warning' },
])(
  'Trace replies: populated zero partial response %j is terminal without claiming rejected spans',
  async (partialSuccess) => {
    const result = await reply({ ok: true, status: 200, body: JSON.stringify({ partialSuccess }) });
    expect(result.outcome).toMatchObject({ kind: 'gap', code: 'target_partial_warning' });
  },
);

it.each([
  -1,
  0.5,
  Number.MAX_SAFE_INTEGER + 1,
  '',
  '-1',
  '1.0',
  '1e1',
  ' 1',
  '+1',
  '01',
  '9223372036854775808',
  true,
  {},
  [],
])(
  'Trace replies: malformed rejection count %j has a safe fixed refusal',
  async (rejectedSpans) => {
    expect(
      (
        await reply({
          ok: true,
          status: 200,
          body: JSON.stringify({ partialSuccess: { rejectedSpans } }),
        })
      ).outcome,
    ).toMatchObject({ kind: 'gap', code: 'target_malformed_reply' });
  },
);

it.each([
  '',
  'null',
  '[]',
  'true',
  '{',
  '{"partialSuccess":[]}',
  '{"partialSuccess":true}',
  '{"partialSuccess":{"errorMessage":123}}',
])('Trace replies: malformed response %s is refused', async (body) => {
  expect((await reply({ ok: true, status: 200, body })).outcome).toMatchObject({
    kind: 'gap',
    code: 'target_malformed_reply',
  });
});

it.each([
  '{}',
  '{"unknown":1}',
  '{"partialSuccess":null}',
  '{"partial_success":{"rejected_spans":"1"}}',
])(
  'Trace replies: absent partial success and unknown fields %s remain ordinary success',
  async (body) => {
    expect((await reply({ ok: true, status: 200, body })).outcome.kind).toBe('delivered');
  },
);

it('Trace replies: unknown snake case never overrides a recognised camel case value', async () => {
  expect(
    (
      await reply({
        ok: true,
        status: 200,
        body: '{"partialSuccess":{"rejectedSpans":"1","rejected_spans":"0"},"partial_success":false}',
      })
    ).outcome,
  ).toMatchObject({ kind: 'gap', code: 'target_partial_rejection' });
});

it('Trace replies: delete acknowledgements retain the generic gap type and meaning', () => {
  const gap: GapCode | null = gapOf({
    ok: true,
    status: 200,
    body: '{"partialSuccess":{"rejectedSpans":"1"}}',
  });
  expect(gap).toBeNull();
});

it.each([413, 503])(
  'Trace replies: status %s keeps its existing failure interpretation',
  async (status) => {
    expect(
      (await reply({ ok: true, status, body: '{"partialSuccess":{"rejectedSpans":"1"}}' })).outcome,
    ).toMatchObject({
      kind: 'gap',
      code: status === 413 ? 'target_oversized_body' : 'target_refused',
    });
  },
);
