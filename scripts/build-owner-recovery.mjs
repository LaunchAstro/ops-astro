// SPDX-License-Identifier: AGPL-3.0-only
// Run: node scripts/build-owner-recovery.mjs [folder].
// Builds the named owner's command (#4075) and its libraries into one file,
// with the Node that built it beside it and its sums. Nothing is installed:
// it prints the lines the owner runs by hand, which give all of it to root.
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const PLACE = '/Library/OpsAstro/owner-recovery';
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
console.log(`Built in ${root}. Nothing was installed. Fill in settings.json, then by hand:

  sudo mkdir -p ${PLACE}
  sudo cp ${root}/node ${root}/owner-recovery.mjs ${root}/run ${root}/settings.json ${PLACE}/
  sudo chown -R root:wheel /Library/OpsAstro
  sudo chmod -R go-w /Library/OpsAstro

For the paper, to compare with \`shasum -a 256 ${PLACE}/*\`:
  owner-recovery.mjs ${sum('owner-recovery.mjs')}
  node               ${sum('node')}
  run                ${sum('run')}`);
