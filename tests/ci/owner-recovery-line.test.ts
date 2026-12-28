// SPDX-License-Identifier: AGPL-3.0-only
//
// The recovery password and the line it goes over (#4075): a stand-in for the
// database that asks for a password in clear is told none unless it proves
// the address's own name by the installed certificate. Every key is made here.
// And the set-up's own line, and the Node the command is installed with.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext, TLSSocket } from 'node:tls';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openRecovery } from '../../scripts/ops/owner-recovery-main.ts';
import { foreignLibraries } from '../../scripts/ops/owner-recovery-node.ts';
import { asksForTls } from '../../scripts/ops/owner-recovery-setup.ts';

const FAR = 'postgresql://recovery@example.test:5432/x';
const PASSWORD = 'made-up-recovery-word';
let folder: string;
const at = (name: string): string => join(folder, name);
const read = (name: string): string => readFileSync(at(name), 'utf8');

const openssl = (...args: readonly string[]): void => {
  execFileSync('openssl', args, { stdio: 'pipe' });
};

/** A made-up authority, and a certificate it signed for each of `names`. */
function authority(ca: string, names: readonly string[]): void {
  const key = (name: string) => [
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    at(`${name}.key`),
  ];
  openssl('req', '-x509', ...key(ca), '-out', at(`${ca}.crt`), '-days', '2', '-subj', `/CN=${ca}`);
  for (const name of names) {
    const file = `${ca}-${name}`;
    writeFileSync(at(`${file}.ext`), `subjectAltName=DNS:${name}\n`);
    openssl('req', ...key(file), '-out', at(`${file}.csr`), '-subj', `/CN=${name}`);
    const by = ['-CA', at(`${ca}.crt`), '-CAkey', at(`${ca}.key`), '-CAcreateserial'];
    const out = ['-extfile', at(`${file}.ext`), '-out', at(`${file}.crt`)];
    openssl('x509', '-req', '-in', at(`${file}.csr`), ...by, '-days', '2', ...out);
  }
}

/** Postgres's "a password, in clear" and its refusal of one, as they go over the line. */
const ASKS = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3]);
const refusal = Buffer.from('SFATAL\0C28P01\0Mrefused\0\0');
const REFUSES = Buffer.concat([Buffer.from([0x45, 0, 0, 0, refusal.length + 4]), refusal]);

/** Asks for a password in clear on whatever line it is given, and keeps all it is sent. */
async function listening(certificate: string | undefined) {
  const heard: Buffer[] = [];
  const talk = (socket: Socket): void => {
    socket.on('error', () => {});
    socket.once('data', (start: Buffer) => {
      heard.push(start);
      socket.write(ASKS);
      socket.once('data', (answer: Buffer) => {
        heard.push(answer);
        socket.end(REFUSES);
      });
    });
  };
  const secureContext =
    certificate === undefined
      ? undefined
      : createSecureContext({ key: read(`${certificate}.key`), cert: read(`${certificate}.crt`) });
  const server: Server = createServer((socket) => {
    socket.on('error', () => {});
    // The first eight bytes only ask whether the line may be encrypted.
    socket.once('data', () => {
      if (secureContext === undefined) {
        talk(socket);
        socket.write('N');
        return;
      }
      socket.write('S');
      talk(new TLSSocket(socket, { isServer: true, secureContext }));
    });
  });
  await new Promise<void>((ready) => {
    server.listen(0, '127.0.0.1', ready);
  });
  return {
    address: `postgresql://recovery@localhost:${String((server.address() as AddressInfo).port)}/x`,
    told: () => Buffer.concat(heard).includes(PASSWORD),
    close: async () => {
      await new Promise((closed) => {
        server.close(closed);
      });
    },
  };
}

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'owner-recovery-line-'));
  authority('ours', ['localhost', 'other.example.test']);
  authority('theirs', ['localhost']);
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

it.each([
  ['a server with no TLS', undefined, false],
  ['a certificate somebody else signed', 'theirs-localhost', false],
  ['our authority, for another name', 'ours-other.example.test', false],
  ['the address’s own name, proved by the installed certificate', 'ours-localhost', true],
] as const)(
  '%s: told the password only when it proves its name',
  async (_who, certificate, told) => {
    const server = await listening(certificate);
    try {
      await expect(openRecovery(server.address, PASSWORD, read('ours.crt'))).rejects.toThrow();
      expect(server.told()).toBe(told);
      if (!told) return;
      // The same server, and no certificate installed: it is not even spoken to.
      await expect(openRecovery(server.address, PASSWORD)).rejects.toThrow('no certificate');
    } finally {
      await server.close();
    }
  },
);

/** What `otool -L` prints for a file that loads `paths`. */
const listed = (...paths: readonly string[]) =>
  ['/x/node:', ...paths.map((path) => `\t${path} (compatibility version 1.0.0)`), ''].join('\n');

it('a Node that loads anything but the system’s own libraries is not one to install', () => {
  const own = ['/usr/lib/libSystem.B.dylib', '/System/Library/Frameworks/Security.framework/S'];
  expect(foreignLibraries(listed(...own))).toEqual([]);
  const others = ['/opt/homebrew/lib/libuv.1.dylib', '@rpath/libnode.dylib', '/usr/lib/../x.dylib'];
  expect(foreignLibraries(listed(...own, ...others))).toEqual(others);
});

it('the set-up sends nothing to an address off a loopback that does not ask for TLS once', () => {
  for (const address of [FAR, `${FAR}?sslmode=disable`, `${FAR}?sslmode=require&sslmode=disable`]) {
    expect(asksForTls(address), address).toBe(false);
  }
  expect(asksForTls(`${FAR}?sslmode=require`)).toBe(true);
  expect(asksForTls('postgresql://postgres@127.0.0.1:5432/x')).toBe(true);
});
