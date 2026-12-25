// SPDX-License-Identifier: AGPL-3.0-only
//
// SL10's part of the frame (SHELL SH-*): the tab row (SH-18, SH-19), held to
// Projects' section tabs. C4's freshness marker is its own screen, freshness.ts.
// The mockup draws no person menu, and its rail glyphs show only on the folded
// rail (SL06's MP-2-3), so neither has a mockup element to measure here.

import type { LookScreen } from './probe.ts';

const WIDTHS = [1480, 900, 390] as const;

export const FRAME: LookScreen = {
  id: 'frame',
  probes: [
    {
      id: 'frame.tab-row',
      mockup: { path: '/projects/', selector: 'nav.tabbar' },
      app: { page: 'agency:projects-board', selector: 'nav.tabbar' },
      // The app keeps the row's 32px inset on its inner scroller (the arrows and
      // the edge fade need it there), so where a tab starts is compared instead.
      props: ['background-color', 'border-bottom-color', 'box.height'],
      widths: WIDTHS,
    },
    {
      id: 'frame.tab',
      mockup: { path: '/projects/', selector: 'a.tabbar__t:not([aria-current])' },
      app: { page: 'agency:projects-board', selector: 'a.tabbar__t:not([aria-current])' },
      props: [
        'font-family',
        'font-size',
        'font-weight',
        'line-height',
        'color',
        'padding-top',
        'padding-bottom',
      ],
      widths: WIDTHS,
    },
    {
      // The row's first tab: where it starts holds the inset and owes nothing to
      // the width of a tab's text, which Linux and macOS draw a pixel apart.
      id: 'frame.tab-start',
      mockup: { path: '/projects/', selector: 'a.tabbar__t' },
      app: { page: 'agency:projects-board', selector: 'a.tabbar__t' },
      props: ['box.x'],
      widths: WIDTHS,
    },
    {
      id: 'frame.tab-current',
      mockup: { path: '/projects/', selector: 'a.tabbar__t[aria-current]' },
      app: { page: 'agency:projects-board', selector: 'a.tabbar__t[aria-current]' },
      props: ['color', 'font-weight'],
      widths: WIDTHS,
    },
    {
      id: 'frame.tab-mark',
      mockup: { path: '/projects/', selector: '.tabmark' },
      app: { page: 'agency:projects-board', selector: '.tabmark' },
      props: ['background-color', 'box.height'],
      widths: WIDTHS,
    },
  ],
};
