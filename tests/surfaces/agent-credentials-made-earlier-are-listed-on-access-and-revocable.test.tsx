// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's agent credentials (#1837): the section lists the live
// credentials `credential.list` answers, so one made earlier, before this page
// was opened, can be revoked here. Each row shows its purpose and expiry, and
// for a holder of `access:manage` whose it is, with Revoke credential.
// Revoking one sends `credential.revoke` by its id and reads the list again,
// as does making one. A holder of `access:manage` without `credential:write`
// sees the list and revokes from it, with no Make agent credential; a session
// holding neither key sees no section. No secret is in the list. The world is
// `access-screen-world.tsx`'s.

import { afterEach, describe, expect, it } from 'vitest';
import {
  ADA,
  MANAGE_ONLY,
  SHARE_ONLY,
  access,
  json,
  open,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import { settle } from './mount.tsx';

afterEach(unmountAll);

const ISSUER = [
  ...MANAGE_ONLY,
  { collection: 'credential', action: 'write' },
  { collection: 'task', action: 'read' },
  { collection: 'task', action: 'write' },
];
const TASK_ONLY = [
  { collection: 'task', action: 'read' },
  { collection: 'task', action: 'write' },
];
const ADAS = {
  credentialId: 'cred-earlier',
  purpose: 'The laptop CLI, made last week',
  scope: TASK_ONLY,
  issuedAt: '2026-11-29T00:00:00.000Z',
  expiresAt: '2026-12-29T00:00:00.000Z',
  person: { personId: ADA.personId, name: ADA.name },
};
const NOAHS = {
  ...ADAS,
  credentialId: 'cred-noah',
  purpose: 'Noah’s import script',
  person: { personId: 'p-noah', name: 'Noah North' },
};

const revokes = (api: ReturnType<typeof server>) =>
  api.commands().filter((call) => call.url.endsWith('/credential/revoke'));

describe('agent credentials made earlier, on Settings ▸ Access', () => {
  it('lists each live credential the server answers, with its purpose and expiry and Revoke credential', async () => {
    const api = server([json(access([ADA]))], undefined, ISSUER, [], () => [ADAS]);
    const view = await open(api.fetch);
    expect(api.credentialReads).toEqual(['/api/b/alpha/credential/list']);
    const row = view.find('[data-credential="cred-earlier"]');
    expect(row?.textContent).toContain('The laptop CLI, made last week');
    expect(row?.textContent).toContain(new Date(ADAS.expiresAt).toLocaleString());
    expect(view.find('[data-credential="cred-earlier"] [data-act="revoke"] button')).not.toBeNull();
  });

  it('names each one’s scope, so a read-only one is told apart from one that writes', async () => {
    const readOnly = {
      ...ADAS,
      credentialId: 'cred-read',
      scope: [{ collection: 'task', action: 'read' }],
    };
    const api = server([json(access([ADA]))], undefined, ISSUER, [], () => [ADAS, readOnly]);
    const view = await open(api.fetch);
    expect(view.find('[data-credential="cred-earlier"]')?.textContent).toContain(
      'task:read, task:write',
    );
    const row = view.find('[data-credential="cred-read"]')?.textContent;
    expect(row).toContain('task:read');
    expect(row).not.toContain('task:write');
  });

  it('names whose each one is when it is another person’s', async () => {
    const api = server([json(access([ADA]))], undefined, ISSUER, [], () => [ADAS, NOAHS]);
    const view = await open(api.fetch);
    expect(view.find('[data-credential="cred-noah"]')?.textContent).toContain('Noah North');
    expect(view.find('[data-credential="cred-earlier"]')?.textContent).not.toContain('Ada Alpha');
  });
});

describe('an agent credential revoked on Settings ▸ Access', () => {
  it('revokes one made earlier by its id, then reads the list again and it is gone', async () => {
    let live = [ADAS, NOAHS];
    const api = server(
      [json(access([ADA]))],
      () => {
        live = live.filter((one) => one.credentialId !== 'cred-noah');
        return json({ recordId: 'cred-noah', revision: 2 });
      },
      ISSUER,
      [],
      () => live,
    );
    const view = await open(api.fetch);
    await view.click('[data-credential="cred-noah"] [data-act="revoke"] button');
    await settle();
    await settle();
    expect(revokes(api)).toEqual([
      {
        url: '/api/b/alpha/credential/revoke',
        body: expect.objectContaining({ credentialId: 'cred-noah' }) as unknown,
      },
    ]);
    expect(api.credentialReads).toHaveLength(2);
    expect(view.find('[data-credential="cred-noah"]')).toBeNull();
    expect(view.find('[data-credential="cred-earlier"]')).not.toBeNull();
  });
});

describe('a credential made on Settings ▸ Access', () => {
  it('reads the list again after making one, so the new one is listed', async () => {
    let live: readonly unknown[] = [];
    const made = { ...ADAS, credentialId: 'cred-new', purpose: 'A new one' };
    const api = server(
      [json(access([ADA]))],
      () => {
        live = [made];
        return json({
          recordId: 'cred-new',
          revision: 1,
          detail: { credentialId: 'cred-new', expiresAt: made.expiresAt, credential: 'oaac_x' },
        });
      },
      ISSUER,
      [],
      () => live,
    );
    const view = await open(api.fetch);
    expect(view.find('[data-credential="cred-new"]')).toBeNull();
    await view.type('[data-access="credential"] [data-field="purpose"] input', 'A new one');
    await view.click('[data-access="credential"] [data-act="make"] button');
    await settle();
    await settle();
    expect(api.credentialReads).toHaveLength(2);
    expect(view.find('[data-credential="cred-new"]')?.textContent).toContain('A new one');
  });
});

describe('a holder of access:manage without credential:write, on Settings ▸ Access', () => {
  it('sees every listed credential with Revoke credential, revokes one, and has no Make agent credential', async () => {
    let live = [ADAS, NOAHS];
    const api = server(
      [json(access([ADA]))],
      () => {
        live = live.filter((one) => one.credentialId !== 'cred-noah');
        return json({ recordId: 'cred-noah', revision: 2 });
      },
      MANAGE_ONLY,
      [],
      () => live,
    );
    const view = await open(api.fetch);
    expect(api.credentialReads).toEqual(['/api/b/alpha/credential/list']);
    expect(view.find('[data-credential="cred-noah"]')?.textContent).toContain('Noah North');
    expect(view.find('[data-access="credential"] [data-act="make"]')).toBeNull();
    await view.click('[data-credential="cred-noah"] [data-act="revoke"] button');
    await settle();
    await settle();
    expect(revokes(api)).toHaveLength(1);
    expect(view.find('[data-credential="cred-noah"]')).toBeNull();
  });

  it('a session holding neither key sees no credential section and reads no list', async () => {
    const api = server([json(access([ADA]))], undefined, SHARE_ONLY, [], () => [ADAS]);
    const view = await open(api.fetch);
    expect(view.find('[data-access="credential"]')).toBeNull();
    expect(api.credentialReads).toEqual([]);
  });
});
