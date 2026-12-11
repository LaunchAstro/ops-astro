// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useRef, useState, type ReactElement } from 'react';
import { Icon, usePageTitle } from '@launchastro/ui';
import { createPortal } from 'react-dom';
import type { LoadedProps } from './loaded-props.ts';
import type { LayoutStore } from '../../shell/layout-store.ts';
import type { PageContext } from './task-prefill.ts';
import { taskContext } from './task-prefill.ts';
import { TaskSplit } from './TaskSplit.tsx';
import { PanelFields, PanelName } from './PanelFields.tsx';
import { AskDoor, PanelAgent } from './PanelAgent.tsx';
import { TaskPin, TaskPinsNotice } from './task-pins-context.tsx';
import { TaskFactStrip } from './Facts.tsx';
import { HandlingTicks } from './Ticks.tsx';
import { Perspectives, perspectiveCounts, stepMarks } from './Perspectives.tsx';
import { DescriptionField } from './Writing.tsx';
import { StepTitleHeld, TeamSubtasks } from './Subtasks.tsx';
import { Comments } from './Comments.tsx';
import { TimeLog } from './Time.tsx';
import { ActivityLog } from './ActivityLog.tsx';
import { PanelBoardDoor, owningBoardAddress } from './board-door.tsx';
import { useTaskActions } from './TaskActions.tsx';
import { PageWrites } from '../../records/page-writes.ts';
import type { DeletedTaskReceipt } from './BinReceipt.tsx';
import { realClientFacts, type ClientFactsSource } from './client-seam.ts';
import { pathTo } from '../../routes.ts';
import type { DockModel } from '../../dock/use-dock.ts';
import { HistoryButton } from '../../../../../packages/ui/src/surfaces/DockPanel.tsx';

export interface SplitPageOptions {
  readonly dockHistory?:
    Pick<DockModel['history'], 'canBack' | 'canForward' | 'back' | 'forward'> | undefined;
  readonly layoutStore?: LayoutStore | undefined;
  readonly onNewTask?: ((page: PageContext) => void) | undefined;
}
export interface SplitPageState {
  readonly bin: DeletedTaskReceipt | null;
  readonly onBin: (next: DeletedTaskReceipt | null) => void;
}

export function SplitTaskPage(
  props: LoadedProps & SplitPageOptions & SplitPageState,
): ReactElement {
  return (
    <PageWrites>
      <SplitBody {...props} />
    </PageWrites>
  );
}

function SplitBody(props: LoadedProps & SplitPageOptions & SplitPageState): ReactElement {
  const { task, client } = props;
  const title = usePageTitle();
  const subtasks = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<{ id: string; visit: number } | null>(null);
  const source = useMemo(() => realClientFacts(client), [client]);
  const facts = source.useFacts(task, props.grantKey);
  const clientFacts: ClientFactsSource = { provenance: 'real', useFacts: () => facts };
  const clientName =
    facts.state.outcome === 'ready' || facts.state.outcome === 'empty'
      ? facts.state.value.choices.find((choice) => choice.id === task.client)?.name
      : undefined;
  const actions = useTaskActions({ ...props, clientFacts, onDuplicated: props.onOpenTask });
  const counts = perspectiveCounts({
    steps: stepMarks(task.steps),
    proposals: task.proposals,
    stagedOutput: false,
  });
  return (
    <div className="dpage" data-task={task.id} data-revision={task.revision}>
      {title === null ? null : createPortal(task.title ?? task.key, title)}
      <header className="dpage__bar">
        <nav className="tpr__crumb" aria-label="Where this task sits">
          <a
            className="sb__addr"
            href={owningBoardAddress(task) ?? pathTo('agency:projects-board')}
          >
            Tasks
          </a>
          {task.clientSet ? (
            <>
              <span aria-hidden="true">/</span>
              <span className="sbact__meta">{clientName ?? 'Client'}</span>
            </>
          ) : null}
          <span aria-hidden="true">/</span>
          <span className="sbact__meta">{task.key}</span>
        </nav>
        <div className="dpanel__acts">
          <button
            className="dpanel__btn"
            type="button"
            aria-label="New task"
            title="New task"
            disabled={props.onNewTask === undefined}
            onClick={() => props.onNewTask?.(taskContext(task))}
          >
            <Icon name="plus" />
          </button>
          <PanelBoardDoor task={task} compact />
          <button
            className="dpanel__btn"
            type="button"
            data-task-subtasks-door
            aria-label="Open the subtasks"
            title="Open the subtasks"
            onClick={() => {
              props.onPerspective('team');
              requestAnimationFrame(() => {
                subtasks.current?.scrollIntoView?.({ block: 'center' });
                subtasks.current?.querySelector<HTMLInputElement>('[data-step-add]')?.focus();
              });
            }}
          >
            <Icon name="list-check" />
          </button>
          <span className="dpanel__div" aria-hidden="true" />
          <HistoryButton
            act="back"
            able={props.dockHistory?.canBack ?? false}
            onPress={() => props.dockHistory?.back()}
          />
          <HistoryButton
            act="forward"
            able={props.dockHistory?.canForward ?? false}
            onPress={() => props.dockHistory?.forward()}
          />
          <a
            className="dpanel__btn"
            aria-label="Close"
            title="Close"
            href={owningBoardAddress(task) ?? pathTo('agency:projects-board')}
          >
            <Icon name="cross-small" />
          </a>
        </div>
      </header>
      <TaskSplit
        store={props.layoutStore}
        binned={actions.binned}
        task={
          <div className="stack">
            <div className="dtp__head" inert={actions.binned}>
              <h2 className="t-title">
                <PanelName client={client} task={task} onChanged={props.onChanged} />
              </h2>
              <AskDoor grantKey={props.grantKey} task={task} />
              <TaskPin taskId={task.id} />
              {actions.actions}
            </div>
            {actions.notices}
            <TaskPinsNotice />
            <div className="dsplit__fields" inert={actions.binned}>
              <Perspectives
                name="split-perspective"
                counts={counts}
                selected={props.perspective}
                onSelect={props.onPerspective}
                before={
                  <>
                    <div className="dtp__facts">
                      <TaskFactStrip
                        task={task}
                        handling={
                          <HandlingTicks client={client} task={task} onChanged={props.onChanged} />
                        }
                      />
                    </div>
                    <PanelFields
                      {...props}
                      clientFacts={clientFacts}
                      onDuplicated={props.onOpenTask}
                    />
                  </>
                }
                team={
                  <>
                    <DescriptionField
                      client={client}
                      recordId={task.id}
                      revision={task.revision}
                      value={task.description}
                      onSaved={props.onChanged}
                    />
                    <div ref={subtasks}>
                      <StepTitleHeld value={[props.stepTitle ?? '', props.onStepTitle]}>
                        <TeamSubtasks {...props} showTime={false} doors={false} />
                      </StepTitleHeld>
                    </div>
                    <ActivityLog
                      task={task}
                      onComment={(id) =>
                        setFocus((previous) => ({ id, visit: (previous?.visit ?? 0) + 1 }))
                      }
                    />
                  </>
                }
                agent={<PanelAgent {...props} />}
              />
            </div>
          </div>
        }
        chat={
          <>
            {task.time === null ? (
              <p className="card__sub">Time tracking is unavailable.</p>
            ) : (
              <TimeLog
                client={client}
                taskId={task.id}
                taskKey={task.key}
                taskTitle={task.title}
                time={task.time}
                estimateMinutes={task.estimateMinutes}
                showAll={props.showAllTime}
                onShowAll={props.onShowAllTime}
                onChanged={props.onChanged}
                compact
              />
            )}
            <div className="dchat__talk">
              <Comments
                grantKey={props.grantKey}
                client={client}
                recordId={task.id}
                revision={task.revision}
                comments={task.comments}
                refusal={props.commentRefusal}
                onRefused={props.onCommentRefused}
                onPosted={props.onChanged}
                draft={props.commentDraft}
                onDraft={props.onCommentDraft}
                editing={props.commentEdit}
                onEditing={props.onCommentEdit}
                scope="split"
                focusComment={focus}
              />
            </div>
          </>
        }
      />
    </div>
  );
}
