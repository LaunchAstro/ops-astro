// SPDX-License-Identifier: AGPL-3.0-only
//
// The main service of a throwaway Supabase runtime. It starts each function as
// a worker of its own, as the hosted service does, with the made-up settings
// `FUNCTION_SETTINGS` holds for it and no other, and hands the request on.
// Under `/auth/v1` it stands in for the login service: it knows one key,
// answers the admin calls in the provider's shapes and keeps what it was
// asked, which `/asked` gives back. Under `/npm` it is the package registry:
// before it starts a file that imports a Node module, the runtime asks for
// Deno's types of them, and an empty package will do.

const settings = JSON.parse(Deno.env.get('FUNCTION_SETTINGS'));
const key = Deno.env.get('LOGIN_SERVICE_KEY');
const asked = [];

async function start(name) {
  return await EdgeRuntime.userWorkers.create({
    servicePath: `/functions/${name}`,
    maybeEntrypoint: `file:///functions/${name}/index.js`,
    memoryLimitMb: 256,
    workerTimeoutMs: 60_000,
    noModuleCache: false,
    envVars: Object.entries(settings[name]),
  });
}

/** The version this Deno asks for, with nothing in it. */
const TYPES = { name: '@types/node', version: '22.5.4' };
async function registry(path, origin) {
  const zeros = new Blob([new Uint8Array(1024)]).stream();
  const archive = zeros.pipeThrough(new CompressionStream('gzip'));
  const empty = new Uint8Array(await new Response(archive).arrayBuffer());
  if (path.endsWith('.tgz')) return new Response(empty);
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-1', empty));
  const shasum = [...sum].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const dist = { tarball: `${origin}/npm/empty.tgz`, shasum };
  return Response.json({
    name: TYPES.name,
    'dist-tags': { latest: TYPES.version },
    versions: { [TYPES.version]: { ...TYPES, dist } },
  });
}

/** The admin route's answers: the user made, set or banned, or the factor taken away. */
function loginService(method, path, body) {
  const route = /^\/auth\/v1\/admin\/users(?:\/([\w-]+)(?:\/factors\/([\w-]+))?)?$/u.exec(path);
  if (route === null) return null;
  const [, id, factor] = route;
  if (method === 'POST' && id === undefined) return { id: body.id, email: body.email };
  if (method === 'DELETE' && factor !== undefined) return { id: factor };
  if (method !== 'PUT' || id === undefined || factor !== undefined) return null;
  const at = new Date();
  const until = new Date(at.getTime() + 876_000 * 3_600_000);
  return {
    id,
    updated_at: at.toISOString(),
    ...(body.ban_duration === undefined ? {} : { banned_until: until.toISOString() }),
  };
}

async function answerLogin(request, path) {
  const text = await request.text();
  const body = text === '' ? undefined : JSON.parse(text);
  const known = request.headers.get('authorization') === `Bearer ${key}`;
  asked.push({ method: request.method, path, body, known });
  if (!known) return new Response('{}', { status: 401 });
  const said = loginService(request.method, path, body);
  return said === null ? new Response('{}', { status: 404 }) : Response.json(said);
}

Deno.serve(async (request) => {
  const { pathname: path, origin } = new URL(request.url);
  if (path === '/ready') return new Response('ready');
  if (path === '/asked') return Response.json(asked);
  if (path.startsWith('/npm/')) return await registry(path, origin);
  if (path.startsWith('/auth/v1/')) return await answerLogin(request, path);
  const name = path.split('/')[1];
  if (!Object.hasOwn(settings, name)) return new Response('no such function', { status: 404 });
  try {
    const worker = await start(name);
    return await worker.fetch(request);
  } catch (error) {
    // The reason a function did not start, which the hosted service keeps to its own log.
    return new Response(`did not start: ${error.message}`, { status: 500 });
  }
});
