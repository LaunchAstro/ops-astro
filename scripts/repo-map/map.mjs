// SPDX-License-Identifier: AGPL-3.0-only
// The section map: reading, validating and the owner rule (see ../repo-map.md).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const SCHEMA = 'repo-map/1';
export const DEFAULT_MAP = 'docs/map/sections.json';
const ID = /^[a-z][a-z0-9-]{0,39}$/u;

/** "**" spans folders, "*" stays inside one, "?" is one character. */
export function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      out += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replaceAll(/[.+^${}()|[\]\\]/gu, '\\$&');
  }
  return new RegExp(`^${out}$`, 'u');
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
    re: globToRegExp(glob),
    weight: glob.replaceAll(/[*?]/gu, '').length,
  });
  const rules = [
    ...map.shared.map((g) => rule(null, g)),
    ...map.sections.flatMap((s) => s.paths.map((g) => rule(s.id, g))),
  ];
  return (path) => {
    let best = null;
    for (const r of rules) if (r.re.test(path) && (!best || r.weight > best.weight)) best = r;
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
