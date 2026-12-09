// SPDX-License-Identifier: AGPL-3.0-only
//
// The questionnaire's one-choice controls. A pick lists the question's choices, which the rules
// module builds (a dependent priority offers only the reasons ticked earlier). A long list is
// searchable: typing narrows it, and "Other" always stays. A priority whose reason is no longer
// ticked keeps its answer, said in words, until the person chooses again. Paragraph columns show
// the sample paragraphs side by side above the choice.

import { useState, type ReactElement } from 'react';
import { SearchBox, Select } from '@launchastro/ui';
import type { VoiceOption } from '../../../../../../packages/core-records/src/voice/definition.ts';
import { choicesFor, withMain } from '../../../../../../packages/core-records/src/voice/rules.ts';
import type { ControlProps } from './shared.ts';

const mainOf = (props: ControlProps): string =>
  typeof props.answer.main === 'string' ? props.answer.main : '';

function choose(props: ControlProps, value: string): void {
  props.onChange(withMain(props.definition, props.question.code, props.answer, value));
}

/** One choice from a list, as offered. */
export function Pick(
  props: ControlProps & { readonly options?: readonly VoiceOption[] },
): ReactElement {
  const options = props.options ?? choicesFor(props.definition, props.answers, props.question.code);
  return (
    <Select
      label="Your answer"
      options={options.map((option) => ({ value: option.code, label: option.text }))}
      value={mainOf(props)}
      disabled={props.disabled}
      onChange={(value) => {
        choose(props, value);
      }}
    />
  );
}

/** A long list with a search box above it; the choice made and "Other" always stay listed. */
export function SearchablePick(props: ControlProps): ReactElement {
  const [query, setQuery] = useState('');
  const wanted = query.trim().toLocaleLowerCase();
  const options = choicesFor(props.definition, props.answers, props.question.code).filter(
    (option) =>
      wanted === '' ||
      option.code === mainOf(props) ||
      /^other\b/iu.test(option.text) ||
      option.text.toLocaleLowerCase().includes(wanted),
  );
  return (
    <div className="stack">
      {props.disabled ? null : (
        <SearchBox
          label={`Search the choices: ${props.question.prompt}`}
          placeholder="Type to find a choice"
          value={query}
          onChange={setQuery}
        />
      )}
      <Pick {...props} options={options} />
    </div>
  );
}

/** A priority among the reasons ticked earlier; an answer whose reason went stays, in words. */
export function DependentPriority(props: ControlProps): ReactElement {
  const options = choicesFor(props.definition, props.answers, props.question.code);
  const main = mainOf(props);
  const kept =
    main === '' || options.some((option) => option.code === main)
      ? undefined
      : (props.question.options.find((option) => option.code === main)?.text ?? main);
  return (
    <div className="stack">
      {options.length === 0 ? (
        <p className="field__hint">Tick the reasons above to choose which comes first.</p>
      ) : (
        <Pick {...props} options={options} />
      )}
      {kept === undefined ? null : (
        <p className="field__hint" data-voice-retained>
          Kept from before: {kept}. That reason is no longer ticked above, so choose one of the
          reasons ticked when you are ready.
        </p>
      )}
    </div>
  );
}

/** The sample paragraphs side by side, then the choice among them. */
export function ParagraphColumns(props: ControlProps): ReactElement {
  return (
    <div className="stack">
      <div className="grid g3">
        {props.question.examples.map(([label, body]) => (
          <div key={label} data-voice-paragraph>
            <strong>{label}</strong>
            <p>{body}</p>
          </div>
        ))}
      </div>
      <Pick {...props} />
    </div>
  );
}
