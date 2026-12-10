// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { cleanPastedHTML } from '../../packages/ui/src/rich-text/paste.ts';

import { GOOGLE_DOCS, WORD } from './paste-fixtures.ts';

const parsed = (source: string): Document =>
  new DOMParser().parseFromString(cleanPastedHTML(source), 'text/html');

it('keeps Google Docs mixed formatting and nested lists without making its guid wrapper bold', () => {
  const doc = parsed(GOOGLE_DOCS);
  expect(doc.querySelector('h2')?.textContent).toBe('Plan');
  expect(doc.querySelector('strong em,em strong')?.textContent).toBe('bold italic');
  expect(doc.querySelector('u')?.textContent).toBe(' underline');
  expect(doc.querySelector('ul > li > ul > li')?.textContent).toBe('Nested');
  expect(doc.querySelector('strong')?.textContent).not.toContain('Normal');
  expect(doc.querySelectorAll('[style],[class],[id],img')).toHaveLength(0);
});

it('reconstructs Word paragraphs as nested numbered lists and preserves prose marks', () => {
  const doc = parsed(WORD);
  expect(doc.querySelector('h1')?.textContent).toBe('Plan');
  expect(doc.querySelector('strong')?.textContent).toBe('Bold');
  expect(doc.querySelector('em')?.textContent).toBe('italic');
  expect(doc.querySelector('ol > li > ol > li')?.textContent).toBe('Nested');
  expect(doc.querySelectorAll('body > ol > li')).toHaveLength(2);
  expect(doc.body.textContent).not.toContain('1.');
  expect(doc.querySelectorAll('[style],[class]')).toHaveLength(0);
});

it('drops executable content and unsafe addresses while retaining ordinary words', () => {
  const doc = parsed(
    '<script>bad()</script><style>bad{}</style><iframe src="https://example.com">secret</iframe><svg onload="bad()"><text>svg</text></svg><p onclick="bad()">Words <a href="javascript:bad()">bad link</a> <a href="https://example.com" class="x">good link</a></p>',
  );
  expect(doc.querySelectorAll('script,style,iframe,svg,[onclick],[onload]')).toHaveLength(0);
  expect([...doc.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
    'https://example.com',
  ]);
  expect(doc.body.textContent).toContain('Words bad link good link');
  expect(doc.body.textContent).not.toContain('secret');
});

it('normalises unsupported heading levels to Heading 3 and removes new inline code formatting', () => {
  const doc = parsed('<h5>Small heading</h5><p><code>literal</code></p>');
  expect(doc.querySelector('h3')?.textContent).toBe('Small heading');
  expect(doc.querySelectorAll('code,h5')).toHaveLength(0);
  expect(doc.body.textContent).toContain('literal');
});
