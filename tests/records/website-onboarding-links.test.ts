// SPDX-License-Identifier: AGPL-3.0-only
//
// The website form's link-or-fallback rule. Every case in the voice app's shared list
// (website-onboarding/link-cases.json at 0cef403, copied beside the bank) gives the answer the voice
// app gives: https only, a host from the question's link_hosts, where an entry starting with "."
// matches that domain and its subdomains, lookalikes refused. A required link question is met by a
// valid link or by an answer to its fallback question; the fallback shows only while the link
// question shows and holds no valid link.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WEBSITE_V1,
  websiteHostAllowed,
  websiteLinkSatisfied,
  websiteLinkValid,
  websiteQuestionShows,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/index.ts';

const DIR = join(import.meta.dirname, '../../packages/core-records/src/voice');
const { cases } = JSON.parse(readFileSync(join(DIR, 'website-link-cases.json'), 'utf8')) as {
  cases: [string, boolean][];
};
const by = (sourceId: string) => {
  const question = WEBSITE_V1.questions.find((q) => q.sourceId === sourceId);
  if (question === undefined) throw new Error(sourceId);
  return question;
};
const answer = (main: string | string[]) => ({ main, followup: '', note: '' });
const logo = by('w-link-logo');
const logoNone = by('w-file-logo-none');
const hosts = logo.linkHosts;

describe("every shared link case gives the voice app's answer", () => {
  it('the list holds the 37 cases, lookalikes included', () => {
    expect(cases).toHaveLength(37);
    expect(cases.some(([url]) => url.includes('sharepoint.com.evil.example'))).toBe(true);
    expect(cases.some(([url]) => url.includes('dropbox.com.evil.example'))).toBe(true);
  });

  it.each(cases)('%j is valid: %s', (url, valid) => {
    expect(websiteLinkValid(url, hosts)).toBe(valid);
  });

  it('every link question carries the same host list', () => {
    for (const q of WEBSITE_V1.questions.filter((item) => item.linkHosts.length > 0))
      expect(q.linkHosts, q.sourceId).toEqual(hosts);
  });

  it('a list, a number or nothing is never a link', () => {
    expect(websiteLinkValid(['https://drive.google.com/x'], hosts)).toBe(false);
    expect(websiteLinkValid(undefined, hosts)).toBe(false);
    expect(websiteLinkValid(42, hosts)).toBe(false);
  });

  it('a dot entry matches the domain and its subdomains, any other entry its exact host only', () => {
    expect(websiteHostAllowed('contoso.sharepoint.com', ['.sharepoint.com'])).toBe(true);
    expect(websiteHostAllowed('sharepoint.com', ['.sharepoint.com'])).toBe(true);
    expect(websiteHostAllowed('evilsharepoint.com', ['.sharepoint.com'])).toBe(false);
    expect(websiteHostAllowed('dl.dropbox.com', ['dropbox.com'])).toBe(false);
    expect(websiteHostAllowed('.sharepoint.com', ['.sharepoint.com'])).toBe(false);
    expect(websiteHostAllowed('a..sharepoint.com', ['.sharepoint.com'])).toBe(false);
    expect(websiteHostAllowed('', ['.sharepoint.com'])).toBe(false);
  });
});

describe('a required link is met by a valid link or by its fallback answer', () => {
  it('a valid link meets it and hides the fallback', () => {
    const answers: VoiceAnswers = { [logo.code]: answer('https://drive.google.com/x') };
    expect(websiteLinkSatisfied(WEBSITE_V1, answers, logo.code)).toBe(true);
    expect(websiteQuestionShows(WEBSITE_V1, answers, logoNone.code)).toBe(false);
  });

  it('an invalid link does not meet it, and the fallback shows', () => {
    const answers: VoiceAnswers = { [logo.code]: answer('https://we.tl/t-example') };
    expect(websiteLinkSatisfied(WEBSITE_V1, answers, logo.code)).toBe(false);
    expect(websiteQuestionShows(WEBSITE_V1, answers, logoNone.code)).toBe(true);
  });

  it('a picked fallback reason meets it; a note alone on the fallback does not', () => {
    const reason = logoNone.options[0]?.code ?? '';
    expect(websiteLinkSatisfied(WEBSITE_V1, { [logoNone.code]: answer(reason) }, logo.code)).toBe(
      true,
    );
    expect(
      websiteLinkSatisfied(
        WEBSITE_V1,
        { [logoNone.code]: { main: '', followup: '', note: 'later' } },
        logo.code,
      ),
    ).toBe(false);
  });
});

describe('a link without a fallback, and a fallback whose link is hidden', () => {
  it('a link with no fallback (photos) is met only by a valid link', () => {
    const photos = by('w-photos-link');
    expect(WEBSITE_V1.questions.some((q) => q.fallbackFor === photos.sourceId)).toBe(false);
    expect(websiteLinkSatisfied(WEBSITE_V1, {}, photos.code)).toBe(false);
    expect(
      websiteLinkSatisfied(
        WEBSITE_V1,
        { [photos.code]: answer('  https://www.dropbox.com/scl/fo/abc  ') },
        photos.code,
      ),
    ).toBe(true);
  });

  it('a fallback whose link question is hidden stays hidden', () => {
    const headshotsNone = by('w-file-headshots-none');
    expect(websiteQuestionShows(WEBSITE_V1, {}, headshotsNone.code)).toBe(false);
    const show = by('w-team-show');
    const yes = show.options.find((o) => o.text === 'Yes')?.code ?? '';
    expect(yes).not.toBe('');
    expect(websiteQuestionShows(WEBSITE_V1, { [show.code]: answer(yes) }, headshotsNone.code)).toBe(
      true,
    );
  });
});
