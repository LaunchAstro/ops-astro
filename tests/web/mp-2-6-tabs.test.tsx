// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-2-6, the tab row from the route manifest. The row is the current
// section's pages; the underline slides, across a page change too; overflow
// scrolls with a fade and an arrow at whichever edge has more (R62). That a
// long label never widens the page at 390 is measured in a browser by
// `tests/surfaces/mp-2-8-harness.test.tsx`.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SECTIONS } from '../../apps/web/src/manifest.ts';
import { TabRow } from '../../packages/ui/src/surfaces/TabRow.tsx';
import { Observer } from '../surfaces/chart-driver.tsx';
import { mount } from '../surfaces/mount.tsx';
import { open } from './mp-2-1-support.tsx';
import { TAB_WIDTH, follow, layout } from './frame-support.tsx';

const shellCss = readFileSync(resolve('packages/ui/src/styles/3-shell.css'), 'utf8');
const withinRow = { block: 'nearest', inline: 'nearest', container: 'nearest' };

let undo: () => void = () => {};
beforeEach(() => {
  undo = layout();
});
afterEach(() => {
  undo();
  vi.unstubAllGlobals();
});

async function resize(target: Element, width: number): Promise<void> {
  await act(() => {
    for (const observer of Observer.live) {
      if (observer.watched.includes(target)) observer.report(width);
    }
  });
}

const tabs = (view: Awaited<ReturnType<typeof open>>['view']): readonly string[] =>
  view.all('[data-tabs] a[href]').map((a) => a.textContent?.trim() ?? '');

describe('MP-2-6 tabs come from the current section, and there is no row when there are none', () => {
  it('draws the workbench section pages as its tabs', async () => {
    const { view } = await open('/clients/acme-dental/workbench/');
    const section = SECTIONS.find(
      (each) => each.namespace === 'clients' && each.id === 'connections',
    );
    expect(tabs(view)).toEqual(section?.pages.map((page) => page.label));
    await view.unmount();
  });

  it('draws no row on a section with one page', async () => {
    for (const address of ['/docs/', '/portal/acme-dental/', '/portal/acme-dental/contact/']) {
      // oxlint-disable-next-line no-await-in-loop
      const { view } = await open(address);
      expect(view.find('[data-tabs]'), address).toBeNull();
      // oxlint-disable-next-line no-await-in-loop
      await view.unmount();
    }
  });
});

describe('MP-2-6 CS-2.6 each section pages as tabs from the registry', () => {
  it('draws the forms section with the page open as the current tab', async () => {
    const { view } = await open('/clients/acme-dental/forms/submissions/');
    expect(tabs(view)).toEqual(['Forms', 'Submissions', 'Content editor', 'Preview & embed']);
    expect(view.find('[data-tabs] [aria-current="page"]')?.textContent).toBe('Submissions');
    await view.unmount();
  });
});

describe('MP-2-6 the current tab and underline on load and across a page change', () => {
  it('reveals Operations on direct load without moving focus', async ({ onTestFinished }) => {
    const reveal = vi.fn();
    const previous = HTMLAnchorElement.prototype.scrollIntoView;
    HTMLAnchorElement.prototype.scrollIntoView = reveal;
    onTestFinished(() => {
      HTMLAnchorElement.prototype.scrollIntoView = previous;
    });
    const focus = document.activeElement;
    const { view } = await open('/settings/operations/');
    const current = view.find('[data-tabs] [aria-current="page"]');
    expect(current?.textContent).toBe('Operations');
    expect(reveal.mock.contexts).toContain(current);
    expect(reveal).toHaveBeenCalledWith(withinRow);
    expect(document.activeElement).toBe(focus);
    await view.unmount();
  });

  it('places the mark on load, then slides it to the tab followed', async () => {
    const { view, seen } = await open('/clients/acme-dental/workbench/');
    const mark = (): HTMLElement | null => view.find('.tabmark') as HTMLElement | null;
    expect(mark()?.dataset['placing']).toBe('');
    expect(mark()?.style.getPropertyValue('--tabmark-x')).toBe('0px');

    const selector = '[data-tabs] a[href="/clients/acme-dental/workbench/google-ads/"]';
    const target = view.host.querySelector(selector) as HTMLAnchorElement;
    target.scrollIntoView = vi.fn();
    const click = await follow(view, selector);
    expect(click.defaultPrevented).toBe(true);
    expect(seen.at(-1)).toBe('/clients/acme-dental/workbench/google-ads/');
    expect(target.scrollIntoView).toHaveBeenCalledWith(withinRow);
    const index = tabs(view).indexOf('Google Ads');
    expect(mark()?.dataset['placing']).toBeUndefined();
    expect(mark()?.style.getPropertyValue('--tabmark-x')).toBe(`${index * TAB_WIDTH}px`);
    expect(mark()?.style.getPropertyValue('--tabmark-w')).toBe(`${TAB_WIDTH}px`);
    await view.unmount();
  });

  it('slides on the 420ms duration', () => {
    expect(shellCss).toMatch(/\.tabmark\s*\{[^}]*transition:[^;]*var\(--dur-2\)/u);
  });

  it('keeps a revealed tab clear of the full fade on either edge', () => {
    const scroll = /\.tabbar__scroll\s*\{([^}]*)\}/u.exec(shellCss)?.[1];
    expect(scroll).toContain('scroll-padding-inline: var(--s-7)');
    expect(shellCss).toMatch(/\.tabbar\[data-more='start end'\][^{]*\{[^}]*#000 var\(--s-7\)/u);
  });
});

const settingsRow = (...labels: string[]) => (
  <TabRow
    label="Settings"
    tabs={labels.map((label) => ({
      id: label,
      label,
      href: `/${label}`,
      current: label === 'Access',
    }))}
  />
);

it('MP-2-6 keeps Operations visible when the row narrows and the same link grows', async () => {
  vi.stubGlobal('ResizeObserver', Observer);
  const { view } = await open('/settings/operations/');
  const scroller = view.find('.tabbar__scroll') as HTMLElement;
  const current = view.find('[data-tabs] [aria-current="page"]') as HTMLElement;
  let width = 320;
  let content = 385;
  Object.defineProperties(scroller, {
    clientWidth: { get: () => width },
    scrollWidth: { get: () => Math.max(width, content) },
  });
  // jsdom has no scrolling. Revealing the last link reaches the end of this row.
  const reveal = vi.fn(() => {
    scroller.scrollLeft = scroller.scrollWidth - scroller.clientWidth;
  });
  current.scrollIntoView = reveal;
  await resize(scroller, width);
  expect(scroller.scrollLeft).toBe(65);

  width = 560;
  scroller.scrollLeft = 0;
  await resize(scroller, width);
  expect(view.find('.tabbar[data-more]')).toBeNull();

  reveal.mockClear();
  width = 320;
  await resize(scroller, width);
  expect(reveal).toHaveBeenCalledWith(withinRow);
  expect(view.find('.tabbar[data-more="start"]')).not.toBeNull();

  reveal.mockClear();
  content = 417;
  Object.defineProperties(current, { offsetLeft: { value: 306 }, offsetWidth: { value: 80 } });
  await resize(current, 80);
  expect(reveal).toHaveBeenCalledWith(withinRow);
  expect(view.find('.tabbar[data-more="start"]')).not.toBeNull();

  // The old underline can shrink after the links, clamping the scroll again.
  content = 385;
  scroller.scrollLeft = 65;
  await act(() => {
    scroller.dispatchEvent(new Event('scroll'));
  });
  content = 417;
  await resize(current, 80);
  expect(scroller.scrollLeft).toBe(97);
  expect(document.activeElement).not.toBe(current);
  await view.unmount();
});

it.each(['transitionend', 'transitioncancel'])('MP-2-6 clears stale overflow on %s', async (ev) => {
  const { view } = await open('/settings/telemetry/');
  const row = view.find('.tabbar__scroll');
  let width = 609;
  Object.defineProperties(row, { clientWidth: { value: 515 }, scrollWidth: { get: () => width } });
  await follow(view, '[data-tabs] a[href="/settings/operations/"]');
  expect(view.find('[data-more="end"] [aria-label="Show later tabs"]')).not.toBeNull();
  width = 515;
  await act(() => view.find('.tabmark')?.dispatchEvent(new TransitionEvent(ev, { bubbles: true })));
  expect(view.all('.tabbar[data-more], .tabbar__arrow')).toHaveLength(0);
});

describe('MP-2-6 tab widths change without a window resize', () => {
  it('drops the arrow and fade and moves the underline when the tabs settle at 390px', async () => {
    vi.stubGlobal('ResizeObserver', Observer);
    const { view } = await open('/settings/operations/');
    const scroller = view.find('.tabbar__scroll') as HTMLElement;
    const current = view.find('[data-tabs] [aria-current="page"]') as HTMLElement;
    const mark = view.find('.tabmark') as HTMLElement;
    // The old underline can extend past the new labels.
    const px = (name: string) => Number(mark.style.getPropertyValue(name).replace('px', ''));
    let width = 504;
    Object.defineProperties(scroller, {
      clientWidth: { value: 390 },
      scrollWidth: { get: () => Math.max(width, px('--tabmark-x') + px('--tabmark-w')) },
    });
    await resize(scroller, 390);
    expect(view.find('[data-more="end"] [aria-label="Show later tabs"]')).not.toBeNull();

    width = 390;
    Object.defineProperties(current, { offsetLeft: { value: 282 }, offsetWidth: { value: 84 } });
    await resize(current, 84);
    expect(view.all('.tabbar[data-more], .tabbar__arrow')).toHaveLength(0);
    expect(mark.style.getPropertyValue('--tabmark-x')).toBe('282px');
    expect(mark.style.getPropertyValue('--tabmark-w')).toBe('84px');
    await view.unmount();
  });

  it('follows a replacement tab before the current one without undoing a manual scroll', async () => {
    vi.stubGlobal('ResizeObserver', Observer);
    const view = await mount(settingsRow('Access', 'General'));
    const scroller = view.find('.tabbar__scroll') as HTMLElement;
    const current = view.find('[aria-current="page"]') as HTMLElement;
    current.scrollIntoView = vi.fn();
    Object.defineProperties(scroller, { clientWidth: { value: 180 }, scrollWidth: { value: 320 } });
    scroller.scrollLeft = 60;
    await act(() => {
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(view.find('.tabbar[data-more="start end"]')).not.toBeNull();

    await view.render(settingsRow('Operations', 'Access'));
    const mark = view.find('.tabmark') as HTMLElement;
    expect(mark.style.getPropertyValue('--tabmark-x')).toBe(`${TAB_WIDTH}px`);
    Object.defineProperty(current, 'offsetLeft', { value: 160 });
    await resize(view.find('.tabbar__t') as HTMLElement, 160);
    expect(mark.style.getPropertyValue('--tabmark-x')).toBe('160px');
    expect(current.scrollIntoView).not.toHaveBeenCalled();
    expect(scroller.scrollLeft).toBe(60);
    await view.unmount();
  });
});

describe('MP-2-6 overflow scrolls horizontally with a fade and arrow buttons at whichever edge has more (R62)', () => {
  it('shows an arrow and a fade only at an edge with more tabs past it, and scrolls on the arrow', async () => {
    const { view } = await open('/clients/acme-dental/workbench/');
    const scroller = view.find('.tabbar__scroll') as HTMLElement;
    const current = view.find('[data-tabs] [aria-current="page"]') as HTMLElement;
    current.scrollIntoView = vi.fn();
    Object.defineProperties(scroller, {
      scrollWidth: { value: 1800 },
      clientWidth: { value: 600 },
    });
    const scrollBy = vi.fn();
    scroller.scrollBy = scrollBy;
    const edges = (): readonly string[] =>
      view.all('.tabbar__arrow').map((arrow) => (arrow as HTMLElement).dataset['edge'] ?? '');
    const scrollTo = async (value: number): Promise<void> => {
      scroller.scrollLeft = value;
      await act(() => {
        scroller.dispatchEvent(new Event('scroll'));
      });
    };

    await scrollTo(0);
    expect(edges()).toEqual(['end']);
    expect((view.find('.tabbar') as HTMLElement | null)?.dataset['more']).toBe('end');
    expect((view.find('.tabbar__t') as HTMLElement).tabIndex).toBe(0);
    expect((view.find('.tabbar__arrow') as HTMLElement).tabIndex).toBe(-1);
    await view.click('[aria-label="Show later tabs"]');
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 480, behavior: 'smooth' });
    await scrollTo(600);
    expect(edges()).toEqual(['start', 'end']);
    await scrollTo(1200);
    expect(edges()).toEqual(['start']);
    expect(current.scrollIntoView).not.toHaveBeenCalled();
    expect(scroller.scrollLeft).toBe(1200);

    await view.click('[aria-label="Show earlier tabs"]');
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -480, behavior: 'smooth' });
    await view.unmount();
  });

  it('hides the scrollbar and fades an edge with more', () => {
    expect(shellCss).toMatch(/\.tabbar__scroll\s*\{[^}]*overflow-x:\s*auto/u);
    expect(shellCss).toMatch(/\.tabbar__scroll\s*\{[^}]*scrollbar-width:\s*none/u);
    expect(shellCss).toMatch(/\.tabbar\[data-more[^\]]*\] \.tabbar__scroll\s*\{[^}]*mask-image/u);
  });
});

describe('MP-2-6 long tab labels never push the page wider than the viewport at 390', () => {
  it('lets the row shrink below its content instead of widening its column', () => {
    expect(shellCss).toMatch(/\.tabbar\s*\{[^}]*min-width:\s*0/u);
    expect(shellCss).toMatch(/\.tabbar__t\s*\{[^}]*white-space:\s*nowrap/u);
  });
});
