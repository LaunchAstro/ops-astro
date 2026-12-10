// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// Website links are checked while typing, fallbacks follow validity, opening days reveal their
// own hours, and style examples carry the released option labels. The shared cards hold edits.

import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { websiteQuestionShows } from '../../packages/core-records/src/voice/website-rules.ts';
import type { VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { WebsiteQuestionCard } from '../../apps/web/src/screens/website-onboarding/question-card.tsx';
import { mount } from '../surfaces/mount.tsx';

function Cards(props: {
  readonly sources: readonly string[];
  readonly disabled?: boolean;
}): ReactElement {
  const [answers, setAnswers] = useState<VoiceAnswers>({});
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
            disabled={props.disabled === true}
            failure={undefined}
            onRetry={() => undefined}
            onChange={(answer) => setAnswers((now) => ({ ...now, [question.code]: answer }))}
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

  it('draws all five style pictures beside their released names and holds every input in preview', async () => {
    const page = await mount(<Cards sources={['w-look-style']} disabled />);
    const style = question('w-look-style');
    expect(page.all('img')).toHaveLength(5);
    for (const option of style.options) {
      expect(page.all('img').some((image) => image.getAttribute('alt') === option.text)).toBe(true);
    }
    for (const control of page.all('input, textarea, [role="combobox"]')) {
      expect(
        (control as HTMLInputElement).disabled || control.getAttribute('aria-disabled') === 'true',
      ).toBe(true);
    }
  });
});
