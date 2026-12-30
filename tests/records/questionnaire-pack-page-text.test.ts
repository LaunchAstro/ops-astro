// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice pack written as one Docs page (#2934): thirteen `##` sections and no other, whatever
// headings a part holds, and nothing of a part's settings. No database. All made up.

import { describe, expect, it } from 'vitest';
import {
  packPageBody,
  packPageTitle,
  VOICE_PACK_PARTS,
  type VoicePackParts,
} from '../../packages/core-records/src/index.ts';
import { canonicaliseRichText } from '../../packages/core-wire/src/index.ts';

const partsWith = (guide: string): VoicePackParts =>
  ({
    ...Object.fromEntries(VOICE_PACK_PARTS.map(({ key }) => [key, `Words of ${key}`])),
    guide,
    overrides: '',
  }) as unknown as VoicePackParts;

/** The first part as the page holds it, without its section heading. */
const guideOf = (source: string): string =>
  packPageBody(partsWith(source))
    .split('\n## Tone and personality')[0]
    ?.split('\n')
    .slice(2)
    .join('\n')
    .trim() ?? '';

describe('a voice pack as one Docs page', () => {
  it('holds the thirteen parts in reading order, each under its title, an empty one too', () => {
    const body = packPageBody(partsWith('Words of guide'));
    expect(body.split('\n').filter((line) => line.startsWith('## '))).toEqual(
      VOICE_PACK_PARTS.map(({ title }) => `## ${title}`),
    );
    expect(body).toContain('## Tone and personality\n\nWords of tone\n');
    expect(body.endsWith('## Alignment overrides\n')).toBe(true);
    expect(packPageTitle(0)).toBe('Brand voice pack, round 0');
  });

  it('leaves out a part’s settings and its own title', () => {
    expect(guideOf('---\nstatus: draft\n---\n# A made-up guide\n\nHello')).toBe('Hello');
  });

  it('is a page the Docs editor saves', () => {
    const body = packPageBody(
      partsWith('## Two\n\n### Three\n\n#### Four\n\n| a | b |\n|---|---|'),
    );
    expect(canonicaliseRichText(body, 'docs_page')).toMatchObject({ ok: true });
  });

  it.each([
    ['## Two', '### Two'],
    ['### Three', '### Three'],
    ['###### Six', '### Six'],
    ['Hello\n\n# A second title', 'Hello\n\n### A second title'],
    ['Hello\n\nUnderlined\ntwice\n---', 'Hello\n\n### Underlined twice'],
    ['Hello\n\nUnderlined\n===', 'Hello\n\n### Underlined'],
    ['Hello\n\n---\n\nBye', 'Hello\n\n---\n\nBye'],
    ['- one\n- two\n---', '- one\n- two\n\n---'],
    ['| a |\n---', '| a |\n\n---'],
    ['Use #tags freely', 'Use #tags freely'],
    ['```\n## Not a heading\n```\n\n## One', '```\n## Not a heading\n```\n\n### One'],
    ['## Two\r\nWords\r\n', '### Two\nWords'],
  ])('writes %j as %j', (source, written) => {
    expect(guideOf(source)).toBe(written);
  });
});
