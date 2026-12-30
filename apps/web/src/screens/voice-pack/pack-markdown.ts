// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice pack part's Markdown made ready for the kit's reader (`RichTextView`), which draws
// headings, lists, quotes and links and leaves everything else as text. A part also carries what
// its writer needs and a reader does not: a block of settings at its top, its own title again,
// and rules between sections; these go. It names other parts as `[[07-do-and-dont-say]]`, which
// becomes that part's title. Its small tables are taken out and handed over on their own, for
// the kit's table. Pure: nothing is drawn here, and no text is trusted as HTML.

import { VOICE_PACK_PARTS } from '../../../../../packages/core-records/src/voice/rules.ts';

export type PackBlock =
  | { readonly kind: 'text'; readonly source: string }
  | {
      readonly kind: 'table';
      readonly header: readonly string[];
      readonly rows: readonly (readonly string[])[];
    };

const FRONT_MATTER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u;
const OWN_TITLE = /^\s*# [^\n]*(?:\n|$)/u;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;
const PART_LINK = /\[\[([^\][|\n]+)(?:\|([^\][\n]+))?\]\]/gu;
const DIVIDER = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/u;

/** The part a `[[link]]` names: the operator's files are numbered in reading order from 00. */
function partTitle(target: string): string {
  const named = target.trim();
  const place = /^(\d{2})-/u.exec(named)?.[1];
  const part =
    place === undefined
      ? VOICE_PACK_PARTS.find((one) => one.key === named)
      : VOICE_PACK_PARTS[Number(place)];
  return part?.title ?? named;
}

const cellsOf = (line: string): readonly string[] =>
  line
    .trim()
    .replace(/^\|/u, '')
    .replace(/(?<!\\)\|$/u, '')
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim().replaceAll('\\|', '|'));

const isRow = (line: string | undefined): line is string =>
  line !== undefined && line.trim().startsWith('|');

/** The part's own words, for a reader: no settings, no title again, each part link its title. */
export const partText = (source: string): string =>
  source
    .replace(FRONT_MATTER, '')
    .replace(OWN_TITLE, '')
    .replaceAll(PART_LINK, (_whole, target: string, label?: string) =>
      label === undefined ? partTitle(target) : label.trim(),
    );

/** The part's text and tables in order; a part with nothing to read gives none. */
export function packBlocks(source: string): readonly PackBlock[] {
  const lines = partText(source).split(/\r?\n/u);
  const blocks: PackBlock[] = [];
  let text: string[] = [];
  const endText = (): void => {
    const held = text.join('\n').trim();
    if (held !== '') blocks.push({ kind: 'text', source: held });
    text = [];
  };
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? '';
    const divider = lines[at + 1];
    if (isRow(line) && divider !== undefined && DIVIDER.test(divider.trim())) {
      endText();
      const header = cellsOf(line);
      const rows: (readonly string[])[] = [];
      at += 1;
      while (isRow(lines[at + 1])) {
        at += 1;
        const cells = cellsOf(lines[at] ?? '');
        rows.push(header.map((_name, column) => cells[column] ?? ''));
      }
      blocks.push({ kind: 'table', header, rows });
    } else if (!RULE.test(line)) {
      text.push(line);
    }
  }
  endText();
  return blocks;
}
