// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access speaks in four levels: No access, View, Edit and Full
// access, each a name for a set of the grants the server already has.
//
// What these prove: every grantable permission offers exactly the levels of
// the design's table, each a different, non-empty set; a held set equal to a
// level reads as that level, and any other set reads as Custom, never
// rounded; the members list, a person's policies and what they may do now
// all speak in those levels, a Custom one with Details listing exactly the
// actions held; and no main text is a raw code.

import { afterEach, describe, expect, it } from 'vitest';
import { GRANTABLE_KEYS } from '../../packages/core-wire/src/index.ts';
import {
  levelOf,
  levelSummary,
  moneyLevels,
  offered,
} from '../../apps/web/src/screens/access/levels.ts';
import { AREAS } from '../../apps/web/src/screens/access/words.ts';
import {
  ACME,
  ADA,
  BOLT,
  MIA,
  RAW_CODE,
  access,
  json,
  mainText,
  open,
  openPerson,
  pageOf,
  rowOf,
  server,
  unmountAll,
} from './access-screen-world.tsx';

afterEach(unmountAll);

const codesIn = (root: Element | null | undefined) =>
  [...(root?.querySelectorAll('[data-code]') ?? [])].map((code) => code.textContent);

/** The design's table: each permission's View, Edit and Full access sets, blank where not offered. */
const TABLE: Readonly<Record<string, readonly [string, string, string]>> = {
  task: ['read comment', 'read comment write', 'read comment write assign share decide manage'],
  tag: ['', 'write', 'write manage'],
  review: ['read comment', 'read comment write', 'read comment write share decide manage'],
  proposal: ['comment', 'comment write', 'comment write decide'],
  time: ['', 'write', ''],
  record: ['', 'write', 'write share decide manage'],
  questionnaire: ['read', '', 'read manage'],
  privacy: ['', '', 'manage'],
  meeting: ['', 'write', ''],
  form: ['', 'write', 'write share decide'],
  report: ['read', 'read write', 'read write share'],
  docs: ['read', 'read write', 'read write decide'],
  library: ['', 'write', ''],
  export: ['read', '', ''],
  billing: ['', 'write', 'write decide manage'],
  finance: ['read', '', ''],
  offer: ['', '', 'share decide'],
  spend: ['', '', 'decide'],
  mandate: ['', '', 'manage'],
  access: ['', '', 'share manage'],
  person: ['read', '', ''],
  session: ['read', '', ''],
  preset: ['', '', 'manage'],
  settings: ['read', 'read write', 'read write decide manage'],
  operations: ['read', '', 'read manage'],
  custody: ['', '', 'manage'],
  connection: ['read', 'read write', ''],
  agent: ['', '', 'assign'],
  automation: ['', '', 'decide manage'],
  run: ['', 'write', ''],
  skill: ['read', 'read write', 'read write decide manage'],
  experiment: ['', 'write', 'write decide'],
  gate: ['', '', 'decide'],
  conversation: ['read', 'read write', ''],
  chat: ['comment', '', 'comment manage'],
  inbox: ['', 'write', ''],
};

const at = (kind: 'business' | 'party' | 'record', id: string | null) => ({ kind, id });

const sorted = (actions: readonly string[] | undefined): string =>
  (actions ?? []).toSorted().join(' ');

describe('Settings ▸ Access levels', () => {
  it('offers exactly the levels of the design table for every grantable permission', () => {
    const collections = [...new Set(GRANTABLE_KEYS.map((key) => key.split(':')[0] ?? ''))];
    expect(collections.toSorted()).toEqual(Object.keys(TABLE).toSorted());
    for (const collection of collections) {
      const levels = offered(collection);
      const row = TABLE[collection] ?? ['', '', ''];
      expect(
        [sorted(levels.get('view')), sorted(levels.get('edit')), sorted(levels.get('full'))],
        collection,
      ).toEqual(row.map((set) => sorted(set === '' ? [] : set.split(' '))));
    }
  });

  it('reads a held set equal to a level as that level, and any other set as Custom', () => {
    expect(levelOf('task', [])).toBe('none');
    expect(levelOf('task', ['read', 'comment'])).toBe('view');
    expect(levelOf('task', ['read', 'comment', 'write'])).toBe('edit');
    expect(levelOf('task', ['read'])).toBe('custom');
    expect(levelOf('task', ['read', 'comment', 'write', 'assign'])).toBe('custom');
    expect(levelOf('access', ['share'])).toBe('custom');
    expect(levelOf('access', ['share', 'manage'])).toBe('full');
  });
});

describe('Settings ▸ Access levels for money and for the brand questionnaire', () => {
  it('marks exactly the money levels, and no other level, as needing the second factor', () => {
    const MONEY: Readonly<Record<string, readonly string[]>> = {
      billing: ['edit', 'full'],
      offer: ['full'],
      spend: ['full'],
      mandate: ['full'],
    };
    for (const collection of Object.keys(TABLE))
      expect(moneyLevels(collection), collection).toEqual(MONEY[collection] ?? []);
  });

  it("says on the brand questionnaire row that Full access also moves a client's answers on", () => {
    const line = AREAS.flatMap((area) => area.permissions).find(
      (each) => each.collection === 'questionnaire',
    )?.line;
    expect(line).toContain('Full access also moves them to a later questionnaire');
  });

  it('sums a person up per permission, Custom where places differ', () => {
    expect(levelSummary([])).toBe('No access');
    expect(
      levelSummary([
        { collection: 'task', action: 'read', scope: at('party', ACME.clientId) },
        { collection: 'task', action: 'comment', scope: at('party', ACME.clientId) },
        { collection: 'task', action: 'read', scope: at('party', BOLT.clientId) },
      ]),
    ).toBe('Tasks: Custom');
  });
});

const WHOLE = { kind: 'business', id: null };
const grantOf = (key: string, scope: unknown, id: string) => {
  const [collection, action] = key.split(':');
  return { grantId: id, collection, action, scope };
};
const previewOf = (key: string, scope: unknown, stepUp = false) => {
  const [collection, action] = key.split(':');
  return { collection, action, scope, stepUp };
};
const STAFF = ['task:read', 'task:write', 'time:write', 'task:comment', 'person:read', 'docs:read'];

/** Mia on the staff set, business-wide, and Tasks Read alone on Acme. */
const MIA_LEVELS = {
  ...MIA,
  grants: [
    ...STAFF.map((key, n) => grantOf(key, WHOLE, `g-staff-${String(n)}`)),
    grantOf('task:read', { kind: 'party', id: ACME.clientId }, 'g-acme-read'),
  ],
  permissions: [
    ...STAFF.map((key) => previewOf(key, WHOLE)),
    previewOf('task:read', { kind: 'party', id: ACME.clientId }),
  ],
};

describe('Settings ▸ Access speaks in levels on every screen', () => {
  it('sums up the members list in levels', async () => {
    const view = await open(server([json(access([ADA, MIA_LEVELS]))]).fetch);
    expect(rowOf(view, ADA.personId)).toContain('Access: Custom');
    expect(rowOf(view, MIA.personId)).toContain('Tasks: Custom');
    expect(rowOf(view, MIA.personId)).toContain('Time: Edit');
    expect(rowOf(view, MIA.personId)).toContain('+1 more');
    expect(mainText(view, '[data-access="members"]')).not.toMatch(RAW_CODE);
  });

  it("gives each policy's permissions as levels, Custom with Details listing what is held", async () => {
    const view = await open(server([json(access([ADA, MIA_LEVELS]))]).fetch);
    await openPerson(view, MIA.personId);
    const whole = view.find('[data-policy="business"]')?.textContent ?? '';
    expect(whole).toContain('Tasks: Edit');
    expect(whole).toContain('Time: Edit');
    expect(whole).toContain('People: View');
    expect(whole).toContain('Docs: View');
    const onAcme = view.find('[data-policy^="clients"]');
    expect(onAcme?.textContent).toContain('Tasks: Custom');
    expect(onAcme?.querySelector('[data-custom-details] summary')?.textContent).toBe('Details');
    expect(onAcme?.querySelector('[data-custom-details] [data-actions]')?.textContent).toBe('Read');
  });

  it("keeps a Custom line's small codes inside its Details, beside the actions they name", async () => {
    const view = await open(server([json(access([ADA, MIA_LEVELS]))]).fetch);
    await openPerson(view, MIA.personId);
    const onAcme = view.find('[data-policy^="clients"]');
    expect(codesIn(onAcme?.querySelector('[data-custom-details]'))).toEqual(['task:read']);
    expect(codesIn(onAcme), 'no Custom code outside its Details').toEqual(['task:read']);
  });
});

describe('Settings ▸ Access levels on records and the money step-up', () => {
  it("gives a record policy's permissions as levels too", async () => {
    const onRecord = {
      ...MIA,
      grants: [grantOf('docs:read', { kind: 'record', id: 'r-1' }, 'g-rec')],
      permissions: [],
    };
    const view = await open(server([json(access([ADA, onRecord]))]).fetch);
    await openPerson(view, MIA.personId);
    expect(view.find('[data-policy="record r-1"]')?.textContent).toContain('Docs: View');
  });

  it("marks a money line on what they may do now only where the server's preview asks the step-up", async () => {
    const offers = {
      ...MIA,
      grants: [],
      permissions: [
        previewOf('offer:share', WHOLE),
        previewOf('offer:decide', { kind: 'party', id: ACME.clientId }, true),
      ],
    };
    const view = await open(server([json(access([ADA, offers]))]).fetch);
    await openPerson(view, MIA.personId);
    const places = view.all('[data-access="may-do"] > li').map((each) => each.textContent ?? '');
    expect(places[0]).toContain('Offers and quotes: Custom');
    expect(places[0]).not.toContain('second factor');
    expect(places[1]).toContain(
      'Offers and quotes: Custom, needs a second factor in the last hour',
    );
  });

  it('says what they may do now in the same levels, per place', async () => {
    const view = await open(server([json(access([ADA, MIA_LEVELS]))]).fetch);
    const page = await pageOf(view, MIA.personId);
    expect(page).toContain('Tasks: Edit');
    const places = view.all('[data-access="may-do"] > li').map((each) => each.textContent ?? '');
    expect(places[1]).toContain('Tasks: Custom');
    expect(mainText(view, '[data-access="person"]')).not.toMatch(RAW_CODE);
  });
});
