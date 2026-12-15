// SPDX-License-Identifier: AGPL-3.0-only

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { release } from '../../scripts/ops/release.ts';

const scratch = mkdtempSync(join(tmpdir(), 'runtime-page-policy-'));
const out = join(scratch, 'output');
const html = '<!doctype html><title>Fixed page</title>';
const settings = {
  GOTRUE_URL: 'https://signin.example.test/auth/v1',
  SUPABASE_REALTIME_URL: 'wss://live.example.test/realtime/v1',
};

beforeAll(async () => {
  const dist = join(scratch, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), html);
  writeFileSync(join(dist, 'build.json'), JSON.stringify({ build: 'abcdef012345' }));
  await release({ dist, out });
}, 120_000);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Answer {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly error?: string;
}

function page(path = '/', method = 'GET', environment: Record<string, string> = settings): Answer {
  const entry = join(out, 'functions/page.func/index.mjs');
  expect(existsSync(entry), 'the release includes its runtime page handler').toBe(true);
  const program = `const m = await import(${JSON.stringify(entry)});
    try {
      const r = await m[${JSON.stringify(method)}](new Request(
        'https://ops.example.test' + ${JSON.stringify(path)}, {method: ${JSON.stringify(method)}}));
      console.log(JSON.stringify({status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()}));
    } catch (e) { console.log(JSON.stringify({error:e.message})); }`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
    env: { PATH: process.env['PATH'] ?? '', ...environment },
    encoding: 'utf8',
  });
  expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout) as Answer;
}

it('routes the entry document and every SPA fallback through the runtime page function', () => {
  const config = JSON.parse(readFileSync(join(out, 'config.json'), 'utf8')) as {
    routes: { src?: string; dest?: string; headers?: Record<string, string> }[];
  };
  expect(config.routes.at(-1)?.dest).toBe('/page');
  expect(existsSync(join(out, 'static/index.html'))).toBe(false);
  expect(readFileSync(join(out, 'functions/page.func/index.html'), 'utf8')).toBe(html);
  for (const path of ['/', '/index.html', '/task/OPS-1']) {
    expect(
      config.routes
        .filter((route) => route.src !== undefined && new RegExp(route.src, 'u').test(path))
        .some((route) => route.headers?.['content-security-policy'] !== undefined),
      'a route cannot replace the page function CSP',
    ).toBe(false);
  }
});

it.each(['/', '/index.html', '/task/OPS-1'])(
  'serves %s with exactly its deployment connection origins and framing protection',
  (path) => {
    const answer = page(path);
    expect(answer.status).toBe(200);
    expect(answer.body).toBe(html);
    expect(answer.headers['content-security-policy']).toBe(
      "script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self' https://signin.example.test wss://live.example.test",
    );
    expect(answer.headers['x-frame-options']).toBe('DENY');
    expect(answer.headers['cache-control']).toBe('private, no-store');
  },
);

it('HEAD retains the policy and sends no document body', () => {
  const answer = page('/task/OPS-1', 'HEAD');
  expect(answer.status).toBe(200);
  expect(answer.body).toBe('');
  expect(answer.headers['content-security-policy']).toBe(page().headers['content-security-policy']);
});

it('refuses methods that cannot read the page', () => {
  const answer = page('/', 'POST');
  expect(answer.status).toBe(405);
  expect(answer.headers['allow']).toBe('GET, HEAD');
  expect(answer.body).toBe('');
});

it('promotes the same artefact with runtime origins, omitting Realtime while unset', () => {
  const answer = page('/', 'GET', { GOTRUE_URL: 'https://another.example.test/auth/v1' });
  expect(answer.headers['content-security-policy']).toContain(
    "connect-src 'self' https://another.example.test",
  );
  expect(answer.headers['content-security-policy']).not.toContain('live.example.test');
  expect(answer.body).toBe(html);
});

const mediaSettings = {
  MEDIA_STORE: 'readback',
  MEDIA_STORE_CREDENTIAL: 'media_store',
  MEDIA_STORE_CREDENTIALS_FILE: '/synthetic/credentials.json',
  MEDIA_STORE_DESTINATIONS: JSON.stringify([
    { key: 'media_store', origin: 'https://objects.example.test', post: false },
  ]),
};

it('allows signed reference uploads only to the configured custody destination', () => {
  const answer = page('/', 'GET', { ...settings, ...mediaSettings });
  expect(answer.headers['content-security-policy']).toBe(
    "script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self' https://signin.example.test wss://live.example.test https://objects.example.test",
  );
});

it.each([
  'https://*.example.test',
  'https://objects.example.test;connect-src',
  'http://objects.example.test',
  'https://objects.example.test/path',
])('refuses an unsafe media destination %s without reflecting it', (origin) => {
  const answer = page('/', 'GET', {
    ...settings,
    ...mediaSettings,
    MEDIA_STORE_DESTINATIONS: JSON.stringify([{ key: 'media_store', origin }]),
  });
  expect(answer.error).toContain('MEDIA_STORE_DESTINATIONS');
  expect(answer.error).not.toContain(origin);
});

it.each([
  ['GOTRUE_URL', 'https://signin.example.test/; connect-src *'],
  ['GOTRUE_URL', 'https://user:private-marker@example.test/auth/v1'],
  ['GOTRUE_URL', 'https://*.example.test/auth/v1'],
  ['GOTRUE_URL', 'https://signin.example.test/auth/v1?private-marker'],
  ['GOTRUE_URL', ' https://signin.example.test/auth/v1'],
  ['GOTRUE_URL', 'http://signin.example.test/auth/v1'],
  ['SUPABASE_REALTIME_URL', 'wss://live.example.test/realtime/v1#'],
  ['SUPABASE_REALTIME_URL', 'wss://*.example.test/realtime/v1'],
  ['SUPABASE_REALTIME_URL', 'wss://live.example.test;connect-src/realtime/v1'],
  ['SUPABASE_REALTIME_URL', 'wss://live.example.test/realtime/v1\nprivate-marker'],
])('refuses malformed %s without reflecting its value', (name, value) => {
  const answer = page('/', 'GET', { ...settings, [name]: value });
  expect(answer.error).toContain(name);
  expect(answer.error).not.toContain(value);
  expect(answer.error).not.toContain('private-marker');
});
