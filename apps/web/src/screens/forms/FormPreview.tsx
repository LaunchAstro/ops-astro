// SPDX-License-Identifier: AGPL-3.0-only
//
// How the form will look (#4206), drawn from the draft as it is typed. It takes no answer and
// sends nothing: every field is held. On a website it takes that page's typeface and colours.

import { useId, type ReactElement } from 'react';
import type { FormContent } from '../../../../../packages/core-wire/src/index.ts';

function Field(props: {
  readonly label: string;
  readonly required: boolean;
  readonly kind?: 'short' | 'long' | 'choice';
  readonly choices?: readonly string[];
}): ReactElement {
  const id = useId();
  return (
    <div className="field">
      <label className="forms__plabel" htmlFor={id}>
        {props.label === '' ? 'A question with no words yet' : props.label}
        {props.required ? '' : ' (optional)'}
      </label>
      {props.kind === 'long' ? (
        <textarea id={id} className="ta" />
      ) : props.kind === 'choice' ? (
        <select id={id} className="tf">
          <option>Choose one</option>
          {props.choices
            ?.filter((one) => one.trim() !== '')
            .map((one) => (
              <option key={one}>{one}</option>
            ))}
        </select>
      ) : (
        <input id={id} className="tf" type="text" />
      )}
    </div>
  );
}

export function FormPreview(props: { readonly draft: FormContent }): ReactElement {
  const { extras, questions, notice } = props.draft;
  const words = [
    notice.collector,
    notice.purpose,
    notice.sharedWith,
    notice.overseas,
    notice.access,
  ].filter((text) => text.trim() !== '');
  return (
    <section aria-label="How it will look" data-forms="preview">
      <h3 className="field__label">How it will look</h3>
      <fieldset className="forms__preview" disabled>
        <Field label="Name" required />
        <Field label="Email" required />
        {extras.phone === 'off' ? null : (
          <Field label="Phone" required={extras.phone === 'required'} />
        )}
        {extras.business === 'off' ? null : (
          <Field label="Business name" required={extras.business === 'required'} />
        )}
        {extras.interest === 'off' ? null : (
          <Field label="What are you interested in?" required={extras.interest === 'required'} />
        )}
        {questions.map((question) => (
          <Field
            key={question.key}
            label={question.label}
            required={question.required}
            kind={question.kind}
            choices={question.choices}
          />
        ))}
        <Field label="Message" required kind="long" />
        <p className="forms__fact">{words.join(' ')}</p>
        {notice.policyUrl === '' ? null : <p className="forms__fact">Privacy policy</p>}
        <button type="submit" className="btn btn--primary">
          Send
        </button>
      </fieldset>
    </section>
  );
}
