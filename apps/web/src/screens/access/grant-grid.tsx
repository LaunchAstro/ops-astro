// SPDX-License-Identifier: AGPL-3.0-only
//
// The grant screen's grid: one row per permission under its area heading,
// the plain name in bold and one grey line under it, and on the right one
// column of level ticks, View, Edit and Full access, every row's ticks lined
// up under the column headers and a blank where a row offers no such level.
// Nothing ticked is no access. An area heading opens and closes its rows and
// counts, in the same right-hand column, the rows that give any access. A
// row whose held actions equal no level says Custom; any row's Details lists
// each action alone with its own tick, and where several clients hold
// different things, which of them holds each. A money level says it needs a
// second factor in the last hour.

import { useState, type ReactElement } from 'react';
import { Button, Checkbox } from '@launchastro/ui';
import { canChoose, keyOf, toggled, type Choices, type Row } from './grant-choices.ts';
import { levelName, offered, OFFERABLE, type Level } from './levels.ts';
import { asksStepUp, levelsOf, levelWord, STEP_UP_WORDS, type Area } from './words.ts';

type Permission = Area['permissions'][number];

/** A tick with its label, box and words centred on one line. */
export const Tick = (props: {
  readonly label: string;
  readonly words: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: () => void;
}): ReactElement => (
  <span className="tick">
    <Checkbox
      label={props.label}
      checked={props.checked}
      disabled={props.disabled === true}
      onChange={props.onChange}
    />
    <span className="tick__label">{props.words}</span>
  </span>
);

/** The levels of a permission that need the money step-up, in words, or nothing. */
function moneyWords(collection: string): string {
  const money = [...offered(collection)]
    .filter(([, actions]) => actions.some((action) => asksStepUp(`${collection}:${action}`)))
    .map(([level]) => levelName(level));
  if (money.length === 0) return '';
  return ` ${money.join(' and ')} ${money.length === 1 ? 'needs' : 'need'} ${STEP_UP_WORDS.team.replace(/^needs /u, '')}.`;
}

/** Where an action is held across the scope's places: all, some (naming them), or none. */
function heldWhere(row: Row, action: string, clientName: (id: string) => string): string {
  const holding = row.places.filter((place) => place.held.includes(action));
  if (holding.length === 0 || holding.length === row.places.length) return '';
  return ` (held on ${holding.map((place) => (place.clientId === null ? 'the business' : clientName(place.clientId))).join(', ')})`;
}

/** Each action of a permission alone: ticked where every place holds it or it is ticked here. */
function Details(props: {
  readonly permission: Permission;
  readonly row: Row;
  readonly choice: Choices;
  readonly clientName: (id: string) => string;
}): ReactElement {
  const { permission, row, choice } = props;
  return (
    <div className="permgrid__details" data-details={permission.collection}>
      {levelsOf(permission.collection).map((action) => {
        const key = keyOf({ collection: permission.collection, action });
        const word = levelWord(permission.collection, action);
        const everywhere =
          row.places.length > 0 && row.places.every((place) => place.held.includes(action));
        return (
          <span key={key} data-level={key}>
            <Tick
              label={`${permission.name}: ${word}`}
              words={`${word}${heldWhere(row, action, props.clientName)}`}
              checked={everywhere || choice.ticked.has(key)}
              disabled={everywhere}
              onChange={() => choice.tick(key)}
            />
          </span>
        );
      })}
    </div>
  );
}

/** One level's cell: its tick, or a blank where the permission offers no such level. */
function LevelCell(props: {
  readonly permission: Permission;
  readonly row: Row;
  readonly level: Exclude<Level, 'none'>;
  readonly choice: Choices;
}): ReactElement {
  const { permission, row, level } = props;
  if (!offered(permission.collection).has(level)) return <span className="permgrid__cell" />;
  const fixed = row.shown === row.level && row.level === level;
  return (
    <span className="permgrid__cell" data-level-pick={`${permission.collection} ${level}`}>
      <Tick
        label={`${permission.name}: ${levelName(level)}`}
        words={levelName(level)}
        checked={row.shown === level}
        disabled={fixed || (row.shown !== level && !canChoose(permission.collection, row, level))}
        onChange={() => props.choice.choose(permission.collection, level)}
      />
    </span>
  );
}

/** One permission's row: name, line and money words on the left, its level ticks on the right. */
function PermissionRow(props: {
  readonly permission: Permission;
  readonly choice: Choices;
  readonly clientName: (id: string) => string;
}): ReactElement {
  const { permission, choice } = props;
  const row = choice.rowFor(permission.collection);
  const [open, setOpen] = useState(false);
  return (
    <div className="permgrid__row" data-permission={permission.collection} data-shown={row.shown}>
      <div className="permgrid__what">
        <strong>{permission.name}</strong>
        <span className="card__sub">
          {permission.line}
          {moneyWords(permission.collection)}
        </span>
        {row.broader === 'none' ? null : (
          <span className="card__sub" data-broader>
            {`Whole business: ${levelName(row.broader)} also applies`}
          </span>
        )}
        <span className="permgrid__more">
          {row.shown === 'custom' ? <span data-row-custom>Custom</span> : null}
          <span data-act="details">
            <Button variant="ghost" onClick={() => setOpen(!open)}>
              {open ? 'Hide details' : 'Details'}
            </Button>
          </span>
        </span>
        {open ? (
          <Details
            permission={permission}
            row={row}
            choice={choice}
            clientName={props.clientName}
          />
        ) : null}
      </div>
      <div className="permgrid__ticks">
        {OFFERABLE.map((level) => (
          <LevelCell key={level} permission={permission} row={row} level={level} choice={choice} />
        ))}
      </div>
    </div>
  );
}

/** One area: its heading with a count of rows giving any access, and when open its rows. */
function AreaRows(props: {
  readonly area: Area;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly choice: Choices;
  readonly clientName: (id: string) => string;
}): ReactElement {
  const { area, choice } = props;
  const count = area.permissions.filter((each) => choice.gives(each.collection)).length;
  return (
    <div className="permgrid__area" data-area={area.id}>
      <div className="permgrid__heading">
        <span data-area-toggle>
          <button
            type="button"
            className="permgrid__toggle"
            aria-expanded={props.open}
            onClick={props.onToggle}
          >
            <span aria-hidden="true">{props.open ? '▾' : '▸'}</span>
            <span>{area.name}</span>
          </button>
        </span>
        <span className="permgrid__count" data-area-count>
          {`${String(count)}/${String(area.permissions.length)}`}
        </span>
      </div>
      {props.open
        ? area.permissions.map((each) => (
            <PermissionRow
              key={each.collection}
              permission={each}
              choice={choice}
              clientName={props.clientName}
            />
          ))
        : null}
    </div>
  );
}

/** The grid: the column headers, then each area the search leaves. */
export function Grid(props: {
  readonly areas: readonly Area[];
  readonly searching: boolean;
  readonly choice: Choices;
  readonly clientName: (id: string) => string;
}): ReactElement {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  return (
    <div className="permgrid" data-grid>
      <div className="permgrid__head" aria-hidden="true">
        <span>Permission</span>
        <span className="permgrid__ticks">
          {OFFERABLE.map((level) => (
            <span key={level} className="permgrid__cell">
              {levelName(level)}
            </span>
          ))}
        </span>
      </div>
      {props.areas.map((area) => (
        <AreaRows
          key={area.id}
          area={area}
          open={props.searching || opened.has(area.id)}
          onToggle={() => setOpened(toggled(opened, area.id))}
          choice={props.choice}
          clientName={props.clientName}
        />
      ))}
    </div>
  );
}
