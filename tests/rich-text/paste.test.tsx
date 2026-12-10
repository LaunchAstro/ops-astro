// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { cleanPastedHTML } from '../../packages/ui/src/rich-text/paste.ts';

// Clipboard structures from published reproductions, with all prose replaced.
// https://github.com/ProseMirror/prosemirror/issues/459
// https://forum.obsidian.md/t/copy-pasting-from-google-docs-looses-formatting-and-wraps-text-in/105199/6
const GOOGLE_DOCS =
  '<meta charset="utf-8"><b style="font-weight:normal" id="docs-internal-guid-123"><h2 style="color:red">Plan</h2><p><span style="font-family:Arial;font-weight:400">Normal </span><span style="font-weight:700;font-style:italic">bold italic</span><span style="text-decoration:underline"> underline</span></p><ul><li>First<ul><li>Nested</li></ul></li></ul><img src="https://example.com/photo.png"></b>';

// The mso-list levels/marker spans follow the actual Word clipboard attachment.
// https://dev.ckeditor.com/attachment/ticket/9456/pasted.txt
const WORD =
  '<h1 style="font-family:Calibri">Plan</h1><p class="MsoNormal"><b>Bold</b> <i>italic</i></p><p class="MsoListParagraphCxSpFirst" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">1.<span>&nbsp;&nbsp;</span></span>First</p><p class="MsoListParagraphCxSpMiddle" style="mso-list:l0 level2 lfo1"><span style="mso-list:Ignore">a.<span>&nbsp;&nbsp;</span></span>Nested</p><p class="MsoListParagraphCxSpLast" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">2.<span>&nbsp;&nbsp;</span></span>Second</p>';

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
