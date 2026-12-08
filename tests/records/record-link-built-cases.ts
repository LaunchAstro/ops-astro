// SPDX-License-Identifier: AGPL-3.0-only
//
// Queries built from pieces, for link-reads-skip-ended-links.test.ts (#2673,
// Sol's fix check of #2694: S2694-5 and S2694-9). Each is a whole file, with
// the places the reader must name; a live twin of each must pass.

export const BUILT: readonly (readonly [string, string, string, readonly string[]])[] = [
  [
    'a + join in brackets',
    'q.ts',
    "const table = 'record_links';\nconst q = ('select l.id from ' + table) + (' l where ' + \"l.link_type = 'contact'\");",
    ['q.ts:2'],
  ],
  [
    'a live + join in brackets',
    'q.ts',
    "const table = 'record_links';\nconst q = ('select l.id from ' + table) + (' l where ' + 'l.ended_at is null');",
    [],
  ],
  [
    "a + join with a parameter in a table's place",
    'q.ts',
    "const read = (table: string) => 'select l.id from ' + table + \" l where l.link_type = 'contact'\";\nread('record_links');",
    ['q.ts:1'],
  ],
  [
    "a + join nested twice with a parameter in a table's place",
    'q.ts',
    "function read(table: string): string {\n  return ('select l.id ' + ('from ' + table)) + \" l where l.link_type = 'contact'\";\n}",
    ['q.ts:2'],
  ],
  [
    'a fragment that takes its table from a parameter',
    'q.ts',
    'const from = (table: string) => ` from ${table} l join public.records r on r.id = l.to_record_id`;',
    ['q.ts:1'],
  ],
  [
    'SQL cut short by a cast before a function runs it',
    'f.sql',
    "create function pg_temp.truncated() returns setof uuid language plpgsql as $$ begin return query execute 'select l.id from record_links l where l.ended_at is null'::varchar(31); end $$;",
    ['f.sql:1'],
  ],
  [
    'SQL a function joins with || and a narrowing cast',
    'f.sql',
    "create function pg_temp.cut() returns setof uuid language plpgsql as $$ begin return query execute 'select l.id from record_links l' || cast(' where l.ended_at is null' as varchar(1)); end $$;",
    ['f.sql:1'],
  ],
  [
    'live SQL cast to text before a function runs it',
    'f.sql',
    "create function pg_temp.cast_live() returns setof uuid language plpgsql as $$ begin return query execute 'select l.id from record_links l where l.ended_at is null'::text; end $$;",
    [],
  ],
];
