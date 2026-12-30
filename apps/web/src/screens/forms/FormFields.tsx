// SPDX-License-Identifier: AGPL-3.0-only
//
// A form's fields (#4206). What still stops it from being published is named beside the field it
// is about, and so is what the server refused. Someone who may not change the form sees the same
// fields, held.

import type { ReactElement } from 'react';
import { Select, TextField } from '@launchastro/ui';
import type { FormContent, FormExtra } from '../../../../../packages/core-wire/src/index.ts';
import { lacking, type Beside, type Typed } from './form-draft.ts';
import type { Problem } from './form-write.ts';
import { QuestionFields } from './QuestionFields.tsx';

export interface FieldsProps {
  readonly shown: Typed;
  readonly manage: boolean;
  readonly problem: Problem | null;
  readonly change: (next: {
    readonly name?: string;
    readonly draft?: Partial<FormContent>;
  }) => void;
}

function besideOf(props: FieldsProps): Beside {
  const missing = lacking(props.shown.draft);
  return (field) => {
    const refused = props.problem?.fields.some(
      (one) => one === field || one.startsWith(`${field}.`),
    );
    if (refused === true && props.problem !== null) return { error: props.problem.words };
    return missing.has(field) ? { needed: 'Needed before you can publish.' } : {};
  };
}

/** One text of the form, with its own hint, or what is said beside it. */
function Text(props: {
  readonly field: string;
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly most: number;
  readonly many?: boolean;
  readonly beside: Beside;
  readonly manage: boolean;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const { error, needed } = props.beside(props.field);
  return (
    <div data-field={props.field} data-needed={needed === undefined ? undefined : ''}>
      <TextField
        label={props.label}
        value={props.value}
        maxLength={props.most}
        multiline={props.many === true}
        disabled={!props.manage}
        error={error}
        hint={[needed, props.hint].filter((one) => one !== undefined).join(' ') || undefined}
        onChange={props.onChange}
      />
    </div>
  );
}

export function FormFields(props: FieldsProps): ReactElement {
  const { shown, change, manage } = props;
  const { draft } = shown;
  const beside = besideOf(props);
  const shared = { beside, manage };
  const set = (next: Partial<FormContent>): void => {
    change({ draft: next });
  };
  return (
    <div className="forms__fields">
      <Text
        {...shared}
        field="name"
        label="Name"
        hint="For your team. Visitors don’t see it."
        most={120}
        value={shown.name}
        onChange={(name) => {
          change({ name });
        }}
      />
      <Extras draft={draft} manage={manage} set={set} />
      <QuestionFields questions={draft.questions} beside={beside} manage={manage} set={set} />
      <Websites draft={draft} set={set} {...shared} />
      <Text
        {...shared}
        field="contact"
        label="Other contact"
        hint="An email address or phone number, shown when the form can’t load or send."
        most={254}
        value={draft.contact}
        onChange={(contact) => {
          set({ contact });
        }}
      />
      <Text
        {...shared}
        field="thanks"
        label="Words of thanks"
        most={500}
        many
        value={draft.thanks}
        onChange={(thanks) => {
          set({ thanks });
        }}
      />
      <Notice draft={draft} set={set} {...shared} />
    </div>
  );
}

/** What a part of the page's fields is given. */
interface PartProps {
  readonly draft: FormContent;
  readonly beside: Beside;
  readonly manage: boolean;
  readonly set: (next: Partial<FormContent>) => void;
}

function Websites({ draft, set, ...shared }: PartProps): ReactElement {
  return (
    <Text
      {...shared}
      field="websites"
      label="Websites that may show it"
      hint="One on each line, as its exact address with no page, such as https://www.example.com. With and without www are two addresses."
      most={6000}
      many
      value={draft.websites.join('\n')}
      onChange={(text) => {
        set({ websites: text === '' ? [] : text.split('\n') });
      }}
    />
  );
}

const EXTRAS = [
  ['phone', 'Phone'],
  ['business', 'Business name'],
  ['interest', 'What they are interested in'],
] as const;
const ASKED = [
  { value: 'off', label: 'Not asked' },
  { value: 'optional', label: 'Asked, may be left empty' },
  { value: 'required', label: 'Asked, must be answered' },
] as const satisfies readonly { readonly value: FormExtra; readonly label: string }[];

function Extras(props: {
  readonly draft: FormContent;
  readonly manage: boolean;
  readonly set: (next: Partial<FormContent>) => void;
}): ReactElement {
  const { extras } = props.draft;
  return (
    <fieldset className="forms__group">
      <legend className="field__label">Questions every form can ask</legend>
      <p className="forms__fact">Name, email and message are always asked.</p>
      {EXTRAS.map(([key, label]) => (
        <Select
          key={key}
          label={label}
          options={ASKED}
          value={extras[key]}
          disabled={!props.manage}
          onChange={(value) => {
            props.set({ extras: { ...extras, [key]: value as FormExtra } });
          }}
        />
      ))}
    </fieldset>
  );
}

const NOTICE = [
  ['collector', 'Who collects the details', 200, false],
  ['purpose', 'What they are for', 1000, true],
  ['sharedWith', 'Who else sees them', 1000, true],
  ['overseas', 'Whether they go overseas, and where', 1000, true],
  ['access', 'How to see or correct them', 1000, true],
  ['policyUrl', 'Link to the privacy policy', 500, false],
] as const;

function Notice(props: PartProps): ReactElement {
  const { notice } = props.draft;
  return (
    <fieldset className="forms__group">
      <legend className="field__label">Privacy notice</legend>
      <p className="forms__fact">
        It stands above the button. Each enquiry keeps the version that was shown.
      </p>
      {NOTICE.map(([part, label, most, many]) => (
        <Text
          key={part}
          field={`notice.${part}`}
          label={label}
          most={most}
          many={many}
          beside={props.beside}
          manage={props.manage}
          value={notice[part]}
          onChange={(value) => {
            props.set({ notice: { ...notice, [part]: value } });
          }}
        />
      ))}
    </fieldset>
  );
}
