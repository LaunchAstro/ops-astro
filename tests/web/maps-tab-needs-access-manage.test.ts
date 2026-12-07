// SPDX-License-Identifier: AGPL-3.0-only
//
// #2602: the Maps tab under Tasks is offered only to a person holding
// access:manage (an administrator). While the keys are not known, nothing is
// hidden; the page a person is already on keeps its tab; the address itself
// still draws, since the server keeps its own checks.

import { describe, expect, it } from 'vitest';
import { pageAt } from '../../apps/web/src/manifest.ts';
import { sectionAt, tabsFor } from '../../apps/web/src/route-views.tsx';
import { matchRoute } from '../../apps/web/src/routes.ts';

const labels = (address: string, held: ReadonlySet<string> | null): string[] => {
  const at = pageAt(address);
  const tabs = tabsFor(at, sectionAt(at, matchRoute(address)), held);
  return (tabs?.entries ?? []).map((each) => each.label);
};

describe('the Maps tab needs access:manage', () => {
  it('is hidden from a teammate without it', () => {
    expect(labels('/tasks/', new Set(['task:read', 'docs:read']))).toStrictEqual([
      'Tasks',
      'Reviews',
    ]);
  });

  it('is offered to an administrator', () => {
    expect(labels('/tasks/', new Set(['task:read', 'access:manage']))).toStrictEqual([
      'Tasks',
      'Maps',
      'Reviews',
    ]);
  });

  it('hides nothing while the keys are not known', () => {
    expect(labels('/tasks/', null)).toStrictEqual(['Tasks', 'Maps', 'Reviews']);
  });

  it('keeps the tab of the page a person typed in, and the address still matches', () => {
    expect(labels('/tasks/maps/', new Set(['task:read']))).toContain('Maps');
    expect(matchRoute('/tasks/maps/')?.id).toBe('agency:maps');
  });
});
