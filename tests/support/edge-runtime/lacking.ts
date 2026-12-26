// SPDX-License-Identifier: AGPL-3.0-only
//
// What a built function takes that the pinned Supabase runtime does not have,
// read from the file without running it, so a path no case reaches is read
// too: a module or an export of one, a global name, a member of a module or
// of a built-in called by name, and a timer used as an object where the
// runtime gives a number. Global names are the linter's `no-undef`, which
// knows a file's scopes, told of no environment.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseSync } from 'vite';

/** Each list of names is one string, a space between each. */
type Names = Readonly<Record<string, string>>;

export interface RuntimeRecord {
  readonly runtime: string;
  readonly v8: string;
  /** What each timer call answers with, as `typeof` names it. */
  readonly timers: Names;
  readonly globals: string;
  readonly members: Names;
  /** What each module exports, and what its default holds besides. */
  readonly modules: Names;
  readonly defaults: Names;
}

export const RECORD_FILE: string = join(import.meta.dirname, 'record.json');
const record = JSON.parse(readFileSync(RECORD_FILE, 'utf8')) as RuntimeRecord;

const words = (...lists: readonly (string | undefined)[]): ReadonlySet<string> =>
  new Set(lists.flatMap((list) => (list ?? '').split(' ')));
const GLOBALS = words(record.globals);
/** What only a timer that is an object has. */
const OBJECT_ONLY = new Set(['unref', 'ref', 'hasRef', 'refresh', 'close']);
const NUMBERED = ['setTimeout', 'setInterval'].filter((name) => record.timers[name] === 'number');

interface Piece {
  readonly type: string;
  readonly [key: string]: unknown;
}

const isPiece = (value: unknown): value is Piece =>
  typeof value === 'object' && value !== null && 'type' in value;

/** Every node of the file, in no order a caller may count on. */
function pieces(code: string): readonly Piece[] {
  const parsed = parseSync('index.js', code);
  if (parsed.errors.length > 0) throw new Error('the built file does not parse');
  const found: Piece[] = [];
  const todo: unknown[] = [parsed.program];
  while (todo.length > 0) {
    const next = todo.pop();
    if (Array.isArray(next)) todo.push(...(next as unknown[]));
    else if (isPiece(next)) {
      found.push(next);
      todo.push(...Object.values(next));
    }
  }
  return found;
}

/** An identifier's name or a string's value. */
function nameOf(value: unknown): string | undefined {
  const name = isPiece(value) ? (value['name'] ?? value['value']) : undefined;
  return typeof name === 'string' ? name : undefined;
}

/** What a local name holds whole: what to call it, and the names it has. */
interface Whole {
  readonly called: string;
  readonly has: ReadonlySet<string>;
}

/** A module's missing exports by name, and each local name an import makes. */
function imports(all: readonly Piece[]): {
  readonly missing: readonly string[];
  readonly locals: ReadonlyMap<string, Whole | undefined>;
} {
  const missing: string[] = [];
  const locals = new Map<string, Whole | undefined>();
  for (const piece of all.filter(({ type }) => type === 'ImportDeclaration')) {
    const from = nameOf(piece['source']) ?? '';
    const exported = record.modules[from];
    if (exported === undefined) missing.push(`there is no module ${from}`);
    for (const taken of piece['specifiers'] as readonly Piece[]) {
      const name = nameOf(taken['imported']);
      const besides = taken.type === 'ImportDefaultSpecifier' ? record.defaults[from] : '';
      const whole = exported !== undefined && name === undefined;
      locals.set(
        nameOf(taken['local']) ?? '',
        whole ? { called: from, has: words(exported, besides) } : undefined,
      );
      if (exported !== undefined && name !== undefined && !words(exported).has(name))
        missing.push(`${from} has no ${name}`);
    }
  }
  return { missing, locals };
}

const isTimer = (value: unknown, timers: ReadonlySet<string>): value is Piece =>
  isPiece(value) &&
  value.type === 'CallExpression' &&
  isPiece(value['callee']) &&
  value['callee'].type === 'Identifier' &&
  timers.has(nameOf(value['callee']) ?? '');

/** The variables a timer that is a number is kept in. */
function keptTimers(all: readonly Piece[], timers: ReadonlySet<string>): ReadonlySet<string> {
  const kept = all.map((piece) => {
    if (piece.type === 'VariableDeclarator' && isTimer(piece['init'], timers)) return piece['id'];
    return piece.type === 'AssignmentExpression' && isTimer(piece['right'], timers)
      ? piece['left']
      : undefined;
  });
  return new Set(kept.map((piece) => nameOf(piece)).filter((name) => name !== undefined));
}

/**
 * This Node's global names that the runtime lacks. Some are the language's
 * own, which the linter lets by whatever it is told, so each is read under a
 * name it cannot know.
 */
const LACKED = Object.getOwnPropertyNames(globalThis).filter(
  (name) => /^\w+$/u.test(name) && !GLOBALS.has(name),
);
const MARK = 'lacked_';
const marked = (code: string): string =>
  code.replaceAll(new RegExp(`(?<![\\w$])(?:${LACKED.join('|')})(?![\\w$])`, 'gu'), `${MARK}$&`);

/** Global names the file uses and does not make itself, a `typeof` of one apart. */
function globalNames(code: string): readonly string[] {
  const folder = mkdtempSync(join(tmpdir(), 'function-names-'));
  try {
    const config = {
      plugins: [],
      categories: { correctness: 'off' },
      env: { builtin: false },
      rules: { 'no-undef': 'error' },
    };
    writeFileSync(join(folder, '.oxlintrc.json'), JSON.stringify(config));
    writeFileSync(join(folder, 'index.js'), marked(code));
    const oxlint = resolve(import.meta.dirname, '../../../node_modules/.bin/oxlint');
    const ran = spawnSync(oxlint, ['-c', '.oxlintrc.json', '--format', 'json', 'index.js'], {
      cwd: folder,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    const said = JSON.parse(ran.stdout) as { diagnostics: readonly { message: string }[] };
    const names = said.diagnostics.map(({ message }) => /'([^']+)' is not defined/u.exec(message));
    // A function that serves takes `Deno`, so a reading without it read nothing.
    if (names.includes(null) || !names.some((name) => name?.[1] === 'Deno'))
      throw new Error('the linter did not read the built file');
    return [...new Set(names.map((name) => (name?.[1] ?? '').replace(MARK, '')))];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Each name `code` takes that the runtime lacks, in words, sorted and once each. */
export function lackingIn(code: string): readonly string[] {
  const all = pieces(code);
  const { missing, locals } = imports(all);
  const timers = new Set(NUMBERED.filter((name) => !locals.has(name)));
  const kept = keptTimers(all, timers);
  const found = [...missing];
  for (const name of globalNames(code))
    if (!GLOBALS.has(name)) found.push(`there is no global ${name}`);
  for (const { type, computed, object, property } of all) {
    const name = nameOf(property);
    if (type !== 'MemberExpression' || computed === true || name === undefined) continue;
    const holder = isPiece(object) && object.type === 'Identifier' ? (nameOf(object) ?? '') : '';
    const own = record.members[holder];
    const whole = locals.has(holder)
      ? locals.get(holder)
      : own !== undefined && { called: holder, has: words(own) };
    if (whole && !whole.has.has(name) && !(name in {}))
      found.push(`${whole.called} has no ${name}`);
    if (OBJECT_ONLY.has(name) && (isTimer(object, timers) || kept.has(holder)))
      found.push(`a timer is a number, with no ${name}`);
  }
  return [...new Set(found)].toSorted();
}
