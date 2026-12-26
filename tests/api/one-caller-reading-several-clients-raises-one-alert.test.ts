// SPDX-License-Identifier: AGPL-3.0-only
//
// #3999: the read volume alert counts the different records one caller is
// handed within an hour, not how often. A page that stays open reads the same
// records again and says nothing new; a caller who goes from client to client
// does. Every case goes through the API's own door with a detector on a hand
// clock (`read-volume-door.ts`). The same through the real outbox and forwarder
// is `tests/db/the-read-volume-alert-*.test.ts`.

import { describe, expect, it } from 'vitest';
import { door, type Door } from './read-volume-door.ts';

const ALERT = 'export-volume';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** What one open board asks at each refresh: its list, and the two tasks open beside it. */
const board = async (w: Door) => {
  expect(await w.read('x', 'task.board')).toBe(200);
  expect(await w.read('x', 'task.read', { recordId: 'task-0' })).toBe(200);
  expect(await w.read('x', 'task.read', { recordId: 'task-1' })).toBe(200);
};

describe('a page left open', () => {
  it('1: a list of tasks and two single ones, every 30 seconds for eight hours, raises nothing', async () => {
    const w = door();
    await w.leftOpen(8 * HOUR, async () => await board(w));
    expect(w.raised).toEqual([]);
  }, 60_000);

  it('2: the same, with a new task every few minutes, raises nothing', async () => {
    const w = door();
    await w.leftOpen(8 * HOUR, async (round) => {
      if (round % 10 === 9) w.tasks.push(`task-new-${round}`);
      await board(w);
    });
    expect(w.raised).toEqual([]);
  }, 60_000);
});

describe('the answers of several clients', () => {
  it('3: three different clients within an hour raise one alert', async () => {
    const w = door();
    await w.answersOf('x', ['c1', 'c2']);
    expect(w.raised).toEqual([]);
    await w.answersOf('x', ['c3']);
    expect(w.raised).toEqual([ALERT]);
  });

  it('3: the team’s hand-off of the answers counts with them', async () => {
    const w = door();
    await w.answersOf('x', ['c1', 'c2']);
    expect(await w.read('x', 'questionnaire.handoff', { clientId: 'c2' })).toBe(200);
    expect(w.raised, 'the same client by another way').toEqual([]);
    expect(await w.read('x', 'questionnaire.handoff', { clientId: 'c3' })).toBe(200);
    expect(w.raised).toEqual([ALERT]);
  });

  it('4: two clients read all day raise nothing, and then a third one alert', async () => {
    const w = door();
    await w.leftOpen(12 * HOUR, async () => await w.answersOf('x', ['c1', 'c2']));
    expect(w.raised).toEqual([]);
    await w.answersOf('x', ['c3']);
    expect(w.raised).toEqual([ALERT]);
  }, 60_000);

  it('5: two clients in one hour and a third in the next raise nothing, as the window moves', async () => {
    const w = door();
    await w.answersOf('x', ['c1']);
    w.wait(10 * MINUTE);
    await w.answersOf('x', ['c2']);
    w.wait(55 * MINUTE);
    await w.answersOf('x', ['c3']);
    expect(w.raised).toEqual([]);
    // The first is out of the window, the other two are in it: one more makes three.
    w.wait(4 * MINUTE);
    await w.answersOf('x', ['c4']);
    expect(w.raised).toEqual([ALERT]);
  });
});

describe('client records', () => {
  it('6: five different ones raise one alert', async () => {
    const w = door();
    await w.recordsOf('x', ['c1', 'c2', 'c3', 'c4']);
    expect(w.raised).toEqual([]);
    await w.recordsOf('x', ['c5']);
    expect(w.raised).toEqual([ALERT]);
  });

  it('6: four of them a hundred times each raise nothing', async () => {
    const w = door();
    for (let round = 0; round < 100; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another
      await w.recordsOf('x', ['c1', 'c2', 'c3', 'c4']);
    }
    expect(w.raised).toEqual([]);
  });
});

describe('the quiet time', () => {
  it('7: a caller who has rung and goes on hides nobody: another caller’s three clients ring too', async () => {
    const w = door();
    await w.answersOf('x', ['c1', 'c2', 'c3']);
    expect(w.raised).toEqual([ALERT]);
    await w.answersOf('x', ['c4', 'c5', 'c6']);
    expect(w.raised, 'the first caller is quiet').toEqual([ALERT]);
    await w.answersOf('y', ['c1', 'c2', 'c3']);
    expect(w.raised, 'the second caller is not').toEqual([ALERT, ALERT]);
  });

  it('8: a caller who has rung for answers rings for client records too', async () => {
    const w = door();
    await w.answersOf('x', ['c1', 'c2', 'c3']);
    expect(w.raised).toEqual([ALERT]);
    await w.recordsOf('x', ['c1', 'c2', 'c3', 'c4', 'c5']);
    expect(w.raised).toEqual([ALERT, ALERT]);
  });

  it('9: within 24 hours the same caller and kind raise no second alert, and after them one', async () => {
    const w = door();
    const ten = Array.from({ length: 10 }, (_, index) => `more-${index}`);
    await w.answersOf('x', ['c1', 'c2', 'c3']);
    expect(w.raised).toEqual([ALERT]);
    // A limit on purpose: however much more it takes, the first alert is the one to act on.
    w.wait(HOUR);
    await w.answersOf('x', ten);
    w.wait(DAY - HOUR - MINUTE);
    await w.answersOf('x', ten);
    expect(w.raised).toEqual([ALERT]);
    w.wait(2 * MINUTE);
    await w.answersOf('x', ten);
    expect(w.raised).toEqual([ALERT, ALERT]);
  });
});

describe('who is counted together', () => {
  it('10: two callers with two clients each, or one in two businesses, are never added together', async () => {
    const w = door();
    await w.answersOf('x', ['c1', 'c2']);
    await w.answersOf('y', ['c3', 'c4']);
    await w.answersOf('x', ['c3', 'c4'], 'bravo');
    expect(w.raised).toEqual([]);
  });

  it('11: the same person signing out and in between the second and the third client is one caller', async () => {
    const w = door();
    await w.answersOf('x-monday', ['c1', 'c2']);
    await w.answersOf('x-tuesday', ['c3']);
    expect(w.raised).toEqual([ALERT]);
  });

  it('a second login of the same person has a count of its own, which is a known limit', async () => {
    const w = door();
    await w.answersOf('x-monday', ['c1', 'c2']);
    await w.answersOf('x-other-login', ['c3', 'c4']);
    expect(w.raised).toEqual([]);
  });

  it('an agent is one caller, whoever’s delegations it holds: three clients raise the alert', async () => {
    const w = door();
    for (const clientId of ['c1', 'c2', 'c3']) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another, as one agent takes them
      expect(await w.asAgent('agent', 'questionnaire.get', { clientId })).toBe(200);
    }
    expect(w.raised).toEqual([ALERT]);
  });
});

describe('who stays silent', () => {
  it('12: a client’s own login on its own questionnaire all day', async () => {
    const w = door();
    w.reach.set('client-login', ['c1']);
    await w.leftOpen(12 * HOUR, async () => await w.answersOf('client-login', ['c1']));
    expect(w.raised).toEqual([]);
  }, 60_000);

  it('13: a person whose right reaches one client, whatever they ask for', async () => {
    const w = door();
    w.reach.set('one-client', ['c1']);
    for (const clientId of ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']) {
      const status = clientId === 'c1' ? 200 : 404;
      // oxlint-disable-next-line no-await-in-loop -- one read after another, as one reader takes them
      expect(await w.read('one-client', 'questionnaire.get', { clientId })).toBe(status);
      // oxlint-disable-next-line no-await-in-loop
      expect(await w.read('one-client', 'record.get', { recordId: clientId })).toBe(status);
    }
    expect(w.raised).toEqual([]);
  });

  it('14: lists of tasks, the client list and the Docs tree, any number of times', async () => {
    // On purpose: one page of a list hands out most of what there is, so a page and a copy of
    // everything look alike, and no number tells them apart (`read-kinds.ts` says so of each).
    const w = door();
    const lists = ['task.board', 'task.todos', 'task.search', 'task.queue'];
    for (let round = 0; round < 100; round += 1) {
      for (const name of [...lists, 'client.list', 'client.board', 'docs.tree']) {
        // oxlint-disable-next-line no-await-in-loop -- one read after another, as one reader takes them
        expect(await w.read('x', name)).toBe(200);
      }
    }
    expect(w.raised).toEqual([]);
  });
});
