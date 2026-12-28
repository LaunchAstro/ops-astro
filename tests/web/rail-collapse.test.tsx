// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// MP-2-3: the rail folds to a 56px strip, each section drawn as its own
// MP-2-2 glyph (an initial only where a section has none) and named by its
// label, and back; its edge drags it from 170 to 400, live, kept on release,
// by pointer or keys; what the person left is drawn on the first render, so
// nothing jumps; and the dock's geometry measures the rail as drawn.
//
// The rail is kept in MP-2-11's one preference store; the harness
// (rail-app.tsx) puts it in the tab's copy before the first render and hears
// each save, and the store's own legs are in rail-collapse-dock.test.tsx.

import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { Shell } from '../../packages/ui/src/surfaces/Shell.tsx';
import type { RailPreference } from '../../apps/web/src/shell/use-rail.ts';
import { SECTIONS } from '../../apps/web/src/manifest.ts';
import { RAIL_GLYPHS } from '../../apps/web/src/rail-glyphs.ts';
import { open as openPage } from './mp-2-1-support.tsx';
import { app, at, drawn, grip, key, pointer, railWidth, shell, unmountAll } from './rail-app.tsx';

const SHEET = readFileSync('packages/ui/src/styles/3-shell.css', 'utf8');

afterEach(unmountAll);

describe('the menu on the pages before sign-in', () => {
  it.each([
    ['/enrol/', 'enrol', 'Accept your invitation'],
    ['/password/', 'password-set', 'Set your password'],
    ['/forgot-password/', 'forgot-password', 'Forgot password'],
  ])('draws %s with no menu, search or timer when signed out', async (address, screen, title) => {
    const { view } = await openPage(address, { businessKey: null });
    const main = view.find('main.signin[data-alone]');
    expect(main?.querySelector(`[data-screen="${screen}"]`)).not.toBeNull();
    expect(view.all('h1').map((heading) => heading.textContent)).toEqual([title]);
    expect(view.all('.shell, .rail, .navtoggle, .appbar, .topbar')).toHaveLength(0);
    // Every way on from the page is sign-in or a legal document.
    const ways = view.all('a[href]').map((link) => link.getAttribute('href') ?? '');
    expect(ways.filter((way) => way !== '/sign-in' && !way.startsWith('/legal/'))).toEqual([]);
    expect(ways.filter((way) => way.startsWith('/legal/'))).toHaveLength(3);
    expect(view.all('.rail__build[data-build]')).toHaveLength(1);
    await view.unmount();
  });

  it.each(['/enrol/', '/password/', '/forgot-password/'])(
    'keeps the menu on %s for a signed-in teammate',
    async (address) => {
      const { view } = await openPage(address);
      expect(view.find('.rail a[href]')).not.toBeNull();
      expect(view.find('[data-alone]')).toBeNull();
      await view.unmount();
    },
  );

  it.each(['/legal/alpha/privacy-policy/', '/legal/privacy-policy/'])(
    'keeps the menu on %s without fold or resize controls when signed out',
    async (address) => {
      const { view } = await openPage(address, { businessKey: null });
      expect(view.all('.railfold, .railgrip')).toHaveLength(0);
      await view.click('.navtoggle');
      expect(view.find('.rail[role="dialog"] a[href]')).not.toBeNull();
      await view.unmount();
    },
  );
});

describe('MP-2-3 collapse and back', () => {
  it('folds the rail to a 56px strip and opens it again at the width it had', async () => {
    const saved: RailPreference[] = [];
    const page = await at({ rail: { collapsed: false, width: 300 }, saved });
    const fold = page.find('.railfold') as HTMLButtonElement;
    expect(fold.getAttribute('aria-label')).toBe('Collapse the menu');
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    await page.click('.railfold');
    expect(shell(page).dataset['rail']).toBe('collapsed');
    expect(railWidth(page)).toBe('56px');
    expect(fold.getAttribute('aria-label')).toBe('Expand the menu');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    await page.click('.railfold');
    expect(shell(page).dataset['rail']).toBe('expanded');
    expect(railWidth(page)).toBe('300px');
    expect(saved).toEqual([
      { collapsed: true, width: 300 },
      { collapsed: false, width: 300 },
    ]);
  });

  it('puts the fold button first in the rail, where it is drawn (DS-SIDE-D10 not copied)', async () => {
    const page = await at({});
    const focusable = page.all('.rail button, .rail a, .rail [tabindex="0"]');
    expect(focusable[0]?.classList.contains('railfold')).toBe(true);
  });
});

/** What a reader hears for an item: its words, less anything hidden from the reader. */
function accessibleText(item: Element): string {
  const copy = item.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent?.trim() ?? '';
}

describe("MP-2-3 56px strip: each agency section's own MP-2-2 glyph", () => {
  it('draws the MP-2-2 glyph for every section of the agency strip, none falling back to an initial', async () => {
    const page = await at({ rail: { collapsed: true, width: 224 } });
    const glyphOf = new Map(
      SECTIONS.filter((each) => each.namespace === 'agency' && each.navigable).map((each) => [
        each.label,
        RAIL_GLYPHS[`agency:${each.id}`],
      ]),
    );
    const items = page.all('.rail__group .rail__item');
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      const label = item.querySelector('.rail__label')?.textContent ?? '';
      expect(item.querySelector('.rail__glyph'), label).toBeNull();
      const icon = item.querySelector<HTMLElement>('.rail__icon');
      expect(icon?.dataset['glyph'], label).toBe(glyphOf.get(label));
      expect(icon?.getAttribute('aria-hidden'), label).toBe('true');
      // The label stays the accessible name; the glyph adds nothing to it.
      expect(accessibleText(item), label).toBe(label);
      expect(item.getAttribute('title'), label).toBe(label);
    }
  });
});

/** A client's rail: the real way back (`kind: 'back'`) and two sections with no glyph. */
const CLIENT_RAIL = [
  { id: 'clients:back', label: 'Back to Clients', href: '/clients/', kind: 'back' },
  { id: 'clients:overview', label: 'Overview', href: '/clients/a/' },
  { id: 'clients:tasks', label: 'Tasks', href: '/clients/a/tasks/' },
] as const;

describe('MP-2-3 56px strip: an initial only where a section has no glyph', () => {
  it('draws an initial and the name on hover where a section has no glyph, and the way back keeps its chevron and name on hover', async () => {
    const page = await drawn(
      <Shell
        face="client"
        build={null}
        rail={CLIENT_RAIL}
        here="/clients/a/"
        title="Overview"
        dock={null}
        railCollapsed
        railWidth={224}
      >
        {null}
      </Shell>,
    );
    expect(shell(page).dataset['rail']).toBe('collapsed');
    // The way back is its own button, not one of the sections.
    const items = page.all('.rail__group .rail__item');
    expect(items).toHaveLength(2);
    for (const item of items) {
      const label = item.querySelector('.rail__label')?.textContent ?? '';
      expect(label).not.toBe('');
      // The name on hover, and still the item's accessible name.
      expect(item.getAttribute('title')).toBe(label);
      // None of these sections names a glyph, so each keeps its initial.
      const glyph = item.querySelector('.rail__glyph');
      expect(glyph?.getAttribute('aria-hidden')).toBe('true');
      expect(glyph?.textContent).toBe(label.slice(0, 1));
      expect(accessibleText(item)).toBe(label);
    }
    // The way back keeps its chevron for a glyph and its name on hover.
    const back = page.find('.rail__back');
    expect(back?.getAttribute('href')).toBe('/clients/');
    expect(back?.getAttribute('title')).toBe('Back to Clients');
    expect(back?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(back?.querySelector('.rail__label')?.textContent).toBe('Back to Clients');
    // The label is hidden visually in the strip, not removed, and nothing
    // scoped to the way back undoes the clip.
    expect(SHEET).toMatch(
      /\.shell\[data-rail='collapsed'\] \.rail__label\s*\{[^}]*clip-path: inset\(50%\)/u,
    );
    expect(SHEET).not.toMatch(/\.rail__back[^{]*\.rail__label\s*\{[^}]*clip-path:\s*none/u);
  });

  it('carries no hover title while the names are showing', async () => {
    const page = await at({ rail: { collapsed: false, width: 224 } });
    expect(page.all('.rail__item').every((item) => !item.hasAttribute('title'))).toBe(true);
  });
});

describe('MP-2-3 drag clamped 170 to 400', () => {
  it('holds the width at 400 dragged past it and at 170 dragged under it', async () => {
    const saved: RailPreference[] = [];
    const page = await at({ saved });
    await act(() => {
      grip(page).dispatchEvent(pointer('pointerdown', 224));
      grip(page).dispatchEvent(pointer('pointermove', 900));
    });
    expect(railWidth(page)).toBe('400px');
    await act(() => {
      grip(page).dispatchEvent(pointer('pointermove', 20));
      grip(page).dispatchEvent(pointer('pointerup', 20));
    });
    expect(railWidth(page)).toBe('170px');
    expect(saved).toEqual([{ collapsed: false, width: 170 }]);
  });

  it('holds a stored width outside the range, and refuses one that is not a number', async () => {
    expect(railWidth(await at({ rail: { collapsed: false, width: 9000 } }))).toBe('400px');
    expect(railWidth(await at({ rail: { collapsed: false, width: -5 } }))).toBe('170px');
    expect(railWidth(await at({ rail: { collapsed: false, width: Number.NaN } }))).toBe('224px');
    const odd = { collapsed: 'yes', width: '300' } as unknown as RailPreference;
    const page = await at({ rail: odd });
    expect(shell(page).dataset['rail']).toBe('expanded');
    expect(railWidth(page)).toBe('224px');
  });
});

describe('MP-2-3 live, saved on release', () => {
  it('moves with every pointer move and is kept once, when let go (DS-SIDE-D11 not copied)', async () => {
    const saved: RailPreference[] = [];
    const page = await at({ saved });
    await act(() => {
      grip(page).dispatchEvent(pointer('pointerdown', 224));
      grip(page).dispatchEvent(pointer('pointermove', 250));
    });
    expect(railWidth(page)).toBe('250px');
    // The drag suspends the grid's transition, so the rail does not trail the
    // cursor (DS-SIDE-D4 not copied).
    expect(Object.hasOwn(shell(page).dataset, 'railDragging')).toBe(true);
    await act(() => {
      grip(page).dispatchEvent(pointer('pointermove', 310));
    });
    expect(railWidth(page)).toBe('310px');
    expect(saved).toEqual([]);
    await act(() => {
      grip(page).dispatchEvent(pointer('pointerup', 320));
    });
    expect(railWidth(page)).toBe('320px');
    expect(Object.hasOwn(shell(page).dataset, 'railDragging')).toBe(false);
    expect(saved).toEqual([{ collapsed: false, width: 320 }]);
    expect(SHEET).toMatch(/\.shell\[data-rail-dragging\][^{]*\{[^}]*transition: none/u);
  });
});

describe('MP-2-3 pointer and keyboard: resize and reset', () => {
  it('is a focusable separator: the arrows resize, shift further, Home resets', async () => {
    const saved: RailPreference[] = [];
    const page = await at({ saved });
    const edge = grip(page);
    expect(edge.getAttribute('role')).toBe('separator');
    expect(edge.getAttribute('aria-orientation')).toBe('vertical');
    expect(edge.getAttribute('aria-label')).toBe('Menu width');
    expect(edge.getAttribute('tabindex')).toBe('0');
    expect(edge.getAttribute('aria-valuenow')).toBe('224');
    expect(edge.getAttribute('aria-valuemin')).toBe('170');
    expect(edge.getAttribute('aria-valuemax')).toBe('400');
    await key(edge, 'ArrowRight');
    await key(edge, 'ArrowRight', true);
    await key(edge, 'ArrowLeft');
    expect(railWidth(page)).toBe('288px');
    await key(edge, 'Home');
    expect(railWidth(page)).toBe('224px');
    expect(saved.map((each) => each.width)).toEqual([240, 304, 288, 224]);
  });

  it('has no grip in the strip: the fold button is the way back', async () => {
    const page = await at({ rail: { collapsed: true, width: 300 } });
    expect(page.find('.railgrip')).toBeNull();
  });
});

describe('MP-2-3 replayed before paint', () => {
  it('draws the rail as the person left it on the first render, with nothing animating', () => {
    const open = renderToStaticMarkup(app({ rail: { collapsed: false, width: 320 } }));
    expect(open).toMatch(/class="shell"[^>]*data-rail="expanded"/u);
    expect(open).toMatch(/--rail-w:320px/u);
    const folded = renderToStaticMarkup(app({ rail: { collapsed: true, width: 320 } }));
    expect(folded).toMatch(/class="shell"[^>]*data-rail="collapsed"/u);
    expect(folded).toMatch(/--rail-w:56px/u);
    // The grid transitions only once the shell is ready, after its first layout.
    expect(folded).not.toMatch(/data-dock-ready/u);
    expect(SHEET).not.toMatch(/\n\.shell\s*\{[^}]*transition:/u);
  });
});
