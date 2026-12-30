// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A voice pack part drawn for a client (#4207), without a server: the writer's settings, the
// repeated title and the rules between sections are gone, a link between parts reads as that
// part's title, a table is a table, and nothing in a part is ever drawn as HTML, a script, an
// outside picture or an unsafe link. The page opens a part, moves the focus to its heading and
// goes on and back. All made up.

import { afterEach, describe, expect, it } from 'vitest';
import { PackPart } from '../../apps/web/src/screens/voice-pack/PackPart.tsx';
import { packBlocks } from '../../apps/web/src/screens/voice-pack/pack-markdown.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { HARBOUR_PACK } from '../visual/made-up-voice-pack.ts';

let page: Mounted | null = null;
afterEach(async () => {
  await page?.unmount();
  page = null;
});

const TONE = HARBOUR_PACK.pack?.parts['tone'] ?? '';

describe('a part made ready to read', () => {
  it('drops the settings, the repeated title and the rules, and takes the table out', () => {
    const blocks = packBlocks(TONE);
    expect(blocks.map((block) => block.kind)).toEqual(['text', 'table', 'text']);
    const text = JSON.stringify(blocks);
    for (const gone of ['lever: tone', 'status: draft', '# Tone & personality', '---', '[[07-'])
      expect(text).not.toContain(gone);
    expect(blocks[1]).toEqual({
      kind: 'table',
      header: ['Dial', 'Score', 'Read'],
      rows: [
        ['Formal or relaxed', '4', 'lean **relaxed**'],
        ['Serious or playful', '2', 'lean serious'],
      ],
    });
    expect(text).toContain('See Do and don’t say for what');
  });

  it.each([
    ['nothing', '', []],
    ['settings alone', '---\nlever: x\n---\n', []],
    ['a link with words of its own', '[[tone|our tone]]', [{ kind: 'text', source: 'our tone' }]],
    ['a link by name', '[[tone]]', [{ kind: 'text', source: 'Tone and personality' }]],
    ['a link to no part', '[[99-none]]', [{ kind: 'text', source: '99-none' }]],
    ['a lone line with a pipe', '| not a table', [{ kind: 'text', source: '| not a table' }]],
    [
      'a short row and a pipe in a cell',
      '| A | B |\n|---|---|\n| a \\| b |',
      [{ kind: 'table', header: ['A', 'B'], rows: [['a | b', '']] }],
    ],
  ])('reads %s', (_name, source, blocks) => {
    expect(packBlocks(source)).toEqual(blocks);
  });
});

describe('a part on the page', () => {
  it('draws headings, a table with its heads, and bold in a cell', async () => {
    page = await mount(<PackPart title="Tone and personality" source={TONE} />);
    expect(page.all('table th').map((head) => head.textContent)).toEqual(['Dial', 'Score', 'Read']);
    expect(page.find('table td strong')?.textContent).toBe('relaxed');
    expect(page.text()).toContain('The one-line read');
    expect(page.text()).not.toContain('|---');
  });

  it('never draws HTML, a script, an outside picture or an unsafe link', async () => {
    const source = [
      '<script>window.ran = true</script>',
      '<img src="https://example.test/a.png" onerror="window.ran = true">',
      '![a picture](https://example.test/b.png)',
      '[press](javascript:alert(1))',
      '[in the product](/settings/access/)',
      '',
      '| <b>A</b> | [B](javascript:alert(1)) |',
      '|---|---|',
      '| <iframe src="https://example.test"></iframe> | [x](data:text/html,x) |',
    ].join('\n');
    page = await mount(<PackPart title="A part" source={source} />);
    expect(page.all('script, img, iframe, b, object, embed')).toHaveLength(0);
    for (const link of page.all('a')) {
      const href = link.getAttribute('href') ?? '';
      expect(href).not.toMatch(/^(?:javascript|data):/iu);
    }
    expect(page.all('a[href^="/settings"]')).toHaveLength(0);
    expect((window as unknown as { ran?: boolean }).ran).toBeUndefined();
  });

  it('says so when a part holds nothing yet', async () => {
    page = await mount(<PackPart title="Alignment overrides" source="" />);
    expect(page.text()).toContain('Nothing in this part yet.');
  });
});
