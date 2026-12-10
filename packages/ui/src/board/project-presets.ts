// SPDX-License-Identifier: AGPL-3.0-only
//
// The Projects board's presets and its Review mode (MP-5-12). The viewer
// preset narrows to the signed-in person's own tasks, one click away; every
// board opens on All tasks, with no filter on (#2347, DECISIONS 91), so a task
// nobody holds shows at first look. The nine task categories are always
// offered, followed by stored labels outside the catalogue in scope. A chip
// is flagged, never counted, when a client or a mention waits in it. Review
// narrows the table to the tasks waiting at a gate for the viewer's decision
// and drops every assignee filter as it opens (P-10, `gateRule`); the queue's
// own cards are MP-8-1's. All tasks, first beside the viewer's chip, turns
// every filter, search word and mode off (#2344): a task nobody holds is out
// of the viewer preset.
//
// People, stored labels outside the catalogue and waiting flags come only
// from the rows the reader was handed.

import { TASK_CATEGORIES } from '../../../core-wire/src/index.ts';
import type { Preset, RowMode } from './types.ts';
import type { ProjectRow } from './project-row.ts';
import { facetId, viewerFacetId } from './project-facets.ts';

export const REVIEW_MODE: RowMode<ProjectRow> = {
  id: 'review',
  label: 'Review',
  drops: ['Assignee'],
  narrow: (row) => row.awaitingDecision,
};

const WAITING = 'A client or a mention is waiting here';
const CATEGORY_ICONS: ReadonlyMap<string, string> = new Map([
  ['Admin', 'folder'],
  ['Branding', 'palette'],
  ['Content', 'document'],
  ['Dev & Integrations', 'code-simple'],
  ['Paid Ads', 'megaphone'],
  ['Reporting', 'stats'],
  ['SEO', 'search'],
  ['Videography', 'video-camera-alt'],
  ['Website Edits', 'browser'],
]);

const attention = (row: ProjectRow): boolean =>
  row.comments.client > 0 || row.comments.mentions > 0;

/**
 * A category chip's id: its words, lower-case and hyphenated, numbered when an
 * earlier chip has them ("Smith & Co" then "Smith Co"). It names the chip on
 * this draw only; the filter it presses is the category's own facet id.
 */
function chipId(category: string, taken: Set<string>): string {
  const words = category.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, '-');
  let id = `cat-${words}`;
  for (let n = 2; taken.has(id); n += 1) id = `cat-${words}-${String(n)}`;
  taken.add(id);
  return id;
}

/** All tasks and the viewer, then the nine categories and any other stored labels in scope. */
export function projectPresets(
  rows: readonly ProjectRow[],
  viewer: string | null,
): readonly Preset[] {
  const standard = TASK_CATEGORIES.list().map((category) => category.label);
  const stored = [...new Set(rows.map((row) => row.category))]
    .filter((category): category is string => category !== null && !standard.includes(category))
    .toSorted();
  const categories = [...standard, ...stored];
  const taken = new Set<string>();
  const chips = categories.map((category): Preset => {
    const flagged = rows.some((row) => row.category === category && attention(row));
    const chip: Preset = {
      id: chipId(category, taken),
      label: category,
      icon: CATEGORY_ICONS.get(category) ?? 'tag',
      facetIds: [facetId('Category', category)],
      uncounted: true,
      variant: 'cat',
    };
    return flagged ? Object.assign(chip, { flag: WAITING }) : chip;
  });
  if (viewer === null) return chips;
  const own = rows.find((row) => row.assignee?.id === viewer)?.assignee?.name;
  return [
    { id: 'all', label: 'All tasks', icon: 'list-check', facetIds: [] },
    {
      id: `who-${viewer}`,
      label: own ?? 'Mine',
      variant: 'viewer',
      facetIds: [viewerFacetId(viewer)],
    },
    ...chips,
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
