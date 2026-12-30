// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The reference files on a client's record while their list reads again (#3931). A download
// pressed just before a read that fails still arrives, or the person is told which file did not;
// one pressed before the page is left, the access is taken away or another person signs in does
// neither. The list's error and Try again stay drawn while it is tried again, and a refused list
// is not asked for again.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  buttonNamed,
  delay,
  list,
  offline,
  press,
  reference,
  refusal,
  world,
} from './client-references-screen-world.ts';
import type { ReferencesApi } from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { ReferencesSection } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { mount, settle } from '../surfaces/mount.tsx';

type Listed = Awaited<ReturnType<ReferencesApi['list']>>;
const signed = {
  ok: true,
  value: {
    referenceId: reference.referenceId,
    method: 'GET',
    url: 'https://store.test/made-up-example.pdf',
    expiresAt: '2099-01-01T00:00:00Z',
  },
} as const;
const refused = { ...refusal, code: 'SCOPE_NOT_GRANTED' } as const;
const arrived = vi.fn();
beforeEach(() => {
  arrived.mockReset();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(
    this: HTMLAnchorElement,
  ) {
    arrived(this.download);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** The section over one ready file; `read` is the background read as the tab makes it. */
async function section(first: Listed = list(reference)) {
  const { api, props } = world(false);
  vi.mocked(api.list).mockResolvedValue(first);
  const { client, clientId, grantKey } = props;
  const page = await mount(<ReferencesSection {...{ client, clientId, grantKey }} />);
  await settle();
  const read = async (next: Listed | Promise<Listed>): Promise<void> => {
    vi.mocked(api.list).mockReturnValue(Promise.resolve(next));
    await act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await settle();
  };
  return { api, page, read };
}

it('a download pressed before a failed read arrives', async () => {
  const { api, page, read } = await section();
  const link = delay(signed);
  vi.mocked(api.signRead).mockReturnValueOnce(link.reply);
  await press(page, 'Download');
  await read(offline);
  expect(buttonNamed(page, 'Download'), 'setup: the file is off the page').toBeUndefined();
  await link.send();
  await settle();
  expect(arrived.mock.calls).toEqual([[reference.originalName]]);
});

it('a download that does not arrive while the files are away is named until the next press', async () => {
  const { api, page, read } = await section();
  const link = delay(offline);
  vi.mocked(api.signRead).mockReturnValueOnce(link.reply);
  await press(page, 'Download');
  await read(offline);
  await link.send();
  await settle();
  expect(arrived).not.toHaveBeenCalled();
  expect(page.text()).toContain(`${reference.originalName} did not arrive.`);
  await read(list(reference));
  expect(page.text()).toContain(`${reference.originalName} did not arrive.`);
  vi.mocked(api.signRead).mockResolvedValueOnce(signed);
  await press(page, 'Download');
  await settle();
  expect(arrived).toHaveBeenCalledOnce();
  expect(page.text()).not.toContain('did not arrive');
});

it.each(['the page is left', 'the access is taken away', 'another person signs in'])(
  'a download pressed before %s neither arrives nor is named',
  async (what) => {
    const { api, page, read } = await section();
    const link = delay(signed);
    vi.mocked(api.signRead).mockReturnValueOnce(link.reply);
    await press(page, 'Download');
    if (what === 'the page is left') await page.unmount();
    else if (what === 'the access is taken away') await read(refused);
    else
      new SessionStore(null).set({ businessKey: 'alpha', email: 'noah@alpha.local', portal: null });
    await link.send();
    await settle();
    expect(arrived).not.toHaveBeenCalled();
    expect(page.text()).not.toContain('did not arrive');
  },
);

it('the error and Try again stay drawn while the list is tried again', async () => {
  const { page, read } = await section(offline);
  expect(buttonNamed(page, 'Try again')).toBeDefined();
  await read(new Promise<never>(() => {}));
  expect(buttonNamed(page, 'Try again')).toBeDefined();
});

it('a refused list is not asked for again, and one too busy is', async () => {
  const { api, page, read } = await section(refused);
  await read(list(reference));
  expect(api.list).toHaveBeenCalledOnce();
  expect(page.text()).toBe('');
  const busy = await section({ ...refusal, code: 'QUOTA_EXCEEDED' });
  await busy.read(list(reference));
  expect(busy.page.text()).toContain(reference.originalName);
});
