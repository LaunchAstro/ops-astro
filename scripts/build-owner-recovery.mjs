// SPDX-License-Identifier: AGPL-3.0-only
// Run: node scripts/build-owner-recovery.mjs [folder].
// Builds the named owner's command (#4075) and its libraries into one file,
// with the Node that built it beside it and its sums. Nothing is installed:
// it prints the lines the owner runs by hand, which give all of it to root.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { foreignLibraries } from './ops/owner-recovery-node.ts';

const PLACE = '/Library/OpsAstro/owner-recovery';
const pinned = readFileSync('.nvmrc', 'utf8').trim();
if (process.versions.node.split('.')[0] !== pinned.split('.')[0])
  throw new Error(`Build with Node ${pinned}, not ${process.versions.node}.`);
const foreign = foreignLibraries(
  execFileSync('/usr/bin/otool', ['-L', process.execPath], { encoding: 'utf8' }),
);
if (foreign.length > 0)
  throw new Error(
    `This Node loads files others may change, so it may not be installed: ${foreign.join(', ')}. Build with the official one.`,
  );
const root = resolve(process.argv[2] ?? '.local/owner-recovery');
mkdirSync(root, { recursive: true });
await build({
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  ssr: { noExternal: true },
  build: {
    ssr: 'scripts/ops/owner-recovery-main.ts',
    outDir: root,
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      external: [...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
      output: { entryFileNames: 'owner-recovery.mjs', codeSplitting: false },
    },
  },
});
copyFileSync(process.execPath, join(root, 'node'));
chmodSync(join(root, 'node'), 0o755);
// `env -i`: nothing of the shell's settings, a NODE_OPTIONS among them, reaches Node.
writeFileSync(
  join(root, 'run'),
  `#!/bin/sh
exec /usr/bin/env -i TERM="$TERM" TMUX="$TMUX" STY="$STY" HERDR_ENV="$HERDR_ENV" ${PLACE}/node ${PLACE}/owner-recovery.mjs "$@"
`,
  { mode: 0o755 },
);
writeFileSync(
  join(root, 'settings.json'),
  `${JSON.stringify({ database: '', issuer: '', projectKey: '', subjectDigest: '' }, null, 2)}\n`,
);
const sum = (name) =>
  createHash('sha256')
    .update(readFileSync(join(root, name)))
    .digest('hex');
console.log(`Built in ${root}. Nothing was installed.

Fill in settings.json: "database" the pooler's in session mode, port 5432, with
ops_astro_owner_recovery_login.<project reference> as the name, no password and
?sslmode=verify-full at its end; "issuer" https; "subjectDigest" as the set-up's
"name" printed it. Save the database's certificate, from the provider's own page,
as ${root}/database-ca.crt. Then by hand:

  sudo mkdir -p ${PLACE}
  sudo cp ${root}/node ${root}/owner-recovery.mjs ${root}/run ${root}/settings.json ${root}/database-ca.crt ${PLACE}/
  sudo chown -R root:wheel /Library/OpsAstro
  sudo chmod -R go-w /Library/OpsAstro

Read the installed addresses once more, as they say where both passwords go:

  cat ${PLACE}/settings.json

For the paper, to compare with \`shasum -a 256 ${PLACE}/*\`. Write down there too the
sums it gives for settings.json and database-ca.crt, once they are installed and read:
  owner-recovery.mjs ${sum('owner-recovery.mjs')}
  node               ${sum('node')}
  run                ${sum('run')}`);
