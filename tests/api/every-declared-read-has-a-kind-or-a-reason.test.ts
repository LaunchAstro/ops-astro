// SPDX-License-Identifier: AGPL-3.0-only
//
// #3999: every declared read is told to the read volume alert under a kind, or
// stands as left out with its reason; the numbers stand in one place, and the
// alert's words say the same ones. The records come from the answer the server
// gave. What the agents' limits count, the other alerts, and that no alert is
// held back by its name, are here too: none of them changes with it.

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALERT_KINDS, plainAlert } from '../../apps/api/alerts/catalogue.ts';
import { RULES } from '../../apps/api/alerts/detect.ts';
import { READ_KINDS } from '../../apps/api/alerts/read-kinds.ts';
import { READS, recordsRead } from '../../apps/api/alerts/records-read.ts';
import type { SinkEvent } from '../../apps/api/alerts/sink.ts';
import { recordsIn } from '../../apps/api/records-in.ts';
import { createForwarder } from '../../apps/forwarder/forward.ts';
import { CREDENTIAL_REACH } from '../../packages/core-commands/src/index.ts';
import type { AdminConnection } from '../../packages/core-records/src/index.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/index.ts';

const declared = COMMAND_SURFACE.filter((row) => row.kind === 'read').map((row) => row.name);

/** The reads that neither have a kind nor are left out with a reason. */
const unplaced = (names: readonly string[]): readonly string[] =>
  names.filter((name) => {
    const read = Object.hasOwn(READS, name) ? READS[name as keyof typeof READS] : undefined;
    if (read === undefined) return true;
    return 'leftOut' in read ? read.leftOut.length < 20 : !(read.kind in READ_KINDS);
  });

const under = (kind: string): readonly string[] =>
  Object.entries(READS).flatMap(([name, read]) =>
    'kind' in read && read.kind === kind ? [name] : [],
  );

describe('17: every declared read', () => {
  it('has a kind or stands as left out with its reason, and nothing else stands in the table', () => {
    expect(declared.length).toBeGreaterThan(50);
    expect(unplaced(declared)).toEqual([]);
    expect(Object.keys(READS).toSorted()).toEqual(declared.toSorted());
  });

  it('a new one that is neither is named', () => {
    expect(unplaced([...declared, 'client.everything'])).toEqual(['client.everything']);
  });

  it('counts the two reads of answers as one kind, and a client’s record as its own', () => {
    expect(under('questionnaire-answers')).toEqual(['questionnaire.get', 'questionnaire.handoff']);
    expect(under('client-record')).toEqual(['record.get']);
  });
});

describe('the lines', () => {
  it('stand at three clients’ answers and five clients’ records, and every kind says why', () => {
    const lines = Object.entries(READ_KINDS).filter(([, { line }]) => line !== null);
    expect(lines.map(([kind, { line }]) => [kind, line])).toEqual([
      ['questionnaire-answers', 3],
      ['client-record', 5],
    ]);
    for (const [kind, { why }] of Object.entries(READ_KINDS)) {
      expect(why.length, kind).toBeGreaterThan(20);
    }
    // Single tasks and Docs pages are told apart already; their lines are the next step's.
    expect(READ_KINDS.task.why).toContain('second pull request');
    expect(READ_KINDS['docs-page'].why).toContain('second pull request');
  });

  it('are the numbers the alert says, with what may set it off by itself, and no name', () => {
    const { title, text } = plainAlert('export-volume', 'production');
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
    const said = (kind: 'questionnaire-answers' | 'client-record') =>
      words[READ_KINDS[kind].line ?? 0];
    expect(title).toBe(
      'Answers or records of several clients were read by one sign-in on production',
    );
    expect(text).toContain(`answers of ${said('questionnaire-answers')} or more clients`);
    expect(text).toContain(`records of ${said('client-record')} or more`);
    expect(text).toContain('Opening three client records can set this off by itself');
    expect(text).toContain('at most once a day');
  });

  it('no standing agent key reaches a read that has one: those need a delegation or a person', () => {
    const lined = declared.filter((name) => {
      const read = READS[name as keyof typeof READS];
      return 'kind' in read && READ_KINDS[read.kind].line !== null;
    });
    expect(lined).toHaveLength(3);
    expect(lined.filter((name) => CREDENTIAL_REACH.has(name))).toEqual([]);
  });
});

describe('the records a read handed out', () => {
  it('are named from the answer, whichever shape it has', () => {
    const task = { what: 'task', records: ['t1'], items: 1 };
    expect(recordsRead('task.read', { ok: true, task: { id: 't1' }, states: [] })).toEqual(task);
    expect(recordsRead('task.read', { ok: true, sharedTask: { id: 't1' } })).toEqual(task);
    expect(recordsRead('task.read', { detail: 'brief', view: { id: 't1' } })).toEqual(task);
    const list = { what: 'task-list', records: ['t1', 't2'], items: 2 };
    const rows = [{ id: 't1' }, { id: 't2' }];
    expect(recordsRead('task.board', { ok: true, tasks: rows })).toEqual(list);
    expect(recordsRead('task.board', { ok: true, page: rows, next: null })).toEqual(list);
    expect(recordsRead('docs.page', { ok: true, document: { id: 'p1' } })).toEqual({
      what: 'docs-page',
      records: ['p1'],
      items: 1,
    });
  });

  it('are counted by number where one has no id, and a short list by number alone', () => {
    expect(recordsRead('task.search', { ok: true, hits: [{ id: 't1' }, {}, null] })).toEqual({
      what: 'task-list',
      records: ['t1'],
      items: 3,
    });
    expect(recordsRead('person.list', { ok: true, persons: [{ personId: 'p' }] })).toEqual({
      what: 'other-list',
      records: [],
      items: 1,
    });
  });

  it('are none for an empty answer, a read left out and a command', () => {
    expect(recordsRead('task.board', { ok: true, tasks: [] })).toBeUndefined();
    expect(recordsRead('person.list', { ok: true, persons: [] })).toBeUndefined();
    expect(recordsRead('docs.tree', { ok: true, folders: [], pages: [{ id: 'p1' }] })).toBe(
      undefined,
    );
    expect(recordsRead('task.create', { task: { id: 't1' } })).toBeUndefined();
    expect(recordsRead('toString', { task: { id: 't1' } })).toBeUndefined();
  });
});

describe('19: what does not change', () => {
  it('the agents’ daily limits count as they did: answers, records and Docs pages are none', () => {
    const answers = {
      questionnaire: { clientId: 'c1', answers: {} },
      handoff: { clientId: 'c1' },
      record: { recordId: 'c1' },
      document: { id: 'p1' },
      todos: [{ id: 't1' }],
    };
    for (const [key, value] of Object.entries(answers)) {
      expect(recordsIn({ ok: true, [key]: value }), key).toBe(0);
    }
    expect(recordsIn({ ok: true, task: { id: 't1' } })).toBe(1);
    expect(recordsIn({ ok: true, tasks: [{ id: 't1' }, { id: 't1' }] })).toBe(2);
  });
});

describe('19: the other alerts', () => {
  it('keep their rules', () => {
    const { export: _, ...others } = RULES;
    const kept = Object.entries(others).map(([kind, { alert, threshold, windowMs, quietMs }]) =>
      [kind, alert, threshold, windowMs / 60_000, (quietMs ?? 0) / 60_000].join(' '),
    );
    // The signal, its alert, how many raise it, within how many minutes, then quiet for how many.
    expect(kept).toEqual([
      'sign-in-failed sign-in-failures 5 15 0',
      'password-refused refused-passwords 5 15 15',
      'authority-changed authority-changed 1 1 0',
      'secret-scan-failed secret-scan-failed 1 1 0',
      'cross-scope-refusal cross-scope-burst 10 10 0',
      'webhook-signature-failed webhook-signature-failures 5 15 0',
      'login-in-two-businesses login-in-two-businesses 1 1 0',
      'renewal-cookie-replayed renewal-cookie-replayed 1 1 0',
    ]);
  });

  it('are sent like this one: none is held back by its name, whatever kind was kept', async () => {
    const kept = ALERT_KINDS.map((kind, index) => ({ id: String(index).padStart(32, '0'), kind }));
    // The outbox as a stand-in that answers the forwarder's own statements.
    const execute = (text: string) =>
      Promise.resolve(text.startsWith('select id, kind from ops.api_alerts') ? kept : []);
    const sent: SinkEvent[] = [];
    const forwarder = createForwarder({
      database: {
        transaction: async (run: (one: typeof execute) => Promise<unknown>) => await run(execute),
      } as unknown as AdminConnection,
      send: (event) => Promise.resolve(void sent.push(event)),
      where: 'staging',
      root: process.cwd(),
    });
    await forwarder.once();
    expect(sent.map((event) => event.tags['alert'])).toEqual([...ALERT_KINDS]);
    // Nor does any file of the forwarder name the alert, or speak of holding one back.
    const files = readdirSync('apps/forwarder').map((name) => `apps/forwarder/${name}`);
    for (const file of [...files, 'scripts/ops/forwarder.mjs']) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/export-volume|held back|hold(s|ing)? back/iu);
    }
  });
});
