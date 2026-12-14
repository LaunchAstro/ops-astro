// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROLES, metadataStack, waitUntil } from './api-metadata-stack.ts';

// Characterisation is green when the gap is reproduced. The separate refusal
// command asks for marker absence; guard controls need their own refusal tests.
const requireClosed = process.env['API_METADATA_REQUIRE_CLOSED'] === '1';
const GRAPHQL = '{__schema{types{name fields{name args{name defaultValue}} enumValues{name}}}}';
const includes = (body: unknown, marker: string) => JSON.stringify(body).includes(marker);

const CATALOGUES = [
  [
    'column default',
    `select exists(select 1 from pg_attrdef where adrelid='metadata_probe.object_synthetic_marker'::regclass and pg_get_expr(adbin,adrelid) like '%DefaultSyntheticMarker%') as exposed`,
  ],
  [
    'routine default',
    `select exists(select 1 from pg_proc where oid='metadata_probe.routine_synthetic_marker(text)'::regprocedure and pg_get_function_arguments(oid) like '%RoutineDefaultSyntheticMarker%') as exposed`,
  ],
  [
    'enum label',
    `select exists(select 1 from pg_enum where enumtypid='metadata_probe.probe_enum'::regtype and enumlabel='EnumSyntheticMarker') as exposed`,
  ],
  [
    'object and column names',
    `select exists(select 1 from pg_class c join pg_attribute a on a.attrelid=c.oid where c.relname='object_synthetic_marker' and a.attname='column_synthetic_marker') as exposed`,
  ],
  [
    'hidden schema object name',
    `select exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='metadata_hidden' and c.relname='hidden_synthetic_marker') as exposed`,
  ],
  [
    'routine and argument names',
    `select exists(select 1 from pg_proc where proname='routine_synthetic_marker' and proargnames @> array['argument_synthetic_marker']) as exposed`,
  ],
  [
    'shared role description',
    `select exists(select 1 from pg_roles where shobj_description(oid,'pg_authid')='RoleDescriptionSyntheticMarker') as exposed`,
  ],
  [
    'shared database description',
    `select shobj_description(oid,'pg_database')='DatabaseDescriptionSyntheticMarker' as exposed from pg_database where datname=current_database()`,
  ],
  [
    'extension description',
    `select obj_description(oid,'pg_extension')='ExtensionDescriptionSyntheticMarker' as exposed from pg_extension where extname='pg_graphql'`,
  ],
  [
    'cast description',
    `select obj_description(oid,'pg_cast')='CastDescriptionSyntheticMarker' as exposed from pg_cast where castsource='metadata_probe.probe_enum'::regtype and casttarget='text'::regtype`,
  ],
  [
    'constraint expression',
    `select exists(select 1 from pg_constraint where conrelid='metadata_probe.object_synthetic_marker'::regclass and pg_get_constraintdef(oid) like '%CheckSyntheticMarker%') as exposed`,
  ],
  [
    'view definition',
    `select pg_get_viewdef('metadata_probe.view_probe'::regclass) like '%ViewDefinitionSyntheticMarker%' as exposed`,
  ],
  [
    'policy expression',
    `select exists(select 1 from pg_policy where polrelid='metadata_probe.object_synthetic_marker'::regclass and pg_get_expr(polqual,polrelid) like '%PolicyExpressionSyntheticMarker%') as exposed`,
  ],
  [
    'index expression',
    `select exists(select 1 from pg_index where indrelid='metadata_probe.object_synthetic_marker'::regclass and pg_get_indexdef(indexrelid) like '%IndexExpressionSyntheticMarker%') as exposed`,
  ],
  [
    'routine body',
    `select prosrc like '%BodySyntheticMarker%' as exposed from pg_proc where oid='metadata_probe.routine_synthetic_marker(text)'::regprocedure`,
  ],
  [
    'routine setting',
    `select proconfig @> array['application_name=RoutineSettingSyntheticMarker'] as exposed from pg_proc where oid='metadata_probe.routine_synthetic_marker(text)'::regprocedure`,
  ],
  [
    'shared role setting',
    `select exists(select 1 from pg_db_role_setting where setconfig @> array['application_name=RoleSettingSyntheticMarker']) as exposed`,
  ],
] as const;

const checkDisclosure = (exposed: boolean, channel: string) => {
  expect(exposed, `${channel}: synthetic marker visibility only`).toBe(!requireClosed);
};

const waitForAdmittedTable = (stack: Awaited<ReturnType<typeof metadataStack>>) =>
  waitUntil(async () => {
    const response = await stack.http('anon', '/object_synthetic_marker?select=id&limit=0');
    return response.status === 200 && Array.isArray(response.body);
  });

// oxlint-disable-next-line max-lines-per-function -- one disposable stack, ordered privilege boundaries
describe('API schema metadata disclosure inventory', () => {
  let stack: Awaited<ReturnType<typeof metadataStack>>;
  beforeAll(async () => {
    stack = await metadataStack();
  }, 240_000);
  afterAll(async () => {
    await stack?.stop();
  });

  it('installs the complete migration chain as a non-superuser before planting metadata', async () => {
    const [row] = await stack.sql<
      { rolsuper: boolean; extversion: string; migrations: string[] }[]
    >`
      select r.rolsuper,e.extversion,(select array_agg(version order by version) from ops.schema_migrations) as migrations from pg_roles r cross join pg_extension e
      where r.rolname=current_user and e.extname='pg_graphql'`;
    expect(row).toEqual({
      rolsuper: false,
      extversion: '1.5.11',
      migrations: stack.migrations,
    });
  });

  it.each(API_ROLES)(
    '%s has no table SELECT, schema CREATE or routine EXECUTE for the plants',
    async (role) => {
      const rows = await stack.asRole(
        role,
        `select
      has_table_privilege(current_user,'metadata_probe.object_synthetic_marker','select') as table_read,
      has_schema_privilege(current_user,'metadata_hidden','usage') as hidden_usage,
      has_schema_privilege(current_user,'metadata_probe','create') as schema_create,
      has_function_privilege(current_user,'metadata_probe.routine_synthetic_marker(text)','execute') as routine_execute`,
      );
      expect(rows).toMatchObject([
        { table_read: false, hidden_usage: false, schema_create: false, routine_execute: false },
      ]);
      await expect(
        stack.asRole(role, 'select * from metadata_probe.object_synthetic_marker'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        stack.asRole(role, 'select metadata_probe.routine_synthetic_marker()'),
      ).rejects.toMatchObject({ code: '42501' });
    },
  );

  it.each(
    API_ROLES.flatMap((role) => CATALOGUES.map(([channel, query]) => ({ role, channel, query }))),
  )('$role catalogue SQL: $channel', async ({ role, channel, query }) => {
    const rows = await stack.asRole(role, query);
    expect(rows).toHaveLength(1);
    expect(typeof rows[0]?.['exposed']).toBe('boolean');
    checkDisclosure(rows[0]?.['exposed'] === true, `${role} SQL ${channel}`);
  });

  it.each(
    API_ROLES.flatMap((role) =>
      ['DefaultSyntheticMarker', 'EnumSyntheticMarker', 'RoleDescriptionSyntheticMarker'].map(
        (marker) => ({ role, marker }),
      ),
    ),
  )('$role fixed SQL-invoker RPC relays $marker over HTTP', async ({ role, marker }) => {
    const response = await stack.http(role, '/rpc/catalogue_metadata');
    expect(response.status).toBe(200);
    checkDisclosure(includes(response.body, marker), `${role} fixed catalogue RPC ${marker}`);
  });

  it.each(API_ROLES)('%s OpenAPI hides the ungranted table and routine', async (role) => {
    const response = await stack.http(role, '/');
    expect(response.status).toBe(200);
    for (const marker of [
      'object_synthetic_marker',
      'DefaultSyntheticMarker',
      'EnumSyntheticMarker',
      'routine_synthetic_marker',
    ]) {
      expect(includes(response.body, marker)).toBe(false);
    }
  });

  it.each(API_ROLES)(
    '%s GraphQL still enumerates an unused type with default PUBLIC USAGE',
    async (role) => {
      const response = await stack.http(role, '/rpc/graphql', GRAPHQL);
      expect(response.status).toBe(200);
      expect(response.body).not.toHaveProperty('errors');
      expect(includes(response.body, 'ObjectSyntheticMarker')).toBe(false);
      checkDisclosure(
        includes(response.body, 'EnumSyntheticMarker'),
        `${role} GraphQL enum with no table grant`,
      );
    },
  );

  it('type USAGE withdrawal removes the enum from GraphQL but leaves catalogue SQL readable', async () => {
    await stack.sql.unsafe('revoke usage on type metadata_probe.probe_enum from public');
    try {
      for (const role of API_ROLES) {
        // oxlint-disable-next-line no-await-in-loop -- each role is observed independently
        const response = await stack.http(role, '/rpc/graphql', GRAPHQL);
        expect(response.status).toBe(200);
        expect(response.body).not.toHaveProperty('errors');
        expect(includes(response.body, 'EnumSyntheticMarker')).toBe(false);
        // oxlint-disable-next-line no-await-in-loop -- one connection owns the current role
        const rows = await stack.asRole(role, CATALOGUES[2][1]);
        expect(rows).toMatchObject([{ exposed: true }]);
      }
    } finally {
      await stack.sql.unsafe('grant usage on type metadata_probe.probe_enum to public');
    }
  });

  // oxlint-disable-next-line max-lines-per-function -- one SELECT grant and cache refresh for the HTTP cases
  describe('admitted table metadata over HTTP', () => {
    beforeAll(async () => {
      await stack.sql.unsafe(
        `grant select on metadata_probe.object_synthetic_marker to anon,authenticated,service_role; notify pgrst,'reload schema'`,
      );
      await waitForAdmittedTable(stack);
    });
    afterAll(async () => {
      await stack?.sql.unsafe(
        'revoke select on metadata_probe.object_synthetic_marker from anon,authenticated,service_role',
      );
    });
    it.each(
      API_ROLES.flatMap((role) =>
        [
          'DefaultSyntheticMarker',
          'EnumSyntheticMarker',
          'object_synthetic_marker',
          'column_synthetic_marker',
        ].map((marker) => ({ role, marker })),
      ),
    )('$role OpenAPI publishes $marker when the table has SELECT', async ({ role, marker }) => {
      const response = await stack.http(role, '/');
      expect(response.status).toBe(200);
      checkDisclosure(includes(response.body, marker), `${role} OpenAPI ${marker}`);
    });
    it.each(API_ROLES)(
      '%s OpenAPI does not include shared descriptions or a routine body',
      async (role) => {
        const response = await stack.http(role, '/');
        expect(response.status).toBe(200);
        for (const marker of [
          'RoleDescriptionSyntheticMarker',
          'DatabaseDescriptionSyntheticMarker',
          'ExtensionDescriptionSyntheticMarker',
          'CastDescriptionSyntheticMarker',
          'BodySyntheticMarker',
        ]) {
          expect(includes(response.body, marker)).toBe(false);
        }
      },
    );
    it('the anonymous row request still returns no rows', async () => {
      expect(await stack.http('anon', '/object_synthetic_marker')).toEqual({
        status: 200,
        body: [],
      });
    });
    it('GraphQL publishes the admitted table name without the column default', async () => {
      const response = await stack.http('anon', '/rpc/graphql', GRAPHQL);
      expect(response.status).toBe(200);
      expect(response.body).not.toHaveProperty('errors');
      checkDisclosure(
        includes(response.body, 'ObjectSyntheticMarker'),
        'GraphQL admitted table name',
      );
      expect(includes(response.body, 'DefaultSyntheticMarker')).toBe(false);
    });
    it('admitted-table readiness succeeds after the default disappears from OpenAPI', async () => {
      await stack.sql.unsafe(
        `alter table metadata_probe.object_synthetic_marker alter column column_synthetic_marker drop default; notify pgrst,'reload schema'`,
      );
      try {
        await waitUntil(async () => {
          const response = await stack.http('anon', '/');
          return response.status === 200 && !includes(response.body, 'DefaultSyntheticMarker');
        });
        await waitForAdmittedTable(stack);
      } finally {
        await stack.sql.unsafe(
          `alter table metadata_probe.object_synthetic_marker alter column column_synthetic_marker set default 'DefaultSyntheticMarker'; notify pgrst,'reload schema'`,
        );
        await waitForAdmittedTable(stack);
      }
    }, 30_000);
  });
});
