// SPDX-License-Identifier: AGPL-3.0-only
//
// Somebody else's answer to a question whose typed one is still waiting, shown under the boxes
// as the contact editor shows a contact changed elsewhere (`contacts/PersonCard.tsx`): the boxes
// keep what was typed, both answers read as text, and the person says which stays.

import type { ReactElement } from 'react';
import { Button, Card } from '@launchastro/ui';
import type { VoiceQuestion } from '../../../../../packages/core-records/src/voice/definition.ts';
import {
  valuesOf,
  type VoiceAnswer,
} from '../../../../../packages/core-records/src/voice/rules.ts';
import { decodeFields } from '../brand-voice/controls/shared.ts';

/** One saved row of a fields question: its filled columns, by name. */
function rowWords(fields: readonly string[], row: string): string {
  const { values, legacy } = decodeFields(fields, row);
  if (legacy !== '') return legacy;
  return fields
    .flatMap((label, index) => {
      const value = values[index] ?? '';
      return value.trim() === '' ? [] : [`${label}: ${value}`];
    })
    .join(', ');
}

/** An answer in words, a line each: what was chosen or written, its follow-up and its note. */
function answerWords(question: VoiceQuestion, { main, followup, note }: VoiceAnswer): string[] {
  const { control, options, followupPrompt } = question;
  const said = valuesOf(main).flatMap((value) => {
    if (control.kind === 'repeatable-fields') return [rowWords(control.fields, value)];
    return (options.find(({ code }) => code === value)?.text ?? value).split('\n');
  });
  const more = followup.trim() === '' ? [] : [`${followupPrompt || 'More detail'}: ${followup}`];
  const noted = note.trim() === '' ? [] : [`Note: ${note}`];
  return [...said, ...more, ...noted].filter((line) => line.trim() !== '');
}

const Words = ({ lines }: { readonly lines: readonly string[] }): ReactElement => (
  <>
    {(lines.length === 0 ? ['No answer'] : lines).map((line, index) => (
      // oxlint-disable-next-line react/no-array-index-key -- a line is its place in the answer
      <p key={index}>{line}</p>
    ))}
  </>
);

export function ChangedElsewhere(props: {
  readonly question: VoiceQuestion;
  /** The waiting answer, as the boxes above hold it. */
  readonly mine: VoiceAnswer;
  readonly other: VoiceAnswer;
  readonly disabled: boolean;
  readonly onKeep: () => void;
  readonly onTake: () => void;
}): ReactElement {
  const { question } = props;
  return (
    <div data-website-changed={question.code}>
      <Card
        title="Which answer do you want to keep?"
        sub="The answer above was changed elsewhere before yours was saved. Yours is not saved until you choose."
      >
        <div className="stack">
          <div data-website-mine>
            <strong>Your answer</strong>
            <Words lines={answerWords(question, props.mine)} />
          </div>
          <div role="status" data-website-other>
            <strong>The other answer</strong>
            <Words lines={answerWords(question, props.other)} />
          </div>
          <div className="form__actions">
            <span data-website-keep>
              <Button disabled={props.disabled} onClick={props.onKeep}>
                Keep my answer
              </Button>
            </span>
            <span data-website-take>
              <Button disabled={props.disabled} onClick={props.onTake}>
                Use the other answer
              </Button>
            </span>
          </div>
        </div>
      </Card>
    </div>
  );
}
