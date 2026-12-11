// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { act, useLayoutEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CallResult,
  CommandOutcome,
  OperationsClient,
} from '../../apps/web/src/operations/client.ts';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { useChat, type ChatModel } from '../../apps/web/src/screens/team/chat.ts';
import * as counts from '../../apps/web/src/data/dock-counts.ts';
import { mount } from './mount.tsx';
import { heldServer } from './team-chat-held-stand-in.ts';
import { GROUP } from './team-chat-stand-in.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

type Result = CallResult<CommandOutcome>;
const OK: Result = { ok: true, value: { recordId: GROUP, revision: 1 } };
const LOST: Result = { unavailable: true, because: 'Answer lost.' };
const NO: Result = { refused: true, code: 'NOT_FOUND', names: [], fixes: ['Read again.'] };
const BODY = { conversationId: GROUP, remove: ['p-cy'] };
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  });
};
async function until(check: () => boolean, deadline = Date.now() + 2000): Promise<void> {
  if (check()) return;
  if (Date.now() > deadline) throw new Error('Chat did not settle.');
  await settle();
  await until(check, deadline);
}
function deferred() {
  let release!: (value: Result) => void;
  const promise = new Promise<Result>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function runner(client = heldServer().client, owner = 'alpha:ana:0') {
  let chat: ChatModel;
  function Host(props: { client: OperationsClient; owner: string }) {
    const [because, say] = useState<string | null>(null);
    chat = useChat(props.client, props.owner, say);
    return <p>{because}</p>;
  }
  const m = await mount(<Host client={client} owner={owner} />);
  await until(() => chat.settled);
  return {
    m,
    run: (...args: Parameters<ChatModel['run']>) => chat.run(...args),
    replace: async (next: OperationsClient, key = owner) => {
      await m.render(<Host client={next} owner={key} />);
      await until(() => chat.settled);
    },
  };
}
function start(host: Awaited<ReturnType<typeof runner>>, ...args: Parameters<ChatModel['run']>) {
  let pending!: ReturnType<ChatModel['run']>;
  act(() => {
    pending = host.run(...args);
  });
  return pending;
}
async function releaseAnswer(api: ReturnType<typeof heldServer>) {
  await act(async () => {
    api.letGo();
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  });
}
async function run(host: Awaited<ReturnType<typeof runner>>, options?: { operationId: string }) {
  let result: Result = LOST;
  await act(async () => {
    result = await host.run('chat.change_members', BODY, options);
  });
  return result;
}
async function team() {
  const api = heldServer();
  const m = await mount(<TeamScreen client={api.client} grantKey="alpha:ana:0" />);
  await until(() => m.all('.tmc__conv .msg').length > 0);
  await m.click(`[data-group="${GROUP}"]`);
  return { api, m };
}
const commands = (api: ReturnType<typeof heldServer>, path: string) =>
  api.sent.filter((one) => one.at === path);

// eslint-disable-next-line max-lines-per-function -- the command lifecycle's independent cases
describe('chat commands keep one identity for each intent', () => {
  it('a second Remove while its command is in flight sends one change', async () => {
    const { api, m } = await team();
    api.settings.holdCommands = true;
    await m.click('.tmc__remove');
    await until(() => api.heldCount() === 1);
    await m.click('.tmc__remove');
    await settle();
    expect(commands(api, '/chat/change_members')).toHaveLength(1);
    await releaseAnswer(api);
  });

  it('a second click on the conversation while mark_read is in flight sends one marker', async () => {
    const api = heldServer();
    const m = await mount(<TeamScreen client={api.client} grantKey="alpha:ana:0" />);
    await until(() => m.all('.tmc__conv .msg').length > 0);
    api.settings.holdCommands = true;
    await m.click('.tmc__conv .tmc__scroll');
    await until(() => api.heldCount() === 1);
    await m.click('.tmc__conv .tmc__scroll');
    await settle();
    expect(commands(api, '/chat/mark_read')).toHaveLength(1);
    await releaseAnswer(api);
  });

  it('a Remove retried after a lost answer presents its original operation id', async () => {
    const { api, m } = await team();
    api.settings.reply = 'lose';
    await m.click('.tmc__remove');
    await until(() => m.find('[role="alert"]') !== null);
    api.settings.reply = 'answer';
    await m.click('.tmc__remove');
    await until(() => commands(api, '/chat/change_members').length === 2);
    const ids = commands(api, '/chat/change_members').map((one) => one.body['operationId']);
    expect(ids[1]).toBe(ids[0]);
  });

  it('a definite refusal finishes the intent and the next action gets a new id', async () => {
    const client = heldServer().client;
    const mutate = vi.spyOn(client, 'mutate').mockResolvedValue(NO);
    const host = await runner(client);
    await run(host);
    await run(host);
    expect(mutate.mock.calls[1]?.[2]?.operationId).not.toBe(mutate.mock.calls[0]?.[2]?.operationId);
  });

  it('a refusal after a lost answer preserves the unknown operation through restored access', async () => {
    const client = heldServer().client;
    const mutate = vi
      .spyOn(client, 'mutate')
      .mockResolvedValueOnce(LOST)
      .mockResolvedValueOnce(NO)
      .mockResolvedValue(OK);
    const host = await runner(client);
    await run(host);
    expect(await run(host)).toMatchObject({ unavailable: true });
    await run(host);
    const ids = mutate.mock.calls.map((call) => call[2]?.operationId);
    expect(ids[0]).toBeTypeOf('string');
    expect(new Set(ids).size).toBe(1);
  });

  it('a replacement client for the same sign-in retries the held identity', async () => {
    const first = heldServer().client;
    const second = heldServer().client;
    const before = vi.spyOn(first, 'mutate').mockResolvedValue(LOST);
    const after = vi.spyOn(second, 'mutate').mockResolvedValue(OK);
    const host = await runner(first);
    await run(host);
    await host.replace(second);
    await run(host);
    expect(before.mock.calls[0]?.[2]?.operationId).toBeTypeOf('string');
    expect(after.mock.calls[0]?.[2]?.operationId).toBe(before.mock.calls[0]?.[2]?.operationId);
  });

  it('a new sign-in retires the previous intent even if the same client is kept', async () => {
    const client = heldServer().client;
    const mutate = vi.spyOn(client, 'mutate').mockResolvedValue(LOST);
    const host = await runner(client);
    await run(host);
    await host.replace(client, 'alpha:bea:1');
    await run(host);
    expect(mutate.mock.calls[1]?.[2]?.operationId).not.toBe(mutate.mock.calls[0]?.[2]?.operationId);
  });

  it.each(['chat.send_direct', 'chat.send_group'] as const)(
    'identical %s messages keep distinct outbox identities',
    async (name) => {
      const client = heldServer().client;
      const pending = deferred();
      const mutate = vi.spyOn(client, 'mutate').mockReturnValue(pending.promise);
      const host = await runner(client);
      const body = { conversationId: GROUP, teammateId: 'p-bo', body: 'Same words' };
      const firstId = client.newOperationId();
      const secondId = client.newOperationId();
      const first = start(host, name, body, { operationId: firstId });
      const duplicate = start(host, name, body, { operationId: firstId });
      const second = start(host, name, body, { operationId: secondId });
      expect(mutate.mock.calls.map((call) => call[2]?.operationId)).toEqual([firstId, secondId]);
      await act(async () => {
        pending.release(OK);
        await Promise.all([first, duplicate, second]);
      });
    },
  );
});

// eslint-disable-next-line max-lines-per-function -- answers held across ownership changes
describe('obsolete chat answers do not change the current screen', () => {
  it('a group refusal arriving after the business changes is not drawn', async () => {
    const { api, m } = await team();
    api.settings.holdCommands = true;
    api.settings.reply = 'refuse';
    await m.click('.tmc__leave');
    await until(() => api.heldCount() === 1);
    const bravo = heldServer('bravo');
    await m.render(<TeamScreen client={bravo.client} grantKey="bravo:ana:0" />);
    await releaseAnswer(api);
    await settle();
    expect(m.find('[role="alert"]')).toBeNull();
  });

  it.each(['business', 'client', 'unmount'] as const)(
    'an old success after %s causes no reread or unread nudge',
    async (change) => {
      const first = heldServer().client;
      const second = heldServer('bravo').client;
      const pending = deferred();
      vi.spyOn(first, 'mutate').mockReturnValue(pending.promise);
      const oldReads = vi.spyOn(first, 'read');
      const newReads = vi.spyOn(second, 'read');
      const nudge = vi.spyOn(counts, 'nudgeTeamUnread');
      const host = await runner(first);
      const command = start(host, 'chat.leave', { conversationId: GROUP });
      if (change === 'unmount') await host.m.unmount();
      else await host.replace(second, change === 'business' ? 'bravo:ana:0' : undefined);
      await settle();
      const baseline = [
        oldReads.mock.calls.length,
        newReads.mock.calls.length,
        nudge.mock.calls.length,
      ];
      await act(async () => {
        pending.release(OK);
        await command;
      });
      await settle();
      expect([
        oldReads.mock.calls.length,
        newReads.mock.calls.length,
        nudge.mock.calls.length,
      ]).toEqual(baseline);
    },
  );

  it('a prior refusal is absent on the first committed render of a new reader', async () => {
    const api = heldServer();
    const drawn: string[] = [];
    function Inspect(props: { client: OperationsClient; owner: string }) {
      useLayoutEffect(() => {
        drawn.push(document.querySelector('[role="alert"]')?.textContent ?? '');
      });
      return <TeamScreen client={props.client} grantKey={props.owner} />;
    }
    const m = await mount(<Inspect client={api.client} owner="alpha:ana:0" />);
    await until(() => m.all('.tmc__conv .msg').length > 0);
    await m.click(`[data-group="${GROUP}"]`);
    api.settings.reply = 'refuse';
    await m.click('.tmc__leave');
    await until(() => m.find('[role="alert"]') !== null);
    drawn.length = 0;
    await m.render(<Inspect client={heldServer('bravo').client} owner="bravo:ana:0" />);
    await m.render(<Inspect client={api.client} owner="alpha:ana:0" />);
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((text) => text === '')).toBe(true);
  });
});
