// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  callResearch,
  type ResearchBroker,
} from '../../packages/core-custody/src/broker-research.ts';
import { researchDestination } from '../../packages/core-custody/src/research-destination.ts';
import { startCustody, type Custody } from '../../packages/core-custody/src/custody.ts';

const canary = `canary-${randomBytes(24).toString('hex')}`;
let server: Server;
let custody: Custody;
let folder: string;
let mode = 'good';
const sends: string[] = [];
const ordering: string[] = [];
let headerCorrect = false;
const rows = [
  {
    title: 'Example',
    url: 'https://example.com/page',
    description: 'A passage about the question.',
  },
];

function respond(request: IncomingMessage, response: ServerResponse): void {
  request.resume();
  sends.push(request.url ?? '');
  ordering.push('sent');
  headerCorrect =
    request.headers['x-subscription-token'] === canary &&
    request.headers.authorization === undefined;
  if (mode === 'redirect')
    return void response.writeHead(302, { location: 'https://example.com/steal' }).end();
  if (mode === 'oversized') return void response.writeHead(200).end('x'.repeat(300_000));
  response.writeHead(200, { 'content-type': 'application/json' });
  if (mode === 'malformed') return void response.end('{bad');
  const results =
    mode === 'echo'
      ? [{ ...rows[0], description: canary }]
      : mode === 'many'
        ? Array.from({ length: 10 }, (_, at) => ({ ...rows[0], title: `Source ${String(at)}` }))
        : rows;
  if ((request.url ?? '').startsWith('/res/v1/web/search')) {
    response.end(
      JSON.stringify({ web: { results }, ...(mode === 'unknown' ? { unexpected: canary } : {}) }),
    );
  } else {
    response.end(
      JSON.stringify({
        grounding: {
          generic: [
            {
              title: 'Example',
              url: 'https://example.com/page',
              snippets: [mode === 'budget' ? 'x'.repeat(2048) : 'A passage about the question.'],
            },
          ],
          map: [],
        },
        sources: { 'https://example.com/page': { title: 'Example', hostname: 'example.com' } },
      }),
    );
  }
}
beforeAll(async () => {
  server = createServer(respond);
  await new Promise<void>((done) => {
    server.listen(0, '127.0.0.1', done);
  });
  folder = mkdtempSync(join(tmpdir(), 'research-brave-'));
  const file = join(folder, 'credentials.json');
  writeFileSync(
    file,
    JSON.stringify([
      {
        ref: 'brave',
        kind: 'api_key',
        account: 'research',
        destination: 'brave',
        header: 'x-subscription-token',
        value: canary,
      },
    ]),
    { mode: 0o600 },
  );
  custody = await startCustody({
    credentialsFile: file,
    destinations: [
      {
        ...researchDestination(),
        origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      },
    ],
  });
}, 30_000);

afterAll(async () => {
  await custody?.stop();
  await new Promise<void>((done) => {
    server?.closeAllConnections();
    server?.close(() => done());
  });
  if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
});
function broker(
  allowed = true,
  room = true,
): { broker: ResearchBroker; records: string[]; amounts: unknown[] } {
  sends.length = 0;
  ordering.length = 0;
  mode = 'good';
  const records: string[] = [];
  const amounts: unknown[] = [];
  return {
    records,
    amounts,
    broker: {
      custody,
      routes: allowed ? [{ key: 'local', reach: 'local' }] : [{ key: 'cloud', reach: 'cloud' }],
      reserve: (amount) => {
        ordering.push('reserved');
        amounts.push(amount);
        return Promise.resolve(room);
      },
      record: (code) => {
        records.push(code);
      },
    },
  };
}
it('a search through the broker returns bounded numbered results from the fake and reserves before sending', async () => {
  const b = broker();
  const result = await callResearch(
    { operation: 'research.search', query: 'a question & nothing else' },
    b.broker,
  );
  expect(result).toEqual({
    ok: true,
    source: 'outside',
    dataClass: 'web_text',
    results: [
      { number: 1, title: 'Example', url: 'https://example.com/page', text: rows[0]!.description },
    ],
  });
  expect(b.amounts).toEqual([{ currency: 'USD', microUsd: 5000 }]);
  expect(ordering).toEqual(['reserved', 'sent']);
  expect(sends[0]).toContain('q=a+question+%26+nothing+else&count=10');
  expect(headerCorrect).toBe(true);
});
it('a full ten-result search returns promptly through custody', async () => {
  const b = broker();
  mode = 'many';
  const result = await callResearch(
    { operation: 'research.search', query: 'a question' },
    b.broker,
  );
  expect(result.ok).toBe(true);
  if (result.ok)
    expect(result.results.map((row) => row.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});
it('an LLM Context read returns outside text inside its token budget', async () => {
  const b = broker();
  expect(
    await callResearch(
      { operation: 'research.context', query: 'a question', tokenBudget: 1024 },
      b.broker,
    ),
  ).toMatchObject({
    ok: true,
    source: 'outside',
    dataClass: 'web_text',
    results: [{ number: 1, text: 'A passage about the question.' }],
  });
  expect(sends[0]).toContain('maximum_number_of_tokens=1024');
});
it.each(['redirect', 'oversized', 'malformed', 'unknown', 'echo'])(
  'research hostile provider: %s is refused and recorded without content',
  async (hostile) => {
    const b = broker();
    mode = hostile;
    const result = await callResearch(
      { operation: 'research.search', query: 'a question' },
      b.broker,
    );
    expect(result.ok).toBe(false);
    expect(b.records).toHaveLength(1);
    expect(
      JSON.stringify({ result, records: b.records, stderr: custody.stderr() }).includes(canary),
    ).toBe(false);
    expect(sends).toHaveLength(1);
  },
);
it('a context answer larger than its conservative token budget is refused whole', async () => {
  const b = broker();
  mode = 'budget';
  expect(
    (
      await callResearch(
        { operation: 'research.context', query: 'a question', tokenBudget: 1024 },
        b.broker,
      )
    ).ok,
  ).toBe(false);
});
it.each(['research.search', 'research.context'] as const)(
  'web text from %s requires a local model before a reservation or send',
  async (operation) => {
    const b = broker(false);
    expect(
      await callResearch({ operation, query: 'a question', tokenBudget: 1024 }, b.broker),
    ).toMatchObject({ ok: false, code: 'LOCAL_MODEL_REQUIRED' });
    expect(b.amounts).toEqual([]);
    expect(sends).toEqual([]);
  },
);
it('invalid operands and an unavailable pot send nothing', async () => {
  const b = broker();
  expect((await callResearch({ operation: 'research.search', query: '' }, b.broker)).ok).toBe(
    false,
  );
  expect(b.amounts).toEqual([]);
  expect(sends).toEqual([]);
  const empty = broker(true, false);
  expect(
    await callResearch({ operation: 'research.search', query: 'a question' }, empty.broker),
  ).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
  expect(sends).toEqual([]);
});
it('a host and path outside the Brave catalogue are refused at custody egress', async () => {
  broker();
  const request = {
    destination: 'elsewhere',
    method: 'GET' as const,
    path: '/res/v1/web/search?q=x',
    body: '',
    timeoutMs: 1000,
    maxResponseBytes: 1000,
  };
  expect((await custody.dispatch('brave', request)).kind).toBe('refused');
  const result = await custody.dispatch('brave', {
    ...request,
    destination: 'brave',
    path: '//evil.example/search',
  });
  expect(result.kind === 'refused' || (result.kind === 'answered' && !result.outbound.ok)).toBe(
    true,
  );
  expect(sends).toEqual([]);
});
