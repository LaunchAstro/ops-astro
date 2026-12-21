// SPDX-License-Identifier: AGPL-3.0-only
//
// The Projects board's presets and its Review mode (MP-5-12). The viewer
// preset narrows to the signed-in person's own tasks, one click away; every
// board opens on All tasks, with no filter on (#2347, DECISIONS 91), so a task
// nobody holds shows at first look. The category chips are gone: tags group
// the work now. Review narrows the table to the tasks waiting at a gate for
// the viewer's decision and drops every assignee filter as it opens (P-10,
// `gateRule`); the queue's own cards are MP-8-1's. All tasks, first beside the
// viewer's chip, turns every filter, search word and mode off (#2344): a task
// nobody holds is out of the viewer preset.
//
// People come only from the rows the reader was handed.

import type { Preset, RowMode } from './types.ts';
import type { ProjectRow } from './project-row.ts';
import { viewerFacetId } from './project-facets.ts';

export const REVIEW_MODE: RowMode<ProjectRow> = {
  id: 'review',
  label: 'Review',
  drops: ['Assignee'],
  narrow: (row) => row.awaitingDecision,
};

/** All tasks and the viewer's own chip; none without a signed-in viewer. */
export function projectPresets(
  rows: readonly ProjectRow[],
  viewer: string | null,
): readonly Preset[] {
  if (viewer === null) return [];
  const own = rows.find((row) => row.assignee?.id === viewer)?.assignee?.name;
  return [
    { id: 'all', label: 'All tasks', icon: 'briefcase', facetIds: [] },
    {
      id: `who-${viewer}`,
      label: own ?? 'Mine',
      variant: 'viewer',
      facetIds: [viewerFacetId(viewer)],
    },
  ];
}

/**
 * The Review chip's live count and what it says: `owed`, INB-1's one count
 * (MP-5-12), when the read sent it, else the rows waiting on the viewer's gate.
 */
export function reviewBadge(
  rows: readonly ProjectRow[],
  owed?: number,
): {
  readonly count: number;
  readonly title: string;
} {
  if (owed !== undefined) {
    return {
      count: owed,
      title: owed === 0 ? 'Nothing waiting for you' : `${String(owed)} waiting for you`,
    };
  }
  const count = rows.filter((row) => row.awaitingDecision).length;
  return {
    count,
    title: count === 0 ? 'Nothing waiting on your gate' : `${String(count)} waiting on your gate`,
  };
}
