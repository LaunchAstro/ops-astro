// SPDX-License-Identifier: AGPL-3.0-only
//
// What the brand voice upgrade proofs add to `brand-voice-world.ts`: the two made-up releases
// registered in this process (the application under test runs in it), a client answered on the
// first release by its own client person, `questionnaire.upgrade` over the person route, a
// party-scoped `questionnaire:manage` grant, and one client's brand voice rows as a digest so a
// proof can say nothing of that client changed. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { Answer } from '../acceptance/world.ts';
import { as, harness, member, outcome } from '../authority/c32-clients-world.ts';
import { grantTo, WHOLE_BUSINESS } from '../commands/fixture.ts';
import { freshClient } from './client-record-world.ts';
import { answer, clientPerson, type ClientPerson } from './brand-voice-world.ts';
import { FIRST_ANSWERS, FIRST_VERSION } from './brand-voice-upgrade-releases.ts';

export { releaseFirst, releaseSecond } from './brand-voice-upgrade-releases.ts';

type Key = 'alpha' | 'bravo';

export interface AnsweredClient {
  readonly clientId: string;
  readonly person: ClientPerson;
  readonly key: Key;
}

/** A new client whose own client person gives `answers`, each naming the release `version`. */
export async function answeredClient(
  name: string,
  version: string,
  answers: Readonly<Record<string, unknown>>,
  key: Key = 'alpha',
): Promise<AnsweredClient> {
  const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const { id } = await freshClient(name, token, key);
  const person = await clientPerson(id, ['read', 'write'], key);
  for (const [code, value] of Object.entries(answers)) {
    // oxlint-disable-next-line no-await-in-loop -- one answer after another
    const saved = await answer(id, code, value, { token: person.token, key, version });
    expect(outcome(saved), `${name} ${code}`).toEqual({ status: 200, code: 'ok' });
  }
  return { clientId: id, person, key };
}

/** A client answered on the first made-up release, with a canary in its name answer. */
export const onFirstRelease = async (
  name: string,
  canary: string,
  key: Key = 'alpha',
): Promise<AnsweredClient> =>
  await answeredClient(
    name,
    FIRST_VERSION,
    {
      ...FIRST_ANSWERS,
      q_madeup_name: { main: `Made-up Joinery ${canary}`, followup: '', note: '' },
    },
    key,
  );

export interface UpgradeOptions {
  readonly token?: string;
  readonly key?: Key;
  readonly operationId?: string;
}

/** `questionnaire.upgrade` over the person route. */
export const upgrade = async (
  clientId: unknown,
  toVersion: unknown,
  options: UpgradeOptions = {},
): Promise<Answer> =>
  await as(
    '/questionnaire/upgrade',
    { operationId: options.operationId ?? randomUUID(), clientId, toVersion },
    options.token ?? harness.world.ada.token,
    options.key ?? 'alpha',
  );

/**
 * A `questionnaire:manage` grant for a member of the business, at one client only, or across
 * the business when no client is named.
 */
export async function grantManageAtClient(
  who: unknown,
  clientId: string | undefined,
  key: Key = 'alpha',
): Promise<void> {
  const businessId = key === 'alpha' ? harness.world.alpha : harness.world.bravo;
  const scope = clientId === undefined ? WHOLE_BUSINESS : { kind: 'party' as const, id: clientId };
  await harness.world.db.app.withBusiness(businessId, async (tx) => {
    await grantTo(tx, member(who), 'manage', scope, false, 'questionnaire');
  });
}

/**
 * One client's brand voice records, their links and their field changes, as one digest: a
 * refusal, or an upgrade of another client, leaves it unchanged.
 */
export async function clientVoiceRows(clientId: string): Promise<string> {
  const [row] = await harness.world.db.admin.execute<{ readonly digest: string }>(
    `select md5(coalesce(string_agg(t, '|' order by t), '')) as digest from (
       select l::text as t from public.record_links l
        where l.from_record_id = $1 and l.link_type = 'brand_voice'
       union all
       select r::text from public.records r
         join public.record_links l on l.to_record_id = r.id
        where l.from_record_id = $1 and l.link_type = 'brand_voice'
       union all
       select c::text from public.record_field_changes c
         join public.record_links l on l.to_record_id = c.record_id
        where l.from_record_id = $1 and l.link_type = 'brand_voice'
     ) rows`,
    [clientId],
  );
  return String(row?.digest);
}

/** The audit events one upgrade operation wrote, with their whole rows as text for a search. */
export async function upgradeAuditOf(
  operationId: string,
): Promise<{ readonly outcomes: readonly string[]; readonly text: string }> {
  const rows = await harness.world.db.admin.execute<Record<string, unknown>>(
    `select a.* from public.audit_events a
      where a.command = 'questionnaire.upgrade' and a.operation_id = $1 order by a.seq`,
    [operationId],
  );
  return { outcomes: rows.map((row) => String(row['outcome'])), text: JSON.stringify(rows) };
}
