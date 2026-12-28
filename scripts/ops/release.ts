// SPDX-License-Identifier: AGPL-3.0-only
//
// The release step (tickets S0-1 and S0-6, the Vercel re-plan): the web app and
// its API as one build output in Vercel's Build Output API layout, version 3,
// built once and deployed as it is to staging and then production
// (`vercel deploy --prebuilt`).
//
//   node scripts/ops/release.ts [--dist apps/web/dist] [--out .vercel/output] [--checkout <id>]
//
// The API is bundled from this checkout, so the web build's stamp must name its
// commit: a checkout with uncommitted changes, or at another commit than the
// web build, is refused (#1353). Files git does not track, such as CI's
// downloaded tools and test output, do not count, and a web build marked
// `-dirty` at the checkout's commit is still taken, as before. `--checkout`
// names the identifier the API is bundled from when it is not this checkout's
// (`buildIdentifier`), as the release's own tests do; it is never needed on a
// checkout that built its own web.
//
// - `static/`: the web build as `pnpm build` wrote it, stamped (`build.json`).
// - `functions/api.func/`: `apps/api/function.ts` bundled into one module, a
//   Node.js function pinned to Sydney (`syd1`), nothing on the edge runtime.
// - `config.json`: every `/api` answer sent `private, no-store`; `/api` goes to
//   the function before any static file is looked for, so none can shadow it,
//   assets to static files, and documents to the page function. It serves only
//   the built index bytes, with the runtime connection and framing policy.
//   No middleware, nothing prerendered, no record reads in the page function.
// - `build.json` at the root: the web build's stamp and the output's digest,
//   so a deploy and a promotion can check they hold the same bytes. The
//   digest covers every file, `build.json` included without its own digest.
//
// With OPS_ASTRO_DEPLOYMENTS set, the step appends `release recorded` (the
// build and the digest) to that record folder once the output is checked:
// with staging off, production deploys only the digest it holds (#2285).
//
// No environment value is read into the output: the function reads its
// settings when it runs. The output is checked with `buildOutputProblems`
// before this step reports it; a problem fails the release.

import { appendFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import { buildIdentifier, readStamp } from '../../apps/web/build-stamp.ts';
import { buildOutputProblems, outputDigest, stampOutput } from './build-output.ts';
import { RECORD_FILE } from './deployment-record.ts';

export { outputDigest };

const ROOT = resolve(import.meta.dirname, '../..');
const NO_STORE = { 'cache-control': 'private, no-store' };
const FUNCTION = {
  runtime: 'nodejs24.x',
  handler: 'index.mjs',
  launcherType: 'Nodejs',
  regions: ['syd1'],
  supportsResponseStreaming: true,
};
const CONFIG = {
  version: 3,
  routes: [
    { src: '^/api(?:/.*)?$', headers: NO_STORE, continue: true },
    { src: '^/api(?:/.*)?$', dest: '/api' },
    { src: '^/(?:index\\.html)?$', dest: '/page' },
    { handle: 'filesystem' },
    { src: '^/.*$', dest: '/page' },
  ],
};

/** What a release records: the web build's stamp and the output's digest. */
export interface Release {
  readonly build: string;
  readonly digest: string;
}

/**
 * The web build's stamp, refused unless it names the commit the API is bundled
 * from and that checkout has no uncommitted changes.
 */
function checkedStamp(dist: string, checkout: string): string {
  const stamp = readStamp(dist);
  if (stamp === undefined) throw new Error('the web build is not stamped');
  if (checkout.endsWith('-dirty'))
    throw new Error(
      `the checkout has uncommitted changes (${checkout}), so its API names no commit`,
    );
  if (stamp.slice(0, 12) !== checkout)
    throw new Error(
      `the web build is ${stamp} but the API is ${checkout}: build the web here first`,
    );
  return stamp;
}

/** Bundles `entry` into one Node.js function module in `outDir`, `checkout`'s name written in. */
async function bundle(entry: string, outDir: string, checkout: string): Promise<void> {
  await build({
    configFile: false,
    root: ROOT,
    logLevel: 'warn',
    define: { OPS_ASTRO_API_BUILD: JSON.stringify(checkout) },
    ssr: { noExternal: true, target: 'node' },
    build: {
      ssr: join(ROOT, entry),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: 'node24',
      rollupOptions: { output: { format: 'es', entryFileNames: 'index.mjs' } },
    },
  });
  writeFileSync(join(outDir, '.vc-config.json'), JSON.stringify(FUNCTION, null, 2));
}

/**
 * Writes the build output at `out` from the stamped web build at `dist`, with
 * the API of the checkout named `checkout` (this one's, unless given).
 */
export async function release({
  dist,
  out,
  checkout = buildIdentifier(ROOT, { untracked: false }),
}: {
  dist: string;
  out: string;
  checkout?: string;
}): Promise<Release> {
  const stamp = checkedStamp(dist, checkout);
  rmSync(out, { recursive: true, force: true });
  cpSync(dist, join(out, 'static'), { recursive: true });
  await bundle('apps/api/function.ts', join(out, 'functions', 'api.func'), checkout);
  const page = join(out, 'functions', 'page.func');
  await bundle('apps/web/page-function.ts', page, checkout);
  cpSync(join(dist, 'index.html'), join(page, 'index.html'));
  rmSync(join(out, 'static', 'index.html'));
  writeFileSync(join(out, 'config.json'), JSON.stringify(CONFIG, null, 2));
  const problems = buildOutputProblems(out);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return stampOutput(out, stamp);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { dist: { type: 'string' }, out: { type: 'string' }, checkout: { type: 'string' } },
  });
  const dist = resolve(values.dist ?? join(ROOT, 'apps/web/dist'));
  const out = resolve(values.out ?? join(ROOT, '.vercel/output'));
  mkdirSync(out, { recursive: true });
  try {
    const record = await release({
      dist,
      out,
      ...(values.checkout === undefined ? {} : { checkout: values.checkout }),
    });
    const records = process.env['OPS_ASTRO_DEPLOYMENTS'] ?? '';
    if (records !== '') {
      const line = { action: 'release recorded', version: record.build, digest: record.digest };
      mkdirSync(records, { recursive: true, mode: 0o700 });
      const at = new Date().toISOString();
      appendFileSync(join(records, RECORD_FILE), `${JSON.stringify({ ...line, at })}\n`, {
        mode: 0o600,
      });
    }
    console.log(`release: ${record.build} ${record.digest}`);
  } catch (error) {
    console.error(`release: refused: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
