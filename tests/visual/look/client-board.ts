// SPDX-License-Identifier: AGPL-3.0-only
// #988 board captures at 7066bad7. Measured against the same frozen mockup tree, with
// the supplied #988 captures as the reference. Also measures 390 dark.
// The D-13 mobile name defect is independently asserted in the browser proof.
import type { LookScreen } from './probe.ts';
export const CLIENT_BOARD: LookScreen = {
  id: 'client-board',
  probes: [
    {
      id: 'client-board.field',
      mockup: { path: '/clients/', selector: '.cbd__field' },
      app: { page: 'agency:clients', selector: '.clientboard .cbdm__search' },
      props: ['box.height', 'padding-left', 'border-top-color', 'background-color'],
      widths: [1480, 390],
    },
    {
      id: 'client-board.input',
      mockup: { path: '/clients/', selector: '#cbdq' },
      app: { page: 'agency:clients', selector: '.clientboard [data-board-search]' },
      props: ['font-family', 'font-size', 'color'],
      widths: [1480, 390],
    },
    {
      id: 'client-board.head',
      mockup: { path: '/clients/', selector: '.cbd__th' },
      app: { page: 'agency:clients', selector: '.clientboard thead th' },
      props: [
        'font-family',
        'font-size',
        'font-weight',
        'letter-spacing',
        'text-transform',
        'color',
      ],
      widths: [1480, 390],
    },
    {
      id: 'client-board.row',
      mockup: { path: '/clients/', selector: '.cbd tbody tr' },
      app: { page: 'agency:clients', selector: '.clientboard tbody tr' },
      props: ['box.height'],
      widths: [1480, 390],
    },
    {
      id: 'client-board.even',
      mockup: { path: '/clients/', selector: '.cbd tbody tr:nth-child(2)' },
      app: { page: 'agency:clients', selector: '.clientboard tbody tr:nth-child(2)' },
      props: ['background-color'],
      widths: [1480, 390],
    },
    {
      id: 'client-board.tile',
      mockup: { path: '/clients/', selector: '.cbd__av' },
      app: { page: 'agency:clients', selector: '.clientboard .clientboard__initials' },
      props: [
        'box.width',
        'box.height',
        'font-family',
        'font-size',
        'font-weight',
        'color',
        'border-top-color',
        'background-color',
      ],
      widths: [1480, 390],
    },
    {
      id: 'client-board.name',
      mockup: { path: '/clients/', selector: '.cbd__nm' },
      app: { page: 'agency:clients', selector: '.clientboard .clientboard__name' },
      props: ['font-family', 'font-size', 'font-weight', 'color'],
      widths: [1480],
    },
    {
      id: 'client-board.chip',
      mockup: { path: '/clients/', selector: '.cbd__chip' },
      app: { page: 'agency:clients', selector: '.clientboard .clientboard__chip' },
      props: ['font-size', 'line-height', 'color', 'background-color', 'border-top-color'],
      widths: [1480],
    },
  ],
};
