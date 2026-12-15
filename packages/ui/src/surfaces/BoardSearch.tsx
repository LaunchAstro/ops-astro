// SPDX-License-Identifier: AGPL-3.0-only
//
// The board's search field and its typeahead (MP-5-5, B-01, B-03). From two
// characters it suggests filters and row names; arrows move, Enter takes the
// marked suggestion or commits what was typed. Escape, blur and an outside
// press close it. Backspace in an empty field drops the last filter. Group
// headings and the "+n more" line are presentation, so the keyboard only ever
// lands on an option. Focus stays in the field (the WAI-ARIA combobox pattern):
// it points `aria-activedescendant` at the marked option, so a screen reader
// hears the mark move.

import {
  Fragment,
  useEffect,
  useId,
  useRef,
  type RefObject,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { Icon } from '../primitives/Icon.tsx';
import { suggest } from '../board/typeahead.ts';
import type { Facet, Filters, SuggestionItem } from '../board/types.ts';

export interface BoardSearchProps<Row> {
  readonly facets: readonly Facet<Row>[];
  readonly names: readonly string[];
  readonly noun: string;
  /** What is already on; it is never suggested again. */
  readonly have: Filters;
  readonly onCommit: (raw: string) => void;
  readonly onTake: (item: SuggestionItem) => void;
  readonly onDropLast: () => void;
}

export function BoardSearch<Row>(props: BoardSearchProps<Row>): ReactElement {
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const listId = useId();
  const groups = open ? suggest({ ...props, q: draft }) : [];
  useOutsideClose(open, host, setOpen);
  const done = (): void => {
    setDraft('');
    setOpen(false);
    setActive(0);
  };
  const take = (item: SuggestionItem): void => {
    props.onTake(item);
    done();
  };
  const items = groups.flatMap((group) => group.items);
  const onKeyDown = keysOf({ props, items, active, draft });

  return (
    <div className="cbdm__search" ref={host}>
      <Icon name="search" size="xs" />
      <input
        className="cbd__barq"
        data-board-search=""
        type="search"
        role="combobox"
        aria-label={`Search ${props.noun}s`}
        aria-expanded={groups.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={items[active] === undefined ? undefined : optionId(listId, active)}
        placeholder="Add another…"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setOpen(true);
          setActive(0);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => onKeyDown(event, { take, done, setOpen, setActive })}
      />
      {groups.length === 0 ? null : (
        <Suggestions id={listId} groups={groups} active={active} onTake={take} />
      )}
    </div>
  );
}

/** The id of the option at `index` in the whole list, unique to this field. */
function optionId(listId: string, index: number): string {
  return `${listId}-${String(index)}`;
}

/** A press outside the search closes its suggestions. */
function useOutsideClose(
  open: boolean,
  host: RefObject<HTMLDivElement | null>,
  setOpen: (open: boolean) => void,
): void {
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent): void => {
      if (event.target instanceof Node && host.current?.contains(event.target) !== true)
        setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => {
      document.removeEventListener('mousedown', outside);
    };
  }, [open, host, setOpen]);
}

/**
 * The field's keys: the arrows move the mark, Enter takes the marked
 * suggestion or commits the draft, Escape closes, and Backspace on an empty
 * field drops the last filter. None of them acts while an input method is
 * composing.
 */
function keysOf<Row>(at: {
  readonly props: BoardSearchProps<Row>;
  readonly items: readonly SuggestionItem[];
  readonly active: number;
  readonly draft: string;
}) {
  const { props, items, active, draft } = at;
  return (
    event: KeyboardEvent<HTMLInputElement>,
    to: {
      readonly take: (item: SuggestionItem) => void;
      readonly done: () => void;
      readonly setOpen: (open: boolean) => void;
      readonly setActive: (next: (current: number) => number) => void;
    },
  ): void => {
    // A key that confirms or moves an input method's candidate is the method's.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (items.length === 0) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      to.setActive((current) => (current + step + items.length) % items.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const marked = items[active];
      if (marked !== undefined) {
        to.take(marked);
      } else if (draft.trim() !== '') {
        props.onCommit(draft);
        to.done();
      }
    } else if (event.key === 'Escape') {
      // Escape closes the suggestions and keeps the typed words: a search
      // field's own Escape would clear them. On an empty field it is the page's.
      if (items.length > 0 || draft !== '') event.preventDefault();
      to.setOpen(false);
    } else if (event.key === 'Backspace' && draft === '') {
      props.onDropLast();
    }
  };
}

function Suggestions(props: {
  readonly id: string;
  readonly groups: ReturnType<typeof suggest>;
  readonly active: number;
  readonly onTake: (item: SuggestionItem) => void;
}): ReactElement {
  const { groups } = props;
  const offsets = groups.map((_, index) =>
    groups.slice(0, index).reduce((sum, group) => sum + group.items.length, 0),
  );
  return (
    <ul className="cbdta" role="listbox" id={props.id}>
      {groups.map((group, index) => (
        // On the Clients board the client filters and the row names are both labelled Clients.
        <Fragment key={group.items[0]?.text === undefined ? group.label : 'names'}>
          <li className="cbdta__gh" role="presentation">
            {group.label}
          </li>
          {group.items.map((item, at) => (
            <li
              key={item.facetId ?? item.label}
              id={optionId(props.id, (offsets[index] ?? 0) + at)}
              className="sel__opt cbdta__opt"
              role="option"
              aria-selected={(offsets[index] ?? 0) + at === props.active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                if (event.button === 0) props.onTake(item);
              }}
            >
              {item.label}
              <span className="cbdta__k">{item.kind}</span>
            </li>
          ))}
          {group.more > 0 ? (
            <li className="cbdta__more" role="presentation">
              +{group.more} more — keep typing
            </li>
          ) : null}
        </Fragment>
      ))}
    </ul>
  );
}
