// SPDX-License-Identifier: AGPL-3.0-only
//
// #3829: at 390 px the board's name cell gave its room to the row's buttons,
// and the access grid's level columns gave a permission's name and its money
// warning none. Drawn in Chromium under the package's sheets in load order,
// since only a browser lays them out: each name is on show in full.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Grid } from '../../apps/web/src/screens/access/grant-grid.tsx';
import { AREAS } from '../../apps/web/src/screens/access/words.ts';
import type { ProjectRow } from '../../packages/ui/src/board/projects.ts';
import { ProjectName } from '../../packages/ui/src/surfaces/ProjectName.tsx';
import { launchChromium } from '../support/chromium.ts';

const SHEETS = [
  ...readFileSync(join(process.cwd(), 'packages/ui/src/index.ts'), 'utf8').matchAll(
    /^import '\.\/(styles\/[\w-]+\.css)';$/gmu,
  ),
]
  .map((match) => readFileSync(join(process.cwd(), 'packages/ui/src', match[1] ?? ''), 'utf8'))
  .join('\n');

const nothing = (): void => {
  // Static markup: no control is pressed.
};

interface Box {
  readonly text: string;
  readonly width: number;
  readonly right: number;
  /** The words run past the box, so part of them is not on show. */
  readonly cut: boolean;
}

const row = (id: string): ProjectRow =>
  ({ id, key: id, name: 'Approve the review replies', completed: false }) as ProjectRow;

async function drawn(what: ReactElement, selector: string): Promise<readonly Box[]> {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(`<style>${SHEETS}</style>${renderToStaticMarkup(what)}`);
    return await page.locator(selector).evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        const cut =
          node.scrollWidth > node.clientWidth && getComputedStyle(node).display !== 'inline';
        return { text: node.textContent ?? '', width: box.width, right: box.right, cut };
      }),
    );
  } finally {
    await browser.close();
  }
}

it('#3829 a task name is on show in full beside a timer, subtasks and the row buttons', async () => {
  const actions = {
    onTick: nothing,
    onStartTimer: nothing,
    onStopTimer: nothing,
    onAddSubtask: nothing,
    onDelete: nothing,
    timing: 'T-2',
  };
  const names = await drawn(
    // The name column at its floor on the board, 180 px.
    <div data-board>
      <table className="table cbd__tbl" style={{ width: '180px', tableLayout: 'fixed' }}>
        <tbody>
          {[0, 1, 2].map((depth) => (
            <tr key={depth}>
              <td data-key="name">
                <ProjectName
                  row={row(`T-${String(depth + 1)}`)}
                  href="/task/T-1"
                  actions={actions}
                  place={{ depth, subtasks: 2, open: true, onToggle: nothing }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>,
    'td[data-key="name"] .cbd__nm',
  );
  expect(names).toHaveLength(3);
  for (const name of names) {
    expect(name.width, name.text).toBeGreaterThan(80);
    expect(name.cut, name.text).toBe(false);
  }
}, 30_000);

it('#3829 each permission has room for its name, its warning and its levels', async () => {
  const choice = {
    rowFor: () => ({ level: 'none', shown: 'none', broader: 'none', places: [] }),
    gives: () => false,
    choose: nothing,
  } as unknown as Parameters<typeof Grid>[0]['choice'];
  const grid = <Grid areas={AREAS} searching choice={choice} clientName={(id) => id} />;
  const what = await drawn(grid, '.permgrid__what');
  expect(what.length).toBeGreaterThan(5);
  for (const each of what) expect(each.width, each.text).toBeGreaterThan(240);
  const cells = await drawn(grid, '.permgrid__row [data-level-pick]');
  expect(cells.length).toBeGreaterThan(5);
  for (const each of cells) expect(each.right, each.text).toBeLessThanOrEqual(390);
}, 60_000);
