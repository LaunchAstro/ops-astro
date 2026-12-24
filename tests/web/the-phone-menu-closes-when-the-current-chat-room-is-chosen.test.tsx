// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The narrow drawer with the real Chat rail inside the shared shell. The app
// closes the drawer when the address changes; choosing the Chat room already
// open changes no address, so the shell itself shuts the drawer for a link
// followed from it. Focus returns to the menu button and the page takes
// input again. A different room, Browse channels, the standard current item
// and a click from the keyboard all close it; a modified click keeps the
// browser's own way and leaves the drawer as it was.

import { act, useEffect, useState, type ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChatShell } from '../../apps/web/src/screens/team/chat-shell.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { DIRECT, GROUP, server } from '../surfaces/team-chat-stand-in.ts';

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});

const ROOM = (id: string): string => `/chat?conversation=${id}`;

/** The drawer's state as the shell marks it: `open`, or undefined while closed. */
const navOf = (m: Mounted): string | undefined =>
  (m.host.querySelector('.shell') as HTMLElement | null)?.dataset['nav'];

const tick = async () => {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};

async function ready(m: Mounted, selector: string, deadline = Date.now() + 1000): Promise<void> {
  await tick();
  if (m.host.querySelector(selector) === null && Date.now() < deadline)
    return ready(m, selector, deadline);
  expect(m.host.querySelector(selector)).not.toBeNull();
}

/** The app's half, as `App.tsx` holds it: the drawer's state, closed by any change of address. */
function Harness(props: { readonly start: string; readonly seen: string[] }): ReactElement {
  const [here, setHere] = useState(props.start);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setOpen(false);
  }, [here]);
  const s = useState(() => server())[0];
  return (
    <ChatShell
      reader={{ client: s.client, grantKey: 'alpha:me' }}
      face="agency"
      rail={[{ id: 'agency:chat', label: 'Chat', href: '/chat', lit: true }]}
      here={here}
      title="Chat"
      dock={null}
      nav={{ open, onToggle: setOpen }}
      onNavigate={(href) => {
        props.seen.push(href);
        setHere(href);
      }}
    >
      <textarea className="page-input" aria-label="Message" />
    </ChatShell>
  );
}

async function openDrawer(start: string): Promise<{ m: Mounted; seen: string[] }> {
  const seen: string[] = [];
  const m = await mount(<Harness start={start} seen={seen} />);
  await ready(m, '.chat-rail a[href*="conversation="]');
  await m.click('.topbar .navtoggle');
  expect(navOf(m), 'setup: the drawer is open').toBe('open');
  return { m, seen };
}

/** A click on `selector` inside the drawer: `detail` 0 is the one a key press makes. */
async function choose(m: Mounted, selector: string, init: MouseEventInit = {}): Promise<void> {
  const target = m.host.querySelector(selector);
  expect(target, selector).not.toBeNull();
  await act(() => {
    target?.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }),
    );
  });
}

function expectClosed(m: Mounted): void {
  expect(navOf(m)).toBeUndefined();
  expect(document.activeElement).toBe(m.find('.topbar .navtoggle'));
  expect(m.find('.main')?.hasAttribute('inert') ?? false).toBe(false);
}

it.each([
  ['a tap', { detail: 1 }],
  ['the keyboard', { detail: 0 }],
] as const)('choosing the room already open by %s closes the menu', async (_how, init) => {
  const { m, seen } = await openDrawer(ROOM(GROUP));
  await choose(m, `.rail a[href="${ROOM(GROUP)}"]`, init);
  expect(seen).toEqual([ROOM(GROUP)]);
  expectClosed(m);
  await m.unmount();
});

it('choosing another room closes the menu and goes there', async () => {
  const { m, seen } = await openDrawer(ROOM(GROUP));
  await choose(m, `.rail a[href="${ROOM(DIRECT)}"]`);
  expect(seen).toEqual([ROOM(DIRECT)]);
  expectClosed(m);
  await m.unmount();
});

it('Browse channels closes the menu, from its own address too', async () => {
  const { m, seen } = await openDrawer('/chat?browse=channels');
  await choose(m, '.rail a[href="/chat?browse=channels"]');
  expect(seen).toEqual(['/chat?browse=channels']);
  expectClosed(m);
  await m.unmount();
});

it('the standard current item still closes the menu', async () => {
  const { m } = await openDrawer('/chat');
  await choose(m, '.rail .rail__item[href="/chat"]');
  expectClosed(m);
  await m.unmount();
});

it('a modified click keeps the browser default and leaves the menu open', async () => {
  const { m, seen } = await openDrawer(ROOM(GROUP));
  await choose(m, `.rail a[href="${ROOM(DIRECT)}"]`, { ctrlKey: true });
  expect(seen).toEqual([]);
  expect(navOf(m)).toBe('open');
  await m.unmount();
});
