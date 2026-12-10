// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT'S TAGS: the tags the client carries, as
// `record.get` lists them, each a chip whose × removes it (`record.unlink`),
// and one type-ahead box. Mount reads the business's client tags
// (`client_tag.list`, never the task tags) and opens the menu; typing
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

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { ClientTagManager } from './ClientTagManager.tsx';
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

interface Menu {
  readonly open: boolean;
  readonly rows: readonly Row[];
  readonly marked: number;
  readonly mark: (index: number) => void;
  readonly choose: (row: Row) => void;
  readonly close: () => void;
}

/** ↑ and ↓ move the marked row, Enter chooses it, and Escape closes only the menu. */
function onMenuKey(event: KeyboardEvent<HTMLInputElement>, menu: Menu): void {
  if (event.key === 'Escape' && menu.open) {
    event.preventDefault();
    event.stopPropagation();
    menu.close();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    menu.mark(Math.min(Math.max(menu.marked + step, 0), Math.max(menu.rows.length - 1, 0)));
  } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
    event.preventDefault();
    const row = menu.rows[menu.marked];
    if (row !== undefined) menu.choose(row);
  }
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
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const [marked, mark] = useState(0);
  const type = (text: string): void => {
    setTyped(text);
    mark(0);
  };
  const changed = (): void => {
    type('');
    void business.load();
    props.onChanged();
  };
  const choose = (row: Row): void => {
    setOpen(false);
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
    open && business.tags !== null
      ? clientTagRows(business.tags, props.tags, typed, business.canManage)
      : [];
  const menu: Menu = { open, rows, marked, mark, choose, close: () => setOpen(false) };
  /** Opens the menu, reading the business's client tags the first time. */
  const show = (): void => {
    setOpen(true);
    if (business.tags === null) void business.load();
  };
  return { write, typed, type, show, menu, remove, business, changed };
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
  const [managing, setManaging] = useState(false);
  return (
    <section className="tf__tags" aria-label="Tags" data-client-tags>
      <h3 className="card__title">Tags</h3>
      <div className="tf__row">
        <input
          id="client-tag-input"
          className="input"
          role="combobox"
          aria-label="Add a tag"
          aria-expanded={box.menu.rows.length > 0}
          aria-controls="client-tag-menu"
          aria-autocomplete="list"
          placeholder={props.tags.length === 0 ? 'Add a tag…' : 'Add another…'}
          disabled={busy}
          value={box.typed}
          onFocus={box.show}
          onBlur={box.menu.close}
          onChange={(event) => {
            box.type(event.target.value);
            box.show();
          }}
          onKeyDown={(event) => onMenuKey(event, box.menu)}
        />
        <TagMenu {...box.menu} />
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
        <>
          <button
            type="button"
            className="btn"
            data-manage-client-tags
            aria-expanded={managing}
            disabled={busy}
            onClick={() => setManaging(!managing)}
          >
            Manage tags
          </button>
          {managing ? (
            <ClientTagManager
              tags={box.business.tags ?? []}
              write={box.write}
              onChanged={box.changed}
            />
          ) : null}
        </>
      ) : null}
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </section>
  );
}

/** The matching client tags and the "Add" row; hidden when there is nothing to offer. */
function TagMenu(props: Menu): ReactElement | null {
  if (props.rows.length === 0) return null;
  return (
    <ul id="client-tag-menu" className="menu menu--select" role="listbox" aria-label="Client tags">
      {props.rows.map((row, index) => (
        <li
          key={row.kind === 'tag' ? row.tag.recordId : 'new'}
          className="menu__opt"
          role="option"
          aria-selected={index === props.marked}
          data-client-tag-row={row.kind === 'tag' ? row.tag.recordId : 'new'}
          // The box keeps focus through the press, so its blur does not close
          // the menu before the click chooses; the keys are the box's.
          onMouseDown={(event) => event.preventDefault()}
          // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
          onClick={() => props.choose(row)}
        >
          {row.kind === 'tag' ? row.tag.name : `Add “${row.name}”`}
        </li>
      ))}
    </ul>
  );
}
