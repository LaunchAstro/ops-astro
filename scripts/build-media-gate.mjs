// SPDX-License-Identifier: AGPL-3.0-only
// Run: node scripts/build-media-gate.mjs [folder]. No download, secret or hosted write.
//
// The media gate holds the file store's key, and the provider puts keys that
// reach every business in the same environment. So what goes into its one file
// is a closed list, held here: a file, an import or a runtime call outside it
// stops the build, and a new one is a reviewed line. Nothing comes from a
// package.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { build } from 'vite';

const CUSTODY = [
  'credentials',
  'media-gate',
  'object-answers',
  'object-call',
  'object-message',
  'object-operands',
  'object-signature',
  'object-xml',
  'redaction',
].map((name) => `packages/core-custody/src/${name}.ts`);
const GATE = ['bounded', 'handler', 'main', 'protocol', 'send', 'settings'].map(
  (name) => `apps/media-gate/${name}.ts`,
);
const FILES = new Set([...GATE, ...CUSTODY]);
const IMPORTS = new Set(['node:crypto', 'node:buffer']);
/** The runtime's own object, reached for one setting by name and to serve, and for nothing else. */
const RUNTIME = new Set(['Deno.env.get', 'Deno.serve']);
const NEVER = [/\beval\s*\(/u, /\bnew\s+Function\b/u, /\bimport\s*\(/u, /\bprocess\b/u];

const root = resolve(process.argv[2] ?? '.local/media-gate');
const folder = `${root}/supabase/functions/media-gate`;
// An earlier file goes first, so a refused build leaves none to deploy.
await rm(`${root}/supabase`, { recursive: true, force: true });
const { output } = await build({
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  ssr: { noExternal: true },
  build: {
    ssr: 'apps/media-gate/main.ts',
    outDir: folder,
    minify: false,
    write: false,
    rollupOptions: {
      external: [...IMPORTS],
      output: {
        entryFileNames: 'index.js',
        // Custody's code uses this global; the hosted runtime gives it as a module.
        banner: "import { Buffer } from 'node:buffer';",
      },
    },
  },
});

const problems = [];
const [chunk, ...more] = output;
if (more.length > 0 || chunk?.type !== 'chunk') problems.push('it is not one file');
const code = chunk?.code ?? '';
// The bundler's own helpers have no file; everything else is one of the repository's.
const files = Object.keys(chunk?.modules ?? {})
  .filter((id) => !id.startsWith('\0'))
  .map((id) => relative('.', id));
for (const file of files) if (!FILES.has(file)) problems.push(`it holds ${file}`);
for (const file of FILES) if (!files.includes(file)) problems.push(`it lacks ${file}`);
for (const [, name] of code.matchAll(/^import\b[^'"]*['"]([^'"]+)['"]/gmu))
  if (!IMPORTS.has(name)) problems.push(`it imports ${name}`);
// Only comments that begin a line are left out of the search, so none that begins in a string hides code.
const statements = code.replaceAll(/^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu, '');
for (const [use] of statements.matchAll(/\bDeno\b(?:\s*\.\s*\w+)*/gu))
  if (!RUNTIME.has(use)) problems.push(`it uses ${use}`);
for (const pattern of NEVER)
  if (pattern.test(statements)) problems.push(`it matches ${pattern.source}`);
if (problems.length > 0)
  throw new Error(`The media gate's file is refused: ${problems.join('; ')}.`);

await mkdir(folder, { recursive: true });
await writeFile(`${folder}/index.js`, code);
await writeFile(
  `${root}/supabase/config.toml`,
  '[functions.media-gate]\nverify_jwt = false\nentrypoint = "./functions/media-gate/index.js"\n',
);
console.log(`Media gate prepared in ${root}. No deployment was made.`);
