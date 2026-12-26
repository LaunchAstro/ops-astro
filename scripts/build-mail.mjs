// SPDX-License-Identifier: AGPL-3.0-only
// Run: node scripts/build-mail.mjs [folder]. No download, secret or hosted write.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'vite';

const root = resolve(process.argv[2] ?? '.local/ops-mail');
await mkdir(`${root}/supabase/functions/ops-mail`, { recursive: true });
await build({
  configFile: false,
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: 'apps/mail/cloud.ts',
    outDir: `${root}/supabase/functions/ops-mail`,
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      external: [...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
      output: {
        entryFileNames: 'index.js',
        // Bundled Node dependencies use these globals; Edge provides them as explicit modules.
        banner:
          "import { Buffer } from 'node:buffer'; import process from 'node:process'; import { setImmediate, clearImmediate } from 'node:timers';",
        paths: (id) => (builtinModules.includes(id) && !id.startsWith('node:') ? `node:${id}` : id),
      },
    },
  },
});
const bundled = await readFile(`${root}/supabase/functions/ops-mail/index.js`, 'utf8');
if (!bundled.includes('CONNECTION_CLOSED') || !bundled.includes('if (!socket)')) {
  throw new Error('The mail bundle must carry the repository Postgres patch.');
}
await writeFile(
  `${root}/supabase/config.toml`,
  '[functions.ops-mail]\nverify_jwt = false\nentrypoint = "./functions/ops-mail/index.js"\n',
);
console.log(`Mail function prepared in ${root}. Nothing deployed or enabled.`);
