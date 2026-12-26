// SPDX-License-Identifier: AGPL-3.0-only
//
// Supabase's runtime is neither Node nor a current Deno (#4014): it lacks an
// export of `node:util`, has no global `Buffer`, and gives a number for a
// timer. Each built function is held to `record.json`, what the pinned
// runtime offers, twice over: every name its file takes is read, and the file
// is started and asked in a Node cut down to the record. The runtime itself
// runs them in `the-built-functions-answer-in-supabases-runtime.test.ts`,
// which also holds the record to it.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildFunction,
  builders,
  hostedFunctions,
  type BuiltFunction,
} from '../support/edge-runtime/functions.ts';
import { lackingIn } from '../support/edge-runtime/lacking.ts';

const AS_RECORDED = resolve(import.meta.dirname, '../support/edge-runtime/as-recorded.mjs');

it('every function the repository builds has its settings and its answers here', () => {
  expect(builders.size).toBeGreaterThan(1);
  expect([...builders.keys()].filter((name) => hostedFunctions[name] === undefined)).toEqual([]);
});

describe.each([...builders.keys()])('%s', (name) => {
  let built: BuiltFunction;
  beforeAll(() => {
    built = buildFunction(name);
    // Supabase's runtime starts this file alone, as the module its imports make it. Node asks the
    // nearest package.json, which may be one that lies above the machine's temporary folder.
    writeFileSync(join(dirname(built.file), 'package.json'), '{"type":"module"}');
  }, 120_000);
  afterAll(() => {
    built?.remove();
  });

  it('takes no name the runtime lacks', () => {
    expect(lackingIn(built.code)).toEqual([]);
  }, 60_000);

  it('starts with what the runtime has, and answers', () => {
    const { settings = {}, cases: answered = [], unreachable } = hostedFunctions[name] ?? {};
    const cases = unreachable === undefined ? answered : [...answered, unreachable];
    const ran = spawnSync(process.execPath, [AS_RECORDED, built.file], {
      encoding: 'utf8',
      input: JSON.stringify({ settings, requests: cases.map(({ request }) => request) }),
      env: {},
      timeout: 60_000,
    });
    expect(ran.stderr).toBe('');
    const answers = JSON.parse(ran.stdout) as readonly { status: number }[];
    expect(cases.map(({ what }, at) => [what, answers[at]?.status])).toEqual(
      cases.map(({ what, status }) => [what, status]),
    );
  }, 90_000);
});

// The reading, on small files with one fault each and one with none.
const START = 'Deno.serve(() => new Response("ok"));';
describe('the reading of a built file', () => {
  it.each([
    ['import { parseEnv } from "node:util"; parseEnv("");', 'node:util has no parseEnv'],
    ['import util from "node:util"; util.parseEnv("");', 'node:util has no parseEnv'],
    ['import { DatabaseSync } from "node:sqlite"; DatabaseSync;', 'there is no module node:sqlite'],
    ['import { Hono } from "hono"; Hono;', 'there is no module hono'],
    ['Buffer.from("");', 'there is no global Buffer'],
    ['setImmediate(() => {});', 'there is no global setImmediate'],
    ['new DisposableStack();', 'there is no global DisposableStack'],
    ['RegExp.escape("");', 'RegExp has no escape'],
    ['crypto.hash("sha256", "");', 'crypto has no hash'],
    ['Deno.openKv();', 'Deno has no openKv'],
    ['setTimeout(() => {}, 1).unref();', 'a timer is a number, with no unref'],
    ['const t = setInterval(() => {}, 1); t.unref();', 'a timer is a number, with no unref'],
  ])('finds the fault in %s', (code, fault) => {
    expect(lackingIn(`${code}\n${START}`)).toEqual([fault]);
  });

  it('lets by what the file brings or the runtime has', () => {
    const code = `
      import { Buffer } from "node:buffer";
      import { setTimeout as later } from "node:timers";
      Buffer.from(""); later(() => {}, 1).unref();
      const socket = { unref() {} }; socket.unref();
      clearTimeout(setTimeout(() => {}, 1)); structuredClone(process.env);
      if (typeof EventSource === "function") Object.hasOwn({}, "a");
    `;
    expect(lackingIn(`${code}\n${START}`)).toEqual([]);
  });
});
