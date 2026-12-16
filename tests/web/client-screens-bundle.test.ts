// SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { expect, it } from 'vitest';

const clientModules = [
  '/screens/clients/ClientsRoute.tsx',
  '/screens/clients/ClientsBoard.tsx',
  '/screens/clients/LeadsBoard.tsx',
  '/screens/clients/ClientRecord.tsx',
  '/screens/brand-voice/BrandVoice.tsx',
  '/screens/brand-voice/references/Screen.tsx',
  '/screens/brand-voice/RoadmapResults.tsx',
  '/screens/website-onboarding/WebsiteScreen.tsx',
  '/voice/questionnaire-v5.json',
  '/voice/website-onboarding-v1.json',
];

it('loads Clients and the four portal screens together only on first use', async () => {
  const built = await build({
    configFile: fileURLToPath(new URL('../../apps/web/vite.config.ts', import.meta.url)),
    envFile: false,
    logLevel: 'silent',
    build: { write: false },
  });
  if (Array.isArray(built) || !('output' in built)) throw new Error('Expected one web bundle');
  const chunks = built.output.filter((item) => item.type === 'chunk');
  const initial = new Set(chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName));
  for (const name of initial) {
    const chunk = chunks.find((item) => item.fileName === name);
    for (const dependency of chunk?.imports ?? []) initial.add(dependency);
  }

  const entry = chunks.filter((chunk) => initial.has(chunk.fileName));
  const deferred = new Set(entry.flatMap((chunk) => chunk.dynamicImports));
  const files = clientModules.flatMap((path) => {
    const owners = chunks
      .filter((chunk) => chunk.moduleIds.some((id) => id.endsWith(path)))
      .map((chunk) => chunk.fileName);
    expect(owners, path).toHaveLength(1);
    return owners;
  });
  expect(new Set(files).size).toBe(1);
  expect(initial).not.toContain(files[0]);
  expect(deferred).toContain(files[0]);

  // Vite lists full asset paths for preloads. The import itself is relative to its chunk.
  const preloaded = entry.flatMap(({ code, dynamicImports }) =>
    dynamicImports.filter((file) => code.includes(file)),
  );
  const editor = chunks.find((chunk) =>
    chunk.moduleIds.some((id) => id.endsWith('/rich-text/RichTextEditor.tsx')),
  );
  expect(preloaded).toContain(editor?.fileName);
  expect(preloaded).not.toContain(files[0]);
}, 30_000);
