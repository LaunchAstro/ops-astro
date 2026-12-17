// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { ClientPages } from '../../apps/web/src/screens/clients/ClientPages.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount } from '../surfaces/mount.tsx';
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
