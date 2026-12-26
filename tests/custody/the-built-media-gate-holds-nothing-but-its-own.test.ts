// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate's built file (#4003). The hosted provider puts keys of its
// own in the same environment, so the file is held to what it needs: nothing
// from a package, two of Node's modules, the runtime's `env.get` and `serve`,
// and no code made from text. Run against a runtime that writes down each name
// it is asked for and offers nothing else, it asks for the gate's six and no
// other.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { GATE_SETTINGS } from '../../apps/media-gate/settings.ts';
import { buildGate, environmentOf, PLANTED, type BuiltGate } from './built-media-gate.ts';
import { callerSecret } from './media-gate-world.ts';

const secrets = {
  api: callerSecret(),
  scanner: callerSecret(),
  store: 'planted-store-secret-0123456789',
};
let built: BuiltGate;
beforeAll(() => {
  built = buildGate();
  // Supabase's runtime starts this file alone, as the module its imports make it. Node asks the
  // nearest package.json, which may be one that lies above the machine's temporary folder.
  writeFileSync(join(dirname(built.file), 'package.json'), '{"type":"module"}');
});
afterAll(() => {
  built?.remove();
});

it('the file takes nothing from a package and two modules from Node', () => {
  const { code, config } = built;
  const imported = [...code.matchAll(/^import\b[^'"]*['"]([^'"]+)['"]/gmu)].map(([, name]) => name);
  expect(imported.toSorted()).toEqual(['node:buffer', 'node:crypto']);
  expect(code.length).toBeLessThan(80_000);
  expect(code).not.toMatch(/\brequire\s*\(|\bimport\s*\(|\beval\s*\(|new Function/u);
  // Custody's own way out, Node's sockets and its lookup, is not in it.
  expect(code).not.toMatch(/node:https?|node:net|node:dns|egress/u);
  expect(config).toBe(
    '[functions.media-gate]\nverify_jwt = false\nentrypoint = "./functions/media-gate/index.js"\n',
  );
});

it('the file holds no secret and no address of a store or a project', () => {
  expect(built.code).not.toMatch(/-----BEGIN|r2\.cloudflarestorage\.com|supabase\.co\b/u);
});

/** A `Deno` that writes down each name it is asked for and throws on any other use. */
const HARNESS = `
const names = [];
const only = (allowed) => new Proxy(allowed, {
  get(target, name) {
    if (!Object.hasOwn(target, name)) throw new Error('asked the runtime for ' + String(name));
    return target[name];
  },
});
const given = JSON.parse(process.env.GIVEN);
let handler;
globalThis.Deno = only({
  env: only({ get: (name) => { names.push(name); return given[name]; } }),
  serve: (served) => { handler = served; },
});
await import(process.argv[1]);
const ask = async (secret, body) => {
  const response = await handler(new Request('https://gate.example.test/', {
    method: 'POST', headers: { authorization: 'Bearer ' + secret }, body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
};
const key = Array(4).fill('00000000-0000-4000-8000-000000000000').join('/');
const read = { op: 'sign_read', operands: { key, lifeSeconds: 300 }, budgetMs: 1000 };
console.log(JSON.stringify({
  names,
  refused: await ask('wrong', read),
  signed: await ask(given.MEDIA_GATE_SCANNER_SECRET, read),
}));
`;

it('it asks the runtime for its six names, once each, and for no other', () => {
  const given = environmentOf(secrets, 'https://store.example.test');
  const ran = spawnSync(process.execPath, ['--input-type=module', '-e', HARNESS, built.file], {
    encoding: 'utf8',
    env: { GIVEN: JSON.stringify(given) },
  });
  expect(ran.stderr).toBe('');
  const said = JSON.parse(ran.stdout) as Record<string, unknown>;
  expect(said['names']).toEqual([...GATE_SETTINGS]);
  expect(said['refused']).toEqual({ status: 401, body: { type: 'refused', code: 'GATE_REFUSED' } });
  expect(said['signed']).toMatchObject({
    status: 200,
    body: {
      answer: { url: expect.stringMatching(/^https:\/\/store\.example\.test\//u) as string },
    },
  });
  for (const secret of [...Object.values(secrets), ...Object.values(PLANTED)])
    expect(ran.stdout.includes(secret)).toBe(false);
});
