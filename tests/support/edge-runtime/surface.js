// SPDX-License-Identifier: AGPL-3.0-only
//
// A function that answers with what the runtime it is in offers a function:
// its global names, what each of Node's modules exports and what its default
// holds besides, the members of its built-in classes and what its timers
// answer with. `record.json` is this answer from the pinned image, and the
// container suite holds the two equal.

const MODULES = `
  assert assert/strict async_hooks buffer child_process cluster console constants crypto dgram
  diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https inspector
  module net os path path/posix path/win32 perf_hooks process punycode querystring readline
  readline/promises repl sea sqlite stream stream/consumers stream/promises stream/web
  string_decoder sys test timers timers/promises tls trace_events tty url util util/types v8
  vm wasi worker_threads zlib
`
  .trim()
  .split(/\s+/u);

const line = (names) => [...new Set(names)].toSorted().join(' ');
const own = (value) => Object.getOwnPropertyNames(value ?? {});

async function modules() {
  const [found, besides] = [{}, {}];
  for (const name of MODULES) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, in the order they are listed
      const module = await import(`node:${name}`);
      const exported = new Set(Object.keys(module));
      found[`node:${name}`] = line(exported);
      const more = reached(module.default).filter((member) => !exported.has(member));
      if (more.length > 0) besides[`node:${name}`] = line(more);
    } catch {
      // The runtime has no such module, which is what its absence here says.
    }
  }
  return { modules: found, defaults: besides };
}

/** An object's names and those it inherits, `Object`'s own apart. */
function reached(whole) {
  const names = [];
  for (let at = whole; at && at !== Object.prototype; at = Object.getPrototypeOf(at))
    names.push(...own(at));
  return names;
}

/** `Map` is its own names, `Map.prototype` its instances', `crypto` all that object has. */
function members(names) {
  const found = {};
  for (const name of names.toSorted()) {
    const value = globalThis[name];
    if (value === globalThis || value === null) continue;
    if (typeof value === 'object') found[name] = line(reached(value));
    if (typeof value !== 'function') continue;
    found[name] = line(own(value));
    if (value.prototype) found[`${name}.prototype`] = line(own(value.prototype));
  }
  return found;
}

async function timers() {
  const kept = await import('node:timers');
  const [once, every, module] = [
    setTimeout(() => {}, 1),
    setInterval(() => {}, 1000),
    kept.setTimeout(() => {}, 1),
  ];
  clearInterval(every);
  return {
    setTimeout: typeof once,
    setInterval: typeof every,
    'node:timers setTimeout': typeof module,
  };
}

Deno.serve(async () => {
  const names = [...reached(globalThis), ...own(Object.prototype)];
  return Response.json({
    runtime: Deno.version.deno,
    v8: Deno.version.v8,
    timers: await timers(),
    globals: line(names),
    members: members(names),
    ...(await modules()),
  });
});
