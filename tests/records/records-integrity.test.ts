// SPDX-License-Identifier: AGPL-3.0-only
//
// The rest of what the records migration promises, against a database migrated
// from empty: uniqueness written in the record's own transaction, links that
// cannot cross a business, configuration that cannot be rewritten after the
// fact, and the domain-model conformance set this part can carry.
//
// The conformance half is deliberately negative as well as positive. A set
// that has only ever seen a conforming schema has not been shown to notice
// anything, so each rule is broken on purpose inside a rolled-back transaction
// and the set is required to name the rule it caught.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import { insertField, insertRecord, insertRecordType, updateData } from './fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { domainModelConformance } from '../../packages/core-records/src/records/conformance.ts';
import { readSlotTable } from '../../packages/core-records/src/records/slots.ts';
import {
  describeFindings,
  type Finding,
} from '../../packages/core-records/src/tenancy/conformance.ts';
import {
  connect,
  type AdminConnection,
  type Database,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'records integrity: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

class Rollback extends Error {}

async function whenSchemaIs(
  admin: AdminConnection,
  breakage: string,
  check: (findings: readonly Finding[]) => void,
): Promise<void> {
  try {
    await admin.transaction(async (execute) => {
      await execute(breakage);
      check(await domainModelConformance(execute));
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

function rules(findings: readonly Finding[]): readonly string[] {
  return findings.map((finding) => finding.rule);
}

describe.skipIf(serverUrl === undefined)('records integrity', () => {
  let db: FreshDatabase;
  let businessId: string;
  let otherBusinessId: string;
  let typeId: string;
  let emailFieldId: string;

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'd' });
    businessId = await insertBusiness(db.app, 'integrity');
    otherBusinessId = await insertBusiness(db.app, 'integrity-other');
    await db.app.withBusiness(businessId, async (tx) => {
      typeId = await insertRecordType(tx, 'contact');
      emailFieldId = await insertField(tx, typeId, {
        key: 'email',
        valueType: 'text',
        slot: 'txt_1',
        uniqueValue: true,
      });
      await insertField(tx, typeId, {
        key: 'state',
        valueType: 'uuid',
        slot: 'uuid_1',
        writeMode: 'operation',
        owningOperations: ['task.complete'],
      });
    });
  }, 90_000);

  afterAll(async () => {
    await db?.drop();
  });

  describe('uniqueness is a table written in the record transaction', () => {
    it('claims the value when the record is written, with no caller involved', async () => {
      await db.app.withBusiness(businessId, async (tx) => {
        await insertRecord(tx, typeId, { email: 'Ada@Example.com ' });
        const rows = await tx.query<{ readonly canonical_value: string }>(
          `select canonical_value from record_unique_values where field_def_id = $1`,
          [emailFieldId],
        );
        expect(rows.map((row) => row.canonical_value)).toStrictEqual(['ada@example.com']);
      });
    });

    it('refuses a second record claiming the same value, differing only by case and space', async () => {
      await expect(
        db.app.withBusiness(businessId, async (tx) => {
          await insertRecord(tx, typeId, { email: '  ADA@EXAMPLE.COM' });
        }),
      ).rejects.toThrow(/record_unique_values_claim_idx/u);
    });
  });

  describe('uniqueness is a table written in the record transaction', () => {
    it('releases the claim when the record is trashed, and takes it back on restore', async () => {
      // Each expected failure gets its own transaction. A statement that fails
      // aborts the transaction it is in, so a test that keeps writing after one
      // is testing the abort rather than the rule.
      const id = await db.app.withBusiness(businessId, async (tx) => {
        const actorId = await claimingActor(tx.query.bind(tx), tx.businessId);
        const recordId = await insertRecord(tx, typeId, { email: 'grace@example.com' });
        await tx.query(
          `update records set deleted_at = now(), deleted_by_actor_id = $3, trash_batch_id = $4
            where business_id = $1 and id = $2`,
          [businessId, recordId, actorId, crypto.randomUUID()],
        );
        expect(await claims(tx.query.bind(tx), 'grace@example.com')).toBe(0);
        // Someone else may take it while the record is in the trash, which is
        // what "released" means.
        await insertRecord(tx, typeId, { email: 'grace@example.com' });
        return recordId;
      });

      // Restoring then fails loudly rather than restoring a duplicate that
      // nothing would ever have noticed.
      await expect(
        db.app.withBusiness(businessId, async (tx) => {
          await tx.query(
            `update records set deleted_at = null, deleted_by_actor_id = null,
                                trash_batch_id = null
              where business_id = $1 and id = $2`,
            [businessId, id],
          );
        }),
      ).rejects.toThrow(/record_unique_values_claim_idx/u);
    });
  });

  describe('uniqueness is a table written in the record transaction', () => {
    it('lets exactly one of two concurrent writes of the same value through', async () => {
      // The sequential case above is answered by the unique index on its own.
      // This is the case the contract actually names: two writers at once. One
      // blocks on the other's uncommitted claim, and is refused when it commits.
      const first = connect(db.appUrl, { source: 'runtime', log: db.log });
      const second = connect(db.appUrl, { source: 'runtime', log: db.log });
      try {
        const write = async (handle: Database): Promise<void> => {
          await handle.withBusiness(businessId, async (tx) => {
            await insertRecord(tx, typeId, { email: 'concurrent@example.com' });
          });
        };
        const outcomes = await Promise.allSettled([write(first), write(second)]);
        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        const refused = outcomes.find((outcome) => outcome.status === 'rejected');
        expect(String(refused?.status === 'rejected' ? refused.reason : '')).toMatch(
          /record_unique_values_claim_idx/u,
        );
      } finally {
        await first.close();
        await second.close();
      }
    });

    it('replaces the claim rather than adding one when the value changes', async () => {
      await db.app.withBusiness(businessId, async (tx) => {
        const id = await insertRecord(tx, typeId, { email: 'alan@example.com' });
        await updateData(tx, id, { email: 'alan.turing@example.com' });
        expect(await claims(tx.query.bind(tx), 'alan@example.com')).toBe(0);
        expect(await claims(tx.query.bind(tx), 'alan.turing@example.com')).toBe(1);
      });
    });
  });

  describe('links stay inside one business', () => {
    it('refuses a link to a record in another business', async () => {
      const strangerId = await db.app.withBusiness(otherBusinessId, async (tx) => {
        const otherTypeId = await insertRecordType(tx, 'contact');
        return await insertRecord(tx, otherTypeId, {});
      });
      await expect(
        db.app.withBusiness(businessId, async (tx) => {
          const mine = await insertRecord(tx, typeId, {});
          await tx.query(
            `insert into live_record_links (business_id, id, link_type, from_record_id, to_record_id)
             values ($1, $2, 'subtask_of', $3, $4)`,
            [businessId, crypto.randomUUID(), mine, strangerId],
          );
        }),
      ).rejects.toThrow(/record_links_to_fkey/u);
    });

    it('refuses the same edge twice and refuses a record linked to itself', async () => {
      const link = async (from: string, to: string): Promise<void> => {
        await db.app.withBusiness(businessId, async (tx) => {
          await tx.query(
            `insert into live_record_links (business_id, id, link_type, from_record_id, to_record_id)
             values ($1, $2, 'subtask_of', $3, $4)`,
            [businessId, crypto.randomUUID(), from, to],
          );
        });
      };
      const [one, two, alone] = await db.app.withBusiness(businessId, async (tx) => [
        await insertRecord(tx, typeId, {}),
        await insertRecord(tx, typeId, {}),
        await insertRecord(tx, typeId, {}),
      ]);
      await link(one ?? '', two ?? '');
      await expect(link(one ?? '', two ?? '')).rejects.toThrow(/record_links_edge_idx/u);
      await expect(link(alone ?? '', alone ?? '')).rejects.toThrow(/record_links_not_to_itself/u);
    });
  });

  describe('configuration cannot be rewritten after the fact', () => {
    it('refuses a change to a record type key', async () => {
      await expect(
        db.app.withBusiness(businessId, async (tx) => {
          await tx.query(`update record_types set key = 'renamed' where id = $1`, [typeId]);
        }),
      ).rejects.toThrow(/IMMUTABLE_FIELD: record_types.key/u);
    });

    it('refuses a change to a field value type, so a slot never changes type under it', async () => {
      await expect(
        db.app.withBusiness(businessId, async (tx) => {
          await tx.query(`update field_defs set value_type = 'numeric' where id = $1`, [
            emailFieldId,
          ]);
        }),
      ).rejects.toThrow(/IMMUTABLE_FIELD: field_defs.value_type/u);
    });

    it('refuses a second field in a slot the record type has already used', async () => {
      await expect(
        db.app.withBusiness(businessId, async (tx) => {
          await insertField(tx, typeId, { key: 'other', valueType: 'text', slot: 'txt_1' });
        }),
      ).rejects.toThrow(/field_defs_slot_idx/u);
    });

    it('refuses a field with no classification, rather than defaulting it to generic', async () => {
      await expect(
        db.app.withBusiness(businessId, async (tx) => {
          await tx.query(
            `insert into field_defs
               (business_id, id, record_type_id, key, label, value_type, write_mode)
             values ($1, $2, $3, 'loose', 'loose', 'text', 'whatever')`,
            [businessId, crypto.randomUUID(), typeId],
          );
        }),
      ).rejects.toThrow(/field_defs_write_mode_known/u);
    });
  });

  describe('the slot table the engine is written against', () => {
    it('is the shipped shape: 38 slots, 22 reserved, and every one of them indexed', async () => {
      const slots = await readSlotTable(db.admin.execute);
      expect(slots).toHaveLength(38);
      const counted = (type: string): number =>
        slots.filter((slot) => slot.valueType === type).length;
      expect([
        counted('uuid'),
        counted('text'),
        counted('timestamptz'),
        counted('numeric'),
        counted('boolean'),
      ]).toStrictEqual([10, 12, 5, 6, 5]);

      // This is the anchor for the model the unit tests run against.
      //
      // Reservation and indexing used to be the same eighteen slots: sixteen
      // when T1d shipped, eighteen since T1e reserved and indexed
      // `client_visible` and the party link together (specification, 2.3 case
      // T1-N3). They are no longer the same set, and that is 0009's doing.
      // `planSlotAssignment` refuses an unindexed slot, so while the twenty
      // free columns carried no index, `preset.plan` could not place a field
      // of any type and its only possible answer was `SLOT_INDEX_ABSENT`. A
      // free slot is now a usable slot.
      //
      // So the assertion moves rather than weakens: every registered slot is
      // indexed, and reservation is separately counted: eighteen, then
      // twenty-one once 0073 reserved `num_3` to `num_5` for the three marks
      // (MP-4-9), then twenty-two once 0074 reserved `bool_2` for the Ad hoc
      // mark (MP-4-10). A migration that stopped indexing one, or reserved another,
      // still fails here.
      const reserved = slots.filter((slot) => slot.reservation !== null);
      const indexed = slots.filter((slot) => slot.indexed);
      expect(indexed).toHaveLength(38);
      expect(reserved).toHaveLength(22);
    });
  });

  describe('the domain-model conformance set', () => {
    it('is green on the migrated schema with the seeded configuration', async () => {
      const findings = await domainModelConformance(db.admin.execute);
      expect(describeFindings(findings)).toBe('');
      expect(findings).toStrictEqual([]);
    });

    it('catches a slotted field assigned to a slot with no index', async () => {
      // Every shipped slot is indexed since 0009, so the breakage has to take
      // an index away as well as use the slot. Both halves inside the one
      // rolled-back transaction, which is what the helper is for.
      await whenSchemaIs(
        db.admin,
        `drop index public.records_bool_2_idx;
         insert into public.field_defs
           (business_id, id, record_type_id, key, label, value_type, slot, write_mode)
         select '${businessId}', gen_random_uuid(), '${typeId}', 'unindexed', 'unindexed',
                'boolean', 'bool_2', 'generic'`,
        (findings) => {
          expect(rules(findings)).toContain(
            'an assigned slot carries an index, so a slotted field is a fast field',
          );
        },
      );
    });

    it('catches a slot column the registry does not name', async () => {
      await whenSchemaIs(
        db.admin,
        'alter table public.records add column txt_13 text',
        (findings) => {
          expect(rules(findings)).toContain('every slot column on records is registered');
        },
      );
    });

    it('catches a registered slot the table does not have', async () => {
      await whenSchemaIs(db.admin, 'alter table public.records drop column bool_5', (findings) => {
        expect(rules(findings)).toContain('every registered slot is a column on records');
      });
    });
  });

  describe('the domain-model conformance set', () => {
    it('catches a preset field sitting in a reserved spine slot', async () => {
      await whenSchemaIs(
        db.admin,
        `insert into public.field_defs
           (business_id, id, record_type_id, key, label, value_type, slot, write_mode, origin)
         select '${businessId}', gen_random_uuid(), '${typeId}', 'squatter', 'squatter',
                'timestamptz', 'ts_1', 'generic', 'preset'`,
        (findings) => {
          expect(rules(findings)).toContain('a reserved slot holds a core field only');
        },
      );
    });

    it('catches a reserved slot whose index has gone', async () => {
      await whenSchemaIs(db.admin, 'drop index public.records_uuid_1_idx', (findings) => {
        expect(rules(findings)).toContain('every reserved slot carries an index');
      });
    });

    it('catches the classification constraints being dropped', async () => {
      await whenSchemaIs(
        db.admin,
        `alter table public.field_defs drop constraint field_defs_operation_named,
                                       drop constraint field_defs_write_mode_known`,
        (findings) => {
          expect(rules(findings)).toContain(
            'the field definition refuses an unclassified field in the schema',
          );
        },
      );
    });

    it('catches a generic field that names an owning operation', async () => {
      await whenSchemaIs(
        db.admin,
        `alter table public.field_defs drop constraint field_defs_operation_named;
         update public.field_defs set owning_operation = array['task.assign'] where key = 'email'`,
        (findings) => {
          expect(rules(findings)).toContain('only an operation-owned field names an operation');
        },
      );
    });
  });
});

// #2644: the records-engine change for contacts, held by the schema rather
// than by the command that writes it (R-CRM-4, CS-7.11, CS-7.10). A link
// carries its role, its period and the main mark; a client has one live main
// contact at most; an ended link is never main and frees its edge, so a
// removed contact can come back; a link's ends never move. An email or phone
// on a person is retired as an observation, never deleted.

interface LinkSeed {
  readonly from: string;
  readonly to: string;
  readonly role?: string | null;
  readonly isMain?: boolean;
  readonly endedAt?: string | null;
  readonly endedBy?: string | null;
}

/**
 * A contact link as the app writes one, through the live view. The view takes
 * no ended row, so a link born ended is written as the owner, to reach the
 * table's own checks.
 */
async function contactLink(tx: TenantQuery, seed: LinkSeed): Promise<string> {
  const id = crypto.randomUUID();
  const born = (seed.endedAt ?? null) !== null || (seed.endedBy ?? null) !== null;
  const write = born
    ? async (text: string, values: unknown[]) => await contacts.db.admin.execute(text, values)
    : async (text: string, values: unknown[]) => await tx.query(text, values);
  await write(
    `insert into ${born ? 'record_links' : 'live_record_links'}
       (business_id, id, link_type, from_record_id, to_record_id, role, is_main, ended_at,
        ended_by_actor_id)
     values ($1, $2, 'contact', $3, $4, $5, $6, $7, $8)`,
    [
      tx.businessId,
      id,
      seed.from,
      seed.to,
      seed.role ?? null,
      seed.isMain ?? false,
      seed.endedAt ?? null,
      seed.endedBy ?? null,
    ],
  );
  return id;
}

/** Ends a contact link as the app does, through end_contact_link. */
async function endLink(tx: TenantQuery, id: string, actorId: string): Promise<void> {
  await tx.query('select public.end_contact_link($1::uuid, $2::uuid)', [id, actorId]);
}

interface ContactWorld {
  readonly db: FreshDatabase;
  readonly businessId: string;
  readonly clientTypeId: string;
  readonly personTypeId: string;
  readonly actorId: string;
}

let contacts: ContactWorld;

async function openContactWorld(): Promise<ContactWorld> {
  const db = await createFreshDatabase({ part: 'd' });
  const businessId = await insertBusiness(db.app, 'contact-links');
  return await db.app.withBusiness(businessId, async (tx) => ({
    db,
    businessId,
    clientTypeId: await insertRecordType(tx, 'contact_links_client'),
    personTypeId: await insertRecordType(tx, 'contact_links_person'),
    actorId: await insertActor(tx, await insertPerson(tx, 'teammate')),
  }));
}

/** Writes as the application role inside the tenancy wrapper, never as the owner. */
async function asApp<T>(work: (tx: TenantQuery) => Promise<T>): Promise<T> {
  return await contacts.db.app.withBusiness(contacts.businessId, work);
}

async function threeRecords(): Promise<{ client: string; one: string; two: string }> {
  return await asApp(async (tx) => ({
    client: await insertRecord(tx, contacts.clientTypeId, {}),
    one: await insertRecord(tx, contacts.personTypeId, {}),
    two: await insertRecord(tx, contacts.personTypeId, {}),
  }));
}

async function periodStartsOpen(): Promise<void> {
  const { client, one } = await threeRecords();
  const row = await asApp(async (tx) => {
    const id = await contactLink(tx, { from: client, to: one, role: 'Accounts', isMain: true });
    const [read] = await tx.query<Record<string, unknown>>(
      `select role, is_main, ended_at is null as open, started_at = created_at as started
         from live_record_links where business_id = $1 and id = $2`,
      [tx.businessId, id],
    );
    return read;
  });
  expect(row).toEqual({ role: 'Accounts', is_main: true, open: true, started: true });
}

async function roleRefusedBlankOrLong(): Promise<void> {
  const { client, one, two } = await threeRecords();
  await expect(
    asApp(async (tx) => await contactLink(tx, { from: client, to: one, role: '  ' })),
  ).rejects.toThrow(/record_links_role_present/u);
  await expect(
    asApp(async (tx) => await contactLink(tx, { from: client, to: two, role: 'r'.repeat(81) })),
  ).rejects.toThrow(/record_links_role_present/u);
}

async function secondMainRefused(): Promise<void> {
  const { client, one, two } = await threeRecords();
  await asApp(async (tx) => await contactLink(tx, { from: client, to: one, isMain: true }));
  await expect(
    asApp(async (tx) => await contactLink(tx, { from: client, to: two, isMain: true })),
  ).rejects.toThrow(/record_links_one_main_idx/u);
}

async function endedMainRefused(): Promise<void> {
  const { client, one } = await threeRecords();
  const ended = { endedAt: new Date().toISOString(), endedBy: contacts.actorId };
  await expect(
    asApp(async (tx) => await contactLink(tx, { from: client, to: one, isMain: true, ...ended })),
  ).rejects.toThrow(/record_links_main_is_live/u);
}

async function endNamesWho(): Promise<void> {
  const { client, one, two } = await threeRecords();
  const endedAt = new Date().toISOString();
  await expect(
    asApp(async (tx) => await contactLink(tx, { from: client, to: one, endedAt })),
  ).rejects.toThrow(/record_links_end_is_whole/u);
  await expect(
    asApp(
      async (tx) => await contactLink(tx, { from: client, to: two, endedBy: contacts.actorId }),
    ),
  ).rejects.toThrow(/record_links_end_is_whole/u);
}

async function endNeverBeforeStart(): Promise<void> {
  const { client, one } = await threeRecords();
  const early = { endedAt: '2000-01-01T00:00:00Z', endedBy: contacts.actorId };
  await expect(
    asApp(async (tx) => await contactLink(tx, { from: client, to: one, ...early })),
  ).rejects.toThrow(/record_links_period_order/u);
}

async function endFreesTheEdge(): Promise<void> {
  const { client, one } = await threeRecords();
  await asApp(async (tx) => {
    await endLink(tx, await contactLink(tx, { from: client, to: one }), contacts.actorId);
    await contactLink(tx, { from: client, to: one });
  });
  await expect(
    asApp(async (tx) => await contactLink(tx, { from: client, to: one })),
  ).rejects.toThrow(/record_links_edge_idx/u);
}

/** The application never reaches an ended link, so the owner tries to reopen it. */
async function endedIsFinal(): Promise<void> {
  const { client, one } = await threeRecords();
  const id = await asApp(async (tx) => {
    const made = await contactLink(tx, { from: client, to: one });
    await endLink(tx, made, contacts.actorId);
    return made;
  });
  const reopened = await asApp(
    async (tx) =>
      await tx.query(
        `update live_record_links set ended_at = null, ended_by_actor_id = null
          where business_id = $1 and id = $2 returning id`,
        [tx.businessId, id],
      ),
  );
  expect(reopened).toEqual([]);
  await expect(
    contacts.db.admin.execute(
      `update public.record_links set ended_at = null, ended_by_actor_id = null
        where business_id = $1 and id = $2`,
      [contacts.businessId, id],
    ),
  ).rejects.toThrow(/record_links_ended_is_final/u);
}

/** Inserts a live link of another type, as the task commands write `blocks`. */
async function otherLink(tx: TenantQuery, from: string, to: string): Promise<string> {
  const id = crypto.randomUUID();
  await tx.query(
    `insert into live_record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ($1, $2, 'blocks', $3, $4)`,
    [tx.businessId, id, from, to],
  );
  return id;
}

async function onlyContactEnds(): Promise<void> {
  const { client, one, two } = await threeRecords();
  const blocks = await asApp(async (tx) => await otherLink(tx, client, one));
  const ended = await asApp(
    async (tx) =>
      await tx.query('select public.end_contact_link($1::uuid, $2::uuid) as ended', [
        blocks,
        contacts.actorId,
      ]),
  );
  expect(ended).toEqual([{ ended: false }]);
  // The table's own check, met as the owner: the live view takes no ended row at all.
  await expect(
    contacts.db.admin.execute(
      `update public.record_links set ended_at = now(), ended_by_actor_id = $3
        where business_id = $1 and id = $2`,
      [contacts.businessId, blocks, contacts.actorId],
    ),
  ).rejects.toThrow(/record_links_only_contact_ends/u);
  await expect(
    contacts.db.admin.execute(
      `insert into public.record_links (business_id, id, link_type, from_record_id, to_record_id,
         ended_at, ended_by_actor_id)
       values ($1, $2, 'blocks', $3, $4, now(), $5)`,
      [contacts.businessId, crypto.randomUUID(), client, two, contacts.actorId],
    ),
  ).rejects.toThrow(/record_links_only_contact_ends/u);
}

const MOVED: Readonly<Record<string, (two: string) => string>> = {
  from_record_id: (two) => two,
  to_record_id: (two) => two,
  link_type: () => 'other',
  started_at: () => '2001-01-01T00:00:00Z',
};

async function endsNeverMove(column: string): Promise<void> {
  const { client, one, two } = await threeRecords();
  await expect(
    asApp(async (tx) => {
      const id = await contactLink(tx, { from: client, to: one });
      await tx.query(
        `update live_record_links set ${column} = $3 where business_id = $1 and id = $2`,
        [tx.businessId, id, MOVED[column]?.(two)],
      );
    }),
  ).rejects.toThrow(/IMMUTABLE_FIELD: record_links\./u);
}

async function retiredIsKept(): Promise<void> {
  const kept = await asApp(async (tx) => {
    const person = await insertPerson(tx, 'contact');
    await tx.query(
      `insert into person_identifiers
         (business_id, id, person_id, kind, value, observed_value, source_system)
       values ($1, gen_random_uuid(), $2, 'email', 'old@example.test', 'old@example.test',
               'entered_by_hand')`,
      [tx.businessId, person],
    );
    await tx.query(
      `update person_identifiers set retired_at = now(), retired_by_actor_id = $3
        where business_id = $1 and person_id = $2`,
      [tx.businessId, person, contacts.actorId],
    );
    return await tx.query<Record<string, unknown>>(
      `select value, retired_at is not null as retired from person_identifiers
        where business_id = $1 and person_id = $2`,
      [tx.businessId, person],
    );
  });
  expect(kept).toEqual([{ value: 'old@example.test', retired: true }]);
}

async function retirementNamesWho(): Promise<void> {
  await expect(
    asApp(async (tx) => {
      const person = await insertPerson(tx, 'contact');
      await tx.query(
        `insert into person_identifiers
           (business_id, id, person_id, kind, value, observed_value, source_system, retired_at)
         values ($1, gen_random_uuid(), $2, 'phone', '+61747711234', '07 4771 1234',
                 'entered_by_hand', now())`,
        [tx.businessId, person],
      );
    }),
  ).rejects.toThrow(/person_identifiers_retirement_is_whole/u);
}

/** Each breakage, run in a rolled-back transaction, and the rule the set must name for it. */
const LINK_BREAKAGES: readonly (readonly [string, string])[] = [
  ['drop index public.record_links_one_main_idx', 'a client has one live main contact at most'],
  [
    `drop index public.record_links_one_main_idx;
     create unique index record_links_one_main_idx
       on public.record_links (business_id, link_type, from_record_id, to_record_id) where is_main`,
    'a client has one live main contact at most',
  ],
  [
    'alter table public.record_links drop constraint record_links_main_is_live',
    'an ended link is never the main contact',
  ],
  [
    'alter table public.record_links drop constraint record_links_end_is_whole',
    'an ended link names who ended it',
  ],
  [
    'alter table public.record_links drop constraint record_links_period_order',
    'a link never ends before it started',
  ],
  [
    'alter table public.record_links drop constraint record_links_only_contact_ends',
    'only a contact link ends; every other link stays live',
  ],
  [
    'drop index public.record_links_edge_idx',
    'an ended link frees its edge and only one live edge holds it',
  ],
  [
    `drop index public.record_links_edge_idx;
     create index record_links_edge_idx
       on public.record_links (business_id, link_type, from_record_id, to_record_id)
       where ended_at is null`,
    'an ended link frees its edge and only one live edge holds it',
  ],
  ['drop trigger record_links_immutable on public.record_links', "a link's ends never move"],
  [
    `drop trigger record_links_immutable on public.record_links;
     create trigger record_links_immutable before update on public.record_links
       for each row execute function public.refuse_immutable_columns('id', 'business_id')`,
    "a link's ends never move",
  ],
  [
    'alter table public.record_links disable trigger record_links_immutable',
    "a link's ends never move",
  ],
  [
    'drop trigger record_links_ended_is_final on public.record_links',
    'an ended link never changes',
  ],
  [
    'alter table public.person_identifiers drop constraint person_identifiers_retirement_is_whole',
    'a retired identifier names who retired it',
  ],
];

/** Each rule kept by name but weakened, which the set must still name. */
const LINK_WEAKENINGS: readonly (readonly [string, string])[] = [
  [
    `alter table public.record_links drop constraint record_links_only_contact_ends;
     alter table public.record_links add constraint record_links_only_contact_ends check (true)`,
    'only a contact link ends; every other link stays live',
  ],
  [
    `alter table public.record_links drop constraint record_links_main_is_live;
     alter table public.record_links add constraint record_links_main_is_live
       check (not is_main or ended_at is null or link_type <> 'contact')`,
    'an ended link is never the main contact',
  ],
  [
    `alter table public.person_identifiers drop constraint person_identifiers_retirement_is_whole;
     alter table public.person_identifiers add constraint person_identifiers_retirement_is_whole
       check (retired_at is null or retired_by_actor_id is not null) not valid`,
    'a retired identifier names who retired it',
  ],
  [
    `drop index public.record_links_one_main_idx;
     create unique index record_links_one_main_idx
       on public.record_links (business_id, link_type, from_record_id)
       where is_main and link_type <> 'contact'`,
    'a client has one live main contact at most',
  ],
  [
    'alter table public.record_links enable replica trigger record_links_ended_is_final',
    'an ended link never changes',
  ],
  [
    'alter table public.record_links enable replica trigger record_links_immutable',
    "a link's ends never move",
  ],
  [
    `drop trigger record_links_ended_is_final on public.record_links;
     create trigger record_links_ended_is_final before update of role on public.record_links
       for each row execute function public.record_links_ended_is_final()`,
    'an ended link never changes',
  ],
  [
    `drop trigger record_links_ended_is_final on public.record_links;
     create trigger record_links_ended_is_final before update on public.record_links
       for each row when (false) execute function public.record_links_ended_is_final()`,
    'an ended link never changes',
  ],
  [
    `drop trigger record_links_ended_is_final on public.record_links;
     create trigger record_links_ended_is_final after update on public.record_links
       for each row execute function public.record_links_ended_is_final()`,
    'an ended link never changes',
  ],
  [
    `create or replace function public.record_links_ended_is_final() returns trigger
       language plpgsql as $$ begin return new; end; $$`,
    'an ended link never changes',
  ],
  [
    `create or replace function public.refuse_immutable_columns() returns trigger
       language plpgsql as $$ begin return new; end; $$`,
    "a link's ends never move",
  ],
  [
    `alter function public.record_links_ended_is_final() set search_path = pg_temp`,
    'an ended link never changes',
  ],
  [
    `drop trigger record_links_immutable on public.record_links;
     create trigger record_links_immutable before update on public.record_links
       for each row execute function public.refuse_immutable_columns(
         'id,business_id,link_type,from_record_id,to_record_id,created_at,started_at')`,
    "a link's ends never move",
  ],
];

async function linkSetIsGreen(): Promise<void> {
  const findings = await domainModelConformance(contacts.db.admin.execute);
  expect(describeFindings(findings)).toBe('');
  expect(findings).toStrictEqual([]);
}

async function linkSetCatches(breakage: string, rule: string): Promise<void> {
  await whenSchemaIs(contacts.db.admin, breakage, (findings) => {
    expect(rules(findings)).toContain(rule);
  });
}

describe.skipIf(serverUrl === undefined)('records integrity: contact links', () => {
  beforeAll(async () => {
    contacts = await openContactWorld();
  }, 90_000);
  afterAll(async () => {
    await contacts?.db.drop();
  });

  it('a link starts its period when made and leaves it open', periodStartsOpen);
  it('refuses a blank or overlong role', roleRefusedBlankOrLong);
  it('refuses a second live main on the same client', secondMainRefused);
  it('refuses an ended link that is still main', endedMainRefused);
  it('an ended link names who ended it, or neither', endNamesWho);
  it('a link never ends before it started', endNeverBeforeStart);
  it('an ended link frees its edge; two live edges are refused', endFreesTheEdge);
  it('an ended link is never reopened', endedIsFinal);
  it('only a contact link ends; a blocks link never does', onlyContactEnds);
  it.each(Object.keys(MOVED))("refuses a change to a link's %s", endsNeverMove);
  it('keeps a retired address on the person, naming who retired it', retiredIsKept);
  it('refuses a retirement that does not name who retired it', retirementNamesWho);
  it('the conformance set is green on the migrated schema', linkSetIsGreen);
  it.each(LINK_BREAKAGES)('the conformance set catches: %s', linkSetCatches);
  it.each(LINK_WEAKENINGS)('the conformance set catches a rule kept by name: %s', linkSetCatches);
});

type Query = <Row>(text: string, parameters?: readonly unknown[]) => Promise<readonly Row[]>;

async function claims(query: Query, value: string): Promise<number> {
  const rows = await query<{ readonly count: string }>(
    `select count(*)::text as count from record_unique_values where canonical_value = $1`,
    [value],
  );
  return Number(rows[0]?.count ?? '-1');
}

/** An actor to name in the trash envelope, because trashing records who did it. */
async function claimingActor(query: Query, businessId: string): Promise<string> {
  const personId = crypto.randomUUID();
  const actorId = crypto.randomUUID();
  await query(`insert into people (business_id, id, display_name) values ($1, $2, 'trasher')`, [
    businessId,
    personId,
  ]);
  await query(
    `insert into actors (business_id, id, kind, person_id) values ($1, $2, 'person', $3)`,
    [businessId, actorId, personId],
  );
  return actorId;
}
