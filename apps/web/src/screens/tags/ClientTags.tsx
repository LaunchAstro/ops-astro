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

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { TagPicker, useTagPicker } from './TagPicker.tsx';
import { ClientTagManagement } from './ClientTagManager.tsx';
import { Chip } from '@launchastro/ui';
import type {
  ClientTagListResult,
  RecordTagView,
} from '../../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { useContactWrite, type ContactWrite } from '../contacts/contact-write.ts';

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
}

/** What is typed, whether the menu is open, its marked row, and the writes. */
function useTagBox(props: ClientTagsProps) {
  const { client, clientId } = props;
  const business = useBusinessTags(client);
  const write: ContactWrite = useContactWrite(
    async (name, body, options) => await client.mutate(name, body, options),
    () => client.newOperationId(),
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

export function ClientTags(props: ClientTagsProps): ReactElement {
  if (props.archived) {
    return (
      <section className="tf__tags" aria-label="Tags" data-client-tags>
        <h3 className="card__title">Tags</h3>
        {props.tags.length === 0 ? <p className="card__sub">No tags.</p> : null}
        <div className="tf__tag-chips">
          {props.tags.map((tag) => (
            <span className="chip chip--soft chip--tag" key={tag.recordId}>
              {tag.name}
            </span>
          ))}
        </div>
      </section>
    );
  }
  return <EditableTags {...props} />;
}

function EditableTags(props: ClientTagsProps): ReactElement {
  const box = useTagBox(props);
  const { busy, because } = box.write;
  return (
    <section className="tf__tags" aria-label="Tags" data-client-tags>
      <h3 className="card__title">Tags</h3>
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
    </section>
  );
}
