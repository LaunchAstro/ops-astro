// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ClientPages } from '../../apps/web/src/screens/clients/ClientPages.tsx';
import { hostedStandIn, realtimeOn } from '../support/hosted-stand-in.ts';
import { mount } from '../surfaces/mount.tsx';
import { LEAD_ROWS } from '../visual/made-up-leads.ts';
import { held } from './work-log-stand-in.tsx';

const BOARD = '/api/b/alpha/client/board';
const draft = '.leads__new input';

function book(live: boolean) {
  const realtime = realtimeOn();
  const first = held();
  const calls: string[] = [];
  let clients = LEAD_ROWS;
  const hosted = hostedStandIn(
    (url) => {
      calls.push(new URL(String(url)).pathname);
      if (calls.length === 1) return first.response;
      return Promise.resolve(Response.json({ ok: true, clients }));
    },
    live ? realtime.fake : undefined,
  );
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: hosted.fetch,
  });
  const screen = (address: string) => (
    <ClientPages client={client} grantKey="alpha:ada" address={address} openClient={vi.fn()} />
  );
  return {
    realtime,
    hosted,
    screen,
    calls,
    start: () => act(() => first.release({ ok: true, clients: [] })),
    convert: () => {
      clients = LEAD_ROWS.map((row) => Object.assign({}, row, { lifecycle: 'Active' }));
    },
  };
}

it('Leads follows the authorised board once and moves converted leads to Clients without losing a draft', async () => {
  const { realtime, hosted, screen, calls, start, convert } = book(true);
  const page = await mount(screen('/clients/leads/'));
  try {
    await hosted.joined();
    expect(realtime.fake.joins).toHaveLength(0);
    await start();
    await hosted.joined();
    expect(realtime.fake.joins.map((join) => join.topic)).toEqual([
      expect.stringMatching(/:clients$/u),
    ]);
    expect(calls).toEqual([BOARD, BOARD]);
    expect(page.find('.leads__name')?.textContent).toBe('Fresh Clinic');
    await page.click('.leads__action > button');
    await page.type(draft, 'Local lead');
    const field = page.host.querySelector<HTMLInputElement>(draft);
    await hosted.changed('services');
    expect(calls).toHaveLength(2);
    convert();
    await hosted.changed('clients');
    expect(calls).toEqual([BOARD, BOARD, BOARD]);
    expect(page.find('.leads__name')).toBeNull();
    expect(page.host.querySelector(draft)).toBe(field);
    expect(field?.value).toBe('Local lead');
    await page.render(screen('/clients/'));
    expect(page.find('.clientboard__name')?.textContent).toBe('Fresh Clinic');
    expect(realtime.fake.sockets.size).toBe(1);
    await page.render(<p>Left the page</p>);
    await hosted.changed('clients');
    expect(calls).toHaveLength(3);
  } finally {
    await page.unmount();
    realtime.stop();
  }
});

it('Clients still rereads just its board on the shared floor without Realtime', async () => {
  const { realtime, hosted, screen, calls, start, convert } = book(false);
  const page = await mount(screen('/clients/'));
  try {
    await start();
    await hosted.joined();
    expect(page.find('.clientboard__name')).toBeNull();
    const before = calls.length;
    convert();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(calls.slice(before)).toEqual([BOARD]);
    expect(page.find('.clientboard__name')?.textContent).toBe('Fresh Clinic');
    expect(realtime.fake.joins).toHaveLength(0);
  } finally {
    await page.unmount();
    realtime.stop();
  }
});
