// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { RichTextView } from '../../packages/ui/src/rich-text/RichTextView.tsx';
// @ts-expect-error -- the operator script runs directly as JavaScript in Node 24
import * as report from '../../scripts/ops/rich-text-impact-report.mjs';

const { impactReport, renderedBody, runReport } = report;

it('runs the CLI through a symlink and safely refuses a missing explicit connection', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'rich-text-impact-cli-'));
  try {
    const entry = join(scratch, 'report.mjs');
    symlinkSync(
      fileURLToPath(new URL('../../scripts/ops/rich-text-impact-report.mjs', import.meta.url)),
      entry,
    );
    const result = spawnSync(process.execPath, [entry], {
      env: { ...process.env, RICH_TEXT_REPORT_DATABASE_URL: '' },
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(
      'rich-text-impact-report: set RICH_TEXT_REPORT_DATABASE_URL explicitly',
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

const unchanged = [
  '',
  '   ',
  'Plain description',
  'Line one\nLine two',
  '**bold** and `code`',
  '- first\n- second',
  '+ first\n+ second',
  '1. first\n2. second',
  '<script>alert(1)</script>',
  '[blocked](http://example.com)',
];
const changed = [
  '*italic*',
  '_italic_',
  '++underlined++',
  '&amp;',
  '\\*literal\\*',
  '> quote',
  '# Heading',
  '#### Heading',
  '7. starts at seven',
  '[allowed](https://example.com)',
  '- first\n  - nested',
];

type Source = { business_id: string; surface: string; source: string };

/** A DB boundary that records SQL sent and yields batches without holding a full scan. */
function database(batches: readonly (readonly Source[])[], readOnly = 'on', failure?: Error) {
  const sent: string[] = [];
  const transaction = {
    unsafe(statement: string) {
      sent.push(statement);
      if (statement.startsWith('select current_setting')) return [{ read_only: readOnly }];
      if (statement.startsWith('set local')) return [];
      return {
        async *cursor(size: number) {
          expect(size).toBeGreaterThan(0);
          for (const batch of batches) yield batch;
          if (failure) throw failure;
        },
      };
    },
  };
  return {
    sent,
    begin: vi.fn((mode: string, scan: (tx: typeof transaction) => Promise<unknown>) => {
      sent.push(`begin ${mode}`);
      return scan(transaction);
    }),
    end: vi.fn(() => Promise.resolve()),
  };
}

it.each(unchanged)('does not count unchanged rendering of %j', (source) => {
  expect(renderedBody(source, 'shared')).toBe(renderedBody(source, 'legacy'));
});

it.each(changed)('counts changed rendering of %j', (source) => {
  expect(renderedBody(source, 'shared')).not.toBe(renderedBody(source, 'legacy'));
});

it.each([
  ...unchanged,
  ...changed,
  'x'.repeat(200_001),
  '![image](https://example.com/x.png)',
  '```\n**literal**\n```',
  'first\n\nsecond',
  '[unsafe](javascript:alert(1))',
])('matches the actual shared renderer for %j', (source) => {
  const actual = renderToStaticMarkup(createElement(RichTextView, { source, audience: 'team' }));
  const body = actual.replace(/^<div[^>]*>/u, '').replace(/<\/div>$/u, '');
  expect(renderedBody(source, 'shared')).toBe(body);
});

it('keeps the legacy heading, links-as-words and inline rules as a rendering snapshot', () => {
  expect(
    renderedBody('# **Plan**\n\n[words](https://example.com) and `code`\nnext', 'legacy'),
  ).toBe(
    '<p class="md__h"><strong><strong>Plan</strong></strong></p><p>words and <code>code</code><br/>next</p>',
  );
});

it('aggregates both surfaces per business across batches and keeps empty businesses', async () => {
  const sql = database([
    [{ business_id: 'business-b', surface: 'description', source: '*changed*' }],
    [
      { business_id: 'business-a', surface: 'description', source: '**unchanged**' },
      { business_id: 'business-b', surface: 'docs_page', source: '&amp;' },
    ],
    [
      { business_id: 'business-a', surface: 'docs_page', source: 'unchanged' },
      { business_id: 'business-c', surface: 'business', source: '' },
    ],
  ]);
  await expect(impactReport(sql)).resolves.toEqual([
    {
      businessId: 'business-a',
      descriptions: { total: 1, changed: 0 },
      docsPages: { total: 1, changed: 0 },
    },
    {
      businessId: 'business-b',
      descriptions: { total: 1, changed: 1 },
      docsPages: { total: 1, changed: 1 },
    },
    {
      businessId: 'business-c',
      descriptions: { total: 0, changed: 0 },
      docsPages: { total: 0, changed: 0 },
    },
  ]);
  expect(sql.sent[0]).toBe('begin isolation level repeatable read read only');
  expect(sql.sent[1]).toBe("select current_setting('transaction_read_only') as read_only");
  expect(sql.sent[2]).toBe('set local row_security = off');
  expect(sql.sent).toHaveLength(4);
  expect(sql.sent[3]).not.toMatch(/\b(?:insert|update|delete|alter|create|drop|r\.id|title)\b/iu);
  expect(sql.sent[3]).toContain("r.data ->> 'description'");
  expect(sql.sent[3]).toContain('public.docs_pages');
});

it('refuses before reading content if the server does not confirm read-only mode', async () => {
  const sql = database([], 'off');
  await expect(impactReport(sql)).rejects.toThrow('read-only transaction required');
  expect(sql.sent).toHaveLength(2);
});

it('prints counts only, closes its connection and never uses a fallback connection', async () => {
  const privateSource = '*private source with record-id-canary*';
  const sql = database([
    [{ business_id: 'business-a', surface: 'description', source: privateSource }],
  ]);
  const connect = vi.fn(() => sql);
  const output = vi.fn();
  const error = vi.fn();
  expect(
    await runReport({ environment: { DATABASE_URL: 'fallback-secret' }, connect, output, error }),
  ).toBe(2);
  expect(connect).not.toHaveBeenCalled();
  expect(
    await runReport({
      environment: { RICH_TEXT_REPORT_DATABASE_URL: 'explicit-secret' },
      connect,
      output,
      error,
    }),
  ).toBe(0);
  expect(sql.end).toHaveBeenCalledOnce();
  expect(connect).toHaveBeenCalledWith('explicit-secret', expect.objectContaining({ max: 1 }));
  const printed = output.mock.calls.flat().join('\n');
  expect(JSON.parse(printed).businesses[0]).toEqual({
    businessId: 'business-a',
    descriptions: { total: 1, changed: 1 },
    docsPages: { total: 0, changed: 0 },
  });
  expect(printed).not.toMatch(/private source|record-id-canary|explicit-secret|fallback-secret/u);
});

it.each(['connect', 'scan', 'close'])(
  'withholds content and credentials after a %s failure',
  async (stage) => {
    const secret = new Error('private-source record-id-canary postgres://credential-canary');
    const sql = database(
      [[{ business_id: 'business-a', surface: 'description', source: '*private-source*' }]],
      'on',
      stage === 'scan' ? secret : undefined,
    );
    if (stage === 'close') sql.end.mockRejectedValue(secret);
    const connect = () => {
      if (stage === 'connect') throw secret;
      return sql;
    };
    const output = vi.fn();
    const error = vi.fn();
    expect(
      await runReport({
        environment: { RICH_TEXT_REPORT_DATABASE_URL: 'postgres://credential-canary' },
        connect,
        output,
        error,
      }),
    ).toBe(2);
    expect(output).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith(
      'rich-text-impact-report: read-only scan failed; no report produced',
    );
  },
);
