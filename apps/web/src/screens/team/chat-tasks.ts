// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import type { ChatTask, TeamMessage } from '@launchastro/ui';
import type { TaskReadResult } from '../../../../../packages/core-wire/src/index.ts';
import { drawTaskState } from '../../views/task-state.ts';
import { isUnavailable, type OperationsClient } from '../../operations/client.ts';

/** A task, or null for one this person may not see. A read that got no answer is `failed`. */
type Answer = ChatTask | null | 'failed';
interface Kept {
  readonly read: Promise<Answer>;
  readonly at: number;
}

/** How long an answer stands before the next look at Chat reads the task again. */
const KEPT_FOR = 5 * 60_000;
/** The wait before a failed read is tried again: doubled each time, up to a minute. */
const waitAfter = (failures: number): number => Math.min(5_000 * 2 ** failures, 60_000);

const tabs = new WeakMap<OperationsClient, Map<string, Map<string, Kept>>>();

function taskIn(client: OperationsClient, grantKey: string, key: string): Promise<Answer> {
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
  const held = cache;
  const known = held.get(key);
  if (known !== undefined && Date.now() - known.at < KEPT_FOR) return known.read;
  const read = client
    .read<TaskReadResult>('task.read', { recordId: key })
    .then((answer): Answer => {
      if (isUnavailable(answer)) return 'failed';
      if (!('value' in answer) || !('task' in answer.value)) return null;
      const task = answer.value.task;
      return {
        key: task.key,
        title: task.title ?? 'Untitled task',
        state: drawTaskState(task.state),
      };
    })
    .catch((): Answer => 'failed')
    .then((answer) => {
      if (answer === 'failed' && held.get(key)?.read === read) held.delete(key);
      return answer;
    });
  held.set(key, { read, at: Date.now() });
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
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const show = (key: string, task: ChatTask | null) =>
      setResolved((was) => {
        const same = was.client === client && was.grantKey === grantKey;
        if (same && (was.tasks.get(key) ?? null) === task) return was;
        const tasks = new Map<string, ChatTask>(same ? was.tasks : []);
        if (task === null) tasks.delete(key);
        else tasks.set(key, task);
        return { client, grantKey, tasks };
      });
    const ask = async (key: string, failures: number): Promise<void> => {
      const answer = await taskIn(client, grantKey, key);
      if (!current) return;
      if (answer !== 'failed') return show(key, answer);
      const timer = setTimeout(() => {
        timers.delete(timer);
        void ask(key, failures + 1);
      }, waitAfter(failures));
      timers.add(timer);
    };
    for (const key of keys.split(' ')) void ask(key, 0);
    return () => {
      current = false;
      for (const timer of timers) clearTimeout(timer);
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
