// SPDX-License-Identifier: AGPL-3.0-only
//
// Names a frozen Docker within a minute, so nobody reads it as a red test
// (#3752). On 24 December 2026 one unanswered macOS privacy prompt held every
// container start on the machine for over two hours, with no error anywhere.
//
//   node scripts/ops/docker-ready.mjs [folder...]
//     For a runner, before it starts: names each folder macOS guards, then
//     starts one plain container and one with the folders mounted read-only.
//   node scripts/ops/docker-ready.mjs --start <docker arguments>
//     One detached container start (`run -d`, `start`), its output and exit
//     code passed through. Past the limit it looks whether Docker still starts
//     a plain container. If so it waits on, since an image may be on its way.
//     If not it says so and waits on, since Docker may only be slow; a second
//     such look in a row ends the start.
//
// Exit 0 ready; 75 Docker is frozen, or too slow to tell; 69 Docker refused, as when it is not
// running. A guarded folder is a warning: where work lives is the owner's
// choice. OA_DOCKER_LIMIT (seconds) is the limit of each container start, and
// OA_DOCKER_FETCH_LIMIT that of an image fetch.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const LIMIT_SECONDS = 25;
/** How long the removal of a stuck container of its own may take. */
export const STOP_SECONDS = 3;
const FETCH_SECONDS = 1800;
const FROZEN = 75;
const REFUSED = 69;
// postgres:17-alpine, the image the database checks pin: a runner has it already.
const IMAGE = 'postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24';

const seconds = (name, fallback) => {
  const value = Number(process.env[name]);
  return value > 0 ? value : fallback;
};
const limit = seconds('OA_DOCKER_LIMIT', LIMIT_SECONDS);
const fetchLimit = seconds('OA_DOCKER_FETCH_LIMIT', FETCH_SECONDS);

/** The docker clients still running: they end with this script. */
const clients = new Set();
function client(args, stdio) {
  const child = spawn('docker', args, { stdio });
  clients.add(child);
  child.on('exit', () => clients.delete(child));
  return child;
}
for (const [signal, code] of [
  ['SIGHUP', 129],
  ['SIGINT', 130],
  ['SIGTERM', 143],
])
  process.on(signal, () => {
    for (const child of clients) child.kill('SIGKILL');
    process.exit(code);
  });

const say = (line) => console.error(`docker-ready: ${line}`);

/** Its real place, links followed by name only: nothing in a guarded folder is opened. */
function realPlace(path) {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPlace(parent), basename(path));
  }
}

/** Whether macOS asks before a program may open files there. */
function guarded(folder) {
  const home = homedir();
  // The Mac's own disk ignores case in names.
  const places = [folder, realPlace(folder)].map((place) => (place + sep).toLowerCase());
  return ['Desktop', 'Documents', 'Downloads']
    .flatMap((name) => [join(home, name), join(realPlace(home), name)])
    .some((guard) => places.some((place) => place.startsWith((guard + sep).toLowerCase())));
}

/**
 * Runs `docker`, ended by KILL at `within` seconds. `code` is undefined when it
 * never answered. It never waits for what still holds the output of one it ended.
 */
function docker(args, within) {
  return new Promise((done) => {
    const child = client(args, ['ignore', 'ignore', 'pipe']);
    let said = '';
    child.stderr.on('data', (chunk) => (said += chunk));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done({ code: undefined, said });
    }, within * 1000);
    const end = (code, why) => {
      clearTimeout(timer);
      done({ code, said: why ?? said });
    };
    child.on('error', (error) => end(127, error.message));
    child.on('close', (code) => end(code ?? 1));
  });
}

const frozen = (what, within) => ({
  code: FROZEN,
  why: `DOCKER FROZEN, or far too slow: ${what} did not come within ${within} s. Until it does, a check that needs a container proves nothing. Look first for an unanswered macOS prompt on the Mac's screen.`,
});
const refused = (said) => ({
  code: REFUSED,
  why: `Docker refused: ${said.trim().split('\n')[0] || 'no reason given'}`,
});

/** Starts one container that ends at once; null when it did, else what is wrong. */
async function starts(what, mounts, within) {
  const name = `oa-docker-ready-${process.pid}-${randomBytes(4).toString('hex')}`;
  const args = ['run', '--rm', '--pull', 'never', '--name', name, '--network', 'none'];
  const { code, said } = await docker([...args, ...mounts, '--entrypoint', 'true', IMAGE], within);
  if (code === 0) return null;
  if (code !== undefined) return refused(said);
  const removed = await docker(['rm', '--force', '--volumes', name], STOP_SECONDS);
  // It holds nothing and does nothing, but may stay listed as Created.
  if (removed.code !== 0) say(`it may leave an unstarted container behind: ${name}`);
  return frozen(what, limit);
}

/** One plain start, the look at the image inside the same limit. `fetch` gets a missing image. */
async function plainStart({ fetch }) {
  let began = Date.now();
  const image = await docker(['image', 'inspect', IMAGE], limit);
  if (image.code === undefined) return frozen('its own list of images', limit);
  if (image.code !== 0) {
    if (!/no such image/iu.test(image.said)) return refused(image.said);
    // Docker answered. Whoever is waiting on a start may be fetching this very image.
    if (!fetch) return null;
    say('fetching the image the look uses');
    const pulled = await docker(['pull', '--quiet', IMAGE], fetchLimit);
    if (pulled.code === undefined) return frozen('an image fetch', fetchLimit);
    if (pulled.code !== 0) return refused(pulled.said);
    began = Date.now();
  }
  const left = Math.max(limit - (Date.now() - began) / 1000, 0.1);
  return starts('a plain container', [], left);
}

async function look(given) {
  const folders = given.map((folder) => resolve(folder));
  for (const folder of folders)
    if (guarded(folder))
      say(`GUARDED FOLDER ${folder}: a macOS privacy prompt there can stop this run and Docker`);
  const mounts = folders.flatMap((folder, at) => [
    '--mount',
    `type=bind,source=${folder},target=/look${at},readonly`,
  ]);
  const wrong =
    (await plainStart({ fetch: true })) ??
    (mounts.length > 0 ? await starts('a container with a folder mount', mounts, limit) : null);
  say(wrong?.why ?? 'Docker starts containers');
  return wrong?.code ?? 0;
}

/** Waits for a start's exit code, with a look at Docker each time `limit` passes; ends it once two looks in a row find Docker frozen. */
async function watched(child, ended, began, missed = false) {
  const left = Math.max(fetchLimit - (Date.now() - began) / 1000, 0);
  const pause = new AbortController();
  const code = await Promise.race([
    ended,
    sleep(Math.min(limit, left) * 1000, undefined, { signal: pause.signal }).catch(() => {}),
  ]);
  pause.abort();
  if (code !== undefined) return code;
  const late = (Date.now() - began) / 1000 >= fetchLimit;
  const wrong = late
    ? { code: FROZEN, why: `a container did not start within ${fetchLimit} s` }
    : await plainStart({ fetch: false });
  // It may have answered during that look.
  const answered = await Promise.race([ended, sleep(0)]);
  if (answered !== undefined) return answered;
  if (wrong?.code !== FROZEN) return watched(child, ended, began);
  say(wrong.why);
  if (!late && !missed) return watched(child, ended, began, true);
  child.kill('SIGKILL');
  say('the start was ended');
  return FROZEN;
}

/** One start, its output passed through. Never prints the arguments: they can carry a password. */
function start(args) {
  const child = client(args, ['ignore', 'inherit', 'inherit']);
  const ended = new Promise((done) => {
    child.on('exit', (code) => done(code ?? 1));
    child.on('error', (error) => {
      say(error.message);
      done(127);
    });
  });
  return watched(child, ended, Date.now());
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  // exit, not exitCode: a stuck client's output must not hold this process.
  process.exit(args[0] === '--start' ? await start(args.slice(1)) : await look(args));
}
