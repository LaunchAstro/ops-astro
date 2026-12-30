// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice pack read back from its edited Docs page (#4234). The page's thirteen `##` headings part
// it (`packPageBody`), so each must be there once, by its own words; text above the first and any
// other `##` belong to no part. A refusal names the part and quotes nothing of the page.
//
// Both sides are held in the form the Docs editor saves (`canonicaliseRichText`), so a part nobody
// changed is the same whether or not the editor wrote the page again, and keeps the last round's own
// text whole. A changed part keeps its writer's settings and gets its own title back; its headings go
// one level up, and its tables, links to other parts and rules, which the editor keeps as escaped
// text, are made plain again. Pure.

import {
  VOICE_PACK_PARTS,
  packPageSections,
  partSettings,
  voicePackPartsFault,
  type VoicePackPartKey,
  type VoicePackParts,
} from '../../../core-records/src/index.ts';
import { canonicaliseRichText, type VoicePackChange } from '../../../core-wire/src/index.ts';
import { isCommandRefusal, refuseCommand, type CommandRefusal } from './refusal.ts';

const shape = (names: readonly string[], fix: string): CommandRefusal =>
  refuseCommand('VOICE_PACK_PAGE_SHAPE', names, [fix]);

/** As the Docs editor saves it, or as it stands when the editor would not take it. */
const saved = (text: string): string => {
  const checked = canonicaliseRichText(text, 'docs_page');
  return (checked.ok ? checked.markdown : text).trim();
};

/** A heading's words as they are compared: whatever the quote marks and spaces. */
const words = (heading: string): string =>
  heading.replaceAll('’', "'").replaceAll(/\s+/gu, ' ').trim().toLowerCase();

const PART_BY_TITLE: ReadonlyMap<string, VoicePackPartKey> = new Map(
  VOICE_PACK_PARTS.map(({ key, title }) => [words(title), key]),
);

type Sections = ReadonlyMap<VoicePackPartKey, string>;

/** The page's text under each part's heading, or what is wrong with its headings. */
function sectionsOf(body: string): Sections | CommandRefusal {
  const checked = canonicaliseRichText(body, 'docs_page');
  if (!checked.ok)
    return shape([], 'Open the page in Docs, put right what the editor names, and save it first.');
  const held = new Map<VoicePackPartKey, string[]>();
  let lines: string[] | undefined;
  let stray = false;
  for (const line of checked.markdown.split('\n')) {
    if (line.startsWith('## ')) {
      const key = PART_BY_TITLE.get(words(line.slice(3)));
      if (key !== undefined && held.has(key))
        return shape([key], `Keep the heading of the part ${key} once.`);
      lines = [];
      if (key === undefined) stray = true;
      else held.set(key, lines);
    } else if (lines === undefined) {
      if (line.trim() !== '')
        return shape([], 'Move the text above the first part’s heading into a part.');
    } else lines.push(line);
  }
  const missing = VOICE_PACK_PARTS.find(({ key }) => !held.has(key));
  if (missing !== undefined)
    return shape(
      [missing.key],
      `Put back the heading of the part ${missing.key}, in its own words: ${missing.title}.`,
    );
  // A renamed heading is told above, as the part it was; this one stands beside all thirteen.
  if (stray)
    return shape([], 'Make every other heading a level 3 one: only the parts have level 2 ones.');
  return new Map([...held].map(([key, text]) => [key, text.join('\n').trim()]));
}

/** One line the editor escaped, as a part's reader needs it. */
function plain(line: string): string {
  if (/^\\?-{3,}$/u.test(line) || /^(?:\\[*_]){3,}$/u.test(line)) return '---';
  const raised = line.replace(/^#{1,3} /u, '## ');
  const row = /^\s*\\\|/u.test(raised) ? raised.replaceAll('\\|', '|') : raised;
  return row.replaceAll(
    /\\\[\\\[(.+?)\\\]\\\]/gu,
    (_whole, name: string) => `[[${name.replaceAll(/\\(.)/gu, '$1')}]]`,
  );
}

/** A changed part's text for the next round: its settings, its own title, then what the page says. */
function partOf(before: string, title: string, text: string): string {
  if (text === '') return '';
  const lines = text.split('\n').map((line) => plain(line));
  return `${partSettings(before)}# ${title}\n\n${lines.join('\n')}\n`;
}

export interface EditedPack {
  readonly parts: VoicePackParts;
  /** The parts that differ from the last round, in reading order. */
  readonly changes: readonly VoicePackChange[];
}

/** The next round's parts from the page, held against the last round's, or why they can't be read. */
export function editedPackOf(latest: VoicePackParts, body: string): EditedPack | CommandRefusal {
  const sections = sectionsOf(body);
  if (isCommandRefusal(sections)) return sections;
  const last = packPageSections(latest);
  const changes: VoicePackChange[] = [];
  const parts: Record<string, string> = { ...latest };
  for (const { key, title } of VOICE_PACK_PARTS) {
    const [before, after] = [saved(last[key]), sections.get(key) ?? ''];
    if (before === after) continue;
    changes.push({ part: key, title, before, after });
    parts[key] = partOf(latest[key], title, after);
  }
  const fault = voicePackPartsFault(parts);
  if (fault !== undefined) {
    const empty = changes.find(({ part, after }) => after === '' && part !== 'overrides');
    return shape(empty === undefined ? [] : [empty.part], fault);
  }
  return { parts: parts as VoicePackParts, changes };
}
