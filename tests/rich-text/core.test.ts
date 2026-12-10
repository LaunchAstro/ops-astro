// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { DOCS_BODY_LIMIT } from '../../packages/core-records/src/docs/text.ts';
import { RICH_TEXT_FORMAT } from '../../packages/core-wire/src/rich-text/format.ts';
import { parseRichText } from '../../packages/core-wire/src/rich-text/parse.ts';
import { canonicaliseRichText } from '../../packages/core-wire/src/rich-text/canonical.ts';
import { allowedHref } from '../../packages/core-wire/src/rich-text/href.ts';
import { toPlainText } from '../../packages/core-wire/src/rich-text/plain.ts';

function canonical(text: string): string {
  const result = canonicaliseRichText(text, 'description');
  expect(result.ok, JSON.stringify(result)).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  return result.markdown;
}

const hostileAddresses = [
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  'java\nscript:alert(1)',
  '%6Aavascript:alert(1)',
  'data:text/html,evil',
  'vbscript:evil',
  'file:///tmp/a',
  'http://example.com',
  '//evil.example',
  'javascript&#58;alert(1)',
  '&#106;avascript:alert(1)',
  'https://example.com/a\tb',
  'https://example.com/a b',
  ' https://example.com',
  'https:\\evil.example',
  'https://example.com/%0aevil',
];

describe('Astro Markdown v1 wire contract', () => {
  it('pins the unmarked stored format', () => expect(RICH_TEXT_FORMAT).toBe(1));

  it('parses every supported mark and preserves a single newline as a break', () => {
    const inline = parseRichText('**bold** *italic* ++under++ `code`\nnext')[1];
    const kinds = inline?.children?.map((token) => token.type);
    expect(kinds).toEqual(
      expect.arrayContaining([
        'strong_open',
        'em_open',
        'underline_open',
        'code_inline',
        'softbreak',
      ]),
    );
  });

  it('canonicalises marks, bullets, ordered starts, quotes and setext headings', () => {
    expect(canonical('_italic_\n\n+ bullet\n\n3) third\n\n> quote')).toBe(
      '*italic*\n\n- bullet\n\n3. third\n\n> quote',
    );
    expect(canonical('Title\n=====')).toBe('# Title');
  });

  it('keeps canonical headings, inline code and nested lists byte-stable', () => {
    const markdown =
      '# Heading\n\n## Plan\n\n### Detail\n\n**bold** *italic* ++under++ `code`\nnext\n\n> quote\n\n- first\n  - second\n    - third\n\n1. one\n2. two';
    expect(canonical(markdown)).toBe(markdown);
  });

  it.each([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '![alt](https://example.com/image.png)',
    '```js\n**literal**\n```',
    '    **indented literal**',
    '| a | b |\n| --- | --- |\n| c | d |',
    '#### Unsupported heading',
    '---',
  ])('carries unsupported syntax as visible literal text: %s', (source) => {
    const output = canonical(source);
    expect(toPlainText(output)).toBe(source.replace(/^ {4}/u, ''));
    expect(canonical(output)).toBe(output);
    const tokens = parseRichText(output);
    expect(tokens.map((token) => token.type)).not.toEqual(
      expect.arrayContaining(['fence', 'image', 'html_block', 'table_open', 'hr', 'code_block']),
    );
  });

  it.each(hostileAddresses)('refuses unsafe address %j', (address) => {
    expect(allowedHref(address)).toBe(false);
    expect(canonicaliseRichText(`[x](${address})`, 'description').ok).toBe(false);
  });

  it('refuses unsafe reference and autolinks, including entity and percent tricks', () => {
    for (const source of [
      '[x][ref]\n\n[ref]: javascript:alert(1)',
      '<javascript:alert(1)>',
      '[x](java&#x73;cript:alert(1))',
      '[x](%256Aavascript:evil)',
      '[x][1]\n\n[1]: java&#x73;cript:alert(1)',
      '[x][1]\n\n[1]: %6Aavascript:alert(1)',
    ]) {
      expect(canonicaliseRichText(source, 'description').ok, source).toBe(false);
    }
  });

  it('allows only valid https, mailto and existing product-path links', () => {
    for (const href of [
      'https://example.com/path?q=1#part',
      'mailto:person@example.com',
      '/tasks/123#detail',
    ]) {
      expect(allowedHref(href)).toBe(true);
      expect(canonical(`[words](${href})`)).toBe(`[words](${href})`);
    }
    expect(allowedHref('/tasks/123', 'client')).toBe(false);
    expect(allowedHref('https://example.com', 'client')).toBe(true);
    for (const href of [
      'relative',
      '#fragment',
      'https:',
      'mailto:',
      '/\\evil',
      '/\u0000evil',
      `https://example.com/${'a'.repeat(2048)}`,
    ])
      expect(allowedHref(href)).toBe(false);
  });

  it('canonicalises valid autolinks and reference links into the inline link grammar', () => {
    expect(canonical('<https://example.com>')).toBe('[https://example.com](https://example.com)');
    expect(canonical('<person@example.com>')).toBe(
      '[person@example.com](mailto:person@example.com)',
    );
    expect(canonical('[words][1]\n\n[1]: https://example.com')).toBe(
      '[words](https://example.com)',
    );
  });

  it('refuses text the Docs writer cannot store and checks the escaped output limit', () => {
    for (const source of ['a\u0000b', '\ud800', '\udfff']) {
      expect(canonicaliseRichText(source, 'description').ok).toBe(false);
      expect(canonicaliseRichText(source, 'docs_page').ok).toBe(false);
    }
    expect(canonicaliseRichText('['.repeat(25_001), 'description').ok).toBe(false);
    expect(canonicaliseRichText('a'.repeat(DOCS_BODY_LIMIT), 'docs_page').ok).toBe(true);
    expect(canonicaliseRichText('a'.repeat(DOCS_BODY_LIMIT + 1), 'docs_page').ok).toBe(false);
    expect(canonical('A paired 💡 is valid')).toBe('A paired 💡 is valid');
  });

  it('enforces surface size, link count, nesting and preparse input limits', () => {
    expect(canonicaliseRichText('a'.repeat(50_000), 'description').ok).toBe(true);
    expect(canonicaliseRichText('a'.repeat(50_001), 'description').ok).toBe(false);
    expect(canonicaliseRichText('a'.repeat(200_000), 'docs_page').ok).toBe(true);
    expect(canonicaliseRichText('a'.repeat(200_001), 'docs_page').ok).toBe(false);
    expect(canonicaliseRichText('a'.repeat(5 * 1024 * 1024), 'docs_page').ok).toBe(false);
    expect(canonicaliseRichText('[x](https://example.com)\n'.repeat(1001), 'description').ok).toBe(
      false,
    );
    expect(canonicaliseRichText('- a\n  - b\n    - c\n      - d', 'description').ok).toBe(false);
  });

  it('keeps unsafe-looking syntax inert inside inline code and escaped text', () => {
    for (const source of ['`[x](javascript:alert(1))`', '\\[x\\](javascript:alert(1))']) {
      const output = canonical(source);
      expect(toPlainText(output)).toBe('[x](javascript:alert(1))');
      expect(canonical(output)).toBe(output);
    }
  });

  it('keeps code delimiters, punctuation and nested marks stable', () => {
    for (const source of [
      '``a`b``',
      '` a `',
      '**bold *and italic***',
      '++under **bold**++',
      '**++under++**',
      'a + b &amp; c',
      '\\*x\\* \\[label\\]',
    ]) {
      const output = canonical(source);
      expect(canonical(output), source).toBe(output);
      expect(toPlainText(output), source).toBe(toPlainText(source));
    }
  });

  it('derives plain text from labels and structural boundaries without leaking addresses', () => {
    const source =
      '# Plan\n\n**First** *step* ++now++\nnext\n\n- [Words](https://example.com)\n- `code`\n\n> Quoted &amp; safe';
    expect(toPlainText(source)).toBe(
      'Plan\n\nFirst step now\nnext\n\nWords\ncode\n\nQuoted & safe',
    );
    expect(toPlainText(source, 10)).toBe('Plan\n\nFirs');
    expect(toPlainText(source, 0)).toBe('');
  });

  it('generated supported documents have canonical idempotence and stable plain text', () => {
    const atoms = [
      'words',
      '**bold**',
      '*italic*',
      '++under++',
      '`a*b`',
      '[label](https://example.com)',
      '\\*literal\\*',
      '&amp;',
      '💡',
      'a++under++z',
      '\\[literal\\] + symbol',
    ];
    for (let i = 0; i < 180; i += 1) {
      const a = atoms[i % atoms.length];
      const b = atoms[(i * 7 + 2) % atoms.length];
      const source = `${'#'.repeat((i % 3) + 1)} Heading ${i}\n\n${a} and ${b}\nnext\n\n- ${a}\n  - ${b}\n\n> ${a} and ${b}`;
      const output = canonical(source);
      expect(canonical(output), source).toBe(output);
      expect(toPlainText(output), source).toBe(toPlainText(source));
    }
  });
});
