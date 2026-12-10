// SPDX-License-Identifier: AGPL-3.0-only
//
// The board machine's chip row (U09, DS-COMP-16): the presets, the modes with
// their live counts, and a tag for every filter or phrase the presets on
// cannot show, each tag dropping its own. Every press is a view change sent
// to the machine; nothing here writes a record.

import type { ReactElement, RefObject } from 'react';
import { presetCount } from '../board/filters.ts';
import type { BoardAction, BoardView, Facet, Preset } from '../board/types.ts';
import { MockRegion } from '../kit/blocks.tsx';
import { initials } from '../kit/marks.tsx';
import { Icon } from '../primitives/Icon.tsx';
import { BOARD_ICONS, STACK_TIP, type BoardMode } from './board-props.ts';

export function ChipRow<Row>(props: {
  readonly chipRow: RefObject<HTMLDivElement | null>;
  readonly rows: readonly Row[];
  readonly presets: readonly Preset[];
  readonly modes: readonly BoardMode<Row>[];
  readonly facets: readonly Facet<Row>[];
  readonly hay: (row: Row) => string;
  readonly view: BoardView;
  readonly dispatch: (action: BoardAction) => void;
}): ReactElement {
  const { view, dispatch } = props;
  const onPresets = onPresetsOf(props.presets, view);
  const shownByPreset = new Set(onPresets.flatMap((preset) => preset.facetIds));
  const chip = (preset: Preset): ReactElement => (
    <PresetChip
      key={preset.id}
      preset={preset}
      on={onPresets.includes(preset)}
      count={presetCount(props.rows, preset, props.facets, props.hay)}
      onPress={(stack) => {
        dispatch({ type: 'preset', id: preset.id, stack });
      }}
    />
  );
  const mock = props.presets.filter((preset) => preset.mock === true);
  return (
    <div className="cbd__filters cbd__filters--cat" ref={props.chipRow}>
      {props.modes.map((one) => (
        <ModeChip key={one.id} mode={one} on={view.mode === one.id} dispatch={dispatch} />
      ))}
      {props.presets.filter((preset) => preset.mock !== true).map((one) => chip(one))}
      {/* Made-up chips (no catalogue yet) sit together under the one mock label. */}
      {mock.length === 0 ? null : <MockRegion word>{mock.map((one) => chip(one))}</MockRegion>}
      <FilterTags facets={props.facets} view={view} hidden={shownByPreset} dispatch={dispatch} />
    </div>
  );
}

/** A tag for every filter the presets on cannot show, then every phrase. */
function FilterTags<Row>(props: {
  readonly facets: readonly Facet<Row>[];
  readonly view: BoardView;
  readonly hidden: ReadonlySet<string>;
  readonly dispatch: (action: BoardAction) => void;
}): ReactElement {
  const { view, dispatch } = props;
  return (
    <>
      {view.ids
        .filter((id) => !props.hidden.has(id))
        .map((id) => props.facets.find((facet) => facet.id === id))
        .map((facet) =>
          facet === undefined ? null : (
            <Tag
              key={facet.id}
              kind={facet.kind}
              label={facet.label}
              onDrop={() => {
                dispatch({ type: 'drop', id: facet.id });
              }}
            />
          ),
        )}
      {view.text.map((term) => (
        <Tag
          key={`text:${term}`}
          kind="Text"
          label={term}
          onDrop={() => {
            dispatch({ type: 'dropText', text: term });
          }}
        />
      ))}
    </>
  );
}

/** The presets whose every filter is on, and one of no filters (All tasks) while nothing narrows. */
function onPresetsOf(presets: readonly Preset[], view: BoardView): readonly Preset[] {
  const open = view.ids.length === 0 && view.text.length === 0 && view.mode === null;
  return presets.filter((preset) =>
    preset.facetIds.length === 0 ? open : preset.facetIds.every((id) => view.ids.includes(id)),
  );
}

function ModeChip<Row>(props: {
  readonly mode: BoardMode<Row>;
  readonly on: boolean;
  readonly dispatch: (action: BoardAction) => void;
}): ReactElement {
  const { mode } = props;
  return (
    <button
      className={`cbd__mode${props.on ? ' is-on' : ''}`}
      data-mode={mode.id}
      type="button"
      aria-pressed={props.on}
      {...(mode.badge === undefined ? {} : { title: mode.badge.title })}
      onClick={() => {
        props.dispatch({ type: 'mode', id: mode.id });
      }}
    >
      <Icon name="eye" size="xs" />
      {mode.label}
      {mode.badge === undefined ? null : (
        <span className="cbd__count cbd__count--accent">{mode.badge.count}</span>
      )}
    </button>
  );
}

function PresetChip(props: {
  readonly preset: Preset;
  readonly on: boolean;
  readonly count: number;
  readonly onPress: (stack: boolean) => void;
}): ReactElement {
  const variant = props.preset.variant === undefined ? '' : ` cbd__preset--${props.preset.variant}`;
  // A flag, never a count (P-13): the chip says why in its title.
  const flag = props.preset.flag;
  return (
    <button
      className={`cbd__preset${variant}${props.on ? ' is-on' : ''}${flag === undefined ? '' : ' is-flagged'}`}
      data-preset={props.preset.id}
      type="button"
      aria-pressed={props.on}
      aria-label={props.preset.label}
      title={`${props.preset.label}${flag === undefined ? '' : ` · ${flag}`}${props.preset.variant === 'cat' ? '' : STACK_TIP}`}
      onClick={(event) => {
        props.onPress(event.shiftKey || props.preset.variant === 'cat');
      }}
    >
      <span className="cbd__presi" data-icon={props.preset.icon} aria-hidden="true">
        {props.preset.variant === 'viewer' ? (
          initials(props.preset.label)
        ) : (
          <Icon name={BOARD_ICONS[props.preset.icon ?? ''] ?? 'document'} size="xs" />
        )}
      </span>
      <span className="cbd__presetw">{props.preset.label}</span>
      {props.preset.uncounted === true || props.preset.variant === 'viewer' ? null : (
        <span className="cbd__count">{props.count}</span>
      )}
    </button>
  );
}

function Tag(props: {
  readonly kind: string;
  readonly label: string;
  readonly onDrop: () => void;
}): ReactElement {
  return (
    <span className="cbd__tag">
      <span className="cbd__tagk">{props.kind}</span>
      {props.label}
      <button
        className="cbd__tagx"
        type="button"
        aria-label={`Remove ${props.label}`}
        onClick={props.onDrop}
      >
        ×
      </button>
    </span>
  );
}
