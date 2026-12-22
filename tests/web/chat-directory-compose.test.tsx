// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, expect, it, vi } from 'vitest';
import { mount } from '../surfaces/mount.tsx';
import { GROUP } from '../surfaces/team-chat-stand-in.ts';
import { store } from './draft-support.tsx';
import { denied, directory, operations, tab } from './team-away-shell.tsx';

const reply = '.chat-thread textarea';
const dock = '.dpanel[data-panel-id="team"]';
const submit = '.chat-thread .chat-composer button[type="submit"]';
const body = '@Bo Reyes please check';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});

async function pickBeforeRefresh() {
  const api = operations();
  const app = tab(store());
  const view = await mount(app(api.fetch, GROUP, '&thread=g1'));
  await view.click('.dock__tab[data-panel="team"]');
  const field = view.host.querySelector(reply);
  expect(field).toHaveProperty('value', '');
  await view.type(reply, '@Bo');
  const option = '.chat-thread [role="option"]';
  expect(view.all(option)).toHaveLength(1);
  expect(view.host.querySelector(option)?.textContent).toBe('Bo Reyes');
  await view.click(option);
  expect(field).toHaveProperty('value', '@Bo Reyes ');
  await view.type(reply, '@Bo Reyes please');
  await view.click(`${dock} .tmc__set`);
  await view.type(`${dock} input[name="reason"]`, 'Lunch');
  await view.click(`${dock} .tmc__me button[type="submit"]`);
  expect(api.saves).toEqual([{ state: 'away', reason: 'Lunch' }]);
  expect(api.counts.directory).toBe(2);
  expect(view.host.querySelector(reply)?.closest('.readstate')?.getAttribute('aria-busy')).toBe(
    'true',
  );
  expect(api.writes).toEqual([]);
  return { view, api, field, reads: { ...api.counts } };
}

const cases = [
  { status: 200, label: 'Bo' },
  { status: 503, label: 'Teammate' },
];

it.for(cases)(
  'Chat sends a picked mention in a reply after directory $status',
  async (example, { task }) => {
    const { view, api, field, reads } = await pickBeforeRefresh();
    await api.release(
      example.status === 200 ? directory(true) : new Response(null, { status: 503 }),
    );
    const outage = view.find('main [data-outcome="unavailable"]');
    expect(outage !== null).toBe(example.status === 503);
    expect(view.find(`${dock} input[aria-label="Message ${example.label}"]`)).not.toBeNull();
    expect(view.host.querySelector(reply)).toBe(field);
    expect(field).toHaveProperty('value', '@Bo Reyes please');
    await view.type(reply, body);
    expect(field).toHaveProperty('value', body);
    expect(api.writes).toEqual([]);
    expect(view.host.querySelector(submit)).toHaveProperty('disabled', false);
    await view.click(submit);
    const sent = api.writes.map(({ path, body: request }) => ({
      path,
      conversationId: request['conversationId'],
      parentId: request['parentId'],
      body: request['body'],
      mentions: request['mentions'],
    }));
    Object.assign(task.meta, { outage: outage !== null, sent, reads: api.counts });
    expect(api.counts).toEqual(reads);
    expect(sent).toEqual([
      { path: '/chat/send_group', conversationId: GROUP, parentId: 'g1', body, mentions: ['p-bo'] },
    ]);
  },
);

it('drops a removed pick even when another teammate has the same name', async () => {
  const { view, api, field, reads } = await pickBeforeRefresh();
  await api.release(
    Response.json({
      ok: true,
      you: 'p-me',
      people: [
        { personId: 'p-me', name: 'Ana Bell', availability: null },
        { personId: 'p-cy', name: 'Bo Reyes', availability: null },
      ],
    }),
  );
  expect(view.host.querySelector(reply)).toBe(field);
  await view.type(reply, body);
  await view.click(submit);
  expect(api.writes).toMatchObject([
    {
      path: '/chat/send_group',
      body: { conversationId: GROUP, parentId: 'g1', body, mentions: [] },
    },
  ]);
  expect(api.counts).toEqual(reads);
});

it('retires the reply and its pick on directory refusal', async () => {
  const { view, api, reads } = await pickBeforeRefresh();
  await api.release(denied());
  expect(view.find('main [data-refusal="SCOPE_NOT_GRANTED"]')).not.toBeNull();
  expect(view.host.querySelector(reply)).toBeNull();
  expect(view.find('.chat-thread')).toBeNull();
  expect(view.text()).not.toContain('Bo Reyes');
  expect(api.writes).toEqual([]);
  expect(api.counts).toEqual(reads);
});
