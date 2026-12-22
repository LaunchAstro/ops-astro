// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import type { ChatTask, TeamMessage } from '@launchastro/ui';
import type { TaskReadResult } from '../../../../../packages/core-wire/src/index.ts';
import { drawTaskState } from '../../views/task-state.ts';
import type { OperationsClient } from '../../operations/client.ts';

const tabs = new WeakMap<OperationsClient, Map<string, Map<string, Promise<ChatTask | null>>>>();

function taskIn(client: OperationsClient, grantKey: string, key: string): Promise<ChatTask | null> {
  let grants = tabs.get(client);
  if (grants === undefined) {
    grants = new Map();
    tabs.set(client, grants);
  }
  let cache = grants.get(grantKey);
  if (cache === undefined) {
    cache = new Map();
    grants.set(grantKey, cache);
  }
  const known = cache.get(key);
  if (known !== undefined) return known;
  const read = client
    .read<TaskReadResult>('task.read', { recordId: key })
    .then((answer): ChatTask | null => {
      if (!('value' in answer) || !('task' in answer.value)) return null;
      const task = answer.value.task;
      return {
        key: task.key,
        title: task.title ?? 'Untitled task',
        state: drawTaskState(task.state),
      };
    })
    .catch(() => null);
  cache.set(key, read);
  return read;
}

export function useChatTasks(
  client: OperationsClient,
  grantKey: string,
  messages: readonly TeamMessage[],
): ReadonlyMap<string, ChatTask> {
  const [resolved, setResolved] = useState({
    client,
    grantKey,
    tasks: new Map<string, ChatTask>(),
  });
  const keys = [
    ...new Set(
      messages.flatMap((message) =>
        [
          ...message.body.matchAll(/(?<![\p{L}\p{N}_])#([A-Z][A-Z0-9]*-\d+)(?![\p{L}\p{N}_])/gu),
        ].map((match) => match[1] ?? ''),
      ),
    ),
  ]
    .toSorted()
    .join(' ');
  useEffect(() => {
    let current = true;
    if (keys === '') return;
    const show = (task: ChatTask | null) => {
      if (current && task !== null)
        setResolved((was) => {
          const same = was.client === client && was.grantKey === grantKey;
          if (same && was.tasks.get(task.key) === task) return was;
          const tasks = new Map<string, ChatTask>([...(same ? was.tasks : []), [task.key, task]]);
          return { client, grantKey, tasks };
        });
      return task;
    };
    for (const key of keys.split(' ')) void taskIn(client, grantKey, key).then(show);
    return () => {
      current = false;
    };
  }, [client, grantKey, keys]);
  const visible = new Map<string, ChatTask>();
  if (resolved.client === client && resolved.grantKey === grantKey)
    for (const key of keys.split(' ')) {
      const task = resolved.tasks.get(key);
      if (task) visible.set(key, task);
    }
  return visible;
}
