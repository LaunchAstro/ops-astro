// SPDX-License-Identifier: AGPL-3.0-only
//
// The client card (DOCK.md section 3, CR-01 to CR-15), from the pinned mockup:
// the mockup's Meridian Dental card opened from its book row, and the app's
// Harbour Physio card opened from the Clients book, at 1480 and 390 in both
// themes. Each text holds its canonical style where the mockup drew
// off the scale (R53). The Portal and Docs route cards are drawn disabled in
// the app (R56), so the route probed is Tasks, which both draw live.

import type { LookProbe, LookScreen } from './probe.ts';

const MOCKUP = { path: '/clients/', open: 'tr[data-client="Meridian Dental"]' } as const;
// Opening the record replaces the book, name button and all, and the opener
// reads the control it clicked once more: the back row answers that read.
// The pointer is then rested on the back row's title, so no route card is
// read in its hover state where the name button stood.
const APP = {
  page: 'agency:clients',
  open: [
    '[aria-label="Open Harbour Physio\'s record"], .clientboard__name:text-is("Harbour Physio"), .clcard__back',
    '.clcard__backt',
  ],
} as const;
const P = '.dpanel[data-dock-panel="clients"]';

const probe = (id: string, mockup: string, app: string, props: readonly string[]): LookProbe => ({
  id: `client-card.${id}`,
  mockup: { ...MOCKUP, selector: `${P} ${mockup}` },
  app: { ...APP, selector: app },
  props,
  widths: [1480, 390],
});

// R53 (TOKENS.md census): each text snaps to its canonical type style.
const snapped = (...pairs: readonly (readonly [string, string])[]) =>
  pairs.flatMap(([prop, want]) =>
    (['light', 'dark'] as const).map((theme) => ({ at: `${prop}@${theme}`, want, why: 'R53' })),
  );

const EYEBROW = ['font-family', 'font-size', 'text-transform', 'color'];

export const CLIENT_CARD: LookScreen = {
  id: 'client-card',
  probes: [
    {
      ...probe('back', '.cbk__t', '.clcard__backt', ['font-size', 'font-weight', 'color']),
      ruled: snapped(['font-size', '14px']),
    },
    {
      ...probe('tile', '.crm__av', '.clcard__av', [
        'box.width',
        'box.height',
        'font-family',
        'font-size',
        'border-top-color',
        'background-color',
      ]),
      ruled: snapped(['font-size', '12px']),
    },
    {
      ...probe('name', '.crm__nm', '.clcard__nm', ['font-size', 'font-weight', 'color']),
      ruled: snapped(['font-size', '16px']),
    },
    {
      ...probe('industry', '.crm__ind', '.clcard__ind', ['font-size', 'color']),
      ruled: snapped(['font-size', '12px']),
    },
    // The card's own rhythm, from the back row's foot to the facts.
    probe('rec', '[data-crm-rec]', '.clcard', ['row-gap']),
    // The pencil shows on hover or focus of the identity row only; at rest it keeps its room.
    probe('pencil', '.crm__id .crm__acts', '.clcard__id .clcard__acts', ['opacity']),
    probe('chip', '.crm__chip', '.clcard__chip', [
      'font-size',
      'color',
      'border-top-color',
      'background-color',
    ]),
    probe('chip-mark', '.crm__chip .fi', '.clcard__chip .icon', ['color']),
    probe('route', '.crm__route', '.clcard__go a.clcard__route', [
      'border-top-color',
      'background-color',
    ]),
    {
      ...probe('route-label', '.crm__rl', '.clcard__go a .clcard__rl', [
        'font-size',
        'font-weight',
      ]),
      ruled: snapped(['font-size', '13px']),
    },
    {
      ...probe('route-badge', '.crm__route .cl__n', '.clcard__n', [
        'font-family',
        'font-size',
        'color',
        'background-color',
      ]),
      // R20261012: ink on the accent is white, where the mockup drew 98% white.
      ruled: (['light', 'dark'] as const).map((theme) => ({
        at: `color@${theme}`,
        want: 'rgba(255,255,255,255)',
        why: 'R20261012',
      })),
    },
    probe('next', '.crm__next', '.clcard__next', ['border-top-color', 'background-color']),
    probe('next-key', '.crm__nextk', '.clcard__nextk', EYEBROW),
    probe('next-value', '.crm__nextv', '.clcard__nextv', ['font-size', 'color']),
    probe('fact', '.crm__fact', '.clcard__fact', ['border-bottom-style', 'border-bottom-color']),
    probe('fact-key', '.crm__fk', '.clcard__fk', EYEBROW),
    {
      ...probe('fact-value', '.crm__fv', '.clcard__fv', ['font-size', 'color']),
      ruled: snapped(['font-size', '13px']),
    },
    probe('kind', '.crm__kinds .btn', '.clcard__kinds .btn', [
      'font-size',
      'font-weight',
      'box.height',
    ]),
  ],
};
