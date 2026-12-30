// SPDX-License-Identifier: AGPL-3.0-only
//
// The dock task panel's tags (MP-4-11, CS-4.19 to CS-4.21; DP-26 to DP-28).
//
// The task's tags are chips, each with a × that removes it
// (`task.remove_tag`). The field is a combobox: focus loads the business's
// vocabulary once (`tag.list`) and opens the menu; typing filters it
// (`tag-rows.ts`), which sends nothing; ↑ and ↓ move the marked row; Enter or
// a press chooses it. An existing tag goes on through `task.add_tag`; the
// "new tag" row creates the name (`tag.create`), then adds it. Typed text is
// never a tag until a row is chosen: leaving the field keeps nothing.
//
// **The menu's Escape is the menu's.** It closes the menu and is marked
// handled, so the panel around it stays open (TR-A3-3).

import { useState, type ReactElement, type ReactNode } from 'react';
import { Chip } from '@launchastro/ui';
import {
  isRefusal,
  isUnavailable,
  type CallResult,
  type CommandOutcome,
  type OperationsClient,
} from '../../operations/client.ts';
import type {
  InternalTaskDetail as Task,
  TagListResult,
  TagView,
} from '../../../../../packages/core-wire/src/index.ts';
import { useCommand } from '../../records/use-command.ts';
import { TagPicker, useTagPicker } from '../tags/TagPicker.tsx';
import { useFieldId } from './field-ids.ts';
import { tagRows, type TagRow } from './tag-rows.ts';

export interface TagFieldProps {
  readonly client: OperationsClient;
  readonly task: Task;
  readonly onChanged: () => void;
  readonly children?: ReactNode;
}

/** The new name, then the task carrying it; a refusal of either is the answer. */
async function createThenAdd(
  client: OperationsClient,
  recordId: string,
  name: string,
): Promise<CallResult<CommandOutcome>> {
  const made = await client.mutate('tag.create', { name });
  if (isRefusal(made) || isUnavailable(made)) return made;
  const tagId = made.value.detail?.['tagId'];
  return await client.mutate('task.add_tag', { recordId, tagId });
}

/** The vocabulary, read once on the first focus and again after a new name. */
function useVocabulary(client: OperationsClient) {
  const [tags, setTags] = useState<readonly TagView[] | null>(null);
  const load = async (): Promise<void> => {
    if (tags !== null) return;
    const answer = await client.read<TagListResult>('tag.list', {});
    setTags(isRefusal(answer) || isUnavailable(answer) ? [] : answer.value.tags);
  };
  return { tags, load, forget: () => setTags(null) };
}

/** The three writes: add a chosen tag, create a new one and add it, remove one. */
function useTagWrites(
  props: TagFieldProps,
  field: ReturnType<typeof useTagPicker>,
  vocabulary: ReturnType<typeof useVocabulary>,
) {
  const { client, task } = props;
  const { busy, because, run } = useCommand();
  const landed = (settlement: { readonly kind: string }): void => {
    if (settlement.kind !== 'ok') return;
    field.type('');
    props.onChanged();
  };
  const choose = (row: TagRow): void => {
    if (row.kind === 'tag') {
      run(() => client.mutate('task.add_tag', { recordId: task.id, tagId: row.tag.id }), landed);
    } else {
      vocabulary.forget();
      run(() => createThenAdd(client, task.id, row.name), landed);
    }
  };
  const remove = (tag: TagView): void =>
    run(() => client.mutate('task.remove_tag', { recordId: task.id, tagId: tag.id }), landed);
  return { busy, because, choose, remove };
}

export function TagField(props: TagFieldProps): ReactElement {
  const { task } = props;
  const vocabulary = useVocabulary(props.client);
  const idPrefix = useFieldId()('panel-tag');
  const field = useTagPicker();
  const { busy, because, choose, remove } = useTagWrites(props, field, vocabulary);
  const rows =
    field.open && vocabulary.tags !== null ? tagRows(vocabulary.tags, task.tags, field.typed) : [];
  return (
    <div className="tf__tags" data-panel-field="tags">
      <div className="tf__row">
        <label className="tf__k" htmlFor={`${idPrefix}-input`}>
          Tags
        </label>
        <TagPicker
          prefix="panel-tag"
          ids={idPrefix}
          menuLabel="Tags"
          field={field}
          empty={task.tags.length === 0}
          busy={busy}
          onFocus={() => void vocabulary.load()}
          options={rows.map((row) => ({
            id: row.kind === 'tag' ? row.tag.id : 'new',
            label: row.kind === 'tag' ? row.tag.name : `New tag “${row.name}”`,
            onSelect: () => choose(row),
          }))}
        />
      </div>
      {props.children}
      <div className="tf__tag-chips">
        <TagChips tags={task.tags} busy={busy} onRemove={remove} />
      </div>
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </div>
  );
}

/** The task's tags, each with the × that takes it off this task. */
function TagChips(props: {
  readonly tags: readonly TagView[];
  readonly busy: boolean;
  readonly onRemove: (tag: TagView) => void;
}): ReactElement {
  return (
    <>
      {props.tags.map((tag) => (
        <Chip
          key={tag.id}
          kind="tag"
          id={tag.id}
          name={tag.name}
          disabled={props.busy}
          onRemove={() => props.onRemove(tag)}
        />
      ))}
    </>
  );
}
