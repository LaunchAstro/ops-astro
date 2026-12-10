// SPDX-License-Identifier: AGPL-3.0-only
//
// The domain-model conformance rules for a record type's shape (migration
// 20261210042244): each field's kind, tracked mark and origin, a choice
// field's options, and the shape history. Like `link-conformance.ts` beside
// it, each rule the schema holds is read whole from the catalogue, the check
// and foreign key exactly as Postgres prints them, so a constraint that keeps
// its name and loses its meaning is a finding. The rules no constraint can
// hold (at most eight tracked fields, read across rows) are read from the rows
// of every business, as the slot rules are.

import type { AdminConnection } from '../tenancy/database.ts';
import { TENANCY_PREDICATE, type Finding } from '../tenancy/conformance.ts';

type Read = AdminConnection['execute'];

/** The value type each kind draws. A kind is a way of showing one type, never a second type. */
const KIND_VALUE_TYPE: Readonly<Record<string, string>> = {
  text: 'text',
  long_text: 'text',
  email: 'text',
  url: 'text',
  phone: 'text',
  abn: 'text',
  choice: 'text',
  date: 'timestamptz',
  number: 'numeric',
  money: 'numeric',
  flag: 'boolean',
  person: 'uuid',
};

/** R-CRM-3: a record shows the history of a few fields, never of all of them. */
export const MOST_TRACKED_FIELDS = 8;

interface SchemaRule {
  readonly table: string;
  readonly constraint: string;
  /** The definition as `pg_get_constraintdef` prints it. */
  readonly definition: string;
  readonly rule: string;
}

const SCHEMA_RULES: readonly SchemaRule[] = [
  {
    table: 'field_defs',
    constraint: 'field_defs_kind_known',
    definition:
      "CHECK (((kind IS NULL) OR (kind = ANY (ARRAY['text'::text, 'long_text'::text, 'email'::text, 'url'::text, 'phone'::text, 'abn'::text, 'date'::text, 'number'::text, 'money'::text, 'flag'::text, 'person'::text, 'choice'::text]))))",
    rule: 'the field definition refuses a kind outside the list',
  },
  {
    table: 'field_defs',
    constraint: 'field_defs_kind_matches_value_type',
    definition:
      "CHECK (((kind IS NULL) OR ((value_type = 'text'::text) AND (kind = ANY (ARRAY['text'::text, 'long_text'::text, 'email'::text, 'url'::text, 'phone'::text, 'abn'::text, 'choice'::text]))) OR ((value_type = 'timestamptz'::text) AND (kind = 'date'::text)) OR ((value_type = 'numeric'::text) AND (kind = ANY (ARRAY['number'::text, 'money'::text]))) OR ((value_type = 'boolean'::text) AND (kind = 'flag'::text)) OR ((value_type = 'uuid'::text) AND (kind = 'person'::text))))",
    rule: 'the field definition refuses a kind its value type cannot hold',
  },
  {
    table: 'field_defs',
    constraint: 'field_defs_business_field_is_plain',
    definition:
      "CHECK (((origin <> 'business'::text) OR ((write_mode = 'generic'::text) AND (visibility_class = 'internal'::text) AND (NOT searchable) AND (NOT unique_value))))",
    rule: 'the field definition refuses a business field that is not plain',
  },
  {
    table: 'field_defs',
    constraint: 'field_defs_origin_known',
    definition: "CHECK ((origin = ANY (ARRAY['core'::text, 'preset'::text, 'business'::text])))",
    rule: "a field's origin is core, preset or business",
  },
  {
    table: 'field_choices',
    constraint: 'field_choices_field_fkey',
    definition:
      'FOREIGN KEY (business_id, field_def_id, field_kind) REFERENCES field_defs(business_id, id, kind)',
    rule: 'an option names its field and that field is a choice',
  },
  {
    table: 'field_choices',
    constraint: 'field_choices_field_kind_is_choice',
    definition: "CHECK ((field_kind = 'choice'::text))",
    rule: 'an option names its field and that field is a choice',
  },
  {
    table: 'field_choices',
    constraint: 'field_choices_retirement_is_whole',
    definition: 'CHECK (((retired_at IS NULL) = (retired_by_actor_id IS NULL)))',
    rule: 'a retired option names who retired it',
  },
  // Each key to a business's own rows, by table, name, column and target.
  ...(
    [
      ['field_choices', 'business', 'business_id', 'businesses'],
      ['field_choices', 'retired_by', 'retired_by_actor_id', 'actors'],
      ['shape_changes', 'business', 'business_id', 'businesses'],
      ['shape_changes', 'record_type', 'record_type_id', 'record_types'],
      ['shape_changes', 'actor', 'actor_id', 'actors'],
    ] as const
  ).map(([table, name, column, target]) => ({
    table,
    constraint: `${table}_${name}_fkey`,
    definition: `FOREIGN KEY (business_id, ${column}) REFERENCES ${target}(business_id, id)`,
    rule: 'a shape row names only rows of its own business',
  })),
];

async function schemaRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<{ readonly name: string; readonly definition: string }>(
    `select t.relname || '.' || c.conname as name, pg_get_constraintdef(c.oid) as definition
       from pg_constraint c
       join pg_class t on t.oid = c.conrelid
       join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public' and c.convalidated and c.contype in ('c', 'f')
        and t.relname in ('field_defs', 'field_choices', 'shape_changes')`,
  );
  const byName = new Map(rows.map((row) => [row.name, row.definition]));
  return SCHEMA_RULES.filter(
    (each) => byName.get(`${each.table}.${each.constraint}`) !== each.definition,
  ).map((each) => ({
    rule: each.rule,
    object: `${each.table}.${each.constraint}`,
    detail: `the schema no longer holds ${each.definition} as a validated constraint`,
  }));
}

/** An expression as the tenancy set compares it: lower case, spaces collapsed, none inside brackets. */
const spelled = (expression: string): string =>
  `btrim(replace(replace(regexp_replace(lower(${expression}), '\\s+', ' ', 'g'), '( ', '('), ' )', ')'))`;

interface TableRow {
  readonly relname: string;
  readonly secured: boolean;
  readonly tenancy: number;
  readonly loose_keys: number;
  readonly update: boolean;
  readonly delete: boolean;
}

/**
 * The two shape tables, separated as every application table is: row security
 * on and forced, one restrictive tenancy policy, every foreign key leading
 * with `business_id` on both sides. The option table is never deleted from
 * (an option retires) and the history is never changed or deleted from.
 */
async function tableRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<TableRow>(
    `select t.relname,
            t.relrowsecurity and t.relforcerowsecurity as secured,
            (select count(*)::int from pg_policy p
              where p.polrelid = t.oid and not p.polpermissive and p.polcmd = '*'
                and ${spelled('pg_get_expr(p.polqual, p.polrelid)')} = $1
                and ${spelled('pg_get_expr(p.polwithcheck, p.polrelid)')} = $1) as tenancy,
            (select count(*)::int from pg_constraint c
              where c.conrelid = t.oid and c.contype = 'f'
                and ((select attname from pg_attribute where attrelid = c.conrelid and attnum = c.conkey[1])
                       is distinct from 'business_id'
                  or (select attname from pg_attribute where attrelid = c.confrelid and attnum = c.confkey[1])
                       is distinct from 'business_id')) as loose_keys,
            has_any_column_privilege('ops_astro_app', t.oid, 'UPDATE') as update,
            has_table_privilege('ops_astro_app', t.oid, 'DELETE') as delete
       from pg_class t join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public' and t.relname in ('field_choices', 'shape_changes')`,
    [TENANCY_PREDICATE],
  );
  const findings: Finding[] = [];
  const add = (object: string, rule: string, detail: string): void => {
    findings.push({ rule, object, detail });
  };
  for (const name of ['field_choices', 'shape_changes']) {
    const row = rows.find((each) => each.relname === name);
    if (row === undefined) {
      add(name, 'the shape tables exist', 'the table is absent');
      continue;
    }
    if (!row.secured) add(name, 'row security enabled and forced', 'it is off or not forced');
    if (row.tenancy !== 1)
      add(name, 'one restrictive tenancy policy', `${String(row.tenancy)} found`);
    if (row.loose_keys > 0)
      add(name, 'every foreign key leads with business_id on both sides', 'one does not');
    if (row.delete) add(name, 'the application never deletes shape', 'it holds DELETE');
    if (name === 'shape_changes' && row.update)
      add(name, 'the shape history is append only', 'the application holds UPDATE');
  }
  return findings;
}

interface FieldRow {
  readonly business_id: string;
  readonly record_type_id: string;
  readonly type_key: string;
  readonly key: string;
  readonly value_type: string;
  readonly kind: string | null;
  readonly tracked: boolean;
  readonly live: boolean;
  readonly origin: string;
  readonly plain: boolean;
}

/** Each field's kind, tracked mark and origin, across every business. */
async function fieldRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<FieldRow>(
    `select f.business_id, f.record_type_id, t.key as type_key, f.key, f.value_type, f.kind,
            f.tracked, f.deactivated_at is null as live, f.origin,
            f.write_mode = 'generic' and f.visibility_class = 'internal'
              and not f.searchable and not f.unique_value as plain
       from public.field_defs f
       join public.record_types t on t.business_id = f.business_id and t.id = f.record_type_id
      order by t.key, f.key`,
  );
  const findings: Finding[] = [];
  const tracked = new Map<string, { type: string; count: number }>();
  for (const row of rows) {
    const where = `${row.type_key}.${row.key}`;
    if (row.kind !== null && KIND_VALUE_TYPE[row.kind] !== row.value_type) {
      findings.push({
        rule: "a field's kind is a way of drawing its value type",
        object: where,
        detail: `kind ${row.kind} on a ${row.value_type} field`,
      });
    }
    if (row.origin === 'business' && !row.plain) {
      findings.push({
        rule: 'a field a business added is generic, internal, unsearchable and not unique',
        object: where,
        detail: 'the field is protected, shared, searchable or unique',
      });
    }
    if (row.tracked && row.live) {
      const type = `${row.business_id}:${row.record_type_id}`;
      const seen = tracked.get(type) ?? { type: row.type_key, count: 0 };
      tracked.set(type, { type: seen.type, count: seen.count + 1 });
    }
  }
  for (const { type, count } of tracked.values()) {
    if (count <= MOST_TRACKED_FIELDS) continue;
    findings.push({
      rule: 'a record type shows the history of eight live fields at most',
      object: type,
      detail: `${String(count)} live fields are tracked`,
    });
  }
  return findings;
}

/**
 * Every option, joined to its field by id alone, so an option whose field is
 * in another business, missing, or not a choice is seen, whatever the
 * foreign key says.
 */
async function choiceRules(read: Read): Promise<readonly Finding[]> {
  const rows = await read<{ readonly object: string; readonly detail: string }>(
    `select coalesce(t.key || '.' || f.key || '.' || c.key, 'field_choices.' || c.id) as object,
            case when f.id is null then 'its field does not exist'
                 when f.business_id <> c.business_id then 'its field is in another business'
                 else 'its field is of kind ' || coalesce(f.kind, 'none') end as detail
       from public.field_choices c
       left join public.field_defs f on f.id = c.field_def_id
       left join public.record_types t on t.business_id = f.business_id and t.id = f.record_type_id
      where f.id is null or f.business_id <> c.business_id or f.kind is distinct from 'choice'
      order by 1`,
  );
  return rows.map((row) => ({
    rule: 'a choice option belongs to a choice field of its own business',
    object: row.object,
    detail: row.detail,
  }));
}

/** The shape rules of the domain model, read from the catalogue and the rows. */
export async function shapeConformance(read: Read): Promise<readonly Finding[]> {
  return [
    ...(await schemaRules(read)),
    ...(await tableRules(read)),
    ...(await fieldRules(read)),
    ...(await choiceRules(read)),
  ];
}
