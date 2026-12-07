// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// New task has no timer of its own: time is kept on a task once it exists. A
// timer kept on a draft from before, with no Create under way, is dropped when
// the draft is read back, so Create logs no time it no longer shows. A Create
// already under way still sends the minutes it was sent with; those minutes
// round as the task timer's do (`stopTimer`, `timedMinutes`).

import { afterEach, describe, expect, it } from 'vitest';
import { typeInto, unmountAll } from './perspective-support.tsx';
import {
  emptyDraft,
  keepDraft,
  readDraft,
  stopTimer,
  timedMinutes,
} from '../../apps/web/src/screens/task/task-draft.ts';
import { ADA, create, draft, server, store } from './draft-support.tsx';

const START = new Date('2026-10-07T01:00:00Z');
const minutes = (count: number): number => START.getTime() + count * 60_000;

afterEach(unmountAll);

function recovered(timedMs = 0): Storage {
  const storage = store();
  keepDraft(storage, ADA, { ...emptyDraft(null), timerFrom: START.toISOString(), timedMs });
  return storage;
}

describe('New task has no timer', () => {
  it('a fresh draft draws no timer and starts no clock', async () => {
    const { client, sent } = server();
    const { view } = await draft({ client });
    expect(view.find('[data-draft="timer"]')).toBeNull();
    expect(view.find('[data-draft-timer]')).toBeNull();
    expect(sent.filter((one) => ['/time/start', '/time/stop'].includes(one.to))).toEqual([]);
  });

  it('a timer kept on a draft from before is dropped, and Create logs no time', async () => {
    const storage = recovered(8 * 60_000);
    expect(readDraft(storage, ADA)).toMatchObject({ timerFrom: null, timedMs: 0 });
    const { client, sent } = server();
    const { view } = await draft({ client, storage });
    expect(view.find('[data-draft="timer"]')).toBeNull();
    await typeInto(view, '#panel-draft-name', 'Timed brief');
    await create(view);
    expect(sent.map((one) => one.to)).toStrictEqual(['/task/create']);
  });
});

describe('the minutes a Create under way logs round as the task timer’s do', () => {
  const timed = (timedMs: number, stoppedAt: number): number =>
    timedMinutes(
      stopTimer({ ...emptyDraft(null), timerFrom: START.toISOString(), timedMs }, stoppedAt),
    );

  it('a running timer stopped at Create adds the time it ran', () => {
    expect(timed(0, minutes(25))).toBe(25);
  });

  it('a timer started and stopped at once logs nothing', () => {
    expect(timed(0, minutes(0))).toBe(0);
  });

  it('recovered stretches add up before rounding, and a part minute rounds up', () => {
    expect(timed(9 * 59_000, START.getTime() + 59_000)).toBe(10);
  });

  it('a draft timed past a day logs a day', () => {
    expect(timed(0, minutes(26 * 60))).toBe(1440);
  });
});
