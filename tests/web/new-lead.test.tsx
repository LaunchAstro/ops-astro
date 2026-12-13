// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { Leads } from '../../apps/web/src/screens/clients/Leads.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';

const made = () => json({ recordId: 'new-lead', revision: 2, detail: { clientId: 'new-lead' } });

it('New lead sends one atomic intent and opens its new card after the server answers', async () => {
  const sent: Record<string, unknown>[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return Promise.resolve(made());
    },
  });
  const onCreated = vi.fn();
  const page = await mount(
    <Leads rows={[]} client={client} grantKey="alpha:ada" onOpen={vi.fn()} onCreated={onCreated} />,
  );
  await page.click('.leads__action button');
  await page.type('[aria-label="New lead\'s name"]', '  New Clinic  ');
  await page.click('.leads__new button[type="submit"]');
  await settle();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ name: 'New Clinic', lifecycle: 'Lead' });
  expect(onCreated).toHaveBeenCalledWith('new-lead');
});

it('a lost creation answer keeps the operation id when retried after editing the name and back', async () => {
  const sent: Record<string, unknown>[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      if (sent.length === 1) return Promise.reject(new TypeError('answer lost'));
      return Promise.resolve(made());
    },
  });
  const onCreated = vi.fn();
  const page = await mount(
    <Leads rows={[]} client={client} grantKey="alpha:ada" onOpen={vi.fn()} onCreated={onCreated} />,
  );
  await page.click('.leads__action button');
  await page.type('[aria-label="New lead\'s name"]', 'New Clinic');
  await page.click('.leads__new button[type="submit"]');
  await settle();
  expect(onCreated).not.toHaveBeenCalled();
  await page.type('[aria-label="New lead\'s name"]', 'Other Clinic');
  await page.type('[aria-label="New lead\'s name"]', 'New Clinic');
  await page.click('.leads__new button[type="submit"]');
  await settle();
  expect(sent[1]?.['operationId']).toBe(sent[0]?.['operationId']);
  expect(onCreated).toHaveBeenCalledOnce();
});

it('a creation answer arriving after a business switch cannot open the old business card', async () => {
  let answer: ((response: Response) => void) | undefined;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
  });
  const onCreated = vi.fn();
  const page = await mount(
    <Leads rows={[]} client={client} grantKey="alpha:ada" onOpen={vi.fn()} onCreated={onCreated} />,
  );
  await page.click('.leads__action button');
  await page.type('[aria-label="New lead\'s name"]', 'New Clinic');
  await page.click('.leads__new button[type="submit"]');
  await page.render(
    <Leads rows={[]} client={client} grantKey="bravo:bea" onOpen={vi.fn()} onCreated={onCreated} />,
  );
  answer?.(made());
  await settle();
  expect(onCreated).not.toHaveBeenCalled();
  expect(page.find('.leads__new')).toBeNull();
});
