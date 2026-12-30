// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  Avatar,
  STAFF_PROFILES,
  TeamPanel,
  type StaffProfile,
} from '../../packages/ui/src/index.ts';
import { mount } from './mount.tsx';
import { ME, props, THREADS } from './team-fixture.tsx';
import { CommentThread } from '../../apps/web/src/screens/task/Thread.tsx';
import { comment } from '../web/conversation-support.tsx';

const remy = {
  personId: 'p-remy',
  actorId: 'actor-remy',
  name: 'Remy Hale',
  pronunciation: 'REM-ee',
  about: 'I work on the photo desk.',
  email: 'hidden@example.test',
  photo: 'data:image/jpeg;base64,AAAA',
  timeZone: 'Australia/Brisbane',
  presence: 'offline' as const,
};
function directory(children: ReactNode, profiles: readonly StaffProfile[] = [remy]) {
  const value = {
    you: ME,
    people: new Map(profiles.map((profile) => [profile.personId, profile])),
    byActor: new Map(profiles.map((profile) => [profile.actorId, profile])),
    refresh: vi.fn(),
  };
  return <STAFF_PROFILES.Provider value={value}>{children}</STAFF_PROFILES.Provider>;
}
function stubDialog(): void {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}

/** The open dialog takes a refreshed profile in place, and Escape returns focus to its opener. */
async function followsRefreshes(
  page: Awaited<ReturnType<typeof mount>>,
  panel: ReactNode,
  dialog: Element | null,
  opener: HTMLElement,
): Promise<void> {
  await page.render(directory(panel, [{ ...remy, presence: 'away' }]));
  expect(dialog?.textContent).toContain('Away');
  expect(dialog?.querySelector('[aria-label="Remy Hale, Away"]')).not.toBeNull();
  expect(page.find('[data-person="p-remy"] .tmc__away')).toBeNull();
  await page.render(
    directory(panel, [
      { ...remy, presence: 'online', photo: null, timeZone: null, about: '', pronunciation: '' },
    ]),
  );
  expect(dialog?.textContent).toContain('Online');
  expect(dialog?.textContent).toContain('RH');
  expect(dialog?.textContent).not.toMatch(/About me|local time|REM-ee/u);
  await act(() => {
    dialog?.dispatchEvent(new Event('cancel', { cancelable: true }));
  });
  expect(page.find('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
}

afterEach(() => {
  vi.useRealTimers();
});

it('uses staff IDs for photos and connection status, never a matching name or a client avatar', async () => {
  const avatars = (
    <>
      <Avatar name={remy.name} />
      <Avatar name={remy.name} personId="another-remy" />
      <Avatar name={remy.name} kind="client" personId={remy.personId} />
      <Avatar name={remy.name} personId={remy.actorId} />
      <Avatar name={remy.name} personId={remy.personId} />
      <Avatar name={remy.name} actorId={remy.actorId} />
    </>
  );
  const page = await mount(directory(avatars));
  expect(page.all('img').map((image) => image.getAttribute('src'))).toEqual([
    remy.photo,
    remy.photo,
  ]);
  expect(page.all('[aria-label="Remy Hale, Offline"]')).toHaveLength(2);
  await page.render(directory(avatars, [{ ...remy, presence: 'online', photo: null }]));
  expect(page.all('img')).toHaveLength(0);
  expect(page.all('[aria-label="Remy Hale, Online"]').map((one) => one.textContent)).toEqual([
    'RH',
    'RH',
  ]);
  await page.render(avatars);
  expect(page.all('[aria-label="Remy Hale, Online"]')).toHaveLength(0);
});

it('withholds connection status where no live source reports it, never showing Offline', async () => {
  stubDialog();
  const { presence: _withheld, ...unknown } = remy;
  const page = await mount(
    directory(
      <>
        <Avatar name={remy.name} personId={remy.personId} />
        <TeamPanel {...props()} />
      </>,
      [unknown],
    ),
  );
  expect(page.all('[aria-label="Remy Hale"]').length).toBeGreaterThan(0);
  expect(page.all('.av > .snode')).toHaveLength(0);
  await page.click('[aria-label="View profile for Remy Hale"]');
  const dialog = page.find('dialog[open]');
  expect(dialog?.textContent).toContain(remy.about);
  expect(dialog?.textContent).not.toMatch(/Offline|Online|Away/u);
});

it('opens the teammate profile without reading messages or navigating and updates it in place', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-03T02:34:55Z'));
  stubDialog();
  const team = props();
  const panel = <TeamPanel {...team} />;
  const page = await mount(directory(panel));
  const profileButton = '[aria-label="View profile for Remy Hale"]';
  const opener = page.host.querySelector(profileButton) as HTMLElement;
  expect(opener?.textContent).toBe('View profile');
  opener.focus();
  await page.click(profileButton);
  const dialog = page.find('dialog[open]');
  expect(dialog?.textContent).toContain(remy.name);
  expect(dialog?.textContent).toContain(remy.pronunciation);
  expect(dialog?.textContent).toContain(remy.about);
  expect(dialog?.textContent).not.toContain(remy.email);
  expect(dialog?.textContent).toContain('Offline');
  expect(dialog?.textContent).toContain('12:34');
  expect(dialog?.querySelector('img')?.getAttribute('src')).toBe(remy.photo);
  expect(dialog?.querySelector('input, textarea, [contenteditable]')).toBeNull();
  expect(team.calls.work).toEqual([]);
  expect(team.calls.marks).toEqual([]);
  await act(() => {
    vi.advanceTimersByTime(5000);
  });
  expect(dialog?.textContent).toContain('12:35');
  await followsRefreshes(page, panel, dialog, opener);
  await page.click(profileButton);
  await page.render(directory(panel, []));
  expect(page.find('dialog')).toBeNull();
  expect(page.host.querySelector(profileButton)).toBeNull();
});

it('shows a staff photo on the team message and their named task comment only', async () => {
  const note = comment('note', 'internal', '2026-12-15T04:00:00Z');
  const page = await mount(
    directory(
      <>
        <TeamPanel {...props({ threads: THREADS })} />
        <CommentThread
          comments={[
            { ...note, authorName: remy.name, author: remy.actorId },
            { ...note, id: 'hidden', author: remy.actorId },
            { ...note, id: 'guest', authorName: remy.name, author: 'other' },
          ]}
          empty="No comments"
          actions={{
            onReply: vi.fn(),
            onEdit: vi.fn(),
            onDelete: vi.fn(),
            editing: null,
            onEditing: vi.fn(),
            people: vi.fn() as never,
            busy: false,
          }}
        />
      </>,
    ),
  );
  expect(page.find('[data-message="r1"] img')?.getAttribute('src')).toBe(remy.photo);
  expect(page.find('[data-message="r2"] img')).toBeNull();
  expect(page.find('[data-comment-id="note"] img')?.getAttribute('src')).toBe(remy.photo);
  expect(page.find('[data-comment-id="hidden"] img')).toBeNull();
  expect(page.find('[data-comment-id="guest"] img')).toBeNull();
});
