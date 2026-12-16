// SPDX-License-Identifier: AGPL-3.0-only
//
// A custom property a sheet reads but nobody declares is not an error in CSS:
// the declaration that reads it is dropped at computed-value time, silently.
// The dock's transitions read an undeclared `--dur-2` and so never ran. Every
// `var(--name)` without a fallback must be declared in a sheet, or written
// inline by a component's style object.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { styleSources } from '../../scripts/style-sources.ts';

/** Comments out, so a name in prose is neither a read nor a declaration. */
const uncommented = (sheet: string): string => sheet.replaceAll(/\/\*[\s\S]*?\*\//gu, '');

const names = (text: string, pattern: RegExp): string[] =>
  Array.from(text.matchAll(pattern), (match) => match[1] ?? '');

/** Reads with no fallback: `var(--name)`, spaces and case as a browser takes them. */
const unguardedReads = (sheet: string): string[] => names(sheet, /var\(\s*(--[\w-]+)\s*\)/giu);
const declared = (sheet: string): string[] => names(sheet, /(?:^|[{;\s])(--[\w-]+)\s*:/gu);
/** Names code writes on an element: a style object's `'--dock-w': ...`, or `setProperty('--catw', ...)`. */
const writtenInline = (source: string): string[] => [
  ...names(source, /['"](--[\w-]+)['"]\s*:/gu),
  ...names(source, /setProperty\(\s*['"`](--[\w-]+)['"`]/gu),
];

function undeclared(root: string): string[] {
  const { css, tsx } = styleSources(root);
  const sheets = css.map((path) => uncommented(readFileSync(path, 'utf8')));
  const known = new Set([
    ...sheets.flatMap((sheet) => declared(sheet)),
    ...tsx.flatMap((path) => writtenInline(readFileSync(path, 'utf8'))),
  ]);
  const read = new Set(sheets.flatMap((sheet) => unguardedReads(sheet)));
  return [...read].filter((name) => !known.has(name));
}

describe('MP-3-2 motion tokens: every custom property a sheet reads is declared', () => {
  it('finds none undeclared across the shared and the slice sheets', () => {
    expect(undeclared('.')).toEqual([]);
  });

  it('reports an undefined token in a nested screen and accepts shared and inline values', () => {
    const root = mkdtempSync(join(tmpdir(), 'style-tokens-'));
    try {
      const screen = join(root, 'apps/web/src/screens/example/detail');
      mkdirSync(screen, { recursive: true });
      mkdirSync(join(root, 'apps/web/src/styles'), { recursive: true });
      mkdirSync(join(root, 'packages/ui/src/styles'), { recursive: true });
      writeFileSync(join(root, 'packages/ui/src/styles/base.css'), ':root { --ink: black }');
      writeFileSync(join(screen, 'Card.tsx'), "style.setProperty('--width', '12px');");
      writeFileSync(
        join(screen, 'card.css'),
        '.card { color: var(--ink); width: var(--width); padding: var(--missing) }',
      );
      expect(undeclared(root)).toEqual(['--missing']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads through spaces, case and nesting, and not through a fallback or a comment', () => {
    const hostile = `a { b: var( --Spaced ); c: calc(1px + var(--nested)); d: var(--guarded, 2px); }`;
    expect(unguardedReads(hostile).toSorted()).toEqual(['--Spaced', '--nested']);
    expect(declared(':root{--a:1px;--b : 2px}\n  --c: 3px;').toSorted()).toEqual([
      '--a',
      '--b',
      '--c',
    ]);
    expect(unguardedReads(uncommented('/* var(--in-prose) */'))).toEqual([]);
  });
});
