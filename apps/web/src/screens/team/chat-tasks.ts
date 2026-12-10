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
  const [tasks, setTasks] = useState<ReadonlyMap<string, ChatTask>>(new Map());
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
    setTasks(new Map());
    if (keys === '') return;
    void Promise.all(keys.split(' ').map((key) => taskIn(client, grantKey, key))).then(
      (answers) => {
        if (current)
          setTasks(new Map(answers.flatMap((task) => (task === null ? [] : [[task.key, task]]))));
        return answers;
      },
    );
    return () => {
      current = false;
    };
  }, [client, grantKey, keys]);
  return tasks;
}
