// SPDX-License-Identifier: AGPL-3.0-only
//
// #2585: Projects are gone from the staff screens. Tasks lives at /tasks/,
// a remembered /projects/ address still lands there, and a new task is
// never filed to a project.
import { expect, it } from 'vitest';
import { canonicalOf } from '../../apps/web/src/legacy.ts';
import { pathTo } from '../../apps/web/src/routes.ts';
import { draftRecipe } from '../../apps/web/src/screens/task/draft-recipe.ts';
import {
  emptyDraft,
  keepDraft,
  newAttempt,
  prefilledDraft,
  readDraft,
} from '../../apps/web/src/screens/task/task-draft.ts';
import { boardEditDocument } from '../../apps/web/src/screens/projects/board-edit-attempt.ts';
import { prefillOf } from '../../apps/web/src/screens/task/task-prefill.ts';

it('serves Tasks at /tasks/', () => {
  expect(pathTo('agency:projects-board')).toBe('/tasks/');
});

it.each([
  ['/projects/', '/tasks/'],
  ['/projects', '/tasks/'],
  ['/projects/?f=client-x#mine', '/tasks/?f=client-x#mine'],
  ['/projects/maps/', '/tasks/maps/'],
  ['/projects/reviews/r-1', '/tasks/reviews/r-1'],
])('forwards %s to %s', (from, to) => {
  expect(canonicalOf(from)).toBe(to);
});

it('leaves a client workspace address alone', () => {
  expect(canonicalOf('/clients/acme/projects/')).toBeNull();
});

const BOARD = '22222222-2222-4222-8222-222222222222';
const PERSON = 'person-1';

function memory(): Storage {
  const held = new Map<string, string>();
  return {
    get length() {
      return held.size;
    },
    clear: () => held.clear(),
    getItem: (key) => held.get(key) ?? null,
    key: (index) => [...held.keys()][index] ?? null,
    removeItem: (key) => void held.delete(key),
    setItem: (key, value) => void held.set(key, value),
  };
}

it('a door that names a board still opens a draft with no project', () => {
  const draft = prefilledDraft({
    ...prefillOf({ from: 'Tasks' }, new Date('2026-12-07T00:00:00Z')),
    boardId: BOARD,
  });
  expect(draft.boardId).toBeNull();
  const parts = draftRecipe((index) => `op-${String(index)}`, { ...draft, title: 'A task' });
  expect(parts.map((part) => part.kind)).not.toContain('board');
});

it('a kept draft with a project and no Create under way comes back with no project', () => {
  const storage = memory();
  keepDraft(storage, PERSON, { ...emptyDraft(null), title: 'Old', boardId: BOARD });
  expect(readDraft(storage, PERSON)?.boardId).toBeNull();
});

it('a Create already under way keeps its board part, so its saved cursor still lines up', () => {
  const storage = memory();
  const draft = { ...emptyDraft(null), title: 'Old', boardId: BOARD, stage: 'sales' };
  const attempt = {
    ...newAttempt('attempt-0001'),
    parts: ['attempt-0001.0', 'attempt-0001.1'],
    done: 1,
    revision: 2,
  };
  keepDraft(storage, PERSON, draft, attempt);
  const kept = readDraft(storage, PERSON);
  expect(kept?.boardId).toBe(BOARD);
  const parts = draftRecipe(
    (index) => attempt.parts[index] ?? `new-${String(index)}`,
    kept ?? draft,
  );
  expect(
    parts.map((part) => [part.kind, 'operationId' in part ? part.operationId : null]),
  ).toStrictEqual([
    ['board', 'attempt-0001.0'],
    ['stage', 'attempt-0001.1'],
  ]);
});

it.each(['Reopened from the Tasks board', 'Reopened from the Projects board'])(
  'a saved board reopen with the reason %s still recovers',
  (reason) => {
    const id = '33333333-3333-4333-8333-333333333333';
    const document = {
      version: 1,
      owner: PERSON,
      tasks: {
        [id]: {
          attempt: {
            command: 'task.reopen',
            body: { recordId: id, reason },
            operationId: 'board-edit-0001',
            expectedRevision: 3,
          },
          knowledge: 'unresolved',
        },
      },
    };
    expect(boardEditDocument(document, PERSON)?.get(id)?.attempt.command).toBe('task.reopen');
  },
);
