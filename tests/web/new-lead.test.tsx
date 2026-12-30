// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { ClientPages } from '../../apps/web/src/screens/clients/ClientPages.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import { held } from './work-log-stand-in.tsx';

const created = { recordId: 'new-lead', revision: 2, detail: { clientId: 'other-id' } };
const toggle = '.leads__action > button[type="button"]';
const field = '[aria-label="New lead\'s name"]';
const submit = '.leads__new button[type="submit"]';
const cancel = '.leads__new button[type="button"]';

async function board(reply?: (attempt: number) => Promise<Response>) {
  const answer = held();
  const sent: Record<string, unknown>[] = [];
  const openClient = vi.fn();
  const read = vi.fn(() => Promise.resolve(json({ ok: true, clients: [] })));
  const clientFor = (businessKey: string) =>
    new OperationsClient({
      origin: '',
      businessKey,
      signedIn: true,
      fetch: (url, init) => {
        if (String(url).endsWith('/client/board')) return read();
        if (!String(url).endsWith('/client/create')) throw new Error(String(url));
        sent.push(JSON.parse(String(init?.body)));
        return reply?.(sent.length) ?? answer.response;
      },
    });
  let navigate: ((address: string) => void) | undefined;
  function Page({ client }: { client: OperationsClient }) {
    const [address, setAddress] = useState('/clients/leads/');
    navigate = setAddress;
    return (
      <ClientPages
        client={client}
        grantKey={client.businessKey}
        address={address}
        openClient={openClient}
      />
    );
  }
  const page = await mount(<Page client={clientFor('alpha')} />);
  await page.click(toggle);
  const form = page.host.querySelector<HTMLFormElement>('.leads__new')!;
  read.mockClear();
  const finish = () => act(() => answer.release(created));
  const switchBusiness = () => page.render(<Page client={clientFor('bravo')} />);
  // The section's tab row is the frame's: a tab is its address.
  const go = (address: string) => act(() => navigate?.(address));
  return { page, form, sent, read, openClient, finish, switchBusiness, go };
}

it('two lead submissions in the same turn send one request and open one card', async () => {
  const { page, form, sent, openClient, finish } = await board();
  await page.type(field, 'New Clinic');
  await act(() => {
    form.requestSubmit();
    form.requestSubmit();
  });
  expect(sent).toHaveLength(1);
  expect(openClient).not.toHaveBeenCalled();
  await finish();
  expect(openClient).toHaveBeenCalledExactlyOnceWith('new-lead');
});

it('a lead saved after switching to Clients refreshes Leads without opening a card', async () => {
  const { page, form, read, openClient, finish, go } = await board();
  await page.type(field, 'New Clinic');
  await act(() => form.requestSubmit());
  await go('/clients/');
  expect(page.find('[data-client-board]')?.closest('[hidden]')).toBeNull();
  expect(read).not.toHaveBeenCalled();
  await finish();
  expect(read).toHaveBeenCalledOnce();
  expect(openClient).not.toHaveBeenCalled();
  await go('/clients/leads/');
  expect(page.find('.leads__new')).toBeNull();
});

it('a save still refreshes Leads if Cancel closes the form in the same turn', async () => {
  const { page, form, read, openClient, finish } = await board();
  await page.type(field, 'New Clinic');
  const close = page.host.querySelector<HTMLButtonElement>(cancel)!;
  await act(() => {
    form.requestSubmit();
    close.click();
  });
  expect(page.find('.leads__new')).toBeNull();
  await finish();
  expect(read).toHaveBeenCalledOnce();
  expect(openClient).not.toHaveBeenCalled();
  await page.click(toggle);
  expect(page.host.querySelector<HTMLInputElement>(field)?.value).toBe('');
});

it('Cancel keeps the draft and only Create lead sends it and opens the saved record', async () => {
  const { page, sent, read, openClient, finish } = await board();
  expect(document.activeElement).toBe(page.host.querySelector(field));
  expect(page.host.querySelector<HTMLButtonElement>(submit)?.disabled).toBe(true);
  await page.type(field, '  New Clinic  ');
  expect(page.host.querySelector(cancel)?.textContent).toBe('Cancel');
  await page.click(cancel);
  expect(sent).toEqual([]);
  expect(page.host.querySelector(toggle)?.textContent).toBe('New lead');
  await page.click(toggle);
  expect(page.host.querySelector<HTMLInputElement>(field)?.value).toBe('  New Clinic  ');
  const button = page.host.querySelector<HTMLButtonElement>(submit)!;
  expect(button.textContent).toBe('Create lead');
  await page.click(submit);
  expect(sent).toEqual([
    { name: 'New Clinic', lifecycle: 'Lead', operationId: expect.any(String) },
  ]);
  expect(button.textContent).toBe('Creating…');
  expect(page.all('.leads__new :disabled')).toHaveLength(3);
  expect(openClient).not.toHaveBeenCalled();
  await finish();
  expect(read).toHaveBeenCalledOnce();
  expect(openClient).toHaveBeenCalledExactlyOnceWith('new-lead');
  expect(page.find('.leads__new')).toBeNull();
  await page.click(toggle);
  expect(page.host.querySelector<HTMLInputElement>(field)?.value).toBe('');
});

it('a lost creation answer keeps the operation id when retried after editing the name and back', async () => {
  const { page, sent, openClient } = await board((attempt) =>
    attempt < 3 ? Promise.reject(new TypeError('answer lost')) : Promise.resolve(json(created)),
  );
  await page.type(field, 'New Clinic');
  await page.click(submit);
  expect(openClient).not.toHaveBeenCalled();
  await page.type(field, 'Other Clinic');
  await page.click(submit);
  await page.click(cancel);
  await page.click(toggle);
  await page.type(field, '  New Clinic ');
  await page.click(submit);
  expect(sent).toHaveLength(3);
  expect(sent[1]?.['operationId']).not.toBe(sent[0]?.['operationId']);
  expect(sent[2]).toEqual(sent[0]);
  expect(openClient).toHaveBeenCalledOnce();
});

it('a creation answer arriving after a business switch cannot open the old business card', async () => {
  const { page, read, openClient, finish, switchBusiness } = await board();
  await page.type(field, 'New Clinic');
  await page.click(submit);
  await switchBusiness();
  read.mockClear();
  await finish();
  expect(read).not.toHaveBeenCalled();
  expect(openClient).not.toHaveBeenCalled();
  expect(page.find('.leads__new')).toBeNull();
});

const RETRY = '.readstate[data-outcome="unavailable"] button';
type Board = Awaited<ReturnType<typeof board>>;

/** The page back online reads the board again; `status` is what that read answers. */
async function readAgain({ page, read }: Board, status: number): Promise<void> {
  read.mockImplementation(() =>
    Promise.resolve(
      status === 200 ? json({ ok: true, clients: [] }) : new Response('{}', { status }),
    ),
  );
  await act(async () => {
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
  });
  await settle();
  expect(page.all(RETRY).length === 0, 'setup: the failure notice shows as the read answered').toBe(
    status === 200,
  );
}

const nameIn = ({ page }: Board) => page.host.querySelector<HTMLInputElement>(field)?.value;

it('a typed name is still there after a failed background read and a good Try again', async () => {
  const at = await board();
  await at.page.type(field, 'New Clinic');
  await readAgain(at, 503);
  expect(at.page.find('.leads__new')).toBeNull();
  at.read.mockImplementation(() => Promise.resolve(json({ ok: true, clients: [] })));
  await at.page.click(RETRY);
  await settle();
  expect(nameIn(at)).toBe('New Clinic');
  expect(at.sent).toEqual([]);
});

it('a create whose answer was lost keeps its operation id through a failed read', async () => {
  const at = await board((attempt) =>
    attempt === 1 ? Promise.reject(new TypeError('answer lost')) : Promise.resolve(json(created)),
  );
  await at.page.type(field, 'New Clinic');
  await at.page.click(submit);
  await readAgain(at, 503);
  await readAgain(at, 200);
  expect(at.sent).toHaveLength(1);
  await at.page.click(submit);
  expect(at.sent).toHaveLength(2);
  expect(at.sent[1]).toEqual(at.sent[0]);
  expect(at.openClient).toHaveBeenCalledExactlyOnceWith('new-lead');
});

it('a create that lands while the failure notice shows reads the list and opens no card', async () => {
  const at = await board();
  await at.page.type(field, 'New Clinic');
  await at.page.click(submit);
  await readAgain(at, 503);
  at.read.mockClear();
  at.read.mockImplementation(() => Promise.resolve(json({ ok: true, clients: [] })));
  await at.finish();
  await settle();
  expect(at.read).toHaveBeenCalledOnce();
  expect(at.openClient).not.toHaveBeenCalled();
  expect(at.page.find('.leads__new')).toBeNull();
  await at.page.click(toggle);
  expect(nameIn(at)).toBe('');
});

it('a business switch while the failure notice shows drops the typed name', async () => {
  const at = await board();
  await at.page.type(field, 'New Clinic');
  await readAgain(at, 503);
  at.read.mockImplementation(() => Promise.resolve(json({ ok: true, clients: [] })));
  await at.switchBusiness();
  await settle();
  expect(at.page.find('.leads__new')).toBeNull();
  await at.page.click(toggle);
  expect(nameIn(at)).toBe('');
});

it('the form drawn again by a background read leaves the caret where the person is typing', async () => {
  const at = await board();
  await at.page.type(field, 'New Clinic');
  await readAgain(at, 503);
  const elsewhere = document.createElement('input');
  document.body.append(elsewhere);
  elsewhere.focus();
  await readAgain(at, 200);
  expect(nameIn(at)).toBe('New Clinic');
  expect(document.activeElement).toBe(elsewhere);
  elsewhere.remove();
});
