// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596: a page come back to opens where it was left; a page not seen before
// opens at the top. A move inside one page (its query or fragment) leaves the
// scroll alone, and positions are the grant's: a new grant key starts at the top.

// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { useKeptScroll, type Scroller } from '../../apps/web/src/shell/kept-scroll.ts';
import { mount, type Mounted } from './mount.tsx';

/** A page that scrolls: its height grows when the test says the content has arrived. */
function page() {
  const frames: (() => void)[] = [];
  const at = { y: 0, height: 5000 };
  const listeners = new Set<() => void>();
  const scroller: Scroller = {
    y: () => at.y,
    room: () => at.height,
    to: (y) => {
      at.y = Math.min(y, at.height);
    },
    frame: (run) => {
      frames.push(run);
      return () => {
        const index = frames.indexOf(run);
        if (index >= 0) frames.splice(index, 1);
      };
    },
    onScroll: (run) => {
      listeners.add(run);
      return () => listeners.delete(run);
    },
  };
  return {
    at,
    scroller,
    /** The person scrolls to `y`. */
    scroll: (y: number) => {
      at.y = y;
      for (const run of listeners) run();
    },
    /** Run the frames waiting, as the browser does before its next paint. */
    tick: () => {
      for (const run of frames.splice(0)) run();
    },
  };
}

function Probe(props: { path: string; grantKey: string; scroller: Scroller }): ReactElement {
  useKeptScroll(props.path, props.grantKey, props.scroller);
  return <p>{props.path}</p>;
}

const views: Mounted[] = [];
afterEach(async () => {
  await Promise.all(views.splice(0).map((view) => view.unmount()));
});

async function open(tab: ReturnType<typeof page>, path: string, grantKey = 'alpha:ada:0') {
  const view = await mount(<Probe path={path} grantKey={grantKey} scroller={tab.scroller} />);
  views.push(view);
  return async (to: string, key = grantKey) => {
    await view.render(<Probe path={to} grantKey={key} scroller={tab.scroller} />);
  };
}

it('a page come back to opens where it was left, and a new one at the top', async () => {
  const tab = page();
  const go = await open(tab, '/projects/');
  tab.scroll(600);
  await go('/inbox/');
  expect(tab.at.y).toBe(0);
  tab.scroll(120);
  await go('/projects/');
  expect(tab.at.y).toBe(600);
  await go('/inbox/');
  expect(tab.at.y).toBe(120);
});

it('a page still drawing is scrolled once it is tall enough', async () => {
  const tab = page();
  const go = await open(tab, '/projects/');
  tab.scroll(600);
  await go('/inbox/');
  tab.at.height = 100;
  await go('/projects/');
  expect(tab.at.y).toBe(100);
  tab.at.height = 5000;
  tab.tick();
  expect(tab.at.y).toBe(600);
});

it('a person who scrolls while it draws keeps their own place', async () => {
  const tab = page();
  const go = await open(tab, '/projects/');
  tab.scroll(600);
  await go('/inbox/');
  tab.at.height = 100;
  await go('/projects/');
  tab.scroll(40);
  tab.at.height = 5000;
  tab.tick();
  expect(tab.at.y).toBe(40);
});

it('a move inside the page (its query or fragment) leaves the scroll alone', async () => {
  const tab = page();
  const go = await open(tab, '/clients/');
  tab.scroll(900);
  await go('/clients/?client=c-1');
  expect(tab.at.y).toBe(900);
  await go('/clients/?client=c-1#notes');
  expect(tab.at.y).toBe(900);
});

it('a new grant key starts every page at the top', async () => {
  const tab = page();
  const go = await open(tab, '/projects/');
  tab.scroll(600);
  await go('/inbox/');
  await go('/sign-in', 'anonymous');
  await go('/projects/', 'alpha:mia:1');
  expect(tab.at.y).toBe(0);
});

it('S2607-4: a new grant key at the same path starts at the top', async () => {
  const tab = page();
  const go = await open(tab, '/projects/');
  tab.scroll(600);
  await go('/projects/', 'bravo:ada:1');
  expect(tab.at.y).toBe(0);
});
