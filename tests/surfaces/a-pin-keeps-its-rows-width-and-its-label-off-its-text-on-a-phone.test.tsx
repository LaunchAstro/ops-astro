// SPDX-License-Identifier: AGPL-3.0-only
//
// The Review workspace's pin list on a phone (#2224): each pin's text uses the row's width and
// its audience label (Client sees it / Team only, with a lost pin's flags) sits clear of it.
// The real pin list is drawn in Chromium at 390 px under the interface package's sheets and the
// web app's own, with the made-up review's pins: a lost one, found ones and a quote-only one.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PinList } from '../../apps/web/src/screens/review/PinList.tsx';
import { launchChromium } from '../support/chromium.ts';
import { CARRIED_REVIEW } from '../visual/made-up-review.ts';
import { packageSheets } from './kit-drawn.ts';

const appSheet = readFileSync(
  join(import.meta.dirname, '../../apps/web/src/styles/6-slice.css'),
  'utf8',
);

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface RowDrawn {
  readonly pin: string;
  /** The row's width inside its padding: what a pin's text could have. */
  readonly inner: number;
  readonly text: Box;
  readonly label: Box;
}

const overlaps = (one: Box, other: Box): boolean =>
  one.left < other.right &&
  other.left < one.right &&
  one.top < other.bottom &&
  other.top < one.bottom;

async function rowsAt(width: number): Promise<readonly RowDrawn[]> {
  const { review } = CARRIED_REVIEW;
  const numbered = review.pins.map((pin, at) => [at + 1, pin] as const);
  const html = renderToStaticMarkup(<PinList review={review} numbered={numbered} />);
  const browser = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.setContent(`<style>${packageSheets()}\n${appSheet}</style>${html}`);
    return await page.locator('[data-pin-row]').evaluateAll((markers) =>
      markers.map((marker) => {
        const row = marker.closest('li');
        const text = row?.querySelector('.lrow__main');
        const label = row?.querySelector('.lrow__trail');
        if (row === null || row === undefined || !text || !label) throw new Error('no pin row');
        const style = getComputedStyle(row);
        const [textAt, labelAt] = [text.getBoundingClientRect(), label.getBoundingClientRect()];
        return {
          pin: (marker as HTMLElement).dataset['pinRow'] ?? '',
          inner:
            row.getBoundingClientRect().width -
            Number(style.paddingLeft.replace('px', '')) -
            Number(style.paddingRight.replace('px', '')),
          text: { left: textAt.left, right: textAt.right, top: textAt.top, bottom: textAt.bottom },
          label: {
            left: labelAt.left,
            right: labelAt.right,
            top: labelAt.top,
            bottom: labelAt.bottom,
          },
        };
      }),
    );
  } finally {
    await browser.close();
  }
}

it('on a phone each pin text takes most of its row and its audience label sits clear of it', async () => {
  const rows = await rowsAt(390);
  expect(rows.map((row) => row.pin)).toEqual(['2', '1', '3', '4', '5']);
  for (const row of rows) {
    const text = row.text.right - row.text.left;
    expect(text, `pin ${row.pin}: text ${String(text)} px of ${String(row.inner)}`).toBeGreaterThan(
      row.inner * 0.75,
    );
    expect(overlaps(row.text, row.label), `pin ${row.pin}: the label covers the text`).toBe(false);
  }
});
