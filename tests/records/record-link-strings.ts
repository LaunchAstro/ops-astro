// SPDX-License-Identifier: AGPL-3.0-only
//
// The queries a TypeScript file holds, for record-link-reads.ts (#2673). The
// file is read with vite's parser; its queries are its strings and templates.
// A template's parts are resolved to every text they can take: literals,
// templates, `const`s of the module or of a relative import, a `const`
// object's values, both arms of a conditional, and calls of a `const` arrow
// function whose body is one of these. A string or template is read as a
// query when one of its texts names record_links beside a SQL keyword, or
// when a part sits in a table's place (`from ${...}`) and any text it can
// take names the table. A query with a part that does not resolve is named
// when its own text names the table beside a SQL keyword. Its limit: a table
// named only through a part that does not resolve (a parameter in a table's
// place) is not seen.

import { parseSync } from 'vite';
import {
  child,
  type Found,
  isTree,
  type KeptRead,
  lineOf,
  list,
  NAMES_TABLE,
  type ReadFile,
  text,
  type Tree,
} from './record-link-tree.ts';

type TsNode = Tree & { readonly type: string; readonly start: number; readonly end: number };

const SQL_WORD = /\b(?:select|from|join|delete|update|insert|with|copy|merge|table)\b/iu;
/** A template's text just before a part, when the part fills a table's place. */
const TABLE_PLACE = /\b(?:from|join|only|using|update|into|table)\s+(?:[\w"]+\s*\.\s*)?$/iu;
/** More texts than this from one query and it is named rather than read. */
const MOST_TEXTS = 64;

const isNode = (value: unknown): value is TsNode =>
  isTree(value) && typeof value['type'] === 'string' && typeof value['start'] === 'number';

/** A part of a query this reader cannot resolve, by what it is. */
const unresolved = (what: string): Error => Object.assign(new Error(what), { name: 'Unresolved' });

/** A module's top-level constants and its relative named imports. */
interface Scope {
  readonly constants: ReadonlyMap<string, TsNode>;
  readonly imports: ReadonlyMap<string, { readonly path: string; readonly name: string }>;
}

function program(file: string, source: string): TsNode | undefined {
  const parsed = parseSync(file, source, { lang: file.endsWith('x') ? 'tsx' : 'ts' });
  return parsed.errors.length > 0 ? undefined : (parsed.program as unknown as TsNode);
}

function scopeOf(file: string, tree: TsNode): Scope {
  const constants = new Map<string, TsNode>();
  const imports = new Map<string, { path: string; name: string }>();
  for (const statement of list(tree, 'body')) {
    const exported = text(statement, 'type') === 'ExportNamedDeclaration';
    const declaration = exported ? child(statement, 'declaration') : statement;
    if (text(declaration, 'kind') === 'const') {
      for (const each of list(declaration, 'declarations')) {
        const name = text(child(each, 'id'), 'name');
        const init = child(each, 'init');
        if (name !== undefined && isNode(init)) constants.set(name, init);
      }
    }
    const from = text(child(statement, 'source'), 'value');
    if (text(statement, 'type') === 'ImportDeclaration' && from?.startsWith('.') === true) {
      const path = new URL(from, `file:///${file}`).pathname.slice(1);
      for (const specifier of list(statement, 'specifiers')) {
        const local = text(child(specifier, 'local'), 'name');
        const name = text(child(specifier, 'imported'), 'name');
        if (local !== undefined && name !== undefined) imports.set(local, { path, name });
      }
    }
  }
  return { constants, imports };
}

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
    if (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression') {
      return this.texts(node['expression'], scope, bound, depth + 1);
    }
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
    const node = scope.constants.get(name);
    if (node !== undefined) return { node, scope };
    const imported = scope.imports.get(name);
    const target = imported === undefined ? undefined : this.scope(imported.path);
    const exported = imported === undefined ? undefined : target?.constants.get(imported.name);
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

/** Whether a template has a part in a table's place. */
function fillsTablePlace(node: TsNode): boolean {
  const quasis = list(node, 'quasis').slice(0, -1);
  return quasis.some((quasi) => TABLE_PLACE.test(text(child(quasi, 'value'), 'cooked') ?? ''));
}

/** Every string literal and outermost template of a tree; a template's parts are resolved, not walked. */
function strings(node: unknown, out: TsNode[] = []): TsNode[] {
  if (Array.isArray(node)) {
    for (const item of node) strings(item, out);
    return out;
  }
  if (isNode(node) && node.type === 'TemplateLiteral') {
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
): KeptRead[] {
  const tree = program(file, source);
  if (tree === undefined) {
    return NAMES_TABLE.test(source)
      ? [{ at: `${file}:1`, why: 'TypeScript that does not parse' }]
      : [];
  }
  const resolver = new Resolver(read);
  const scope = resolver.scope(file, source) ?? { constants: new Map(), imports: new Map() };
  const found = new Set<string>();
  for (const node of strings(tree)) {
    const own = source.slice(node.start, node.end);
    const tablePlace = node.type === 'TemplateLiteral' && fillsTablePlace(node);
    if (!NAMES_TABLE.test(own) && !tablePlace) continue;
    const line = lineOf(source, node.start);
    let texts: string[];
    try {
      texts = resolver.texts(node, scope, new Map());
    } catch (error) {
      if (!NAMES_TABLE.test(own) || !SQL_WORD.test(own)) continue;
      const part = error instanceof Error && error.name === 'Unresolved' ? error.message : 'a part';
      found.add(`${file}:${line}\ta query built from ${part}, which this reader cannot resolve`);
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
