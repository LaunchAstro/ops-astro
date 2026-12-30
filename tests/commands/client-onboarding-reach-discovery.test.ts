// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { COMMAND_SURFACE, EXTERNAL_WRITES } from '../../packages/core-wire/src/index.ts';
import { buildCatalogue, reachableBy } from '../../packages/core-wire/src/catalogue.ts';

const CLIENT_WRITES = [
  'session.end',
  'inbox.seen',
  'preference.save',
  'preference.dismiss_tip',
  'questionnaire.answer',
  'questionnaire.submit',
  'reference.upload_start',
  'reference.upload_parts',
  'reference.upload_complete',
  'reference.annotate',
  'reference.remove',
  'client.set_ai_permission',
  'voice_review.verdict',
  'voice_review.feedback',
  'voice_review.request_refinement',
  'voice_review.finish',
];

it('external writes retain the seven existing commands and admit only the onboarding additions', () => {
  expect([...EXTERNAL_WRITES].toSorted()).toEqual([...CLIENT_WRITES, 'task.comment'].toSorted());
  expect(COMMAND_SURFACE.find((row) => String(row.name) === 'reference.sign_read')?.kind).toBe(
    'read',
  );
});

it('discovery for the two party-scoped questionnaire grants lists the exact client writes', () => {
  const clientId = randomUUID();
  const available = reachableBy(buildCatalogue([]), {
    kind: 'person',
    member: false,
    grants: ['questionnaire:read', 'questionnaire:write'].map((key) => ({
      key,
      scope: { kind: 'party', id: clientId },
    })),
  }).map((row) => row.command);
  const writes = COMMAND_SURFACE.filter(
    (row) => row.kind !== 'read' && available.includes(row.name),
  );
  expect(writes.map((row) => row.name).toSorted()).toEqual([...CLIENT_WRITES].toSorted());
  expect(available).toContain('questionnaire.get');
  expect(available).toContain('voice_pack.get');
  expect(available.filter((name) => name.startsWith('reference.')).toSorted()).toEqual([
    'reference.annotate',
    'reference.list',
    'reference.remove',
    'reference.sign_read',
    'reference.upload_complete',
    'reference.upload_parts',
    'reference.upload_start',
  ]);
  expect(available).not.toContain('voice_review.create');
});

it.each([{ keys: [] }, { keys: ['task:read'] }])(
  'does not offer onboarding reads without a questionnaire grant: $keys',
  ({ keys }) => {
    const available = reachableBy(buildCatalogue([]), {
      kind: 'person',
      member: false,
      grants: keys.map((key) => ({ key, scope: { kind: 'party', id: randomUUID() } })),
    }).map((row) => row.command);
    expect(available).not.toContain('questionnaire.get');
    expect(available).not.toContain('reference.list');
    expect(available).not.toContain('reference.sign_read');
  },
);
