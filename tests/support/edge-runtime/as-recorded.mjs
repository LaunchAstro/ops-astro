// SPDX-License-Identifier: AGPL-3.0-only
//
// Node cut down to what the pinned Supabase runtime offers a function
// (`record.json`): a global, an export of a Node module or a member of a
// built-in class the record does not hold is gone, and a timer answers with
// what the record says. It then starts one built function, sends it requests
// and prints what it answered. A name the runtime lacks fails here as it does
// there. What it cannot show is a name that is there and acts differently;
// the container suite runs the file in the runtime itself.
//
// Run: node as-recorded.mjs <function file>, with { settings, requests } on
// standard input.

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const record = JSON.parse(readFileSync(new URL('record.json', import.meta.url), 'utf8'));
const { settings, requests } = JSON.parse(readFileSync(0, 'utf8'));
const file = pathToFileURL(realpathSync(process.argv[2])).href;
const words = (text) => new Set(text.split(' '));

/** A Node module as the runtime has it: the recorded exports, and a default without the others. */
function recordedModule(name) {
  const exported = [...words(record.modules[name])].filter((word) => word !== 'default');
  const whole = [...exported, ...words(record.defaults[name] ?? '')];
  return `
    import * as real from ${JSON.stringify(name)};
    const names = new Set(${JSON.stringify(whole)});
    const without = (whole) => new Proxy(whole, {
      get: (target, key) =>
        typeof key === 'string' && Object.hasOwn(target, key) && !names.has(key)
          ? undefined
          : Reflect.get(target, key),
    });
    ${exported.map((word, at) => `const n${at} = real[${JSON.stringify(word)}]; export { n${at} as ${JSON.stringify(word)} };`).join('\n')}
    export default typeof real.default === 'object' ? without(real.default) : real.default;
  `;
}

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== file) return next(specifier, context);
    if (!Object.hasOwn(record.modules, specifier))
      throw new Error(`the runtime has no module ${specifier}`);
    return { url: `recorded:${specifier}`, format: 'module', shortCircuit: true };
  },
  load(url, context, next) {
    if (!url.startsWith('recorded:')) return next(url, context);
    const source = recordedModule(url.slice('recorded:'.length));
    return { format: 'module', source, shortCircuit: true };
  },
});

function cut(target, names) {
  for (const name of Object.getOwnPropertyNames(target ?? {}))
    if (!names.has(name) && Object.getOwnPropertyDescriptor(target, name)?.configurable)
      delete target[name];
}

for (const [name, members] of Object.entries(record.members)) {
  const [base, prototype] = name.split('.');
  // `process` and its like hold what Node itself stands on; the reading of the file covers them.
  if (!/^[A-Z]/u.test(base)) continue;
  const whole = globalThis[base];
  cut(prototype === undefined ? whole : whole?.prototype, words(members));
}
for (const name of ['setTimeout', 'setInterval']) {
  const real = globalThis[name];
  // Node reads a timer back from its number, so clearing one still works.
  if (record.timers[name] === 'number') globalThis[name] = (...given) => Number(real(...given));
}
// Node's own `fetch` classes read `Buffer` where the function would, so a global the runtime
// lacks is gone for the function's file alone.
const globals = words(record.globals);
for (const name of Object.getOwnPropertyNames(globalThis).filter((own) => !globals.has(own))) {
  const real = globalThis[name];
  const get = () => (new Error(name).stack.split('\n')[2]?.includes(file) ? undefined : real);
  Object.defineProperty(globalThis, name, { configurable: true, get, set: undefined });
}

let handler;
globalThis.Deno = {
  env: { get: (name) => settings[name] },
  serve: (served) => {
    handler = served;
  },
};
await import(file);

const answers = [];
for (const { path, method = 'POST', headers, body } of requests) {
  const request = new Request(`https://project.example.test${path}`, { method, headers, body });
  // oxlint-disable-next-line no-await-in-loop -- one request at a time, in the order given
  const response = await handler(request);
  // oxlint-disable-next-line no-await-in-loop -- its body, before the next request
  answers.push({ status: response.status, text: await response.text() });
}
writeFileSync(1, JSON.stringify(answers));
// A timer that a number cannot let go of must not hold this process open.
process.exit(0);
