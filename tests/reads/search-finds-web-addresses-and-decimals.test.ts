// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: how the index splits a web address, an email address or a decimal, and that a reader finds only tasks they may read, are Postgres's own answers
//
// #3826: the index keeps a web address, an email address or a decimal as one
// word, so `task.search` asks for a piece written with such signs whole, or by
// its words as before. What was found by the words alone is still found, no
// sign becomes an operator, and the reader's scope is untouched.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertBusiness } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { enrol, grantTo, installSpine, type Member } from '../commands/fixture.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { ReadRequest } from '../../packages/core-commands/src/reads/requests.ts';
import { tsqueryOf } from '../../packages/core-commands/src/reads/search.ts';

const serverUrl = databaseUrlFromEnvironment();

describe('the query the index is asked', () => {
  it('is the words alone when no sign joins them', () => {
    expect(tsqueryOf('fix the footer')).toBe('fix:* & the:* & footer:*');
    expect(tsqueryOf('footer & | ! :* ()')).toBe('footer:*');
  });

  it('asks for a joined piece whole or by its words', () => {
    expect(tsqueryOf('footer example.com')).toBe(
      "(footer:* & example:* & com:*) | (footer:* & ('example.com':* | (example:* & com:*)))",
    );
  });

  it('never lets a quote or a backslash into the quoted piece', () => {
    for (const hostile of [`a.b' | 'c.d`, `a.\\'b.c`, `'a.b':*|!c`, `a.'b`, `a\\.b`]) {
      const quoted = [...tsqueryOf(hostile).matchAll(/'([^']*)'/gu)].map((match) => match[1]);
      expect(tsqueryOf(hostile).replaceAll(/'[^']*'/gu, ''), hostile).not.toMatch(/['\\!]/u);
      for (const piece of quoted) expect(piece, hostile).toMatch(/^[\w.:/?#@&=+%~-]+$/u);
    }
  });

  it('asks for eight words at most, however they are joined', () => {
    const asked = tsqueryOf('a.b.c.d.e.f.g.h.i.j k');
    expect(asked).not.toContain('i:*');
    expect(asked).not.toContain('k:*');
    // Inside the quotes too: the piece ends at its eighth word.
    expect(asked).toContain("('a.b.c.d.e.f.g.h':* |");
    const worst = tsqueryOf(Array.from({ length: 100 }, () => 'a').join('-'));
    expect(worst.match(/a/gu)).toHaveLength(24);
  });
});

let db: FreshDatabase;
let alpha: string;
/** Reads every task. */
let mia: Member;
/** Reads the decimal's task and nothing else. */
let ann: Member;
const ids = new Map<string, string>();

const LONG = 'https://docs.example.edu/one/two/three/four/five/six/seven/eight';
const TITLES = {
  bare: 'Fix example.com footer',
  www: 'Move www.example.com to the new host',
  page: 'Rewrite https://shop.example.net/about/team?tab=2 today',
  decimal: 'Raise line height to 1.5 on mobile',
  email: 'Answer pat@example.org about hosting',
  todo: 'To do list for launch',
  plain: 'Quarterly invoice',
  long: `Read ${LONG} again`,
} as const;

const found = async (who: Member, query: string): Promise<readonly string[]> => {
  const result = await executeRead(db.app, alpha, who.presented, {
    read: 'task.search',
    query,
  } as ReadRequest);
  if (isCommandRefusal(result) || !('hits' in result)) throw new Error(JSON.stringify(result));
  return result.hits.map((hit) => hit.title ?? '').toSorted();
};

// One database for every case below; nothing runs without a server.
beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createFreshDatabase({ part: 's3826' });
  alpha = await insertBusiness(db.app, 'alpha');
  await installSpine(db.app, alpha);
  mia = await enrol(db.app, alpha, 'mia');
  ann = await enrol(db.app, alpha, 'ann');
  await db.app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, mia, 'read');
    await grantTo(tx, mia, 'write');
  });
  for (const title of Object.values(TITLES)) {
    // oxlint-disable-next-line no-await-in-loop
    const made = await executeCommand(db.app, alpha, mia.presented, 'api', {
      command: 'task.create',
      operationId: randomUUID(),
      fields: { title },
    } as never);
    if (isCommandRefusal(made) || made.recordId === null) throw new Error(JSON.stringify(made));
    ids.set(title, made.recordId);
  }
  await db.app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, ann, 'read', { kind: 'record', id: ids.get(TITLES.decimal) ?? '' });
  });
});

afterAll(async () => await db?.drop());

describe.skipIf(serverUrl === undefined)('task.search finds a joined piece', () => {
  it.each([
    ['example.com', TITLES.bare],
    ['www.example.com', TITLES.www],
    ['1.5', TITLES.decimal],
    ['pat@example.org', TITLES.email],
    ['shop.example.net', TITLES.page],
    ['https://shop.example.net/about/team?tab=2', TITLES.page],
    ['https://example.com/', TITLES.bare],
  ])('%s finds the title that holds it', async (query, title) => {
    expect(await found(mia, query)).toStrictEqual([title]);
  });

  it('still finds by a beginning, by words in any order, and while it is being typed', async () => {
    expect(await found(mia, 'exam')).toStrictEqual([TITLES.bare]);
    expect(await found(mia, 'footer example')).toStrictEqual([TITLES.bare]);
    expect(await found(mia, 'footer example.com')).toStrictEqual([TITLES.bare]);
    for (const typed of ['example.', 'example.c', 'example.co']) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await found(mia, typed), typed).toStrictEqual([TITLES.bare]);
    }
  });

  it('keeps what the words alone found, where the index drops the small ones', async () => {
    expect(await found(mia, 'to-do list')).toStrictEqual([TITLES.todo]);
  });
});

describe.skipIf(serverUrl === undefined)('task.search keeps its bounds', () => {
  it('reads signs as text, never as operators', async () => {
    for (const query of [
      'example.com | invoice',
      "example.com' | 'invoice",
      '!example.com & invoice',
      "example.com':* | invoice",
      'example.com\\ | invoice',
      'example.com|invoice',
      '(example.com) <-> invoice',
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await found(mia, query), query).toStrictEqual([]);
    }
    expect(await found(mia, '"example.com":*')).toStrictEqual([TITLES.bare]);
  });

  it('finds a long address by its beginning, past the eight words', async () => {
    expect(await found(mia, LONG)).toStrictEqual([TITLES.long]);
  });

  it('finds for a reader only what they may read', async () => {
    expect(await found(ann, 'example.com')).toStrictEqual([]);
    expect(await found(ann, '1.5')).toStrictEqual([TITLES.decimal]);
  });
});
