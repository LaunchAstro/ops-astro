// SPDX-License-Identifier: AGPL-3.0-only
import { openObjectWorld, storeEntry } from '../custody/object-store-fake.ts';
import { xml } from '../custody/object-store-server.ts';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { mediaStoreSettings, startMediaStore } from '../../apps/api/media-store.ts';

it('leaves uploads off without an explicit readback switch', () => {
  expect(mediaStoreSettings({})).toEqual({ kind: 'off' });
  expect(mediaStoreSettings({ MEDIA_STORE: 'off' })).toEqual({ kind: 'off' });
});
it.each(['on', 'ON', 'true', '', 'unknown'])('refuses the switch value %j at startup', (value) => {
  expect(mediaStoreSettings({ MEDIA_STORE: value })).toMatchObject({ kind: 'invalid' });
});
it('requires a credential reference, file path and listed destinations for readback', () => {
  const configured = {
    MEDIA_STORE: 'readback',
    MEDIA_STORE_CREDENTIAL: 'media_store',
    MEDIA_STORE_CREDENTIALS_FILE: '/synthetic/credentials.json',
    MEDIA_STORE_DESTINATIONS: JSON.stringify([
      { key: 'media_store', origin: 'https://storage.invalid', post: false },
    ]),
  };
  expect(mediaStoreSettings(configured)).toMatchObject({ kind: 'readback', ref: 'media_store' });
  for (const missing of [
    'MEDIA_STORE_CREDENTIAL',
    'MEDIA_STORE_CREDENTIALS_FILE',
    'MEDIA_STORE_DESTINATIONS',
  ]) {
    const partial: NodeJS.ProcessEnv = { ...configured };
    delete partial[missing];
    expect(mediaStoreSettings(partial)).toMatchObject({ kind: 'invalid' });
  }
});

let world: import('../custody/object-store-fake.ts').ObjectWorld;
beforeAll(async () => {
  world = await openObjectWorld({ lifecycleDays: 7 });
});
afterAll(async () => {
  await world.close();
});
const settings = () => ({
  kind: 'readback' as const,
  ref: 'media_store',
  custody: {
    credentialsFile: world.writeCredentials([storeEntry('media_store', world.secret)]),
    destinations: [{ key: 'media_store', origin: world.origin, post: false as const }],
  },
});

it('checks the real binding before exposing only the readback port', async () => {
  const config = settings();
  expect(JSON.stringify(config).includes(world.secret)).toBe(false);
  const started = await startMediaStore(config);
  try {
    expect(Object.keys(started).toSorted()).toEqual(['readBack', 'stop']);
    expect(await started.readBack()).toEqual({
      bucket: 'review-media',
      location: 'oc',
      abortDays: 7,
    });
  } finally {
    await started.stop();
  }
});

it.each([
  undefined,
  '<Rule><Status>Disabled</Status><AbortIncompleteMultipartUpload><DaysAfterInitiation>7</DaysAfterInitiation></AbortIncompleteMultipartUpload></Rule>',
  '<Rule><Status>Enabled</Status><Filter><Prefix>other/</Prefix></Filter><AbortIncompleteMultipartUpload><DaysAfterInitiation>7</DaysAfterInitiation></AbortIncompleteMultipartUpload></Rule>',
  '<Rule><Status>Enabled</Status><Filter><Tag><Key>one</Key><Value>only</Value></Tag></Filter><AbortIncompleteMultipartUpload><DaysAfterInitiation>7</DaysAfterInitiation></AbortIncompleteMultipartUpload></Rule>',
  '<Rule><Status>Enabled</Status><AbortIncompleteMultipartUpload><DaysAfterInitiation>8</DaysAfterInitiation></AbortIncompleteMultipartUpload></Rule>',
])('refuses a lifecycle that does not cover every upload within seven days (%s)', async (rule) => {
  const original = world.lifecycle;
  world.lifecycle = rule === undefined ? undefined : xml('LifecycleConfiguration', rule);
  try {
    await expect(startMediaStore(settings())).rejects.toThrow('enabled unfiltered abort rule');
  } finally {
    world.lifecycle = original;
  }
});
it('refuses a reference that custody cannot resolve as a storage binding', async () => {
  await expect(startMediaStore({ ...settings(), ref: 'unbound' })).rejects.toThrow(
    'storage binding',
  );
});
