// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { withMediaStore, withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import {
  asLogin,
  c,
  codeOf,
  enrol,
  invitedLogin,
  noDatabase,
  placed,
  signedIn,
  useClientLoginWorld,
  w,
} from '../access/c39-c-world.ts';
import {
  QUOTAS,
  createQuotaGate,
  withQuotaScope,
  type MediaUploadLimits,
} from '../../packages/core-records/src/identity/quota.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { grantTo, type Member } from '../commands/fixture.ts';
import { PASS_SCAN, send, startBody } from './client-references-world.ts';

useClientLoginWorld();
const test = it.skipIf(noDatabase);

async function clientWithLogin() {
  const at = await placed();
  const { invitationId, token } = await invitedLogin(at);
  expect((await enrol(token)).status).toBe(200);
  const login = await signedIn(invitationId, at.business);
  const command = (name: string, body: Readonly<Record<string, unknown>>) =>
    withMediaStore(MEDIA_STORE, () => asLogin(login, at.business, name, body));
  return { ...at, login, command };
}

test('an enrolled client uploads, resumes, annotates and completes its own reference', async () => {
  const at = await clientWithLogin();
  const opened = await at.command('reference.upload_start', startBody(at.clientId));
  expect(codeOf(opened)).toBe('applied');
  if ('refused' in opened) throw new Error('Client upload refused');
  const referenceId = String(opened.detail['referenceId']);
  expect(opened.detail['status']).toBe('pending');
  const resumed = await at.command('reference.upload_parts', { referenceId });
  expect(codeOf(resumed)).toBe('applied');
  if ('refused' in resumed) throw new Error('Client resume refused');
  expect(resumed.detail['held']).toEqual([]);
  send({ parts: resumed.detail['signed'] });
  const annotated = await at.command('reference.annotate', {
    referenceId,
    field: 'likes',
    value: 'The made-up layout',
  });
  expect(codeOf(annotated)).toBe('applied');
  const completed = await withReferenceScanner(PASS_SCAN, () =>
    at.command('reference.upload_complete', { referenceId }),
  );
  expect(codeOf(completed)).toBe('applied');
  if ('refused' in completed) throw new Error('Client completion refused');
  expect(completed.detail['status']).toBe('ready');
});

test('an enrolled client and a teammate at the same client are each held to their own limit', async () => {
  const at = await clientWithLogin();
  const teammate = c.admin;
  await w.db.app.withBusiness(at.business, (tx) =>
    grantTo(tx, teammate, 'write', { kind: 'party', id: at.clientId }, false, 'questionnaire'),
  );
  const mediaUploads = { ...(QUOTAS.mediaUploads as MediaUploadLimits), actor: 1000, person: 1 };
  const gate = createQuotaGate({ limits: { ...QUOTAS, mediaUploads } });
  const starts = async (who: Member) =>
    await withQuotaScope(gate, () =>
      withMediaStore(MEDIA_STORE, () =>
        asLogin(who, at.business, 'reference.upload_start', startBody(at.clientId)),
      ),
    );
  expect(codeOf(await starts(at.login))).toBe('applied');
  const refused = await starts(at.login);
  expect(refused).toMatchObject({ code: 'QUOTA_EXCEEDED', names: ['mediaUploads', 'person'] });
  expect(codeOf(await starts(teammate))).toBe('applied');
  expect(await starts(teammate)).toMatchObject({
    code: 'QUOTA_EXCEEDED',
    names: ['mediaUploads', 'person'],
  });
});

const referenceCalls = (clientId: string, referenceId: string) =>
  [
    ['reference.upload_start', startBody(clientId)],
    ['reference.upload_parts', { referenceId }],
    ['reference.upload_complete', { referenceId }],
    ['reference.annotate', { referenceId, field: 'likes', value: 'Must not be saved' }],
  ] as const;

test('an enrolled client cannot upload to another client or act on its reference', async () => {
  const at = await clientWithLogin();
  const other = await clientWithLogin();
  const opened = await other.command('reference.upload_start', startBody(other.clientId));
  expect(codeOf(opened)).toBe('applied');
  if ('refused' in opened) throw new Error('Other client upload refused');
  const referenceId = String(opened.detail['referenceId']);
  const before = MEDIA_STORE.calls.length;
  const denied = await Promise.all(
    referenceCalls(other.clientId, referenceId).map(([name, body]) => at.command(name, body)),
  );
  expect(denied.map((answer) => codeOf(answer))).toEqual([
    'SCOPE_NOT_GRANTED',
    'SCOPE_NOT_GRANTED',
    'SCOPE_NOT_GRANTED',
    'SCOPE_NOT_GRANTED',
  ]);
  expect(JSON.stringify(denied)).not.toContain(referenceId);
  expect(JSON.stringify(denied)).not.toContain('X-Amz');
  expect(MEDIA_STORE.calls.length).toBe(before);
});

test('without its questionnaire write grant an enrolled client cannot upload or change its reference', async () => {
  const at = await clientWithLogin();
  const body = startBody(at.clientId);
  const opened = await at.command('reference.upload_start', body);
  expect(codeOf(opened)).toBe('applied');
  if ('refused' in opened) throw new Error('Client upload refused');
  const referenceId = String(opened.detail['referenceId']);
  const [grant] = await w.db.admin.execute<{ id: string }>(
    `select id from grants where business_id = $1 and subject_id = $2
      and collection = 'questionnaire' and action = 'write'
      and scope_kind = 'party' and scope_id = $3 and revoked_at is null`,
    [at.business, at.login.personId, at.clientId],
  );
  if (grant === undefined) throw new Error('Client write grant missing');
  expect(codeOf(await asLogin(c.admin, at.business, 'access.revoke', { grantId: grant.id }))).toBe(
    'applied',
  );
  const before = MEDIA_STORE.calls.length;
  const denied = await Promise.all(
    referenceCalls(at.clientId, referenceId).map(([name, request]) => at.command(name, request)),
  );
  expect(denied.map((answer) => codeOf(answer))).toEqual([
    'SCOPE_NOT_GRANTED',
    'SCOPE_NOT_GRANTED',
    'SCOPE_NOT_GRANTED',
    'SCOPE_NOT_GRANTED',
  ]);
  const replay = await at.command('reference.upload_start', body);
  expect(codeOf(replay)).toBe('SCOPE_NOT_GRANTED');
  expect(JSON.stringify([...denied, replay])).not.toContain('X-Amz');
  expect(MEDIA_STORE.calls.length).toBe(before);
});
