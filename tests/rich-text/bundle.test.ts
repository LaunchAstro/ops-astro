// SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

// eslint-disable-next-line max-lines-per-function -- both builds measure one linked read/edit boundary.
it('keeps every Tiptap and ProseMirror module out of the built read-only entry closure', async () => {
  const built = await build({
    configFile: false,
    root: fileURLToPath(new URL('./fixture', import.meta.url)),
    plugins: [react()],
    logLevel: 'silent',
    build: { write: false, minify: true },
  });
  if (Array.isArray(built) || !('output' in built))
    throw new Error('Expected one linked browser bundle');
  const chunks = built.output.filter((item) => item.type === 'chunk');
  const closure = (names: string[]): Set<string> => {
    const visited = new Set<string>();
    const visit = (name: string): void => {
      if (visited.has(name)) return;
      visited.add(name);
      const chunk = chunks.find((item) => item.fileName === name);
      for (const next of chunk?.imports ?? []) visit(next);
    };
    names.forEach((name) => {
      visit(name);
    });
    return visited;
  };
  const initial = closure(chunks.filter((item) => item.isEntry).map((item) => item.fileName));
  const modules = chunks
    .filter((chunk) => initial.has(chunk.fileName))
    .flatMap((chunk) => Object.keys(chunk.modules));
  expect(modules.some((id) => /(?:@tiptap|prosemirror-)/u.test(id))).toBe(false);
  expect(modules.some((id) => /markdown-it/u.test(id))).toBe(true);
  const deferred = closure(chunks.flatMap((chunk) => chunk.dynamicImports));
  const editor = chunks.filter(
    (chunk) => deferred.has(chunk.fileName) && !initial.has(chunk.fileName),
  );
  expect(
    editor
      .flatMap((chunk) => Object.keys(chunk.modules))
      .some((id) => /prosemirror-model/u.test(id)),
  ).toBe(true);
  // Observed sizes, not a made-up budget. React/shared parser bytes stay in initial.
  const parser = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: true,
      lib: {
        entry: fileURLToPath(
          new URL('../../packages/core-wire/src/rich-text/parse.ts', import.meta.url),
        ),
        formats: ['es'],
      },
    },
  });
  const parserBuilds = Array.isArray(parser) ? parser : [parser];
  const parserChunks = parserBuilds.flatMap((part) => {
    if (!('output' in part)) throw new Error('Expected linked parser output');
    return part.output.filter((item) => item.type === 'chunk');
  });
  const report = {
    initial: chunks
      .filter((chunk) => initial.has(chunk.fileName))
      .reduce((sum, chunk) => sum + gzipSync(chunk.code).length, 0),
    deferredEditor: editor.reduce((sum, chunk) => sum + gzipSync(chunk.code).length, 0),
    sharedParser: parserChunks.reduce((sum, chunk) => sum + gzipSync(chunk.code).length, 0),
    chunks: chunks.map((chunk) => ({
      file: chunk.fileName,
      gzip: gzipSync(chunk.code).length,
      initial: initial.has(chunk.fileName),
      imports: chunk.imports,
      dynamicImports: chunk.dynamicImports,
    })),
  };
  const reportPath = process.env['RICH_TEXT_BUNDLE_REPORT'];
  if (reportPath !== undefined) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}, 30_000);
