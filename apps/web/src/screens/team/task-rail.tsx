// SPDX-License-Identifier: AGPL-3.0-only
//
// The sidebar's Tasks group, under Chat (#4058): the tasks the reader is part of
// where a message waits, newest first, marked as a conversation is. A task leaves
// it once its messages are seen, and with nothing new there is no group.

import { useState } from 'react';
import { Icon, WaitingMark, waitingWords } from '@launchastro/ui';
import type { UnreadTaskView } from '../../../../../packages/core-wire/src/index.ts';
import { useUnreadTasks } from '../../data/task-unread.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { pathTo } from '../../routes.ts';

/** How many the group shows before it is asked for the rest. */
const SHOWN = 5;

export function TaskRail(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly here: string;
}) {
  const tasks = useUnreadTasks(props.client, props.grantKey);
  const [all, setAll] = useState(false);
  if (tasks === null || tasks.length === 0) return null;
  const more = tasks.length - SHOWN;
  const path = new URL(props.here, 'https://ops.example').pathname;
  return (
    <section className="chat-rail" aria-label="Tasks with new messages">
      <div className="chat-rail__head">
        <h2>Tasks</h2>
      </div>
      {(all ? tasks : tasks.slice(0, SHOWN)).map((task) => (
        <TaskRow key={task.recordId} task={task} path={path} />
      ))}
      {more > 0 && !all ? (
        <button className="btn btn--ghost btn--sm" type="button" onClick={() => setAll(true)}>
          {more} more
        </button>
      ) : null}
    </section>
  );
}

function TaskRow({ task, path }: { readonly task: UnreadTaskView; readonly path: string }) {
  const name = task.title ?? task.key;
  const href = pathTo('agency:task-detail', { key: task.key });
  const here = path === href;
  return (
    <a
      className={`rail__item is-unread${here ? ' is-here' : ''}`}
      href={`${href}#${encodeURIComponent(task.firstMessageId)}`}
      aria-label={`${name}, ${waitingWords(task) ?? 'new messages'}`}
      aria-current={here ? 'page' : undefined}
      title={name}
    >
      <Icon name="check" size="sm" />
      <span className="crow__name">{name}</span>
      <WaitingMark unread={task.unread} mentions={task.mentions} />
    </a>
  );
}
