// SPDX-License-Identifier: AGPL-3.0-only
//
// The questionnaire's row answers. Repeatable text gives each entry a numbered box, at least
// the question's minimum; repeatable fields give each row a box per column (an offer and its
// price); "Add another" opens a row and each row has its own remove. Repeatable lines keep one
// line per entry, with an empty line always last, so a new line appears as the person types.
// Every change is handed up whole and saves as any answer does.

import { useState, type ReactElement } from 'react';
import { Button, TextField } from '@launchastro/ui';
import {
  decodeFields,
  encodeFields,
  linesOf,
  rowsOf,
  trimmed,
  writeLines,
  type ControlProps,
} from './shared.ts';

function RemoveRow(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <span>
      <Button variant="text" icon="cross-small" disabled={props.disabled} onClick={props.onClick}>
        {props.label}
      </Button>
    </span>
  );
}

function Box(props: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly multiline: boolean;
  readonly onChange: (value: string) => void;
}): ReactElement {
  return (
    <div data-voice-field={props.label}>
      <TextField
        label={props.label}
        multiline={props.multiline}
        value={props.value}
        disabled={props.disabled}
        onChange={props.onChange}
      />
    </div>
  );
}

/** One row of a fields question: a box per column, or an earlier entry that reads as it was. */
function FieldsRow(props: {
  readonly fields: readonly string[];
  readonly row: string;
  readonly number: number;
  readonly disabled: boolean;
  readonly write: (row: string) => void;
}): ReactElement {
  const { fields, row, number } = props;
  const decoded = decodeFields(fields, row);
  if (decoded.legacy !== '') {
    return (
      <p className="field__hint" data-voice-retained>
        Earlier saved entry {number}: {decoded.legacy}
      </p>
    );
  }
  // One line a box, side by side; a value saved with a line break keeps a box that holds it.
  return (
    <div className="grid g3">
      {fields.map((label, position) => (
        <Box
          key={label}
          label={`${label} ${String(number)}`}
          value={decoded.values[position] ?? ''}
          disabled={props.disabled}
          multiline={(decoded.values[position] ?? '').includes('\n')}
          onChange={(text) => {
            const values = decoded.values.map((value, at) => (at === position ? text : value));
            props.write(
              values.some((value) => value.trim() !== '') ? encodeFields(fields, values) : '',
            );
          }}
        />
      ))}
    </div>
  );
}

/** One numbered row: its box, or a box per column, and its remove. */
function Row(props: {
  readonly fields: readonly string[];
  readonly row: string;
  readonly index: number;
  readonly disabled: boolean;
  readonly removable: boolean;
  readonly write: (row: string) => void;
  readonly remove: () => void;
}): ReactElement {
  const { fields, row, index, disabled } = props;
  return (
    <div className="stack" data-voice-row={index}>
      {fields.length > 0 ? (
        <FieldsRow
          fields={fields}
          row={row}
          number={index + 1}
          disabled={disabled}
          write={props.write}
        />
      ) : (
        <Box
          label={`Entry ${String(index + 1)}`}
          value={row}
          disabled={disabled}
          multiline
          onChange={props.write}
        />
      )}
      <RemoveRow
        label={`Remove entry ${String(index + 1)}`}
        disabled={disabled || !props.removable}
        onClick={props.remove}
      />
    </div>
  );
}

/** Repeatable text and repeatable fields: numbered rows, added and removed one at a time. */
export function RepeatableRows(props: ControlProps): ReactElement {
  const { question, answer, disabled } = props;
  const { control } = question;
  const fields = control.kind === 'repeatable-fields' ? control.fields : [];
  const minimum = control.kind === 'repeatable-text' ? control.minimumRows : 1;
  const [extra, setExtra] = useState(0);
  const rows = [...rowsOf(answer.main, minimum), ...Array.from({ length: extra }, () => '')];
  // Rows opened and still empty stay drawn while another row is typed in.
  const save = (next: readonly string[], drawn: number): void => {
    const main = trimmed(next);
    props.onChange({ ...answer, main });
    setExtra(Math.max(0, drawn - Math.max(minimum, main.length)));
  };
  return (
    <div className="stack" data-voice-rows>
      {rows.map((row, index) => (
        <Row
          // oxlint-disable-next-line react/no-array-index-key -- a row is its place in the answer
          key={index}
          fields={fields}
          row={row}
          index={index}
          disabled={disabled}
          removable={rows.length > minimum || row !== ''}
          write={(text) => {
            save(
              rows.map((each, at) => (at === index ? text : each)),
              rows.length,
            );
          }}
          remove={() => {
            save(
              rows.filter((_, at) => at !== index),
              0,
            );
          }}
        />
      ))}
      {disabled ? null : (
        <span>
          <Button onClick={() => setExtra(extra + 1)}>Add another</Button>
        </span>
      )}
    </div>
  );
}

/** Repeatable lines: one line per entry, saved as one text, a new line always ready. */
export function RepeatableLines(props: ControlProps): ReactElement {
  const { question, answer, disabled } = props;
  const { control } = question;
  const entry =
    control.kind === 'repeatable-lines' && control.entryLabel !== '' ? control.entryLabel : 'Entry';
  const lines = linesOf(answer.main);
  const save = (next: readonly string[]): void => {
    props.onChange({ ...answer, main: writeLines(next) });
  };
  return (
    <div className="stack" data-voice-rows>
      {control.kind === 'repeatable-lines' && control.help !== '' ? (
        <p className="field__hint">{control.help}</p>
      ) : null}
      {lines.map((line, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- a line is its place in the answer
        <div key={index} className="stack" data-voice-row={index}>
          <Box
            label={`${entry} ${String(index + 1)}`}
            value={line}
            disabled={disabled}
            multiline={false}
            onChange={(text) => {
              save(lines.map((each, at) => (at === index ? text : each)));
            }}
          />
          {disabled || (line === '' && index === lines.length - 1) ? null : (
            <RemoveRow
              label={`Remove ${entry} ${String(index + 1)}`}
              disabled={disabled}
              onClick={() => {
                save(lines.filter((_, at) => at !== index));
              }}
            />
          )}
        </div>
      ))}
    </div>
  );
}
