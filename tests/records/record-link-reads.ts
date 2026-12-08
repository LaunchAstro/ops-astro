// SPDX-License-Identifier: AGPL-3.0-only
//
// The reader behind link-reads-skip-ended-links.test.ts: which reads of
// record_links in a source file can return an ended link. This is the text
// scan #2672 tried, carried over as it stood at 5d65502; it is replaced by a
// reading with Postgres's own parser.

/** The link type the schema lets end; every other type stays live. */
export const ENDING_TYPE = 'contact';

/** A read of record_links that can return an ended link: where, and why. */
export interface KeptRead {
  readonly at: string;
  readonly why: string;
}

const READ = /\b(?:from|join)\s+(?:public\.)?record_links\b/giu;
const DELETE_BEFORE = /\bdelete\s+$/iu;
const TYPE_LITERAL = /\blink_type\s*=\s*'([a-z_]+)'/gu;
const LIVE_ONLY = /\b(?:where|and|on)\s+(?:\w+\.)?ended_at\s+is\s+null\b/iu;
const ANY_OR = /\bor\b/iu;
const ON_PURPOSE = /--\s*reads ended links on purpose:\s*\S/u;

function statementAt(text: string, at: number): { whole: string; conditions: string } {
  const before = Math.max(text.lastIndexOf(';', at), text.lastIndexOf('`', at));
  const ends = [text.indexOf(';', at), text.indexOf('`', at)].filter((i) => i !== -1);
  const after = ends.length === 0 ? text.length : Math.min(...ends);
  return { whole: text.slice(before + 1, after), conditions: text.slice(at, after) };
}

function skipsEnded({ whole, conditions }: { whole: string; conditions: string }): boolean {
  if (ON_PURPOSE.test(whole)) return true;
  if (ANY_OR.test(whole)) return false;
  if (LIVE_ONLY.test(conditions)) return true;
  const types = [...conditions.matchAll(TYPE_LITERAL)].map((match) => match[1]);
  return types.length > 0 && !types.includes(ENDING_TYPE);
}

/** Reads a repository file (the parser reading resolves imports with it). */
export type ReadFile = (path: string) => string | undefined;

/** Each read of record_links in `text` that can return an ended link. */
export function readsKeepingEnded(file: string, text: string, _read?: ReadFile): KeptRead[] {
  const found: KeptRead[] = [];
  for (const match of text.matchAll(READ)) {
    const at = match.index;
    if (DELETE_BEFORE.test(text.slice(Math.max(0, at - 12), at))) continue;
    if (skipsEnded(statementAt(text, at))) continue;
    found.push({ at: `${file}:${text.slice(0, at).split('\n').length}`, why: 'keeps ended links' });
  }
  return found;
}
