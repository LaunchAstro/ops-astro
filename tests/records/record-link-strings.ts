// SPDX-License-Identifier: AGPL-3.0-only
//
// The queries a TypeScript file holds, for record-link-reads.ts (#2673). The
// file is read with vite's parser; its queries are its strings, templates
// and `+` joins. Their parts are resolved to every text they can take:
// literals, templates, `+`, `const`s of the module or of a relative import
// (a name bound more than once in a module is never resolved), a `const`
// object's values, both arms of a conditional, and calls of a `const` arrow
// function whose body is one of these. A query whose texts name record_links
// beside a SQL keyword is judged. One with a part that does not resolve is
// taken apart through every bracket, `+` and template, each piece that does
// not resolve becoming a placeholder. It is named when any piece names the
// table, or when it parses, whole or as a query's FROM clause or join, with a
// placeholder read as a table.

import {
  child,
  type Found,
  isTree,
  type KeptRead,
  lineOf,
  list,
  NAMES_TABLE,
  PART,
  type ReadFile,
  text,
} from './record-link-tree.ts';
import { isNode, program, type Scope, scopeOf, type TsNode } from './record-link-scope.ts';

const SQL_WORD = /\b(?:select|from|join|delete|update|insert|with|copy|merge|table)\b/iu;
/** Wrappers whose value is the expression they hold. */
const WRAPS: ReadonlySet<string> = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
]);
/** More texts than this from one query and it is named rather than read. */
const MOST_TEXTS = 64;

/** A part of a query this reader cannot resolve, by what it is. */
const unresolved = (what: string): Error => Object.assign(new Error(what), { name: 'Unresolved' });

/** Resolves a module's parts, reading the modules it imports from through `read`. */
class Resolver {
  private readonly scopes = new Map<string, Scope | undefined>();
  private readonly read: ReadFile;

  constructor(read: ReadFile) {
    this.read = read;
  }

  scope(path: string, source = this.read(path)): Scope | undefined {
    if (!this.scopes.has(path)) {
      const tree = source === undefined ? undefined : program(path, source);
      this.scopes.set(path, tree === undefined ? undefined : scopeOf(path, tree));
    }
    return this.scopes.get(path);
  }

  /** Every text an expression can take. */
  texts(node: unknown, scope: Scope, bound: ReadonlyMap<string, string>, depth = 0): string[] {
    if (!isNode(node) || depth > 24) throw unresolved('a part nested too deep');
    const value = node['value'];
    if (node.type === 'Literal' && (typeof value === 'string' || typeof value === 'number')) {
      return [String(value)];
    }
    if (node.type === 'TemplateLiteral') return this.template(node, scope, bound, depth);
    if (node.type === 'ConditionalExpression') {
      return [node['consequent'], node['alternate']].flatMap((arm) =>
        this.texts(arm, scope, bound, depth + 1),
      );
    }
    if (node.type === 'Identifier')
      return this.named(text(node, 'name') ?? '', scope, bound, depth);
    if (node.type === 'MemberExpression') return this.member(node, scope, depth);
    if (node.type === 'CallExpression') return this.call(node, scope, bound, depth);
    if (node.type === 'BinaryExpression' && node['operator'] === '+') {
      const [left, right] = [node['left'], node['right']].map((side) =>
        this.texts(side, scope, bound, depth + 1),
      );
      const joined = (left ?? []).flatMap((head) => (right ?? []).map((tail) => head + tail));
      if (joined.length > MOST_TEXTS) throw unresolved('too many texts');
      return joined;
    }
    if (WRAPS.has(node.type)) return this.texts(node['expression'], scope, bound, depth + 1);
    throw unresolved(node.type);
  }

  private template(
    node: TsNode,
    scope: Scope,
    bound: ReadonlyMap<string, string>,
    depth: number,
  ): string[] {
    const quasis = list(node, 'quasis').map((quasi) => text(child(quasi, 'value'), 'cooked'));
    const parts = list(node, 'expressions');
    let out = [quasis[0] ?? ''];
    for (const [i, part] of parts.entries()) {
      const texts = this.texts(part, scope, bound, depth + 1);
      const after = quasis[i + 1];
      if (after === undefined) throw unresolved('an invalid escape');
      out = out.flatMap((head) => texts.map((each) => head + each + after));
      if (out.length > MOST_TEXTS) throw unresolved('too many texts');
    }
    if (quasis[0] === undefined) throw unresolved('an invalid escape');
    return out;
  }

  private named(
    name: string,
    scope: Scope,
    bound: ReadonlyMap<string, string>,
    depth: number,
  ): string[] {
    const value = bound.get(name);
    if (value !== undefined) return [value];
    const found = this.constant(name, scope);
    if (found === undefined) throw unresolved(name);
    return this.texts(found.node, found.scope, new Map(), depth + 1);
  }

  /** A `const` of this module, or one a relative import names, with the module it lives in. */
  private constant(name: string, scope: Scope): { node: TsNode; scope: Scope } | undefined {
    if (scope.bindings.get(name) !== 1) return undefined;
    const node = scope.constants.get(name);
    if (node !== undefined) return { node, scope };
    const imported = scope.imports.get(name);
    const target = imported === undefined ? undefined : this.scope(imported.path);
    const once = imported !== undefined && target?.bindings.get(imported.name) === 1;
    const exported = once ? target?.constants.get(imported.name) : undefined;
    return target === undefined || exported === undefined
      ? undefined
      : { node: exported, scope: target };
  }

  /** A `const` object's property: the one named, or every value when the key is computed. */
  private member(node: TsNode, scope: Scope, depth: number): string[] {
    const object = text(child(node, 'object'), 'name');
    const found = object === undefined ? undefined : this.constant(object, scope);
    const init = found?.node;
    if (found === undefined || init?.type !== 'ObjectExpression') {
      throw unresolved(object ?? 'a member');
    }
    const key = node['computed'] === true ? undefined : text(child(node, 'property'), 'name');
    const properties = list(init, 'properties').filter((property) => {
      const name = text(child(property, 'key'), 'name') ?? text(child(property, 'key'), 'value');
      return key === undefined || name === key;
    });
    if (properties.length === 0) throw unresolved(object ?? 'a member');
    return properties.flatMap((property) => {
      if (text(property, 'type') !== 'Property') throw unresolved('a spread');
      return this.texts(child(property, 'value'), found.scope, new Map(), depth + 1);
    });
  }

  private call(
    node: TsNode,
    scope: Scope,
    bound: ReadonlyMap<string, string>,
    depth: number,
  ): string[] {
    const callee = text(child(node, 'callee'), 'name');
    const args = list(node, 'arguments').map((arg) => this.texts(arg, scope, bound, depth + 1));
    if (callee === 'String' && args.length === 1) return args[0] ?? [];
    const found = callee === undefined ? undefined : this.constant(callee, scope);
    const fn = found?.node;
    if (
      found === undefined ||
      fn?.type !== 'ArrowFunctionExpression' ||
      fn['expression'] !== true
    ) {
      throw unresolved(callee ?? 'a call');
    }
    const params = list(fn, 'params').map((param) => text(param, 'name'));
    if (params.length !== args.length || params.some((param) => param === undefined)) {
      throw unresolved(callee ?? 'a call');
    }
    let calls: Map<string, string>[] = [new Map()];
    for (const [i, param] of params.entries()) {
      calls = calls.flatMap((each) =>
        (args[i] ?? []).map((arg) => new Map([...each, [param as string, arg]])),
      );
    }
    return calls.flatMap((each) => this.texts(fn['body'], found.scope, each, depth + 1));
  }
}

/**
 * A query's atomic pieces, taken apart through every bracket, `+` and
 * template down to the parts that resolve: each piece is the texts it can
 * take, or a placeholder name (`__part0`, ...) for one that does not resolve.
 */
function pieces(node: unknown, resolver: Resolver, scope: Scope, out: string[][] = []): string[][] {
  try {
    out.push(resolver.texts(node, scope, new Map()));
    return out;
  } catch {
    // Taken apart below; what cannot be is a placeholder.
  }
  if (isNode(node) && WRAPS.has(node.type)) return pieces(node['expression'], resolver, scope, out);
  if (isNode(node) && node.type === 'BinaryExpression' && node['operator'] === '+') {
    pieces(node['left'], resolver, scope, out);
    return pieces(node['right'], resolver, scope, out);
  }
  const quasis = isNode(node) && node.type === 'TemplateLiteral' ? list(node, 'quasis') : [];
  const cooked = quasis.map((quasi) => text(child(quasi, 'value'), 'cooked'));
  if (quasis.length === 0 || cooked.some((each) => each === undefined)) {
    out.push([`${PART}${out.length}`]);
    return out;
  }
  for (const [i, expression] of list(node, 'expressions').entries()) {
    out.push([cooked[i] ?? '']);
    pieces(expression, resolver, scope, out);
  }
  out.push([cooked.at(-1) ?? '']);
  return out;
}

/** Every text a query can take with its unresolved pieces as placeholders; undefined past MOST_TEXTS. */
function sketches(node: TsNode, resolver: Resolver, scope: Scope): string[] | undefined {
  let out = [''];
  for (const texts of pieces(node, resolver, scope)) {
    out = out.flatMap((head) => texts.map((each) => head + each));
    if (out.length > MOST_TEXTS) return undefined;
  }
  return out;
}

/** Every string literal, outermost template and outermost `+` of a tree; their parts are resolved, not walked. */
function strings(node: unknown, out: TsNode[] = []): TsNode[] {
  if (Array.isArray(node)) {
    for (const item of node) strings(item, out);
    return out;
  }
  const joined = isNode(node) && node.type === 'BinaryExpression' && node['operator'] === '+';
  if (isNode(node) && (node.type === 'TemplateLiteral' || joined)) {
    out.push(node);
    return out;
  }
  if (isNode(node) && node.type === 'Literal' && typeof node['value'] === 'string') out.push(node);
  if (isTree(node)) for (const value of Object.values(node)) strings(value, out);
  return out;
}

/**
 * Each read of record_links in a TypeScript file's queries that can return
 * an ended link, judged by `judge` (record-link-reads.ts's judgeSql).
 */
export function judgeTypeScript(
  file: string,
  source: string,
  read: ReadFile,
  judge: (sql: string, found: Found) => void,
  tableUnknown: (sql: string) => boolean,
): KeptRead[] {
  const tree = program(file, source);
  if (tree === undefined) {
    return NAMES_TABLE.test(source)
      ? [{ at: `${file}:1`, why: 'TypeScript that does not parse' }]
      : [];
  }
  const resolver = new Resolver(read);
  const scope = resolver.scope(file, source) ?? {
    constants: new Map(),
    imports: new Map(),
    bindings: new Map(),
  };
  const found = new Set<string>();
  for (const node of strings(tree)) {
    const own = source.slice(node.start, node.end);
    if (!SQL_WORD.test(own) && !NAMES_TABLE.test(own)) continue;
    const line = lineOf(source, node.start);
    let texts: string[];
    try {
      texts = resolver.texts(node, scope, new Map());
    } catch (error) {
      if (node.type === 'Literal' || !SQL_WORD.test(own)) continue;
      const part = error instanceof Error && error.name === 'Unresolved' ? error.message : 'a part';
      const drafts = sketches(node, resolver, scope);
      const seen = drafts === undefined ? [] : [own, ...drafts];
      if (drafts === undefined || seen.some((each) => NAMES_TABLE.test(each))) {
        found.add(`${file}:${line}\ta query built from ${part}, which this reader cannot resolve`);
      } else if (drafts.some((each) => tableUnknown(each))) {
        found.add(`${file}:${line}\ta table named by ${part}, which this reader cannot resolve`);
      }
      continue;
    }
    for (const sql of texts.filter((each) => NAMES_TABLE.test(each) && SQL_WORD.test(each))) {
      judge(sql, (_byte, why) => found.add(`${file}:${line}\t${why}`));
    }
  }
  return [...found].map((each) => {
    const [at = '', why = ''] = each.split('\t');
    return { at, why };
  });
}
