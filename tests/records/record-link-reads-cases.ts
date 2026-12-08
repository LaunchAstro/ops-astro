// SPDX-License-Identifier: AGPL-3.0-only
//
// The cases link-reads-skip-ended-links.test.ts gives the reader of
// record_links reads (#2673): the queries the ticket lists, further shapes
// that keep ended links, reads that cannot return one, and whole files.

/** The queries #2673 lists: each returns an ended contact link, and each a text scan cleared. */
export const TICKET: readonly (readonly [string, string])[] = [
  [
    'a read of ended contact links',
    "select l.id from record_links l where l.link_type = 'contact' and l.ended_at is not null",
  ],
  [
    'a read that only selects ended_at',
    "select l.ended_at from record_links l where l.link_type = 'contact'",
  ],
  [
    'a read that keeps ended links through an or',
    "select l.id from record_links l where l.link_type = 'contact' and (l.ended_at is null or l.role = 'Owner')",
  ],
  [
    'a read that only selects whether a link is live',
    "select l.id, l.ended_at is null as live from record_links l where l.link_type = 'contact'",
  ],
  [
    'a read that selects a liveness joined by and',
    "select l.id, true and l.ended_at is null as live from record_links l where l.link_type = 'contact'",
  ],
  [
    'a read that selects its liveness in a later lateral select',
    "select l.id, card.live from record_links l cross join lateral (select true and l.ended_at is null as live) card where l.business_id = $1 and l.from_record_id = $2 and l.link_type = 'contact'",
  ],
  [
    'a read that selects its liveness in an exists subquery',
    "select l.id from record_links l where l.business_id = $1 and l.link_type = 'contact' and exists (select true and l.ended_at is null as live)",
  ],
  [
    'a read whose liveness sits under a not',
    "select l.id from record_links l where l.link_type = 'contact' and not (false and l.ended_at is null)",
  ],
];

/** Further shapes that keep ended links: hostile cases for the reader. */
export const KEEPS: readonly (readonly [string, string])[] = [
  [
    'a read with no type and no end',
    'select to_record_id from record_links where business_id = $1',
  ],
  [
    'a read of contact links that keeps ended ones',
    "select l.id from public.record_links l where l.link_type = 'contact'",
  ],
  [
    'a join that keeps ended links',
    'select r.id from records r join record_links l on l.to_record_id = r.id',
  ],
  [
    'a liveness test in the on of the kept side of a left join',
    'select l.id from record_links l left join records r on r.id = l.to_record_id and l.ended_at is null',
  ],
  [
    'a liveness test in the on of a full join',
    'select l.id from record_links l full join records r on r.id = l.to_record_id and l.ended_at is null',
  ],
  [
    "another table's ended_at",
    "select l.id from record_links l join people p on p.id = l.to_record_id where p.ended_at is null and l.link_type = 'contact'",
  ],
  [
    'an unqualified ended_at beside a join',
    'select l.id from record_links l join memberships m on m.person_id = l.to_record_id where ended_at is null',
  ],
  [
    'a liveness test only in a subquery of its own',
    'select l.id from record_links l where l.id in (select k.id from record_links k where k.ended_at is null)',
  ],
  [
    'a union branch that keeps ended links',
    "select l.id from record_links l where l.ended_at is null union select k.id from record_links k where k.link_type = 'contact'",
  ],
  [
    'a never-ending type under an or',
    "select l.id from record_links l where (l.link_type = 'blocks' or l.link_type = 'contact')",
  ],
  [
    'a list of types that holds the ending one',
    "select l.id from record_links l where l.link_type in ('blocks', 'contact')",
  ],
  ['a type ruled out, not named', "select l.id from record_links l where l.link_type <> 'blocks'"],
  [
    'a liveness test inside coalesce',
    "select l.id from record_links l where coalesce(l.ended_at is null, true) and l.link_type = 'contact'",
  ],
  [
    'a self join that leaves only the other side live',
    "select l.id from record_links l join record_links k on k.from_record_id = l.to_record_id and k.ended_at is null where l.link_type = 'contact'",
  ],
  [
    'a common table expression of every link',
    'with k as (select * from record_links) select id from k',
  ],
  [
    'renamed columns',
    'select l.id from record_links l (id, business_id, link_type, from_record_id, to_record_id, created_at, ended_at) where l.ended_at is null',
  ],
  [
    'a marker that does not follow the read',
    "select l.role from record_links l join records r on r.id = l.to_record_id -- reads ended links on purpose: the link brought back\n where l.link_type = 'contact'",
  ],
  [
    'a marker inside a string',
    "select l.id from record_links l where l.role = '-- reads ended links on purpose: x' and l.link_type = 'contact'",
  ],
  [
    'a marker with no reason',
    "select l.id from record_links l -- reads ended links on purpose:\n where l.link_type = 'contact'",
  ],
  ['a read that does not parse', 'select l.id from record_links l where'],
  ['a copy out of every link', 'copy record_links to stdout'],
  [
    'a sampled read after a comma',
    "select l.id from (values (1)) p(n), record_links l tablesample system (100) where l.link_type = 'contact'",
  ],
  [
    'a read qualified by its database',
    "select l.id from postgres.public.record_links l where l.link_type = 'contact'",
  ],
  [
    'a join alias whose column list renames ended_at',
    'select l.id from ((select null::timestamptz as blank) p cross join record_links l) as l (ended_at, business_id, id, link_type, from_record_id, to_record_id, created_at, role, started_at, actual_end) where l.ended_at is null',
  ],
  [
    'a purge that returns the links it removes',
    'delete from record_links l where l.business_id = $1 returning l.id',
  ],
];

/** Reads that cannot return an ended link. */
export const SKIPS: readonly (readonly [string, string])[] = [
  [
    'a read of blocks links',
    "select 1 from public.record_links l where l.link_type = 'blocks' and l.to_record_id = $1",
  ],
  [
    'a read of live contact links',
    "select l.id from record_links l where l.link_type = 'contact' and l.ended_at is null",
  ],
  ['a purge', 'delete from record_links where business_id = $1'],
  ['an insert', "insert into record_links (business_id, id, link_type) values ($1, $2, 'contact')"],
  [
    'an update of one link',
    'update public.record_links set role = $3 where business_id = $1 and id = $2',
  ],
  [
    'a history read that says why',
    "select l.role from record_links l -- reads ended links on purpose: the link brought back\n where l.link_type = 'contact' and l.ended_at is not null",
  ],
  [
    'a liveness test in the on of the side a left join nulls',
    'select e.id, l.to_record_id from audit_events e left join public.record_links l on l.from_record_id = e.subject_record_id and l.ended_at is null',
  ],
  [
    'a liveness test in the on of an inner join',
    'select r.id from records r join record_links l on l.to_record_id = r.id and l.ended_at is null',
  ],
  [
    'an unqualified liveness test on a lone read',
    'select to_record_id from record_links where ended_at is null',
  ],
  [
    'a list of never-ending types',
    "select l.id from record_links l where l.link_type in ('blocks', 'duplicated_from')",
  ],
  [
    'a liveness test in nested ands',
    "select l.id from record_links l where (l.business_id = $1 and (l.ended_at is null and l.role = 'x'))",
  ],
  [
    'a sampled read of live links',
    'select l.id from record_links l tablesample system (100) where l.ended_at is null',
  ],
  [
    'a live read qualified by its database',
    'select l.id from postgres.public.record_links l where l.ended_at is null',
  ],
  [
    'a purge that returns only live links',
    'delete from record_links l where l.ended_at is null returning l.id',
  ],
  [
    'a recursive read of blocks links',
    "with recursive down(id) as (select to_record_id from record_links where business_id = $1 and link_type = 'blocks' and from_record_id = $2 union select l.to_record_id from record_links l join down d on l.from_record_id = d.id where l.business_id = $1 and l.link_type = 'blocks') select id from down",
  ],
];

/** Whole files: SQL migrations and TypeScript modules built from parts. */
export const FILES: readonly (readonly [string, string, string, readonly string[]])[] = [
  [
    'a PL/pgSQL function that keeps ended links',
    'f.sql',
    "create function f() returns void language plpgsql as $$\nbegin\n  perform 1 from record_links l where l.link_type = 'contact';\nend $$;",
    ['f.sql:1'],
  ],
  [
    'a PL/pgSQL function that reads only live links',
    'f.sql',
    'create function f() returns void language plpgsql as $$\nbegin\n  perform 1 from record_links l where l.ended_at is null;\nend $$;',
    [],
  ],
  [
    'a string a PL/pgSQL function runs as SQL',
    'f.sql',
    "select 1;\ncreate function f() returns void language plpgsql as $$\nbegin\n  execute 'select 1 from record_links l where l.link_type = ''contact''';\nend $$;",
    ['f.sql:2'],
  ],
  [
    'a block that keeps ended links',
    'f.sql',
    'do $$ begin\n  perform 1 from record_links;\nend $$;',
    ['f.sql:1'],
  ],
  [
    'a SQL function that keeps ended links',
    'f.sql',
    "create function f() returns setof uuid language sql as $$ select id from record_links where link_type = 'contact' $$;",
    ['f.sql:1'],
  ],
  [
    'a liveness test from a constant',
    'q.ts',
    'const LIVE = `l.ended_at is null`;\nconst q = `select l.id from record_links l where ${LIVE}`;',
    [],
  ],
  [
    'a constant that lets ended links back through an or',
    'q.ts',
    "const ANY = `true or true`;\nconst q = `select l.id from record_links l where l.ended_at is null and ${ANY} and l.link_type = 'contact'`;",
    ['q.ts:2'],
  ],
  [
    'a part the reader cannot resolve',
    'q.ts',
    "export const q = (filter: string) => `select l.id from record_links l where l.link_type = 'contact' and ${filter}`;",
    ['q.ts:1'],
  ],
  [
    'the table named by a constant',
    'q.ts',
    "const LINKS = 'public.record_links';\nconst q = `select l.id from ${LINKS} l where l.link_type = 'contact'`;",
    ['q.ts:2'],
  ],
  ['a string that only names the table', 'q.ts', "const tables = ['records', 'record_links'];", []],
  [
    'a local declaration that shadows a live constant',
    'q.ts',
    "const LIVE = 'l.ended_at is null';\nfunction read(): string {\n  const LIVE = 'true';\n  return `select l.id from record_links l where l.link_type = 'contact' and ${LIVE}`;\n}",
    ['q.ts:4'],
  ],
  [
    'a query joined from strings with +',
    'q.ts',
    "const table = 'record_links';\nconst q = `select l.id from ` + table + ` l where l.link_type = 'contact'`;",
    ['q.ts:2'],
  ],
  [
    'a live query joined from strings with +',
    'q.ts',
    "const table = 'record_links';\nconst q = 'select l.id from ' + table + ' l where l.ended_at is null';",
    [],
  ],
  [
    "a parameter in a table's place",
    'q.ts',
    "const read = (table: string) => `select l.id from ${table} l where l.link_type = 'contact'`;\nread('record_links');",
    ['q.ts:1'],
  ],
  [
    'a block whose language comes first',
    'f.sql',
    "do language plpgsql $$ begin raise notice 'ended ids: %', (select array_agg(l.id) from record_links l where l.link_type = 'contact'); end $$;",
    ['f.sql:1'],
  ],
  [
    'SQL a function joins with || and runs',
    'f.sql',
    "create function pg_temp.dynamic_links() returns setof uuid language plpgsql as $$ begin return query execute 'select l.id from ' || 'record_links l where l.link_type = ''contact'''; end $$;",
    ['f.sql:1'],
  ],
  [
    'SQL a function formats and runs',
    'f.sql',
    "create function pg_temp.formatted() returns setof uuid language plpgsql as $$ begin return query execute format('select l.id from %I l', 'record_links'); end $$;",
    ['f.sql:1'],
  ],
];
