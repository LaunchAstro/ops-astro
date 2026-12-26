// SPDX-License-Identifier: AGPL-3.0-only
//
// ClamAV, as the scanner reaches it (#4004): `docker exec` into the scanning
// container of `deploy/m5/file-scanner.compose.yml`, which has no network. A
// socket shared between a Linux container and a macOS process is not to be
// relied on, so the engine's own client inside the container speaks to its
// socket, and the file goes in by standard input. The command line is fixed:
// no file name, key or id is ever in it.
//
// **A cut stream is never clean.** The client can't tell a file's end from a
// lost connection. So the container digests what reached it beside the
// client, and the caller compares that with the digest of what it sent.
// Anything but one verdict line and one digest line, at the exit code that
// belongs to them, is no verdict.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { raced } from '../media-gate/bounded.ts';

/** The scanning container, by the project and service names of its compose file. */
export const SCANNING_CONTAINER = 'ops-astro-file-scanner-clamd-1';

export interface EngineVersion {
  /** The engine with the number of its signatures, as the database keeps it. */
  readonly name: string;
  readonly signaturesAt: Date;
}

export type Judgement =
  | { readonly kind: 'clean'; readonly digest: string }
  | { readonly kind: 'found'; readonly name: string; readonly digest: string }
  | { readonly kind: 'gone' };

export interface Engine {
  /** What the running engine has loaded, or undefined when it does not answer. */
  version(): Promise<EngineVersion | undefined>;
  /** The verdict on a stream, with the digest of the bytes that reached the engine. */
  judge(body: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<Judgement>;
}

const CLIENT = 'clamdscan --config-file=/etc/ops-astro/clamd.conf';
/** The pipes lie in the container's memory; no byte of a file is written to a disk. */
const JUDGE = `set -u
work=$(mktemp -d /tmp/scan.XXXXXX) || exit 3
trap 'rm -rf "$work"' EXIT
mkfifo "$work/copy" || exit 3
sha256sum <"$work/copy" >"$work/sum" &
tee "$work/copy" | ${CLIENT} --no-summary -
said=$?
wait
cat "$work/sum"
exit $said`;

const VERSION = /^(ClamAV [\w.-]{1,40}\/\d{1,10})\/(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\n$/u;
const VERDICT = /^stream: (?:(OK)|([^\n]{1,200}) FOUND)\n([0-9a-f]{64}) [ *]-\n$/u;
const VERSION_MS = 15_000;
const MOST_SAID = 4_096;

type Ended = { readonly code: number | null; readonly said: string };

/** Docker's client needs its own few settings and nothing else of this process. */
const dockerEnvironment = (): NodeJS.ProcessEnv =>
  Object.fromEntries(
    ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'].flatMap((name) =>
      process.env[name] === undefined ? [] : [[name, process.env[name]]],
    ),
  );

/** What a child printed, once it is over: no code when it could not start or was killed. */
async function ended(child: ChildProcessWithoutNullStreams): Promise<Ended> {
  let said = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    if (said.length <= MOST_SAID) said += text;
  });
  child.stderr.resume();
  return await new Promise((resolve) => {
    child.once('error', () => resolve({ code: null, said: '' }));
    child.once('close', (code) => resolve({ code, said }));
  });
}

export interface EngineOptions {
  readonly container?: string;
  /** Docker's command, or a made-up one in a case. */
  readonly docker?: string;
}

export function createEngine(options: EngineOptions = {}): Engine {
  const { container = SCANNING_CONTAINER, docker = 'docker' } = options;
  const start = (script: string, signal: AbortSignal): ChildProcessWithoutNullStreams =>
    spawn(docker, ['exec', '-i', container, 'sh', '-c', script], {
      env: dockerEnvironment(),
      signal,
      killSignal: 'SIGKILL',
    });

  return {
    version: async () => {
      const child = start(`${CLIENT} --version`, AbortSignal.timeout(VERSION_MS));
      child.stdin.on('error', () => {}).end();
      const { code, said } = await ended(child);
      const [, name, date] = VERSION.exec(said) ?? [];
      if (code !== 0 || name === undefined) return;
      // The container's clock is set to UTC, and the engine prints no zone.
      const signaturesAt = new Date(`${date ?? ''} UTC`);
      return Number.isNaN(signaturesAt.getTime()) ? undefined : { name, signaturesAt };
    },
    judge: async (body, signal) => {
      const stop = new AbortController();
      const child = start(JUDGE, AbortSignal.any([signal, stop.signal]));
      const end = ended(child);
      try {
        // Raced, as a file that stands still would keep the pipeline open past its time.
        await raced(pipeline(Readable.from(body), child.stdin), signal);
      } catch {
        // The file broke off or the engine did: what it says of a part counts for nothing.
        stop.abort();
        await end;
        return { kind: 'gone' };
      }
      const { code, said } = await end;
      const [, ok, name, sum] = VERDICT.exec(said) ?? [];
      if (signal.aborted || sum === undefined) return { kind: 'gone' };
      const digest = `sha256:${sum}`;
      if (ok !== undefined && code === 0) return { kind: 'clean', digest };
      return name !== undefined && code === 1 ? { kind: 'found', name, digest } : { kind: 'gone' };
    },
  };
}
