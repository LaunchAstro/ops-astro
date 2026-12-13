// SPDX-License-Identifier: AGPL-3.0-only
// Observe transports without replacing the kernel's decision about their outcome.

import childProcess from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';

type Methods = Record<string, unknown>;
type Describe = (args: readonly unknown[]) => string;

export interface EgressAttempts {
  readonly attempts: readonly string[];
  release(): void;
}

/** Record attempted transports while letting the kernel decide their outcome. */
export function recordEgress(): EgressAttempts {
  const attempts: string[] = [];
  const restorers: (() => void)[] = [];
  const wrap = (target: Methods, name: string, describe: Describe): void => {
    const original = target[name];
    if (typeof original !== 'function') return;
    target[name] = function observed(this: unknown, ...args: unknown[]): unknown {
      attempts.push(describe(args));
      return Reflect.apply(original, this, args);
    };
    restorers.push(() => {
      target[name] = original;
    });
  };
  observeTcp(wrap);
  observeDns(wrap);
  wrap(globalThis as unknown as Methods, 'fetch', (args) => `fetch ${String(args[0])}`);
  wrap(
    dgram.Socket.prototype as unknown as Methods,
    'send',
    (args) => `udp ${String(typeof args[2] === 'number' ? args[3] : args[1])}`,
  );
  for (const name of [
    'spawn',
    'spawnSync',
    'exec',
    'execSync',
    'execFile',
    'execFileSync',
    'fork',
  ]) {
    wrap(childProcess as unknown as Methods, name, () => `child ${name}`);
  }
  syncBuiltinESMExports();
  let released = false;
  return {
    attempts,
    release: () => {
      if (released) return;
      released = true;
      for (const restore of restorers.toReversed()) restore();
      syncBuiltinESMExports();
    },
  };
}

type Wrap = (target: Methods, name: string, describe: Describe) => void;

/** Beneath Socket.prototype.connect, including methods captured before observation. */
function observeTcp(wrap: Wrap): void {
  const tcp = (
    process as unknown as { binding(name: 'tcp_wrap'): { TCP: { prototype: Methods } } }
  ).binding('tcp_wrap').TCP.prototype;
  for (const name of ['connect', 'connect6']) {
    wrap(tcp, name, (args) => `tcp ${String(args[1])}:${String(args[2])}`);
  }
}

/** Include fresh callback and promise resolver instances, not just the module helpers. */
function observeDns(wrap: Wrap): void {
  const targets = [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype];
  for (const target of targets) {
    for (const name of Object.getOwnPropertyNames(target)) {
      if (/^(lookup|resolve|reverse)/u.test(name)) {
        wrap(target as unknown as Methods, name, (args) => `dns ${name} ${String(args[0])}`);
      }
    }
  }
}
