// SPDX-License-Identifier: AGPL-3.0-only
//
// The released style question's five example sites, with a named text swatch when no picture
// source is approved or the picture cannot be loaded.

import { useState, type ReactElement } from 'react';
import bank from '../../../../../packages/core-records/src/voice/website-onboarding-v1.json' with { type: 'json' };
import { WEBSITE_STYLE_IMAGES } from './style-images.ts';

function Picture(props: { readonly name: string; readonly source: string | null }): ReactElement {
  const [failed, setFailed] = useState(false);
  return props.source === null || failed ? (
    <div role="img" aria-label={props.name}>
      {props.name}
    </div>
  ) : (
    <img
      src={props.source}
      alt={props.name}
      width={240}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

export function StyleExamples(): ReactElement {
  const options =
    bank.questions.find((question) => question.source_id === 'w-look-style')?.options ?? [];
  return (
    <div className="grid g3" aria-label="Website style examples">
      {options.flatMap((option) =>
        'key' in option &&
        typeof option.key === 'string' &&
        'example_url' in option &&
        typeof option.example_url === 'string'
          ? [
              <figure key={option.code} data-website-style={option.key}>
                <Picture name={option.text} source={WEBSITE_STYLE_IMAGES[option.key] ?? null} />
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
