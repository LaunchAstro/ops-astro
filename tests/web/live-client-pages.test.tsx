// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createApi } from '../../apps/api/app.ts';
import { FLOOR_MS, hubOf } from '../../apps/web/src/data/live.ts';
import { tabRollupFloor } from '../../apps/web/src/data/rollup-floor.ts';
import { useRead } from '../../apps/web/src/data/use-read.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ClientPages } from '../../apps/web/src/screens/clients/ClientPages.tsx';
import {
  PageFreshnessProvider,
  StripFreshness,
  useFreshOnPage,
} from '../../apps/web/src/views/freshness.tsx';
import { HOSTED_TIMERS } from '../support/hosted-live.ts';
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

it.each(['/clients/leads', '/clients/leads/', '/clients/#leads'])(
  '%s opens Leads, and the Clients board stays hidden',
  async (address) => {
    const { realtime, hosted, screen, start } = book(true);
    const page = await mount(screen('/clients/'));
    try {
      await start();
      await hosted.joined();
      expect(page.find('[data-client-board]')?.closest('[hidden]')).toBeNull();
      await page.render(screen(address));
      expect(page.find('[data-client-board]')?.closest('[hidden]')).not.toBeNull();
      expect(page.find('.leads__name')?.textContent).toBe('Fresh Clinic');
      expect(page.find('.leads__name')?.closest('[hidden]')).toBeNull();
    } finally {
      await page.unmount();
      realtime.stop();
    }
  },
);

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

const unexpected = () => Promise.reject(new Error('unexpected call'));

async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The real live route of a deployment with the SSE stream and no Realtime mint. */
function sseOnlyApi() {
  return createApi({
    database: { withBusiness: unexpected } as never,
    verify: () => Promise.resolve({ provider: 'test', subject: 'ada' }),
    resolveBusiness: () => Promise.resolve('business-alpha'),
    executeRead: unexpected as never,
    executeCommand: unexpected as never,
    // A join naming only read domains subscribes to nothing and asks about no record.
    live: { topics: {} as never, admit: unexpected as never },
  });
}

/** A page following only `clients`, wired as `ClientPages` is, with the header's marker. */
function FollowsClients({ client }: { readonly client: OperationsClient }): ReactElement {
  const hub = hubOf(client);
  const { state } = useRead<unknown>({
    grantKey: 'alpha:ada',
    run: async () => await client.read('client.board', {}),
    deps: [client],
    live: { hub, topic: () => 'clients', floor: false },
    rollup: tabRollupFloor(),
  });
  useFreshOnPage(state, hub);
  return <StripFreshness />;
}

it('a tab whose every topic the SSE-only route closes never reads Reconnecting and keeps its floor', async () => {
  vi.useFakeTimers(HOSTED_TIMERS);
  const api = sseOnlyApi();
  const streams: Promise<string>[] = [];
  let reads = 0;
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const at = new URL(String(url));
      if (at.pathname === BOARD) {
        reads += 1;
        return Response.json({ ok: true, clients: [] });
      }
      // The tab's own abort signal is jsdom's, which Node's Request refuses.
      const headers = new Headers(init?.headers);
      const answer = await api.fetch(new Request(at, { headers }));
      streams.push(answer.clone().text());
      return answer;
    },
  });
  const page = await mount(
    <PageFreshnessProvider>
      <FollowsClients client={client} />
    </PageFreshnessProvider>,
  );
  try {
    await pass(1_000);
    expect(await Promise.all(streams)).toEqual(['event: closed\ndata: clients\n\n']);
    expect(page.text(), 'as the stream ends').toBe('Updated just now');
    await pass(2_000);
    expect(page.text(), 'when the hub would rejoin').toBe('Updated just now');

    const before = reads;
    await pass(FLOOR_MS);
    expect(reads - before, 'the page rereads on its floor').toBe(1);
    expect(page.text(), 'after a floor').toBe('Updated just now');
    expect(streams, 'nothing left to join again').toHaveLength(1);
  } finally {
    await page.unmount();
    vi.useRealTimers();
  }
});
