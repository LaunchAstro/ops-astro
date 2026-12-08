// SPDX-License-Identifier: AGPL-3.0-only
//
// A TypeScript module as record-link-resolve.ts resolves it (#2673, #2695):
// its top-level constants, its relative named imports, every name it binds,
// and the objects it only ever reads, read with vite's parser.

import { parseSync } from 'vite';
import { child, isTree, list, text } from './record-link-tree.ts';

/** A TypeScript syntax node, as vite's parser gives it. */
export type TsNode = Readonly<Record<string, unknown>> & {
  readonly type: string;
  readonly start: number;
  readonly end: number;
};

export const isNode = (value: unknown): value is TsNode =>
  isTree(value) && typeof value['type'] === 'string' && typeof value['start'] === 'number';

/**
 * A module's top-level constants, its relative named imports, and how many
 * times each name is bound anywhere in it. A name bound more than once (a
 * local shadowing a constant) is never resolved: which one a use means is
 * left unread rather than guessed.
 */
export interface Scope {
  readonly constants: ReadonlyMap<string, TsNode>;
  readonly imports: ReadonlyMap<string, { readonly path: string; readonly name: string }>;
  readonly bindings: ReadonlyMap<string, number>;
  /**
   * Top-level names the module only ever reads a property of (`name.key`,
   * `name[key]`), never writes, deletes, calls, passes, spreads, aliases or
   * exports: an object held in one of these keeps the values it was written
   * with.
   */
  readonly stable: ReadonlySet<string>;
}

/** The names a binding pattern binds. */
function patternNames(pattern: unknown, out: string[]): void {
  if (!isTree(pattern)) return;
  const type = text(pattern, 'type');
  if (type === 'Identifier') out.push(text(pattern, 'name') ?? '');
  if (type === 'ObjectPattern') {
    for (const property of list(pattern, 'properties')) {
      patternNames(
        text(property, 'type') === 'RestElement'
          ? child(property, 'argument')
          : child(property, 'value'),
        out,
      );
    }
  }
  if (type === 'ArrayPattern')
    for (const element of list(pattern, 'elements')) patternNames(element, out);
  if (type === 'AssignmentPattern') patternNames(child(pattern, 'left'), out);
  if (type === 'RestElement') patternNames(child(pattern, 'argument'), out);
  if (type === 'TSParameterProperty') patternNames(child(pattern, 'parameter'), out);
}

/** Every name bound anywhere in a tree: declarations, parameters, functions, classes, catches, imports. */
function bindingsOf(tree: unknown, out: string[] = []): string[] {
  if (Array.isArray(tree)) {
    for (const item of tree) bindingsOf(item, out);
    return out;
  }
  if (!isTree(tree)) return out;
  const type = text(tree, 'type') ?? '';
  if (type === 'VariableDeclarator') patternNames(child(tree, 'id'), out);
  if (/^(?:Function|Class|TSEnum|TSModule)(?:Declaration|Expression)$/u.test(type)) {
    patternNames(child(tree, 'id'), out);
  }
  for (const param of list(tree, 'params')) patternNames(param, out);
  if (type === 'CatchClause') patternNames(child(tree, 'param'), out);
  if (type.startsWith('Import') && type.endsWith('Specifier'))
    patternNames(child(tree, 'local'), out);
  for (const value of Object.values(tree)) bindingsOf(value, out);
  return out;
}

/** Whether a node's flag is set. */
const flag = (node: unknown, key: string): boolean => isTree(node) && node[key] === true;

/** How each name is used: `read` when every use reads a named property and nothing else. */
function uses(
  tree: unknown,
  out: Map<string, 'read' | 'other'>,
  parent?: unknown,
  grand?: unknown,
): void {
  if (Array.isArray(tree)) {
    for (const item of tree) uses(item, out, parent, grand);
    return;
  }
  if (!isTree(tree)) return;
  const type = text(tree, 'type');
  if (type === 'Identifier') {
    const name = text(tree, 'name') ?? '';
    const ptype = text(parent, 'type');
    // Declarations, keys and property names are not uses of a binding.
    const declared =
      (ptype === 'VariableDeclarator' && child(parent, 'id') === tree) ||
      (ptype === 'Property' &&
        child(parent, 'key') === tree &&
        !flag(parent, 'computed') &&
        !flag(parent, 'shorthand')) ||
      (ptype === 'MemberExpression' &&
        child(parent, 'property') === tree &&
        !flag(parent, 'computed'));
    if (declared) return;
    const read =
      ptype === 'MemberExpression' &&
      child(parent, 'object') === tree &&
      !(text(grand, 'type') === 'CallExpression' && child(grand, 'callee') === parent) &&
      !(text(grand, 'type') === 'AssignmentExpression' && child(grand, 'left') === parent) &&
      !(text(grand, 'type') === 'UpdateExpression') &&
      !(text(grand, 'type') === 'UnaryExpression' && text(grand, 'operator') === 'delete');
    if (!read) out.set(name, 'other');
    else if (!out.has(name)) out.set(name, 'read');
    return;
  }
  for (const value of Object.values(tree)) uses(value, out, tree, parent);
}

export function program(file: string, source: string): TsNode | undefined {
  const parsed = parseSync(file, source, { lang: file.endsWith('x') ? 'tsx' : 'ts' });
  return parsed.errors.length > 0 ? undefined : (parsed.program as unknown as TsNode);
}

/** Whether a statement exports a declaration of `name`. */
function exportedConstant(statement: unknown, name: string): boolean {
  if (text(statement, 'type') !== 'ExportNamedDeclaration') return false;
  return list(child(statement, 'declaration'), 'declarations').some(
    (each) => text(child(each, 'id'), 'name') === name,
  );
}

export function scopeOf(file: string, tree: TsNode): Scope {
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
  const bindings = new Map<string, number>();
  for (const name of bindingsOf(tree)) bindings.set(name, (bindings.get(name) ?? 0) + 1);
  const used = new Map<string, 'read' | 'other'>();
  uses(list(tree, 'body'), used);
  const stable = new Set(
    [...constants.keys()].filter(
      (name) =>
        used.get(name) !== 'other' &&
        !list(tree, 'body').some((statement) => exportedConstant(statement, name)),
    ),
  );
  return { constants, imports, bindings, stable };
}
