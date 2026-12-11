// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { heldServer } from './team-chat-held-stand-in.ts';
import { GROUP } from './team-chat-stand-in.ts';
import { OK, LOST, runner, run, until, start, deferred } from './team-chat-command-fixture.tsx';

afterEach(() => {
  vi.restoreAllMocks();
});

// eslint-disable-next-line max-lines-per-function -- distinct actions after unanswered writes
describe('chat distinguishes a new action from a retry', () => {
  it('a new rename after an intervening rename does not replay the earlier lost intent', async () => {
    const client = heldServer().client;
    const registered = new Set<string | undefined>();
    let name = 'Initial';
    let lost = false;
    vi.spyOn(client, 'mutate').mockImplementation((_command, body, options) => {
      if (registered.has(options?.operationId)) return Promise.resolve(OK);
      registered.add(options?.operationId);
      name = String(body['name']);
      if (!lost) {
        lost = true;
        return Promise.resolve(LOST);
      }
      return Promise.resolve(OK);
    });
    const host = await runner(client);
    const rename = async (next: string) => {
      await act(async () => {
        await host.run('chat.rename_group', { conversationId: GROUP, name: next });
      });
    };
    await rename('A');
    await rename('B');
    await rename('A');
    expect(name).toBe('A');
    expect(registered.size).toBe(3);
  });

  it('Remove after Add is a new intent even when the earlier removal answer was lost', async () => {
    const client = heldServer().client;
    const registered = new Set<string | undefined>();
    let member = true;
    let lost = false;
    vi.spyOn(client, 'mutate').mockImplementation((_command, body, options) => {
      if (registered.has(options?.operationId)) return Promise.resolve(OK);
      registered.add(options?.operationId);
      member = 'add' in body;
      if (!lost) {
        lost = true;
        return Promise.resolve(LOST);
      }
      return Promise.resolve(OK);
    });
    const host = await runner(client);
    await run(host);
    await act(async () => {
      await host.run('chat.change_members', { conversationId: GROUP, add: ['p-cy'] });
    });
    await run(host);
    expect(member).toBe(false);
    expect(registered.size).toBe(3);
  });

  it('leaving after a rejoin is a new intent even when the previous leave answer was lost', async () => {
    const api = heldServer();
    const mutate = vi.spyOn(api.client, 'mutate').mockResolvedValue(LOST);
    const host = await runner(api.client);
    const leave = async () => {
      await act(async () => {
        await host.run('chat.leave', { conversationId: GROUP });
      });
    };
    await leave();
    const rejoined = '2026-10-02T07:00:00.000Z';
    const group = api.chats[GROUP];
    if (group === undefined) throw new Error('Missing group fixture.');
    group.view = { ...group.view, joinedAt: rejoined };
    api.signal('resync', 'board');
    await until(() => {
      const list = host.list();
      return (
        Array.isArray(list) &&
        list.some((view) => view.conversationId === GROUP && view.joinedAt === rejoined)
      );
    });
    await leave();
    expect(mutate.mock.calls[1]?.[2]?.operationId).not.toBe(mutate.mock.calls[0]?.[2]?.operationId);
  });
  it('an overtaken in-flight answer cannot retire the new intent with the same words', async () => {
    const client = heldServer().client;
    const before = deferred();
    const after = deferred();
    const mutate = vi
      .spyOn(client, 'mutate')
      .mockReturnValueOnce(before.promise)
      .mockResolvedValueOnce(OK)
      .mockReturnValue(after.promise);
    const host = await runner(client);
    const body = { conversationId: GROUP, name: 'A' };
    const first = start(host, 'chat.rename_group', body);
    await act(async () => {
      await host.run('chat.rename_group', { ...body, name: 'B' });
    });
    const second = start(host, 'chat.rename_group', body);
    await act(async () => {
      before.release(OK);
      await first;
    });
    const duplicate = start(host, 'chat.rename_group', body);
    expect(mutate).toHaveBeenCalledTimes(3);
    await act(async () => {
      after.release(OK);
      await Promise.all([second, duplicate]);
    });
  });
});
