// SPDX-License-Identifier: AGPL-3.0-only
//
// One read-only line for each file link, including a visible fallback when no valid link exists.

import type { ReactElement } from 'react';
import { Card } from '@launchastro/ui';
import { WEBSITE_V1 } from '../../../../../packages/core-records/src/voice/website-definition.ts';
import {
  websiteAnswered,
  websiteLinkValid,
  websiteQuestionShows,
} from '../../../../../packages/core-records/src/voice/website-rules.ts';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';

export function FilesSummary(props: { readonly answers: VoiceAnswers }): ReactElement {
  return (
    <Card title="Files sent so far">
      <ul className="stack" aria-label="Files sent so far">
        {WEBSITE_V1.questions
          .filter((q) => q.linkHosts.length > 0)
          .map((link) => {
            const main = props.answers[link.code]?.main;
            const fallback = WEBSITE_V1.questions.find((q) => q.fallbackFor === link.sourceId);
            const alternative = fallback === undefined ? undefined : props.answers[fallback.code];
            const option = fallback?.options.find((item) => item.code === alternative?.main)?.text;
            let state: ReactElement;
            if (!websiteQuestionShows(WEBSITE_V1, props.answers, link.code))
              state = <span>Not needed for your answers</span>;
            else if (typeof main === 'string' && websiteLinkValid(main, link.linkHosts))
              state = (
                <span>
                  <a href={main.trim()} target="_blank" rel="noreferrer">
                    {main.trim()}
                  </a>{' '}
                  · Must open for anyone with the link
                </span>
              );
            else if (websiteAnswered(alternative))
              state = (
                <span>
                  {option ??
                    (Array.isArray(alternative?.main)
                      ? alternative.main.join(', ')
                      : alternative?.main)}
                </span>
              );
            else
              state = (
                <span>
                  {link.required
                    ? 'Needed: add a valid link or answer its fallback.'
                    : typeof main === 'string' && main.trim() !== ''
                      ? 'This link needs correcting.'
                      : 'None sent'}
                </span>
              );
            return (
              <li key={link.code} data-website-file={link.sourceId}>
                <strong>{link.linkTitle || link.prompt}</strong>
                <p>{state}</p>
              </li>
            );
          })}
      </ul>
    </Card>
  );
}
