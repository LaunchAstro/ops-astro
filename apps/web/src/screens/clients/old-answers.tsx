// SPDX-License-Identifier: AGPL-3.0-only
//
// The answers copied from a client's old questionnaire whose question today's does not ask
// (#4203), read only: each old question with its answer as the client wrote it, folded away with
// their number like the sections above it. The server gives them on the brand voice read, so who
// may see them is decided there. With none, nothing is drawn, no heading either.

import type { ReactElement } from 'react';
import type { VoiceUnmappedView } from '../../../../../packages/core-wire/src/index.ts';

export function OldAnswers(props: {
  readonly answers: readonly VoiceUnmappedView[];
}): ReactElement | null {
  if (props.answers.length === 0) return null;
  // The copy keeps the list as sent, where one old question may come twice.
  const seen = new Map<string, number>();
  return (
    <details data-old-answers>
      <summary>{`Answers from the old questionnaire (${String(props.answers.length)})`}</summary>
      <p className="card__sub">Today’s questionnaire has no matching question for these.</p>
      <dl className="clbook__answers">
        {props.answers.map(({ code, question, answer }) => {
          const nth = (seen.get(code) ?? 0) + 1;
          seen.set(code, nth);
          return (
            <div data-old-question={code} key={`${code} ${String(nth)}`}>
              <dt className="clbook__question">{question}</dt>
              <dd className="clbook__fact clbook__old">{answer}</dd>
            </div>
          );
        })}
      </dl>
    </details>
  );
}
