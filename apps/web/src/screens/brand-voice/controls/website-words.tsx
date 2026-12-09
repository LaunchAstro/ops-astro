// SPDX-License-Identifier: AGPL-3.0-only
//
// Website words: Yes, No or Not sure, and on Yes a page address and the words to change, kept
// together in the follow-up as the voice app keeps them. Moving off Yes hides the two boxes and
// keeps what they hold, said in words; an earlier free-text answer is shown until the person
// chooses, then moves into the words, never lost.

import type { ReactElement } from 'react';
import { Segmented, TextField } from '@launchastro/ui';
import {
  YES_NO,
  chooseWebsiteWords,
  readWebsiteWords,
  writeWebsiteWords,
  type ControlProps,
} from './shared.ts';

/** The page address and the words to change, kept together in the follow-up. */
function Boxes(
  props: ControlProps & { readonly url: string; readonly words: string },
): ReactElement {
  const { control } = props.question;
  const urlLabel = control.kind === 'website-words' ? control.urlLabel : 'Page URL';
  const wordsLabel = control.kind === 'website-words' ? control.wordsLabel : 'Words to change';
  const write = (url: string, words: string): void => {
    props.onChange({ ...props.answer, followup: writeWebsiteWords(url, words) });
  };
  return (
    <>
      <div data-voice-field={urlLabel}>
        <TextField
          label={urlLabel}
          value={props.url}
          disabled={props.disabled}
          onChange={(url) => {
            write(url, props.words);
          }}
        />
      </div>
      <div data-voice-field={wordsLabel}>
        <TextField
          label={wordsLabel}
          multiline
          value={props.words}
          disabled={props.disabled}
          onChange={(words) => {
            write(props.url, words);
          }}
        />
      </div>
    </>
  );
}

export function WebsiteWords(props: ControlProps): ReactElement {
  const { question, answer, disabled } = props;
  const saved = readWebsiteWords(answer);
  const kept = [saved.url, saved.words].filter((part) => part.trim() !== '').join(': ');
  return (
    <div className="stack">
      <Segmented
        label={question.prompt}
        options={YES_NO}
        value={saved.choice}
        disabled={disabled}
        onChange={(choice) => {
          props.onChange(chooseWebsiteWords(answer, choice));
        }}
      />
      {saved.legacy === '' ? null : (
        <p className="field__hint" data-voice-retained>
          Earlier saved answer: {saved.legacy}
        </p>
      )}
      {saved.choice === 'Yes' ? (
        <Boxes {...props} url={saved.url} words={saved.words} />
      ) : kept === '' ? null : (
        <p className="field__hint" data-voice-retained>
          Kept from before: {kept}
        </p>
      )}
    </div>
  );
}
