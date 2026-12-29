// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines, max-lines-per-function -- one address, and a case per state it can show */
// @vitest-environment jsdom
//
// C36, a conversation's own address (CS-7.38): `/agent/:conversation`
// resolves through the route registry to the screen that reads the
// conversation by the id in the address, draws its transcript while the body
// lives and only its wrap-up once the body has purged, and is reached from
// the drawer's tab. The operations client is a recorder for the network only;
// the read itself, its refusals and the three crossings run on the real
// routes in `tests/api/c36-address.test.ts` and `c36-isolation.test.ts`.
/* eslint-disable unicorn/prefer-dom-node-dataset -- each assertion reads its data- attribute by the DOM name */

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationReadResult } from '../../packages/core-wire/src/index.ts';
import { AssistantView } from '../../apps/web/src/views/assistant.tsx';
import { drawScreen } from '../../apps/web/src/screen-registry.tsx';
import { pageAt } from '../../apps/web/src/manifest.ts';
import { gateOf } from '../../apps/web/src/route-gate.ts';
import { matchRoute, pathTo } from '../../apps/web/src/routes.ts';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from './mount.tsx';
import { press, track, unmountAll } from './mp-7-11-drawer-fixtures.tsx';

afterEach(unmountAll);

const ID = '33333333-3333-4333-8333-333333333333';
const TASK = '44444444-4444-4444-8444-444444444444';

const LIVE: ConversationReadResult = {
  ok: true,
  conversation: {
    id: ID,
    address: `/agent/${ID}`,
    title: 'Supplier quote',
    subject: 'Fix the booking form',
    scope: { kind: 'task', id: TASK },
    page: null,
    createdAt: '2026-09-20T01:00:00.000Z',
    lastActivityAt: '2026-09-20T01:05:00.000Z',
    bodyPurgedAt: null,
    archivedAt: null,
  },
  messages: [
    {
      id: 'm1',
      role: 'person',
      body: 'What did the supplier quote?',
      createdAt: '2026-09-20T01:00:00.000Z',
    },
    {
      id: 'm2',
      role: 'agent',
      body: '<b>Four hundred</b> dollars',
      createdAt: '2026-09-20T01:05:00.000Z',
    },
  ],
  wrapUp: null,
  wrapUpHistory: [],
};

const PURGED: ConversationReadResult = {
  ...LIVE,
  conversation: { ...LIVE.conversation, bodyPurgedAt: '2026-09-28T01:05:00.000Z' },
  messages: null,
  wrapUp: {
    version: 1,
    writtenAt: '2026-09-21T01:05:00.000Z',
    writtenBy: { operation: 'conversation.wrap_up', codeRevision: 'c36test' },
    definitionVersion: null,
    request: { quotation: 'What did the supplier quote?' },
    items: [
      {
        key: 'tasks_created',
        fact: 'One task created',
        pointers: [
          { kind: 'task', id: TASK, address: `/task/${TASK}`, state: 'done' },
          { kind: 'task', id: 'hostile', address: 'javascript:alert(1)' },
          { kind: 'task', id: 'elsewhere', address: '//evil.example/task' },
        ],
      },
      { key: 'cost', fact: 'No priced model call recorded', pointers: [] },
    ],
    leftOpen: [],
    leftOpenText: 'nothing left open',
  },
  wrapUpHistory: [{ version: 1, writtenAt: '2026-09-21T01:05:00.000Z' }],
};

interface Asked {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
}

const AWAY = { unavailable: true, because: 'not asked here' };

function reader(answer: unknown): {
  readonly client: OperationsClient;
  readonly asked: Asked[];
  readonly answer: (next: unknown) => void;
} {
  const asked: Asked[] = [];
  const client = {
    read: (name: string, body: Readonly<Record<string, unknown>>) => {
      // The drawer's allowance line (AW-04) is not what these cases are about.
      if (name === 'conversation.allowance') return Promise.resolve(AWAY);
      asked.push({ name, body });
      // A refusal comes back as it is; a result comes back as the call's value.
      const refused = typeof answer === 'object' && answer !== null && 'refused' in answer;
      return Promise.resolve(refused ? answer : { ok: true, value: answer });
    },
    mutate: (name: string, body: Readonly<Record<string, unknown>>) => {
      asked.push({ name, body });
      return Promise.resolve({
        ok: true,
        value: { recordId: '', revision: 0, detail: { conversationId: ID } },
      });
    },
  } as unknown as OperationsClient;
  return {
    client,
    asked,
    answer: (next) => {
      answer = next;
    },
  };
}

async function address(path: string, answer: unknown) {
  const match = matchRoute(path);
  if (match === null || match.id !== 'agency:agent-conversation') {
    throw new Error(`${path} is not a conversation's address`);
  }
  const { client, asked, answer: next } = reader(answer);
  const page = track(
    await mount(
      drawScreen(match, {
        client,
        grantKey: 'g',
        notice: null,
        storage: null,
        navigate: () => {},
      }),
    ),
  );
  await settle();
  return { page, asked, answer: next };
}

const refusal = (code: string, fix: string): unknown => ({
  ok: false,
  refused: true,
  code,
  names: [],
  fixes: [fix],
});

describe('C36 conversation address', () => {
  it('the address is a registered route, needs a session, and is spelt by the registry', () => {
    const match = matchRoute(`/agent/${ID}`);
    expect(match?.id).toBe('agency:agent-conversation');
    expect(match?.params).toStrictEqual({ conversation: ID });
    expect(pathTo('agency:agent-conversation', { conversation: ID })).toBe(`/agent/${ID}`);
    expect(pageAt(`/agent/${ID}`), 'the manifest places no rail entry here').toBeNull();
    expect(gateOf(matchRoute(`/agent/${ID}`), false).kind).toBe('sign-in');
  });

  it('opened in a new tab, the same conversation opens: read by the id in the address, its transcript drawn as text', async () => {
    const { page, asked } = await address(`/agent/${ID}`, LIVE);
    expect(asked).toStrictEqual([{ name: 'conversation.read', body: { conversationId: ID } }]);
    expect(page.find('[data-conversation="title"]')?.textContent).toBe('Supplier quote');
    const said = page.all('[data-conversation="message"]').map((each) => each.textContent);
    expect(said).toStrictEqual(['What did the supplier quote?', '<b>Four hundred</b> dollars']);
    expect(page.find('b')).toBeNull();
    expect(page.find('[data-conversation="wrap-up"]')).toBeNull();
  });

  it('the transcript wears the drawer message look (AI-09), each speaker still named to a reader', async () => {
    const { page } = await address(`/agent/${ID}`, LIVE);
    const looks = page
      .all('[data-conversation="transcript"] > li')
      .map((each) => [...each.classList].filter((name) => name.startsWith('aip__msg')).join(' '));
    expect(looks).toStrictEqual(['aip__msg aip__msg--user', 'aip__msg aip__msg--ai']);
    const who = page.all('.convrec__who');
    expect(who.map((each) => each.textContent)).toStrictEqual(['Person', 'Agent']);
    expect(who.every((each) => each.classList.contains('visually-hidden'))).toBe(true);
  });

  it('after the body purges, the address shows the wrap-up with working links, never a transcript', async () => {
    const { page } = await address(`/agent/${ID}`, PURGED);
    expect(page.find('[data-conversation="transcript"]')).toBeNull();
    expect(page.all('[data-conversation="message"]')).toHaveLength(0);
    const wrap = page.find('[data-conversation="wrap-up"]');
    expect(wrap).not.toBeNull();
    expect(page.find('[data-conversation="request"]')?.textContent).toBe(
      'What did the supplier quote?',
    );
    expect(page.text()).toContain('One task created');
    expect(page.text()).toContain('nothing left open');
    const links = page
      .all('[data-conversation="wrap-up"] a')
      .map((each) => each.getAttribute('href'));
    expect(links).toStrictEqual([`/task/${TASK}`]);
    // A pointer to anywhere but this product is named, never linked.
    expect(page.text()).toContain('javascript:alert(1)');
  });

  it('a wrap-up that holds no words of the conversation draws no empty quotation', async () => {
    const wrapUp = PURGED.wrapUp === null ? null : { ...PURGED.wrapUp, request: { quotation: '' } };
    const { page } = await address(`/agent/${ID}`, { ...PURGED, wrapUp });
    expect(page.find('[data-conversation="wrap-up"]')).not.toBeNull();
    expect(page.find('[data-conversation="request"]')).toBeNull();
    expect(page.text()).toContain('One task created');
  });
});

describe('C36 conversation address, from the drawer', () => {
  it('reachable from the navigation: a started tab links to its address, one not started does not', async () => {
    const { client } = reader(LIVE);
    const page = track(
      await mount(
        <AssistantView
          client={client}
          route="agency:settings"
          here="/settings"
          entry={null}
          onClose={() => {}}
        />,
      ),
    );
    expect(page.find('[data-assistant="address"]')).toBeNull();
    await page.type('[data-assistant="input"]', 'What does this setting do?');
    await press(page, '[data-assistant="input"]', 'Enter');
    await settle();
    expect(page.find('[data-assistant="address"]')?.getAttribute('href')).toBe(`/agent/${ID}`);
  });
});

describe('C36 address refusals', () => {
  it('another business, or a made-up address: the same refusal drawn, naming nothing of the conversation', async () => {
    const answer = refusal('NOT_FOUND', 'No such conversation.');
    const foreign = await address(`/agent/${ID}`, answer);
    const madeUp = await address('/agent/55555555-5555-4555-8555-555555555555', answer);
    expect(foreign.page.find('[data-outcome="denied"]')).not.toBeNull();
    expect(foreign.page.text()).toBe(madeUp.page.text());
    expect(foreign.page.text()).not.toContain(ID);
  });

  it('a teammate without the read-any grant: refused with the reason and nothing else', async () => {
    const { page } = await address(
      `/agent/${ID}`,
      refusal('SCOPE_NOT_GRANTED', 'Only the person who held this conversation can open it.'),
    );
    expect(page.find('[data-outcome="denied"]')).not.toBeNull();
    expect((page.find('[data-outcome="denied"]') as HTMLElement | null)?.dataset['refusal']).toBe(
      'SCOPE_NOT_GRANTED',
    );
    expect(page.text()).toContain('Ask an administrator');
    for (const withheld of [
      'Supplier quote',
      'Fix the booking form',
      'What did the supplier quote?',
    ]) {
      expect(page.text()).not.toContain(withheld);
    }
    expect(page.find('[data-conversation="title"]')).toBeNull();
  });
});

describe('C36 conversation address, another reader', () => {
  it('a colleague reading the conversation is never told the owner’s words are their own', async () => {
    const { page } = await address(`/agent/${ID}`, LIVE);
    const who = page.all('.convrec__who').map((each) => each.textContent);
    expect(who).not.toContain('You');
    expect(who).toStrictEqual(['Person', 'Agent']);
  });

  // Sol's proof on #1369 (round 1), retitled by what it proves; its body is Sol's.
  it('an open conversation withdraws private contents after server-side revocation with the same grant key', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      const { page, asked, answer } = await address(`/agent/${ID}`, LIVE);
      expect(page.text()).toContain('What did the supplier quote?');
      answer(refusal('SCOPE_NOT_GRANTED', 'The conversation read grant was revoked.'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('online'));
      });
      await settle();
      expect(
        page.text(),
        `conversation reads after revocation: ${asked.filter((call) => call.name === 'conversation.read').length}`,
      ).not.toContain('What did the supplier quote?');
      expect(page.find('[data-outcome="denied"]')).not.toBeNull();
      expect(asked.filter((call) => call.name === 'conversation.read').length).toBeGreaterThan(1);
    } finally {
      await unmountAll();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
