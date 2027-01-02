// SPDX-License-Identifier: AGPL-3.0-only
//
// Which scripts under `tests/` nothing starts (#4137). Nineteen browser and container scripts
// held checks of their own that no whole run had ever run: a hand command named them, or a test
// read their text, and both looked like use.
//
// A file is reached from a test file, from `vitest.config.ts`, or from a package script that a
// workflow or a check step calls. It reaches on what it imports, and what it names while it
// starts processes. A line that only reads a file does not start it, and nor does a comment.

import { basename, dirname, join, normalize } from 'node:path';

/** Every tracked file by its path, with its text. */
export type Files = ReadonlyMap<string, string>;

const SCRIPT = /\.(?:mjs|tsx?|js|sh)$/u;
const TEST = /\.(?:test|proof)\.(?:tsx?|mjs|js)$/u;
const NAME = /[\w.-]+\.(?:mjs|tsx?|js|sh)/gu;
const STARTS = /spawn|execFile|exec\(|fork\(|\bnode\b|\bbash\b|pnpm/u;
const ONLY_READS = /readFile|\bread\(|toContain|toMatch|existsSync/u;
const STARTS_HERE = /spawn|exec|fork/u;
const IMPORT = /(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/gu;

const uncommented = (text: string): string => text.replaceAll(/^\s*(?:\/\/|#|\*|\/\*).*$/gmu, '');

/** What `path` imports, and what it names on a line that may start it. */
function reachedFrom(path: string, text: string, byName: ReadonlyMap<string, string[]>): string[] {
  const code = uncommented(text);
  const imported = [...code.matchAll(IMPORT)].map((hit) =>
    normalize(join(dirname(path), hit[1] ?? '')),
  );
  if (!STARTS.test(code)) return imported;
  const named = code
    .split('\n')
    .filter((line) => !ONLY_READS.test(line) || STARTS_HERE.test(line))
    .flatMap((line) => line.match(NAME) ?? [])
    .flatMap((name) => byName.get(name) ?? []);
  return [...imported, ...named];
}

/** The package scripts a workflow, a hook or a check step calls, and those they call. */
function calledScripts(files: Files, scripts: Readonly<Record<string, string>>): string[] {
  const callers = [...files]
    .filter(([path]) => /^\.(?:github|husky)\//u.test(path) || path === 'scripts/check-steps.ts')
    .map(([, text]) => uncommented(text))
    .join('\n');
  const called = new Set([
    ...[...callers.matchAll(/pnpm (?:run )?([\w:-]+)/gu)].map((hit) => hit[1] ?? ''),
    ...[...callers.matchAll(/\['([^']+)'/gu)].map((hit) => hit[1] ?? ''),
  ]);
  // A set grows while it is walked, so what a called script calls is walked too.
  for (const name of called)
    for (const hit of (scripts[name] ?? '').matchAll(/(?:pnpm|npm)(?: run)? ([\w:-]+)/gu))
      called.add(hit[1] ?? '');
  return [...called].flatMap((name) => scripts[name] ?? []).concat(callers);
}

/**
 * The scripts under `tests/` that nothing reaches and no other such script imports or starts:
 * each is a beginning nobody begins at. What hangs on one of them is not listed beside it.
 */
export function unstarted(files: Files): readonly string[] {
  const candidates = [...files.keys()].filter((path) => SCRIPT.test(path) && !TEST.test(path));
  const byName = new Map<string, string[]>();
  for (const path of candidates) {
    const name = basename(path);
    byName.set(name, [...(byName.get(name) ?? []), path]);
  }
  const { scripts = {} } = JSON.parse(files.get('package.json') ?? '{}') as {
    readonly scripts?: Readonly<Record<string, string>>;
  };
  const next = (path: string): string[] => reachedFrom(path, files.get(path) ?? '', byName);
  const reached = new Set([
    ...[...files.keys()].filter((path) => TEST.test(path) || path === 'vitest.config.ts'),
    ...calledScripts(files, scripts)
      .flatMap((command) => command.match(NAME) ?? [])
      .flatMap((name) => byName.get(name) ?? []),
  ]);
  for (const path of reached) for (const one of next(path)) reached.add(one);
  const left = candidates.filter((path) => path.startsWith('tests/') && !reached.has(path));
  const hanging = new Set(left.flatMap((path) => next(path).filter((one) => one !== path)));
  return left.filter((path) => !hanging.has(path)).toSorted();
}
