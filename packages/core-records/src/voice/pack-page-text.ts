// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice pack as one Docs page (#2934): a `##` section for each of the thirteen parts, in reading
// order and under its title, so a teammate can edit the pack as one page and the page can be read
// back by its sections. Pure.
//
// Only a part's own heading is a `##`: every heading inside a part is a `###`, the deepest the
// Docs editor saves. An underlined heading becomes a `###` too, as it would otherwise be a second
// section. A part's opening `#` line is its own title, which the section's heading
// stands for, as on the client's page. The settings its writer keeps in a block at its top stay in
// the pack. Everything in a fenced block is left as it is.

import { readableParts } from './pack-reading.ts';
import { VOICE_PACK_PARTS, type VoicePackParts } from './pack-shape.ts';

const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/u;
const HEADING = /^ {0,3}#{1,6}(?=[ \t]|$)/u;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/u;
/** A line that opens a quote, a list or a table, or is indented code: no underlined heading. */
const NOT_A_PARAGRAPH = /^(?: {0,3}(?:>|[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|\|)| {4}|\t)/u;
const OWN_TITLE = /^\s*# [^\n]*(?:\n|$)/u;

const INNER = '###';

/** Where the paragraph ending the written lines starts, or undefined when they end in none. */
function paragraphStart(written: readonly string[]): number | undefined {
  let start = written.length;
  while (start > 0) {
    const line = written[start - 1] ?? '';
    if (line.trim() === '' || HEADING.test(line) || FENCE.test(line)) break;
    if (NOT_A_PARAGRAPH.test(line)) return undefined;
    start -= 1;
  }
  return start === written.length ? undefined : start;
}

/** One part's Markdown with its headings made inner ones. */
function section(source: string): string {
  const written: string[] = [];
  let fence: string | undefined;
  for (const line of source.replaceAll(/\r\n?/gu, '\n').replace(OWN_TITLE, '').split('\n')) {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      written.push(line);
      if (mark !== undefined && mark.startsWith(fence) && line.trim() === mark) fence = undefined;
      continue;
    }
    if (mark !== undefined) fence = mark;
    const start = UNDERLINE.test(line) ? paragraphStart(written) : undefined;
    if (start !== undefined) {
      const words = written.splice(start).map((each) => each.trim());
      written.push(`${INNER} ${words.join(' ')}`);
      continue;
    }
    // A rule right under a list or a table is kept apart: Docs would read the two as a heading.
    if (UNDERLINE.test(line) && (written.at(-1) ?? '').trim() !== '') written.push('');
    written.push(line.replace(HEADING, INNER));
  }
  return written.join('\n').trim();
}

/** The page's title, which names the round. */
export const packPageTitle = (round: number): string => `Brand voice pack, round ${round}`;

/** Each part's text as the page holds it, without its heading. */
export function packPageSections(parts: VoicePackParts): VoicePackParts {
  const read = readableParts(parts);
  return Object.fromEntries(
    VOICE_PACK_PARTS.map(({ key }) => [key, section(read[key])]),
  ) as VoicePackParts;
}

/** The page's Markdown: every part under its own heading, an empty one's heading alone. */
export function packPageBody(parts: VoicePackParts): string {
  const held = packPageSections(parts);
  const sections = VOICE_PACK_PARTS.map(({ key, title }) => `## ${title}\n\n${held[key]}`.trim());
  return `${sections.join('\n\n')}\n`;
}
