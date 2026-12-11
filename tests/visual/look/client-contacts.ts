// SPDX-License-Identifier: AGPL-3.0-only
// Contact card captures in roadmap #988, mockup 7066bad7.
import type { LookProbe, LookScreen } from './probe.ts';

const probe = (id: string, mockup: string, app: string, props: readonly string[]): LookProbe => ({
  id: `client-contacts.${id}`,
  mockup: {
    path: '/clients/',
    open: ['tr[data-client="Meridian Dental"]', '.crm__people .facet'],
    selector: `.dpanel[data-dock-panel="clients"] ${mockup}`,
  },
  app: {
    page: 'agency:clients',
    open: [
      '[aria-label="Open Harbour Physio\'s record"], .clientboard__name:text-is("Harbour Physio"), .clcard__back, [data-client-record] > button',
      '[data-contact-chip="00000000-0000-4000-8000-0000000000a1"]',
    ],
    selector: app,
  },
  props,
  widths: [1480, 390],
  ...(['chip', 'role', 'action', 'remove'].includes(id)
    ? {
        ruled: snap(['font-size', '12px'], ['line-height', '18.6px']),
      }
    : id === 'name'
      ? { ruled: snap(['font-size', '14px'], ['line-height', '21.7px']) }
      : {}),
});
const snap = (...pairs: readonly (readonly [string, string])[]) =>
  pairs.flatMap(([prop, want]) =>
    (['light', 'dark'] as const).map((theme) => ({ at: `${prop}@${theme}`, want, why: 'R53' })),
  );
const TEXT = ['font-family', 'font-size', 'line-height', 'font-weight', 'color'];
export const CLIENT_CONTACTS: LookScreen = {
  id: 'client-contacts',
  probes: [
    probe(
      'chip',
      '.crm__people .facet[aria-pressed="true"]',
      '.contact-chip[aria-pressed="true"]',
      [
        ...TEXT,
        'box.height',
        'padding-top',
        'padding-right',
        'border-top-color',
        'background-color',
      ],
    ),
    probe('card', '.crm__pc', '.contact-card', [
      'padding-top',
      'padding-right',
      'padding-bottom',
      'border-top-color',
      'background-color',
    ]),
    {
      ...probe('fold', '.crm__more', '[data-contact-more]', TEXT),
      mockup: {
        path: '/clients/',
        open: 'tr[data-client="Apex Fitness Studio"]',
        selector: '.dpanel[data-dock-panel="clients"] .crm__more',
      },
      ruled: snap(['font-size', '12px'], ['line-height', '18.6px']),
    },
    probe('name', '.crm__pcnm', '.contact-card__name', TEXT),
    probe('role', '.crm__pcrole', '.contact-card__role', [...TEXT, 'margin-bottom']),
    probe('link', '.crm__pcline', '.contact-card__link', [...TEXT, 'margin-bottom']),
    probe('actions', '.crm__pcacts', '.contact-card__actions', [
      'padding-top',
      'border-top-color',
      'gap',
    ]),
    probe('action', '.crm__pcacts button:not(.is-danger)', '[data-contact-edit]', TEXT),
    probe('remove', '.crm__pcacts .is-danger', '[data-contact-remove]', TEXT),
  ],
};
