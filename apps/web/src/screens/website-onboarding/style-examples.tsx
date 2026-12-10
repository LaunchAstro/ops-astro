// SPDX-License-Identifier: AGPL-3.0-only
//
// The released style question's five example sites and locally copied pictures.

import type { ReactElement } from 'react';
import bank from '../../../../../packages/core-records/src/voice/website-onboarding-v1.json' with { type: 'json' };

export function StyleExamples(): ReactElement {
  const options =
    bank.questions.find((question) => question.source_id === 'w-look-style')?.options ?? [];
  return (
    <div className="grid g3" aria-label="Website style examples">
      {options.flatMap((option) =>
        'example_image' in option &&
        typeof option.example_image === 'string' &&
        'example_url' in option &&
        typeof option.example_url === 'string'
          ? [
              <figure key={option.code}>
                <img src={option.example_image} alt={option.text} width={240} loading="lazy" />
                <figcaption>
                  <a href={option.example_url} target="_blank" rel="noreferrer">
                    View {option.text.toLowerCase()} example
                  </a>
                </figcaption>
              </figure>,
            ]
          : [],
      )}
    </div>
  );
}
