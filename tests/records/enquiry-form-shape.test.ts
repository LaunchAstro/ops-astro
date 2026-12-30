// SPDX-License-Identifier: AGPL-3.0-only
//
// What a form made in the app may hold (#4204), with no database: which website, policy link and
// contact is taken, which questions, and that no form command is an agent's.

import { expect, it } from 'vitest';
import { AGENT_OPERATIONS } from '../../packages/core-commands/src/commands/agent-operations.ts';
import { CREDENTIAL_REACH } from '../../packages/core-commands/src/commands/credential-envelope.ts';
import {
  isContact,
  isPolicyUrl,
  isWebsite,
  readDraft,
} from '../../packages/core-commands/src/commands/enquiry-form-shape.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/index.ts';
import { WHOLE_FORM } from '../acceptance/form-recipes.ts';

it.each([
  ['https://www.example.com', true],
  ['https://example.com:8443', true],
  ['https://xn--bcher-kva.example', true],
  ['http://example.com', false],
  ['https://example.com/', false],
  ['https://example.com/contact', false],
  ['https://example.com:443', false],
  ['https://example.com:99999', false],
  ['https://Example.com', false],
  ['https://*.example.com', false],
  ['https://user@example.com', false],
  ['https://localhost', false],
  ['https://10.0.0.1', false],
  ['*', false],
  ['any', false],
  ['null', false],
  ['', false],
])('the website %s: %s', (value, taken) => {
  expect(isWebsite(value)).toBe(taken);
});

it.each([
  ['https://studio.example/privacy?a=b#c', true],
  ['http://studio.example/privacy', false],
  ['javascript:alert(1)', false],
  [' https://studio.example', false],
  ['https://user:word@example.com', false],
  ['https://studio.example/"onclick="x', false],
  ['//studio.example', false],
])('the policy link %s: %s', (value, taken) => {
  expect(isPolicyUrl(value)).toBe(taken);
});

it.each([
  ['hello@example.com', true],
  ['+61 7 5550 1234', true],
  ['(09) 0000 0000', true],
  ['12345', false],
  ['call us', false],
  ['javascript:alert(1)@example.com', false],
  ['hello@studio', false],
])('the contact %s: %s', (value, taken) => {
  expect(isContact(value)).toBe(taken);
});

const [choice] = WHOLE_FORM.questions;
const short = (key: string) => ({ ...choice, key, kind: 'short', choices: [] });
it.each([
  ['eleven questions', Array.from({ length: 11 }, (_, at) => short(`q${String(at)}`)), ''],
  ['one key twice', [short('q'), short('q')], ''],
  ['a fixed question’s key', [short('email')], '.0.key'],
  ['a list of one', [{ ...choice, choices: ['Only'] }], '.0.choices'],
  ['one choice twice', [{ ...choice, choices: ['Same', 'Same'] }], '.0.choices'],
  ['choices on a text', [{ ...short('q'), choices: ['a', 'b'] }], '.0.choices'],
  ['no label', [{ ...short('q'), label: ' ' }], '.0.label'],
])('refuses %s, naming where', (_, questions, at) => {
  expect(readDraft({ ...WHOLE_FORM, questions })).toMatchObject({
    ok: false,
    fields: [`draft.questions${at}`],
  });
});

it('takes ten questions, and refuses an unknown part without repeating it', () => {
  const ten = Array.from({ length: 10 }, (_, at) => short(`q${String(at)}`));
  expect(readDraft({ ...WHOLE_FORM, questions: ten }).ok).toBe(true);
  const odd = readDraft({ ...WHOLE_FORM, PLANTED: true });
  expect(odd).toMatchObject({ ok: false, fields: ['draft'] });
  expect(JSON.stringify(odd)).not.toContain('PLANTED');
  const none: { readonly draft?: unknown } = {};
  expect(readDraft(none.draft)).toMatchObject({ ok: false, fields: ['draft'] });
});

it('no form command is an agent’s, by its delegation or its credential', () => {
  const rows = COMMAND_SURFACE.filter((row) => row.name.startsWith('form.'));
  expect(rows).toHaveLength(7);
  for (const row of rows) {
    expect([row.collection, row.authorisedOn, row.agent], row.name).toStrictEqual([
      'settings',
      'business',
      'never',
    ]);
    expect(row.action, row.name).toBe(row.kind === 'read' ? 'read' : 'manage');
    expect(AGENT_OPERATIONS.has(row.name), row.name).toBe(false);
    expect(CREDENTIAL_REACH.has(row.name), row.name).toBe(false);
  }
});
