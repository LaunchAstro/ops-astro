// SPDX-License-Identifier: AGPL-3.0-only
//
// Shared by the S0-6 web deploy and maintenance page cases: a stored build
// output, the settings a person's deploy runs with (canaries included), a
// `vercel` on PATH that logs its arguments, working folder and environment and
// answers as told, and the sign-in server's `/health` as a loopback stand-in.
// No real deploy, no network.

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { stampOutput } from '../../scripts/ops/build-output.ts';
import { artefactName } from '../../scripts/ops/promotion.ts';

export const STAGED = '0123456789ab';
export const CANARY = 'canary-5d19e0-web-deploy-secret';
export const URL_MADE = 'https://ops-astro-staging-a1b2c3d4e.vercel.app';
const ORG = 'team_madeUpOrg0123';
export const PROJECT = 'prj_madeUpProject0123';
export const AUTH_VERSION = 'v2.180.0';

// Made by the file's first hook, so a file whose tests all skip leaves no folder (temp guard).
export const scratch: string = join(tmpdir(), `s0-6-web-${randomBytes(6).toString('hex')}`);
beforeAll(() => mkdirSync(scratch, { mode: 0o700 }));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The sign-in server's health answer, as Supabase's Auth gives it, each read counted. */
let healthReads = 0;
export const authReads = (): number => healthReads;
// Each answer closes its connection: a kept-alive socket the server is closing
// as fetch reuses it fails the read with ECONNRESET.
const auth = createServer((request, response) => {
  const health = request.url === '/auth/v1/health';
  if (health) healthReads += 1;
  response.writeHead(health ? 200 : 404, {
    'content-type': 'application/json',
    connection: 'close',
  });
  response.end(health ? JSON.stringify({ version: AUTH_VERSION, name: 'GoTrue' }) : '{}');
});
let authUrl = '';
const listening = (): Promise<string> =>
  new Promise((resolve) => {
    auth.listen(0, '127.0.0.1', () => {
      const address = auth.address();
      resolve(
        `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/auth/v1`,
      );
    });
  });
// fetch refuses a port on its bad-ports list ("bad port"), and the OS can hand
// one out, so a port fetch will not reach is given back for another.
beforeAll(async () => {
  for (let tries = 0; tries < 10; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one port at a time
    authUrl = await listening();
    // oxlint-disable-next-line no-await-in-loop -- one port at a time
    const reached = await fetch(`${authUrl}/probe`).then(
      () => true,
      () => false,
    );
    if (reached) return;
    // oxlint-disable-next-line no-await-in-loop -- one port at a time
    await new Promise<void>((resolve) => {
      auth.close(() => resolve());
    });
  }
  throw new Error('the sign-in stand-in found no port fetch reaches');
});
afterAll(
  () =>
    new Promise<void>((resolve) => {
      auth.close(() => resolve());
    }),
);

let made = 0;
export const folder = (name: string): string => {
  made += 1;
  const path = join(scratch, `${name}-${String(made)}`);
  mkdirSync(path, { recursive: true });
  return path;
};

export type Files = Record<string, string | object>;
export const SYDNEY: Readonly<Record<string, unknown>> = {
  runtime: 'nodejs24.x',
  handler: 'index.mjs',
  regions: ['syd1'],
};
export const OUTPUT: Files = {
  'config.json': { version: 3, routes: [{ handle: 'filesystem' }] },
  'static/index.html': '<!doctype html><title>Ops Astro</title>',
  'functions/api.func/.vc-config.json': SYDNEY,
  'functions/api.func/index.mjs': 'export {};',
};

/** An artefact store holding one release output for `version`, stamped and digested. */
export function store(files: Files = OUTPUT, version: string = STAGED): string {
  const root = folder('store');
  const out = join(root, artefactName(version));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), typeof body === 'string' ? body : JSON.stringify(body));
  }
  stampOutput(out, version);
  return root;
}

/**
 * `vercel inspect <url> --format json` for the deployment just made, as Vercel
 * CLI 54.17.3 prints it: the address without its scheme, ready on production,
 * no region field.
 */
export const INSPECTED: Readonly<Record<string, unknown>> = {
  id: 'dpl_madeUp0123456789abcdef',
  name: 'ops-astro-staging',
  url: URL_MADE.slice('https://'.length),
  target: 'production',
  readyState: 'READY',
  createdAt: 1_759_276_800_000,
};

interface Answers {
  deploy?: { out: string; status: number };
  inspect?: { out: string; status: number };
  rollback?: { out: string; status: number } | undefined;
  promote?: { out: string; status: number } | undefined;
}

/** A `vercel` on PATH that logs each call and answers as told. */
export interface FakeVercel {
  readonly path: string;
  readonly log: string;
  readonly lines: (kind: string) => string[];
}

export function fakeVercel(answers: Answers = {}): FakeVercel {
  const bin = folder('bin');
  const log = join(bin, 'calls.log');
  const deploy = answers.deploy ?? { out: URL_MADE, status: 0 };
  const inspect = answers.inspect ?? { out: JSON.stringify(INSPECTED), status: 0 };
  const answer = (kind: string, given?: { out: string; status: number }): string => {
    writeFileSync(join(bin, `${kind}.out`), `${given?.out ?? ''}\n`);
    return `if [ "$1" = ${kind} ]; then cat '${join(bin, `${kind}.out`)}'; exit ${String(given?.status ?? 0)}; fi`;
  };
  writeFileSync(join(bin, 'deploy.out'), `${deploy.out}\n`);
  writeFileSync(
    join(bin, 'vercel'),
    [
      '#!/bin/sh',
      `log='${log}'`,
      'printf "argv %s\\n" "$*" >> "$log"',
      'printf "cwd %s\\n" "$PWD" >> "$log"',
      'env | sed "s/^/env /" >> "$log"',
      'if [ "$1" = deploy ]; then',
      '  printf "output %s\\n" "$(cat .vercel/output/build.json 2>/dev/null)" >> "$log"',
      '  page=.vercel/output/static/index.html',
      '  test -f "$page" || page=.vercel/output/functions/page.func/index.html',
      '  printf "page %s\\n" "$(tr -d "\\n" < "$page")" >> "$log"',
      '  mkdir -p .vercel && echo "{}" > .vercel/project.json',
      `  cat '${join(bin, 'deploy.out')}'; exit ${String(deploy.status)}`,
      'fi',
      answer('inspect', inspect),
      answer('rollback', answers.rollback),
      answer('promote', answers.promote),
      'exit 2',
    ].join('\n'),
  );
  chmodSync(join(bin, 'vercel'), 0o755);
  const lines = (kind: string): string[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter((line) => line.startsWith(`${kind} `))
          .map((line) => line.slice(kind.length + 1))
      : [];
  return { path: `${bin}:${process.env['PATH'] ?? ''}`, log, lines };
}

export const settings = (path: string): Record<string, string> => ({
  PATH: path,
  HOME: process.env['HOME'] ?? '',
  VERCEL_ORG_ID: ORG,
  VERCEL_PROJECT_ID: PROJECT,
  GOTRUE_URL: authUrl,
  SUPABASE_PUBLISHABLE_KEY: `sb_publishable_${CANARY}`,
  OPS_ASTRO_TOKEN: CANARY,
  DATABASE_URL: `postgres://app:${CANARY}@127.0.0.1:1/never`,
  DATABASE_ADMIN_URL: `postgres://owner:${CANARY}@127.0.0.1:1/never`,
});

export const clean = (): Promise<string[]> => Promise.resolve([]);
