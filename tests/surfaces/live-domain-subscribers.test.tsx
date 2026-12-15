// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import * as live from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ConnectionsScreen } from '../../apps/web/src/screens/Connections.tsx';
import { OperationsScreen } from '../../apps/web/src/screens/Operations.tsx';
import { TelemetryScreen } from '../../apps/web/src/screens/Telemetry.tsx';
import { AgentCostSection } from '../../apps/web/src/screens/executive/agent-costs.tsx';
import { ReviewWorkspaceScreen } from '../../apps/web/src/screens/review/ReviewWorkspace.tsx';
import { REVIEW, REVIEW_ID, pictureOf } from '../visual/made-up-review.ts';
import { mount, settle } from './mount.tsx';

const OPERATIONS = {
  ok: true,
  unattended: [],
  privacyIncidents: [],
  breachRunbook: null,
  serviceHealth: { checkedAt: '2026-12-01T00:00:00Z', sources: [], services: [] },
};
const bodies: Readonly<Record<string, unknown>> = {
  'connection/fleet': {
    ok: true,
    connections: [],
    counts: { all: 0, active: 0, degraded: 0, broken: 0, clientConnections: 0 },
  },
  'connection/signal': {
    ok: true,
    grants: [],
    grantCounts: { live: 0, ranOut: 0, takenBack: 0, liveExec: 0 },
    tripwires: [],
    tripwireCounts: { armed: 0, cannotBeArmed: 0 },
    nightRound: null,
    roster: [],
  },
  'connection/graduation': { ok: true, clients: [], rows: [], mandates: [] },
  'finance/skill_costs': { ok: true, costing: null },
  'finance/agent_costs': {
    ok: true,
    period: { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
    runs: [],
    byAgent: [],
    byAttachment: [],
  },
  'operations/read': OPERATIONS,
  'review/read': REVIEW,
};
const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

function world() {
  const followers = new Map<string, Set<(change: live.LiveChange) => void>>();
  const hub: live.LiveHub = {
    downSince: null,
    watch: () => () => {},
    presence: () => () => {},
    follow: (topic, run) => {
      const each = followers.get(topic) ?? new Set();
      followers.set(topic, each);
      each.add(run);
      return () => {
        each.delete(run);
        if (each.size === 0) followers.delete(topic);
      };
    },
  };
  vi.spyOn(live, 'hubOf').mockReturnValue(hub);
  const calls: string[] = [];
  let hold: Promise<void> | undefined;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const path = String(url).replace(/^.*\/api\//u, '');
      const key = Object.keys(bodies).find((name) => path.endsWith(`/${name}`) || path === name);
      calls.push(key ?? path);
      if (path.endsWith('/review/picture'))
        return json(pictureOf(JSON.parse(String(init?.body)).pictureId));
      if (hold !== undefined) await hold;
      return key === undefined ? new Response(null, { status: 503 }) : json(bodies[key]);
    },
  });
  return {
    client,
    calls,
    followers,
    hold: (pending: Promise<void>) => {
      hold = pending;
    },
    change: async (topic: string) => {
      await act(() => {
        for (const run of followers.get(topic) ?? []) run('changed');
      });
      await settle();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const cases: readonly [
  string,
  string,
  readonly string[],
  (client: OperationsClient) => ReactElement,
][] = [
  [
    'connections',
    'connections',
    ['connection/fleet', 'connection/signal', 'connection/graduation', 'finance/skill_costs'],
    (client) => <ConnectionsScreen client={client} grantKey="alpha:member" />,
  ],
  [
    'agent costs',
    'finance',
    ['finance/agent_costs'],
    (client) => (
      <AgentCostSection
        client={client}
        grantKey="alpha:member"
        now={() => Date.parse('2026-12-01T00:00:00Z')}
      />
    ),
  ],
  [
    'operations',
    'operations',
    ['operations/read'],
    (client) => <OperationsScreen client={client} grantKey="alpha:member" />,
  ],
  [
    'telemetry',
    'operations',
    ['operations/read'],
    (client) => <TelemetryScreen client={client} grantKey="alpha:member" />,
  ],
  [
    'review',
    `review:${REVIEW_ID}`,
    ['review/read'],
    (client) => (
      <ReviewWorkspaceScreen client={client} grantKey="alpha:member" reviewId={REVIEW_ID} />
    ),
  ],
];

for (const [name, topic, reads, screen] of cases) {
  it(`${name} rereads its authorised projection on an invalidation and keeps the healthy-stream floor`, async () => {
    vi.useFakeTimers();
    const server = world();
    const page = await mount(screen(server.client));
    await settle();
    // Skill costing shares the Connections page but listens for finance changes.
    expect(server.followers.has(topic)).toBe(true);
    const count = (read: string) => server.calls.filter((call) => call === read).length;
    const before = reads.map((read) => count(read));
    await server.change(topic);
    if (name === 'connections') await server.change('finance');
    reads.forEach((read, index) => {
      expect(count(read)).toBe(before[index]! + 1);
    });
    const pictures = server.calls.filter((call) => call.endsWith('/review/picture')).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await settle();
    reads.forEach((read, index) => {
      expect(count(read)).toBe(before[index]! + 2);
    });
    if (name === 'review')
      expect(server.calls.filter((call) => call.endsWith('/review/picture'))).toHaveLength(
        pictures,
      );
    await page.unmount();
    expect(server.followers.size).toBe(0);
  });
}

it('an operations invalidation preserves an unsent incident while its checked read waits', async () => {
  const server = world();
  const page = await mount(<OperationsScreen client={server.client} grantKey="alpha:member" />);
  await settle();
  await page.type('textarea', 'Unfinished incident report');
  expect(server.followers.has('operations')).toBe(true);
  let release: (() => void) | undefined;
  server.hold(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  await server.change('operations');
  expect((page.find('textarea') as HTMLTextAreaElement | null)?.value).toBe(
    'Unfinished incident report',
  );
  await act(() => {
    release?.();
  });
  await settle();
  expect((page.find('textarea') as HTMLTextAreaElement | null)?.value).toBe(
    'Unfinished incident report',
  );
});
