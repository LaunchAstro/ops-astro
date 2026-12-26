// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate as it would be deployed: the one file
// `scripts/build-media-gate.mjs` makes, built into a folder of its own, with
// the environment it would find, the hosted provider's keys planted beside its
// six settings.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Secrets } from './media-gate-world.ts';
import { BUCKET, KEY_ID } from './object-store-server.ts';

const ROOT = resolve(import.meta.dirname, '../..');

/** What the hosted runtime puts beside the gate's own settings, and the gate never asks for. */
export const PLANTED: Readonly<Record<string, string>> = {
  SUPABASE_SERVICE_ROLE_KEY: 'planted-service-role-key',
  SUPABASE_SECRET_KEYS: 'planted-secret-keys',
  SUPABASE_DB_URL: 'planted-database-address',
  AUTH_ADMIN_SECRET: 'planted-auth-admin-secret',
};

export const environmentOf = (
  secrets: Secrets,
  origin: string,
): Readonly<Record<string, string>> => ({
  ...PLANTED,
  MEDIA_R2_KEY_ID: KEY_ID,
  MEDIA_R2_SECRET: secrets.store,
  MEDIA_R2_ORIGIN: origin,
  MEDIA_R2_BUCKET: BUCKET,
  MEDIA_GATE_API_SECRET: secrets.api,
  MEDIA_GATE_SCANNER_SECRET: secrets.scanner,
});

export interface BuiltGate {
  readonly folder: string;
  readonly file: string;
  readonly code: string;
  readonly config: string;
  remove(): void;
}

export function buildGate(): BuiltGate {
  const folder = mkdtempSync(join(tmpdir(), 'media-gate-'));
  try {
    execFileSync(process.execPath, ['scripts/build-media-gate.mjs', folder], {
      cwd: ROOT,
      stdio: 'pipe',
    });
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  const file = join(folder, 'supabase/functions/media-gate/index.js');
  return {
    folder,
    file,
    code: readFileSync(file, 'utf8'),
    config: readFileSync(join(folder, 'supabase/config.toml'), 'utf8'),
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}

export interface Certificate {
  readonly ca: string;
  readonly caFile: string;
  readonly key: string;
  readonly cert: string;
}

function make(...args: string[]): void {
  const curve = 'ec_paramgen_curve:prime256v1';
  const common = ['req', '-x509', '-newkey', 'ec', '-pkeyopt', curve, '-nodes', '-days', '2'];
  execFileSync('openssl', [...common, ...args], { stdio: 'pipe' });
}

/** A certificate for `name`, signed by a made-up authority, both written under `folder`. */
export function certificateFor(name: string, folder: string): Certificate {
  const at = (file: string): string => join(folder, file);
  make('-subj', '/CN=made-up authority', '-keyout', at('ca.key'), '-out', at('ca.pem'));
  const leaf = [`subjectAltName=DNS:${name}`, 'basicConstraints=critical,CA:FALSE'];
  const authority = ['-CA', at('ca.pem'), '-CAkey', at('ca.key')];
  const extensions = leaf.flatMap((extension) => ['-addext', extension]);
  const files = ['-keyout', at('store.key'), '-out', at('store.pem')];
  make('-subj', `/CN=${name}`, ...authority, ...extensions, ...files);
  const read = (file: string): string => readFileSync(at(file), 'utf8');
  return {
    ca: read('ca.pem'),
    caFile: at('ca.pem'),
    key: read('store.key'),
    cert: read('store.pem'),
  };
}
