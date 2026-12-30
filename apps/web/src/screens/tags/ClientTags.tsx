// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT'S TAGS: the tags the client carries, as
// `record.get` lists them, each a chip whose × removes it (`record.unlink`),
// and one type-ahead box. Mount reads the business's client tags
// (`client_tag.list`, never the task tags). Focus opens the menu. Typing
// filters it, whatever its case, and sends nothing; ↑ and ↓ move the marked
// row and Enter or a press chooses it. A tag the business has goes on by its
// id (`record.link`); the "Add" row, offered for a name the business does not
// hold in any case, sends the name (`record.create` of type `client_tag`),
// which the server takes or makes, so a name typed twice is one tag. Typed
// text is never a tag until a row is chosen.
//
// Every write is one attempt with its own operation id, kept until an answer
// comes (`contacts/contact-write.ts`). An applied one reads the record and the
// tag list again. An archived client's tags read and offer no control. The
// menu's Escape is the menu's, so the panel around it stays open.
//
// On the client card the tags are one of the facts up front: read as chips
// (or "none tagged") until the pencil is on, then this box in the same place.
// The card's facts are a form while the pencil is on, so an Enter typed here
// is kept from saving them.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { TagPicker, useTagPicker } from './TagPicker.tsx';
import { ClientTagManagement } from './ClientTagManager.tsx';
import { Chip } from '@launchastro/ui';
import type {
  ClientTagListResult,
  RecordTagView,
} from '../../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { useContactWrite, type ContactWrite, type Unanswered } from '../contacts/contact-write.ts';

type Row =
  | { readonly kind: 'tag'; readonly tag: RecordTagView }
  | { readonly kind: 'new'; readonly name: string };

/**
 * The rows the menu offers: the business's client tags the client does not
 * carry, matching what is typed in any case, then "Add" for a typed name the
 * business does not hold in any case.
 */
export function clientTagRows(
  business: readonly RecordTagView[],
  carried: readonly RecordTagView[],
  typed: string,
  canManage = true,
): readonly Row[] {
  const name = typed.trim();
  const wanted = name.toLowerCase();
  const onClient = new Set(carried.map((tag) => tag.recordId));
  const rows: Row[] = business
    .filter((tag) => !onClient.has(tag.recordId) && tag.name.toLowerCase().includes(wanted))
    .map((tag) => ({ kind: 'tag', tag }));
  const held = [...business, ...carried].some((tag) => tag.name.toLowerCase() === wanted);
  if (canManage && name !== '' && !held) rows.push({ kind: 'new', name });
  return rows;
}

/** The business's client tags and management authority, read on mount and after each change. */
function useBusinessTags(client: OperationsClient) {
  const [held, setHeld] = useState<{
    readonly client: OperationsClient;
    readonly value: ClientTagListResult;
  } | null>(null);
  const request = useRef(0);
  const load = useCallback(async (): Promise<void> => {
    const sequence = ++request.current;
    const answer = await client.read<ClientTagListResult>('client_tag.list', {});
    if (sequence !== request.current) return;
    setHeld({
      client,
      value:
        isRefusal(answer) || isUnavailable(answer)
          ? { ok: true, tags: [], canManage: false }
          : answer.value,
    });
  }, [client]);
  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);
  const value = held?.client === client ? held.value : null;
  return { tags: value?.tags ?? null, canManage: value?.canManage === true, load };
}

export interface ClientTagsProps {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly tags: readonly RecordTagView[];
  readonly archived: boolean;
  readonly onChanged: () => void;
  /** Read as chips only, as the card's facts read until the pencil is on. */
  readonly readOnly?: boolean;
  /** The unanswered changes, held by the client record above its read. */
  readonly ids?: Unanswered;
}

/** What is typed, whether the menu is open, its marked row, and the writes. */
function useTagBox(props: ClientTagsProps) {
  const { client, clientId } = props;
  const business = useBusinessTags(client);
  const write: ContactWrite = useContactWrite(
    async (name, body, options) => await client.mutate(name, body, options),
    () => client.newOperationId(),
    props.ids,
  );
  const field = useTagPicker();
  const changed = (): void => {
    field.type('');
    void business.load();
    props.onChanged();
  };
  const choose = (row: Row): void => {
    if (row.kind === 'tag') {
      write.send('record.link', { recordId: clientId, tagRecordId: row.tag.recordId }, changed);
      return;
    }
    const body = { type: 'client_tag', clientRecordId: clientId, fields: { name: row.name } };
    write.send('record.create', body, changed);
  };
  const remove = (tag: RecordTagView): void => {
    write.send('record.unlink', { recordId: clientId, tagRecordId: tag.recordId }, changed);
  };
  const rows =
    field.open && business.tags !== null
      ? clientTagRows(business.tags, props.tags, field.typed, business.canManage)
      : [];
  const options = rows.map((row) => ({
    id: row.kind === 'tag' ? row.tag.recordId : 'new',
    label: row.kind === 'tag' ? row.tag.name : `Add “${row.name}”`,
    onSelect: () => choose(row),
  }));
  const loadIfMissing = (): void => {
    if (business.tags === null) void business.load();
  };
  return { write, field, options, loadIfMissing, remove, business, changed };
}

/** The Tags fact: its label above the chips, or above the box while it can change. */
function TagsFact(props: { readonly children: ReactNode }): ReactElement {
  return (
    <div
      className="clcard__fact clcard__fact--tags"
      role="group"
      aria-label="Tags"
      data-client-tags
      data-field="tags"
    >
      <span className="clcard__fk">Tags</span>
      <div className="clcard__fv">{props.children}</div>
    </div>
  );
}

/** An Enter in a box here is the box's own, never the card's Save. */
const keepEnter = (event: KeyboardEvent<HTMLDivElement>): void => {
  const typing = event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing;
  if (event.key === 'Enter' && typing) event.preventDefault();
};

export function ClientTags(props: ClientTagsProps): ReactElement {
  if (props.archived || props.readOnly === true) {
    return (
      <TagsFact>
        {props.tags.length === 0 ? <span className="clcard__none">none tagged</span> : null}
        <div className="tf__tag-chips">
          {props.tags.map((tag) => (
            <span className="chip chip--soft chip--tag" key={tag.recordId}>
              {tag.name}
            </span>
          ))}
        </div>
      </TagsFact>
    );
  }
  return <EditableTags {...props} />;
}

function EditableTags(props: ClientTagsProps): ReactElement {
  const box = useTagBox(props);
  const { busy, because } = box.write;
  return (
    <TagsFact>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- only stops a submit */}
      <div className="clcard__tagedit" onKeyDown={keepEnter}>
        <div className="tf__row">
          <TagPicker
            prefix="client-tag"
            menuLabel="Client tags"
            field={box.field}
            empty={props.tags.length === 0}
            busy={busy}
            onFocus={box.loadIfMissing}
            onType={box.loadIfMissing}
            options={box.options}
          />
        </div>
        <div className="tf__tag-chips">
          {props.tags.map((tag) => (
            <Chip
              key={tag.recordId}
              kind="tag"
              id={tag.recordId}
              name={tag.name}
              disabled={busy}
              onRemove={() => box.remove(tag)}
            />
          ))}
        </div>
        {box.business.canManage ? (
          <ClientTagManagement
            tags={box.business.tags ?? []}
            write={box.write}
            onChanged={box.changed}
          />
        ) : null}
        {because === null ? null : (
          <p className="field__error" role="alert">
            {because}
          </p>
        )}
      </div>
    </TagsFact>
  );
}
