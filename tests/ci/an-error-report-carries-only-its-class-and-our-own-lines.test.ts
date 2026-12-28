// SPDX-License-Identifier: AGPL-3.0-only
//
// An error report says what kind of error it was and where in our own code it
// happened, and nothing a person or a client wrote. Each error here carries a
// name, contact details and a client's words in every place an error can hold
// them: its text, its class, the driver's detail, an error inside it, and the
// file and function names of its stack. It is followed through the three hands
// a report goes through: the row the API stores, the report sent at once, and
// the report the forwarder builds again from the row, a spoilt row included.
// Every name, number and address is made up.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { expect, it } from 'vitest';
import { plainAlert } from '../../apps/api/alerts/catalogue.ts';
import { createOutboxAlerts, scopeKey } from '../../apps/api/alerts/outbox.ts';
import { hasLine } from '../../apps/api/alerts/own-lines.ts';
import {
  createAlerts,
  errorEvent,
  rebuiltError,
  type SinkEvent,
} from '../../apps/api/alerts/sink.ts';
import type { ApiEvent, Outbox } from '../../packages/core-records/src/index.ts';
import { ROOT, fakeSink } from './s0-2-alerts.fixture.ts';

const EMAIL = 'ruth.park@example.test';
const SAID = `Ruth Park, ${EMAIL}, 07 5550 0222, of Harbour Physio: "knee surgery in March"`;
/** Any of these in a report is a leak. None is a word of our own code or alerts. */
const WORDS = ['Ruth', 'ruth.park', 'example.test', 'Harbour', '5550 0222', 'surgery', 'Jetty'];
/** The ids and times of a report are random or a clock, so digits are looked for outside them. */
const wordsIn = (report: unknown): string[] => {
  const text = JSON.stringify(report, (key, value: unknown) =>
    key === 'event_id' || key === 'timestamp' || key === 'scope' ? undefined : value,
  );
  return WORDS.filter((word) => text.includes(word));
};

/** An outbox that keeps its rows; the alerts append to it and ask it nothing else. */
function fakeOutbox(): { readonly rows: ApiEvent[]; readonly outbox: Outbox } {
  const rows: ApiEvent[] = [];
  const append = (row: ApiEvent): Promise<void> => Promise.resolve(void rows.push(row));
  return { rows, outbox: { append } as unknown as Outbox };
}

const withStack = (...frames: string[]): Error => {
  const error = new TypeError(SAID);
  error.stack = [`TypeError: ${SAID}`, ...frames.map((frame) => `    at ${frame}`)].join('\n');
  return error;
};

const OURS = `${ROOT}/apps/api/app.ts:231:20`;
const CAUSES: Readonly<Record<string, () => unknown>> = {
  'its own text': () => new Error(SAID),
  'text over several lines': () => new Error(`no such address\n12 Jetty Street\n${SAID}`),
  'its class name': () => Object.assign(new Error('x'), { name: `Refused for ${EMAIL}` }),
  "the database driver's detail": () =>
    Object.assign(new Error(`duplicate key: ${EMAIL}`), {
      code: '23505',
      detail: `Key (email)=(${EMAIL}) already exists.`,
      query: 'insert into contacts values ($1, $2)',
      parameters: ['Ruth Park', EMAIL],
    }),
  'an error inside it': () => new Error('the save failed', { cause: new Error(SAID) }),
  'several errors inside it': () => new AggregateError([new Error(SAID)], SAID),
  'a function named after a person': () => withStack(`Ruth Park (${OURS})`),
  'a file outside our code': () => withStack(`read (/tmp/Harbour Physio/Ruth Park.csv:1:1)`, OURS),
  'a file in our folder that is none of our code': () =>
    withStack(`read (${ROOT}/uploads/Harbour Physio.csv:1:1)`, OURS),
  'text that looks like a line of the stack': () =>
    new Error(`x\n    at Ruth (${ROOT}/12 Jetty Street, Harbour Physio.ts:1:1)`),
  'a thrown text': () => SAID,
  'a thrown record': () => ({ name: 'Ruth Park', email: EMAIL, message: SAID, stack: SAID }),
};

/** What `cause` is stored as, sent as, and sent as once the forwarder rebuilt it. */
async function reportsOf(cause: unknown) {
  const place = { where: 'production', release: 'abcdef012345', root: ROOT } as const;
  const { rows, outbox } = fakeOutbox();
  await createOutboxAlerts({ ...place, outbox, key: scopeKey('ab'.repeat(32)) }).fault(cause);
  const sink = fakeSink();
  await createAlerts({ ...place, send: sink.send }).fault(cause);
  const [row] = rows;
  const [sent] = sink.events;
  if (row?.kind !== 'error' || sent === undefined) throw new Error('setup: no report was made');
  // The row comes back from the database as JSON.
  const read = JSON.parse(JSON.stringify(row.event)) as unknown;
  return { stored: row, sent, forwarded: rebuiltError(read, place) };
}

/** The whole of what a report may hold: a new part is looked at before it is let in here. */
function expectOnlyOurs(report: SinkEvent): void {
  expect(Object.keys(report).toSorted()).toEqual([
    'environment',
    'event_id',
    'exception',
    'level',
    'platform',
    'release',
    'tags',
    'timestamp',
  ]);
  expect(report.tags).toEqual({ alert: 'app-error' });
  const [thrown] = report.exception?.values ?? [];
  expect(Object.keys(thrown ?? {}).toSorted()).toEqual(['stacktrace', 'type', 'value']);
  expect(thrown?.value).toBe(plainAlert('app-error', 'production').text);
  expect(['Error', 'TypeError', 'AggregateError']).toContain(thrown?.type);
  for (const frame of thrown?.stacktrace.frames ?? []) {
    expect(Object.keys(frame).toSorted()).toEqual(['filename', 'in_app', 'lineno']);
    expect(existsSync(join(ROOT, frame.filename)), frame.filename).toBe(true);
  }
}

it.each(Object.entries(CAUSES))(
  'an error with a person and a client in %s is reported without either',
  async (_, cause) => {
    const thrown = cause();
    expect(wordsIn({ all: inspect(thrown, { depth: null, showHidden: true }) })).not.toEqual([]);
    const { stored, sent, forwarded } = await reportsOf(thrown);
    expect(wordsIn(stored), 'the row stored').toEqual([]);
    expect(wordsIn(sent), 'the report sent at once').toEqual([]);
    expect(wordsIn(forwarded), 'the report the forwarder sends').toEqual([]);
    expectOnlyOurs(sent);
    expectOnlyOurs(forwarded);
  },
);

// A message can hold a line shaped as a frame of the stack, with a real file of ours.
const forged = (lineno: number | string) =>
  `    at call (${ROOT}/apps/api/app.ts:${String(lineno)}:1)`;

it('a line number is sent only where our file has that line, never one a message made up', async () => {
  const lines = readFileSync(join(ROOT, 'apps/api/app.ts'), 'utf8').split('\n').length;
  const said = ['0755500222', '755500222', String(lines + 1), '0']
    .map((lineno) => forged(lineno))
    .join('\n');
  const cause = new Error('x');
  cause.stack = `Error: call me\n${said}\n${forged(lines)}\n${forged(1)}`;
  const { stored, sent, forwarded } = await reportsOf(cause);
  expect(JSON.stringify(stored)).not.toContain('55500222');
  const real = [1, lines].map((lineno) => ({ filename: 'apps/api/app.ts', lineno, in_app: true }));
  expect(sent.exception?.values[0]?.stacktrace.frames).toEqual(real);
  expect(forwarded.exception?.values[0]?.stacktrace.frames).toEqual(real);
});

it('a stored row with a made-up line number, or a folder for a file, is sent on without it', () => {
  const frames = [
    { filename: 'apps/api/app.ts', lineno: 755_500_222 },
    { filename: 'apps/api/app.ts', lineno: 1.5 },
    { filename: 'apps/api', lineno: 1 },
    { filename: 'apps/api/app.ts', lineno: 2 },
  ];
  const row = { exception: { values: [{ type: 'Error', stacktrace: { frames } }] } };
  const report = rebuiltError(row, { where: 'production', root: ROOT });
  expect(report.exception?.values[0]?.stacktrace.frames).toEqual([
    { filename: 'apps/api/app.ts', lineno: 2, in_app: true },
  ]);
});

it('a file has its first line and its last, and nothing without lines has any', () => {
  const folder = mkdtempSync(join(tmpdir(), 'own-lines-'));
  try {
    const three = join(folder, 'three.ts');
    const empty = join(folder, 'empty.ts');
    writeFileSync(three, 'one\ntwo\nthree');
    writeFileSync(empty, '');
    expect([1, 3].map((line) => hasLine(three, line))).toEqual([true, true]);
    expect([0, -1, 1.5, Number.NaN, 4].filter((line) => hasLine(three, line))).toEqual([]);
    expect([folder, empty, join(folder, 'none.ts')].filter((path) => hasLine(path, 1))).toEqual([]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('a message that names a device is not followed there, whatever folder is ours', () => {
  const cause = new Error('x');
  cause.stack = `Error: x\n    at a (/dev/zero:1:1)\n    at b (/dev:1:1)\n    at c (${OURS})`;
  const event = errorEvent(cause, { where: 'production', root: '/' });
  const frames = event.exception?.values[0]?.stacktrace.frames ?? [];
  expect(frames.map((frame) => frame.lineno)).toEqual([231]);
});

it('a stored row spoilt in every part is sent on without any of it', () => {
  const spoilt = {
    event_id: SAID,
    environment: SAID,
    release: SAID,
    level: SAID,
    tags: { alert: SAID, client: 'Harbour Physio' },
    message: { formatted: SAID },
    user: { email: EMAIL },
    extra: { said: SAID },
    exception: {
      values: [
        {
          type: SAID,
          value: SAID,
          stacktrace: {
            frames: [
              { filename: 'uploads/Harbour Physio.csv', lineno: 1, function: 'Ruth' },
              { filename: 'apps/api/app.ts', lineno: 231, function: 'Ruth', context_line: SAID },
            ],
          },
        },
        { type: 'Error', value: SAID },
      ],
    },
  };
  expect(wordsIn(spoilt)).not.toEqual([]);
  const place = { where: 'production', release: 'abcdef012345', root: ROOT } as const;
  const report = rebuiltError(spoilt, place);
  expect(wordsIn(report)).toEqual([]);
  expect(report.event_id).toMatch(/^[0-9a-f]{32}$/u);
  expectOnlyOurs(report);
  expect(report.exception?.values[0]?.stacktrace.frames).toEqual([
    { filename: 'apps/api/app.ts', lineno: 231, in_app: true },
  ]);
});

it('a security signal is stored without the business, person or address it is about', async () => {
  const { rows, outbox } = fakeOutbox();
  const alerts = createOutboxAlerts({
    where: 'production',
    root: ROOT,
    outbox,
    key: scopeKey('ab'.repeat(32)),
  });
  alerts.observe({ kind: 'sign-in-failed', business: 'Harbour Physio', person: EMAIL });
  await alerts.settled();
  expect(rows).toEqual([
    { kind: 'sign-in-failed', scope: expect.stringMatching(/^[0-9a-f]{64}$/u), weight: 1 },
  ]);
});

it('the look for a leak finds one: a report with the error’s own text in it is caught', async () => {
  const cause = new Error(SAID);
  const { sent } = await reportsOf(cause);
  expect(wordsIn({ ...sent, message: { formatted: cause.message } })).not.toEqual([]);
  expect(() => {
    expectOnlyOurs({ ...sent, message: { formatted: 'anything more' } });
  }).toThrow();
});
