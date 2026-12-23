// SPDX-License-Identifier: AGPL-3.0-only
//
// A test run to stop part-way (test-networks.test.ts): it makes one network
// with a running container on it, prints what they are, and waits.
import { spawnSync } from 'node:child_process';
import { setInterval } from 'node:timers';
import { testNetworks } from '../support/test-networks.ts';

const [image = '', watched = ''] = process.argv.slice(2);
const networks = testNetworks();
const docker = (...args: string[]): string => {
  const done = spawnSync('docker', networks.labelled(args), { encoding: 'utf8', timeout: 60_000 });
  if (done.status !== 0) throw new Error(done.stderr);
  return done.stdout.trim();
};
const name = `test-networks-${process.pid}`;
if (watched === 'watched') networks.open();
const network = docker('network', 'create', name);
const container = docker('run', '-d', '--name', name, '--network', name, image, 'sleep', '600');
console.log(JSON.stringify({ network, container, labels: networks.labels }));
setInterval(() => {}, 60_000);
