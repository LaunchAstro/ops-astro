// SPDX-License-Identifier: AGPL-3.0-only
//
// SL06, the dock's Clients panel (DOCK.md section 2, CL-01 to CL-14; the
// stage-1 audit's section 4), opened over the board at 1480, where it floats,
// and at 390, where it is the phone sheet. The mockup opens it the way the
// stage-1 captures did, from its saved open panel (`aa-dock-open`): at 390 its
// tab strip sits below the viewport at rest (D-1), so no press reaches it.
// The app opens it from its tab, on screen at every width (R33).
//
// Every size is the mockup's own, as the stage-1 captures measured it: the
// 9px semibold initials, the 13.5px name, the 11.5px industry line and the
// two-line row it makes.

import type { LookProbe, LookScreen } from './probe.ts';

const MOCKUP = { path: '/agency/projects/', store: { 'aa-dock-open': 'clients' } } as const;
const APP = { page: 'agency:projects-board', open: '.dock__tab[data-panel="clients"]' } as const;
const WIDTHS = [1480, 390] as const;

const probe = (id: string, mockup: string, app: string, props: readonly string[]): LookProbe => ({
  id: `clients.${id}`,
  mockup: { ...MOCKUP, selector: mockup },
  app: { ...APP, selector: app },
  props,
  widths: WIDTHS,
});

export const CLIENTS: LookScreen = {
  id: 'clients',
  probes: [
    probe('search', '.cl__find .tf__in', '.clbook__find .tf', [
      'box.height',
      'font-size',
      'border-top-color',
      'background-color',
    ]),
    {
      ...probe('count', '.cl__count', '.clbook__count', [
        'font-family',
        'font-size',
        'text-transform',
        'letter-spacing',
        'color',
      ]),
      // DR-10 folded the dark muted ink to 55 percent; the mockup drew 46.
      ruled: [{ at: 'color@dark', want: 'rgba(248,248,248,140)', why: 'DR-10' }],
    },
    probe('item', '.cl__item', '.clbook__list .clbook__item', [
      'border-bottom-color',
      'box.height',
    ]),
    probe('tile', '.cl__av', '.clbook__list .clbook__tile', [
      'box.width',
      'box.height',
      'font-family',
      'font-size',
      'font-weight',
      'color',
      'border-top-color',
    ]),
    probe('name', '.cl__nm', '.clbook__list .clbook__name', ['font-size', 'font-weight', 'color']),
    probe('industry', '.cl__ind', '.clbook__list .clbook__industry', ['font-size', 'color']),
  ],
};
