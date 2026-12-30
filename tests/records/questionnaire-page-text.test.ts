// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice pack read back from its edited Docs page (#4234): an untouched page changes nothing,
// saved by the Docs editor or not; a changed part alone is new, and comes back as its reader needs
// it; and a heading removed, doubled, renamed or added is refused, naming the part and quoting
// nothing. No database. All made up.

import { describe, expect, it } from 'vitest';
import { editedPackOf } from '../../packages/core-commands/src/commands/questionnaire-page-text.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  VOICE_PACK_PARTS,
  packPageBody,
  type VoicePackParts,
} from '../../packages/core-records/src/index.ts';
import { canonicaliseRichText } from '../../packages/core-wire/src/index.ts';

const TONE = `---
lever: tone
---
# Tone & personality

## Dials
| Dial | Score |
|---|---|
| Formal | 4 |

---

### Names
See [[07-do-and-dont-say]] for *more*.
`;

const PARTS = {
  ...Object.fromEntries(
    VOICE_PACK_PARTS.map(({ key, title }) => [key, `# ${title}\n\n## One\n\nWords of ${key}\n`]),
  ),
  tone: TONE,
  overrides: '',
} as unknown as VoicePackParts;

const PAGE = packPageBody(PARTS);

/** The page as the Docs editor saves it. */
const saved = (text: string): string => {
  const checked = canonicaliseRichText(text, 'docs_page');
  if (!checked.ok) throw new Error(checked.reason);
  return checked.markdown;
};

const edited = (body: string) => {
  const read = editedPackOf(PARTS, body);
  if (isCommandRefusal(read)) throw new Error(`${read.code} ${read.names.join()}`);
  return read;
};

describe('a voice pack read back from its Docs page', () => {
  it.each([
    ['as it was filed', PAGE],
    ['as the editor saves it', saved(PAGE)],
    ['with Windows line ends', PAGE.replaceAll('\n', '\r\n')],
  ])('changes nothing %s', (_how, body) => {
    expect(edited(body)).toEqual({ parts: PARTS, changes: [] });
  });

  it('takes the changed part alone, with its title and its headings back up', () => {
    const read = edited(saved(PAGE.replace('Words of guide', '### Two\n\nNew **words**')));
    expect(read.changes).toEqual([
      {
        part: 'guide',
        title: 'Brand and voice guide',
        before: '### One\n\nWords of guide',
        after: '### One\n\n### Two\n\nNew **words**',
      },
    ]);
    expect(read.parts).toEqual({
      ...PARTS,
      guide: '# Brand and voice guide\n\n## One\n\n## Two\n\nNew **words**\n',
    });
  });

  it('gives a changed part back its settings, its table, its rule and its link', () => {
    const { parts } = edited(saved(PAGE.replace('| Formal | 4 |', '| Formal | 5 |')));
    expect(parts.tone.startsWith('---\nlever: tone\n---\n# Tone and personality\n')).toBe(true);
    expect(parts.tone).toContain('| Dial | Score |\n|---|---|\n| Formal | 5 |');
    expect(parts.tone).toContain('\n---\n');
    expect(parts.tone).toContain('See [[07-do-and-dont-say]] for *more*.');
    expect(parts.tone).not.toContain('\\');
  });

  it('takes the corrections written under the empty last part', () => {
    const { parts, changes } = edited(`${PAGE}\nNever say cheap.\n`);
    expect(changes.map(({ part }) => part)).toEqual(['overrides']);
    expect(parts.overrides).toBe('# Alignment overrides\n\nNever say cheap.\n');
  });
});

describe('a voice pack page’s headings and the words under them', () => {
  it.each([
    ['removed', PAGE.replace('## Tone and personality\n', ''), ['tone']],
    ['renamed', PAGE.replace('## Tone and personality', '## CANARY tone'), ['tone']],
    ['doubled', `${PAGE}\n## Tone and personality\n\nCANARY\n`, ['tone']],
    ['added', PAGE.replace('Words of guide', '## CANARY'), []],
    ['underlined', PAGE.replace('Words of guide', 'CANARY\n---'), []],
    ['set under other text', `CANARY\n\n${PAGE}`, []],
    ['left with nothing under it', PAGE.replace('### One\n\nWords of pillars', ''), ['pillars']],
  ])('refuses a page with a heading %s, quoting nothing', (_what, body, names) => {
    const read = editedPackOf(PARTS, body);
    expect(read).toMatchObject({ refused: true, code: 'VOICE_PACK_PAGE_SHAPE', names });
    expect(JSON.stringify(read)).not.toContain('CANARY');
  });

  it('takes hashes the editor keeps as words for the words they are', () => {
    const { parts } = edited(saved(PAGE.replace('Words of guide', '#### Four')));
    expect(parts.guide).toBe('# Brand and voice guide\n\n## One\n\n\\#\\#\\#\\# Four\n');
  });

  it('takes a heading whatever its quote marks and spaces', () => {
    const body = PAGE.replace('## Do and don’t say', "##  Do and don't  say");
    expect(edited(body).changes).toEqual([]);
  });
});
