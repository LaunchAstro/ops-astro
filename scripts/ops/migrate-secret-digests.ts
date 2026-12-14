// SPDX-License-Identifier: AGPL-3.0-only
import {
  ACTIVE_KEY_VARIABLE,
  KEYRING_VARIABLE,
  KEY_FILE_VARIABLE,
  parseCredentialKeys,
} from '../../packages/core-records/src/authority/credential-keys.ts';
import { readEnvFile } from '../../packages/core-records/src/env-file.ts';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { migrateSecretDigests, secretDigestCutoff } from './secret-digest-migration.ts';

async function main(): Promise<void> {
  if (process.argv.length !== 2) throw new Error('arguments are not accepted');
  const cutoff = secretDigestCutoff(process.env['SECRET_DIGEST_CUTOFF']);
  const url = process.env['DATABASE_ADMIN_URL'];
  if (!url) throw new Error('admin URL required');
  let settings: Readonly<Record<string, string | undefined>> = process.env;
  if (settings[ACTIVE_KEY_VARIABLE] === undefined && settings[KEYRING_VARIABLE] === undefined) {
    const file = settings[KEY_FILE_VARIABLE];
    if (!file) throw new Error('explicit keys required');
    settings = readEnvFile(file, { required: true });
  }
  const keys = parseCredentialKeys(settings[ACTIVE_KEY_VARIABLE], settings[KEYRING_VARIABLE]);
  if (!keys.ok) throw new Error('keys refused');
  const admin = connectAsAdmin(url, { source: 'migration' });
  try {
    console.log(JSON.stringify(await migrateSecretDigests(admin, keys, cutoff)));
  } finally {
    await admin.close();
  }
}

try {
  await main();
} catch {
  console.error(
    'secret-digest-migration: refused; check the approved cutoff, deployment keyring and offline owner access. No details are logged.',
  );
  process.exitCode = 1;
}
