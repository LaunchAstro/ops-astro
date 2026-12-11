// SPDX-License-Identifier: AGPL-3.0-only
// Bundle the repository's patched dependencies into the Supabase function.
import { mkdir, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'vite';

const root = resolve('.local/auth-admin');
await mkdir(`${root}/supabase/functions/auth-admin`, { recursive: true });
await build({
  configFile: false,
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: 'apps/auth-admin/main.ts',
    outDir: `${root}/supabase/functions/auth-admin`,
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      external: [...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
      output: {
        entryFileNames: 'index.js',
        paths: (id) => (builtinModules.includes(id) && !id.startsWith('node:') ? `node:${id}` : id),
      },
    },
  },
});
await writeFile(
  `${root}/supabase/config.toml`,
  '[functions.auth-admin]\nverify_jwt = false\nentrypoint = "./functions/auth-admin/index.js"\n',
);
console.log(`Auth admin function prepared in ${root}. No deployment was made.`);
