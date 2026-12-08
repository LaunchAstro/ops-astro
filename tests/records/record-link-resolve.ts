// SPDX-License-Identifier: AGPL-3.0-only
//
// The texts a TypeScript expression can take, for record-link-strings.ts
// (#2673, #2695). A part resolves only when its value is fixed where it is
// used: literals, templates, `+`, both arms of a conditional, `String(x)`, a
// top-level `const` bound once in its module or a relative import of one, a
// call of an expression-bodied `const` arrow, `[...].join(sep)` over an array
// written in place, and `.concat` on text. A `const` object's property
// resolves only when it is this module's own object and the module never
// writes, passes or exports it (record-link-scope.ts). An array is never
// resolved by name. Anything else is a part this reader cannot resolve.

import { child, list, type ReadFile, text } from './record-link-tree.ts';
import { isNode, program, type Scope, scopeOf, type TsNode } from './record-link-scope.ts';

/** Wrappers whose value is the expression they hold. */
export const WRAPS: ReadonlySet<string> = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
]);
/** More texts than this from one query and it is named rather than read. */
export const MOST_TEXTS = 64;

/** A part of a query this reader cannot resolve, by what it is. */
const unresolved = (what: string): Error => Object.assign(new Error(what), { name: 'Unresolved' });

/** Whether a node is `x += y`, which joins as `x + y` does. */
export const isGrown = (node: unknown): node is TsNode =>
  isNode(node) && node.type === 'AssignmentExpression' && node['operator'] === '+=';

/** The method a `.join(sep)` or `.concat(...)` call names; undefined for any other node. */
export function joinMethod(node: unknown): 'join' | 'concat' | undefined {
  const callee = child(node, 'callee');
  if (
    !isNode(node) ||
    node.type !== 'CallExpression' ||
    text(callee, 'type') !== 'MemberExpression'
  ) {
    return undefined;
  }
  const method =
    callee?.['computed'] === true ? undefined : text(child(callee, 'property'), 'name');
  if (method === 'concat') return method;
  return method === 'join' && list(node, 'arguments').length <= 1 ? method : undefined;
}

/**
 * The parts `[...].join(sep)` joins, in order: the elements of an array
 * written in place, with the separator (`,` when none is given) between
 * them. Undefined when the array is not written in place.
 */
export function joinedParts(node: TsNode): unknown[] | undefined {
  const array = child(node, 'callee')?.['object'];
  if (!isNode(array) || array.type !== 'ArrayExpression') return undefined;
  const separator = list(node, 'arguments')[0] ?? { type: 'Literal', value: ',', start: 0, end: 0 };
  return list(array, 'elements').flatMap((element, i) =>
    i === 0 ? [element] : [separator, element],
  );
}

/**
 * Whether an object literal holds each key once, written out: no spread, no
 * computed key, no method or accessor, so a key's value is the one written.
 */
function isPlain(object: TsNode): boolean {
  const keys = list(object, 'properties').map((property) =>
    text(property, 'type') === 'Property' &&
    text(property, 'kind') === 'init' &&
    child(property, 'key') !== undefined &&
    (property as Record<string, unknown>)['computed'] !== true &&
    (property as Record<string, unknown>)['method'] !== true
      ? (text(child(property, 'key'), 'name') ?? text(child(property, 'key'), 'value'))
      : undefined,
  );
  return keys.every((key) => key !== undefined) && new Set(keys).size === keys.length;
}

/** Resolves a module's parts, reading the modules it imports from through `read`. */
export class Resolver {
  private readonly scopes = new Map<string, Scope | undefined>();
  private readonly read: ReadFile;

  constructor(read: ReadFile) {
    this.read = read;
  }

  scope(path: string, source: string | undefined = this.read(path)): Scope | undefined {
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
      return this.joined([node['left'], node['right']], scope, bound, depth);
    }
    if (WRAPS.has(node.type)) return this.texts(node['expression'], scope, bound, depth + 1);
    throw unresolved(node.type);
  }

  /** Every text a run of parts can take, joined in order. */
  private joined(
    parts: readonly unknown[],
    scope: Scope,
    bound: ReadonlyMap<string, string>,
    depth: number,
  ): string[] {
    let out = [''];
    for (const part of parts) {
      const texts = this.texts(part, scope, bound, depth + 1);
      out = out.flatMap((head) => texts.map((each) => head + each));
      if (out.length > MOST_TEXTS) throw unresolved('too many texts');
    }
    return out;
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

  /**
   * A `const` object's property: the one named, or every value when the key
   * is computed. Only an object its module never writes, passes or exports.
   */
  private member(node: TsNode, scope: Scope, depth: number): string[] {
    const object = text(child(node, 'object'), 'name');
    const found = object === undefined ? undefined : this.constant(object, scope);
    const init = found?.node;
    if (
      object === undefined ||
      found === undefined ||
      found.scope !== scope ||
      init?.type !== 'ObjectExpression' ||
      !scope.stable.has(object) ||
      !isPlain(init)
    ) {
      throw unresolved(object ?? 'a member');
    }
    const key = node['computed'] === true ? undefined : text(child(node, 'property'), 'name');
    const properties = list(init, 'properties').filter((property) => {
      const name = text(child(property, 'key'), 'name') ?? text(child(property, 'key'), 'value');
      return key === undefined || name === key;
    });
    if (properties.length === 0) throw unresolved(object);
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
    const method = joinMethod(node);
    if (method === 'join') {
      const parts = joinedParts(node);
      if (parts === undefined) throw unresolved('an array');
      return this.joined(parts, scope, bound, depth);
    }
    if (method === 'concat') {
      const object = child(node, 'callee')?.['object'];
      return this.joined([object, ...list(node, 'arguments')], scope, bound, depth);
    }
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
