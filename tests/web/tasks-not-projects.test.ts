// SPDX-License-Identifier: AGPL-3.0-only
//
// #2585: Projects are gone from the staff screens. Tasks lives at /tasks/,
// a remembered /projects/ address still lands there, and a new task is
// never filed to a project.
import { expect, it } from 'vitest';
import { canonicalOf } from '../../apps/web/src/legacy.ts';
import { pathTo } from '../../apps/web/src/routes.ts';
import { draftRecipe } from '../../apps/web/src/screens/task/draft-recipe.ts';
import { emptyDraft } from '../../apps/web/src/screens/task/task-draft.ts';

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

it('never files a new task to a project, even from an old prefilled draft', () => {
  const draft = { ...emptyDraft(null), title: 'A task', boardId: 'board-1' };
  const parts = draftRecipe((index) => `op-${String(index)}`, draft);
  expect(parts.map((part) => part.kind)).not.toContain('board');
});
