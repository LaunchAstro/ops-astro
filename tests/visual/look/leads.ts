// SPDX-License-Identifier: AGPL-3.0-only
import type { LookProbe, LookScreen } from './probe.ts';

const probe = (id: string, mockup: string, app: string, props: readonly string[]): LookProbe => ({
  id: `leads.${id}`,
  mockup: { path: '/clients/#leads', selector: mockup },
  app: { page: 'agency:clients', path: '/clients/#leads', selector: app },
  props,
  widths: [1480, 390],
});

export const LEADS: LookScreen = {
  id: 'leads',
  probes: [
    probe('search', '.cbd__field', '.leads__search', [
      'box.height',
      'border-top-color',
      'background-color',
    ]),
    probe('input', '#cbdq', '.leads__search input', ['font-family', 'font-size', 'font-weight']),
    probe('facet', '.cbd__facet', '.leads__facet', [
      'font-family',
      'font-size',
      'font-weight',
      'box.height',
      'color',
      'background-color',
    ]),
    probe('head', '.cbd__th', '.leads__head', [
      'font-family',
      'font-size',
      'font-weight',
      'text-transform',
      'letter-spacing',
      'color',
      'box.height',
    ]),
    probe('row', '.cbd tbody tr', '.leads__table tbody tr', ['box.height', 'cursor']),
    probe('stripe', '.cbd tbody tr:nth-child(even)', '.leads__table tbody tr:nth-child(even)', [
      'background-color',
    ]),
    probe('tile', '.cbd__av', '.leads__initials', [
      'box.width',
      'box.height',
      'font-family',
      'font-size',
      'font-weight',
      'color',
      'border-top-color',
      'background-color',
    ]),
    probe('name', '.cbd__nm', '.leads__name', ['font-family', 'font-size', 'font-weight', 'color']),
    probe('age', '.cbd__quiet:not(.is-stale)', '.leads__age:not(.is-stale)', [
      'font-size',
      'color',
      'font-variant-numeric',
    ]),
    probe('stale', '.cbd__quiet.is-stale', '.leads__age.is-stale', [
      'font-size',
      'color',
      'font-variant-numeric',
    ]),
  ],
};
