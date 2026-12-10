// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable no-array-callback-reference -- Mounted.find takes a selector string, not an array callback */
//
// Website links are checked while typing, fallbacks follow validity, opening days reveal their
// own hours, and style examples carry the released option labels. The shared cards hold edits.

import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { websiteQuestionShows } from '../../packages/core-records/src/voice/website-rules.ts';
import type { VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { WebsiteQuestionCard } from '../../apps/web/src/screens/website-onboarding/question-card.tsx';
import type { WebsiteOfferView } from '../../packages/core-wire/src/views-website.ts';
import type { WebsiteOffer } from '../../apps/web/src/screens/website-onboarding/model.ts';
import { mount } from '../surfaces/mount.tsx';

function Cards(props: {
  readonly sources: readonly string[];
  readonly disabled?: boolean;
  readonly offer?: boolean;
}): ReactElement {
  const [answers, setAnswers] = useState<VoiceAnswers>({});
  const [sources, setSources] = useState<Readonly<Record<string, WebsiteOffer['from']>>>({});
  return (
    <>
      {WEBSITE_V1.questions
        .filter(
          (q) =>
            props.sources.includes(q.sourceId) && websiteQuestionShows(WEBSITE_V1, answers, q.code),
        )
        .map((question) => (
          <WebsiteQuestionCard
            key={question.code}
            definition={WEBSITE_V1}
            question={question}
            answers={answers}
            {...(sources[question.code] === undefined
              ? {}
              : { filledFrom: sources[question.code] })}
            {...(props.offer
              ? {
                  offer: {
                    code: question.code,
                    value: { main: '07 5555 0101', followup: '', note: '' },
                    text: '07 5555 0101',
                    from: ['brand_voice' as const],
                  },
                }
              : {})}
            disabled={props.disabled === true}
            failure={undefined}
            onRetry={() => {}}
            onChange={(answer, from) => {
              setAnswers((now) => ({ ...now, [question.code]: answer }));
              setSources((now) => {
                const { [question.code]: _gone, ...others } = now;
                return from === undefined ? others : { ...others, [question.code]: from };
              });
            }}
          />
        ))}
    </>
  );
}

const question = (source: string) => WEBSITE_V1.questions.find((q) => q.sourceId === source)!;
const field = (source: string) =>
  `[data-question="${question(source).code}"] input:not([type="checkbox"])`;

describe('website answer controls', () => {
  it('refuses a lookalike as typed, accepts a SharePoint subdomain and hides only its fallback', async () => {
    const page = await mount(<Cards sources={['w-link-logo', 'w-file-logo-none']} />);
    await page.type(field('w-link-logo'), 'https://drive.google.com.evil.test/logo');
    expect(page.text()).toContain('Use a Google Drive, Dropbox, OneDrive or SharePoint link.');
    expect(page.find(`[data-question="${question('w-file-logo-none').code}"]`)).not.toBeNull();
    await page.type(field('w-link-logo'), 'https://harbour.sharepoint.com/sites/logo');
    expect(page.text()).not.toContain('Use a Google Drive, Dropbox, OneDrive or SharePoint link.');
    expect(page.find(`[data-question="${question('w-file-logo-none').code}"]`)).toBeNull();
    await page.type(field('w-link-logo'), '');
    expect(page.find(`[data-question="${question('w-file-logo-none').code}"]`)).not.toBeNull();
  });

  // Unapproved pictures are separate from this screen. It
  // must still draw all five style examples when no picture is approved or available.
  it('draws five named style swatches without pictures and holds every input in preview', async () => {
    const page = await mount(<Cards sources={['w-look-style']} disabled />);
    const style = question('w-look-style');
    expect(page.all('[data-website-style]')).toHaveLength(5);
    expect(page.all('img')).toHaveLength(0);
    for (const option of style.options) {
      expect(
        page.all('[role="img"]').some((image) => image.getAttribute('aria-label') === option.text),
      ).toBe(true);
    }
    for (const control of page.all('input, textarea, [role="combobox"]')) {
      expect(
        (control as HTMLInputElement).disabled || control.getAttribute('aria-disabled') === 'true',
      ).toBe(true);
    }
  });
  it('Use this fills the brand voice offer and a later edit removes its source note', async () => {
    const page = await mount(<Cards sources={['w-facts-phone']} offer />);
    const use = page.all('button').find((button) => button.textContent === 'Use this');
    expect(use).toBeDefined();
    await page.click('[data-website-offer] button');
    expect((page.find(field('w-facts-phone')) as HTMLInputElement).value).toBe('07 5555 0101');
    expect(page.text()).toContain('Filled from your brand voice answer.');
    await page.render(<Cards sources={['w-facts-phone']} />);
    expect(page.text()).toContain('Filled from your brand voice answer.');
    await page.type(field('w-facts-phone'), '07 5555 0102');
    expect(page.text()).not.toContain('Filled from your brand voice answer.');
  });
});

it('shows an unsplittable address as written without offering to fill a row', async () => {
  const location = question('w-facts-locations');
  const offer: WebsiteOfferView = {
    code: location.code,
    value: null,
    text: 'somewhere out the back',
    from: ['brand_voice'],
  };
  const changes: unknown[] = [];
  const page = await mount(
    <WebsiteQuestionCard
      definition={WEBSITE_V1}
      question={location}
      answers={{}}
      // @ts-expect-error -- regression: the parent API permits display-only offers before this adapter does
      offer={offer}
      disabled={false}
      failure={undefined}
      onRetry={() => {}}
      onChange={(value) => changes.push(value)}
    />,
  );
  expect(page.text()).toContain('somewhere out the back');
  expect(page.all('[data-website-offer] button')).toHaveLength(0);
  expect(changes).toEqual([]);
});
