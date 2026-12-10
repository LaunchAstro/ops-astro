// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

it('rich text owns no network reads, record access or HTML rendering sink', () => {
  for (const directory of ['packages/ui/src/rich-text', 'packages/core-wire/src/rich-text']) {
    for (const name of readdirSync(directory).filter((file) => /\.tsx?$/u.test(file))) {
      const source = readFileSync(`${directory}/${name}`, 'utf8');
      expect(source, name).not.toMatch(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/u);
      expect(source, name).not.toMatch(
        /(?:from\s*|import\s*\()['"][^'"]*(?:core-commands|core-runtime|core-records|\/reads\/|\/db\/)/u,
      );
      expect(source, name).not.toContain('dangerouslySetInnerHTML');
    }
  }
  const entry = readFileSync('packages/ui/src/index.ts', 'utf8');
  expect(entry).not.toMatch(/export\s+(?!type)[^;]*from\s*['"].*\/RichTextEditor\.tsx['"]/u);
  expect(readFileSync('packages/ui/src/rich-text/RichTextEditorLazy.tsx', 'utf8')).toContain(
    "import('./RichTextEditor.tsx')",
  );
});
