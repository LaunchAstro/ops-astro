// SPDX-License-Identifier: AGPL-3.0-only
// The section map: reading, validating and the owner rule (see ../repo-map.md).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const SCHEMA = 'repo-map/1';
export const DEFAULT_MAP = 'docs/map/sections.json';
const ID = /^[a-z][a-z0-9-]{0,39}$/u;
/** "**" does not cross a line end. */
const LINE_END = /[\n\r\u2028\u2029]/u;

/** One part of a glob, a wildcard or a character: from the places the match may be at, to where it may be after it. */
function step(part, at, chars) {
  const next = Array.from(at, () => false);
  // Whether a "**/" has begun and is still open.
  let inside = false;
  for (let i = 0; i < at.length; i++) {
    // The character just before this place.
    const c = chars[i - 1];
    if (part === '?') next[i] = i > 0 && at[i - 1] && c !== '/';
    else if (part === '*') next[i] = at[i] || (i > 0 && next[i - 1] && c !== '/');
    else if (part === '**') next[i] = at[i] || (i > 0 && next[i - 1] && !LINE_END.test(c));
    else if (part === '**/') {
      next[i] = at[i] || (inside && c === '/');
      inside = at[i] || (inside && !LINE_END.test(c));
    } else next[i] = i > 0 && at[i - 1] && c === part;
  }
  return next;
}

/**
 * Whether a path matches the glob: "**" spans folders, "*" stays inside one, "?" is one character.
 * The glob's literal text must first appear in the path in order, which settles most paths cheaply;
 * then one pass over the path for each part of the glob, so no glob can make it run away.
 */
export function globMatcher(glob) {
  const wild = glob.search(/[*?]/u);
  if (wild === -1) return (path) => path === glob;
  const prefix = glob.slice(0, wild);
  const literals = glob
    .slice(wild)
    .split(/\*\*\/|\*\*|[*?]/u)
    .filter(Boolean);
  const parts = glob.slice(wild).match(/\*\*\/|\*\*|[^]/gu);
  return (path) => {
    if (!path.startsWith(prefix)) return false;
    let from = prefix.length;
    for (const literal of literals) {
      const found = path.indexOf(literal, from);
      if (found === -1) return false;
      from = found + literal.length;
    }
    const rest = path.slice(prefix.length);
    const chars = [...rest];
    let at = [true, ...chars.map(() => false)];
    for (const part of parts) at = step(part, at, chars);
    return at.at(-1);
  };
}

/** Reads and validates a map file; throws with every problem found. */
export function readMap(file) {
  let map;
  try {
    map = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read the map ${file}: ${error.message}`, { cause: error });
  }
  return validMap(map, file);
}

/** The parsed map itself when it is valid; throws with every problem found in `name`. */
export function validMap(map, name) {
  const problems = [];
  if (map?.schema !== SCHEMA) problems.push(`schema must be "${SCHEMA}"`);
  if (!Array.isArray(map?.shared)) problems.push('shared must be a list of globs');
  if (!Array.isArray(map?.sections) || map.sections.length === 0)
    problems.push('sections must be a non-empty list');
  const seen = new Set();
  for (const [i, s] of (Array.isArray(map?.sections) ? map.sections : []).entries()) {
    const where = `section ${s?.id ?? `#${i + 1}`}`;
    if (typeof s?.id !== 'string' || !ID.test(s.id)) problems.push(`${where}: id must match ${ID}`);
    else if (seen.has(s.id)) problems.push(`${where}: id appears twice`);
    else seen.add(s.id);
    if (typeof s?.title !== 'string' || !s.title.trim()) problems.push(`${where}: title is empty`);
    if (typeof s?.does !== 'string' || !s.does.trim()) problems.push(`${where}: does is empty`);
    if (!Array.isArray(s?.paths)) problems.push(`${where}: paths must be a list of globs`);
  }
  if (map?.tests !== undefined && !Array.isArray(map.tests))
    problems.push('tests, when given, must be a list of globs');
  const names = map?.repositories ?? [];
  if (!Array.isArray(names) || !names.every((r) => /^[\w.-]+\/[\w.-]+$/u.test(r)))
    problems.push('repositories, when given, must be a list of owner/name');
  const globs = [
    ...(Array.isArray(map?.shared) ? map.shared : []),
    ...(Array.isArray(map?.tests) ? map.tests : []),
    ...(Array.isArray(map?.sections) ? map.sections : []).flatMap((s) =>
      Array.isArray(s?.paths) ? s.paths : [],
    ),
  ];
  for (const g of globs)
    if (typeof g !== 'string' || !g) problems.push(`not a glob: ${JSON.stringify(g)}`);
  if (problems.length > 0)
    throw new Error(`the map ${name} is not valid:\n  ${problems.join('\n  ')}`);
  return map;
}

/** The owner function for a validated map: a section id, 'shared', or null (unowned). */
export function compile(map) {
  const rule = (section, glob) => ({
    section,
    matches: globMatcher(glob),
    weight: glob.replaceAll(/[*?]/gu, '').length,
  });
  const rules = [
    ...map.shared.map((g) => rule(null, g)),
    ...map.sections.flatMap((s) => s.paths.map((g) => rule(s.id, g))),
  ];
  return (path) => {
    let best = null;
    for (const r of rules) if (r.matches(path) && (!best || r.weight > best.weight)) best = r;
    return best ? (best.section ?? 'shared') : null;
  };
}

export const git = (root, args) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
export const lines = (text) => text.split('\n').filter(Boolean);

/** Paths added (or renamed to) between the merge base of <base> and HEAD. */
export function addedSince(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD']).trim();
  return lines(
    git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=A', mergeBase, 'HEAD']),
  );
}
