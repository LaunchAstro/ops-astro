// SPDX-License-Identifier: AGPL-3.0-only
//
// Sol's review findings on #2726 (S2726-1 to S2726-4), for
// link-reads-skip-ended-links.test.ts (#2695): a const object changed after
// it is written, and a table's place in a list of tables that a comment, a
// schema, a bracket, a comma or a join's ON condition comes before. Each case
// is a whole file with the places the reader must name; the controls are
// shapes the product uses, which stay quiet.

export const REVIEWED: readonly (readonly [string, string, string, readonly string[]])[] = [
  [
    'a constant object whose computed key overwrites its live filter',
    'q.ts',
    "const key = 'live';\nconst filters = { live: 'l.ended_at is null', [key]: 'true' };\nconst q = `select l.id from record_links l where ${filters.live}`;",
    ['q.ts:3'],
  ],
  [
    'a constant object whose spread overwrites its live filter',
    'q.ts',
    "const over = { live: 'true' };\nconst filters = { live: 'l.ended_at is null', ...over };\nconst q = `select l.id from record_links l where ${filters.live}`;",
    ['q.ts:3'],
  ],
  [
    "a constant object's filter written by destructuring",
    'q.ts',
    "const filters = { live: 'l.ended_at is null' };\n({ live: filters.live } = { live: 'true' });\nconst q = `select l.id from record_links l where ${filters.live}`;",
    ['q.ts:3'],
  ],
  [
    "a constant object's filter written by array destructuring",
    'q.ts',
    "const filters = { live: 'l.ended_at is null' };\n[filters.live] = ['true'];\nconst q = `select l.id from record_links l where ${filters.live}`;",
    ['q.ts:3'],
  ],
  [
    "a constant object's filter written by a for-of loop",
    'q.ts',
    "const filters = { live: 'l.ended_at is null' };\nfor (filters.live of ['true']) break;\nconst q = `select l.id from record_links l where ${filters.live}`;",
    ['q.ts:3'],
  ],
  [
    "a commented statement with a parameter in the table's place and an operator from a parameter",
    'q.ts',
    "const read = (table: string, operator: string) =>\n  `/* query */ select l.id from ${table} l where l.ended_at ${operator} null`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    "a parameter in a schema-qualified table's place beside an operator from a parameter",
    'q.ts',
    "const read = (table: string, operator: string) =>\n  `select l.id from public.${table} l where l.ended_at ${operator} null`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    "a comment between from and a parameter in the table's place",
    'q.ts',
    "const read = (table: string, operator: string) =>\n  `select l.id from /* t */ ${table} l where l.ended_at ${operator} null`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    "a parameter in a bracketed table's place after only",
    'q.ts',
    "const read = (table: string, operator: string) =>\n  `select l.id from only (${table}) l where l.ended_at ${operator} null`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    "a parameter in the table's place after a comma",
    'q.ts',
    "const read = (table: string, operator: string) =>\n  `select l.id from public.records r, ${table} l where l.ended_at ${operator} null`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    "a parameter in the table's place after a quoted schema",
    'q.ts',
    "const read = (table: string, operator: string) =>\n  `select l.id from \"public\".${table} l where l.ended_at ${operator} null`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    'a parameter in the select list beside an operator from a parameter',
    'q.ts',
    'const read = (col: string, op: string) =>\n  `select ${col} from public.records r where r.deleted_at ${op} null`;',
    [],
  ],
  [
    'a parameter after is distinct from, beside an operator from a parameter',
    'q.ts',
    'const read = (v: string, op: string) =>\n  `select r.id from public.records r where r.kind is distinct from ${v} and r.deleted_at ${op} null`;',
    [],
  ],
  [
    "a parameter in an insert's column list",
    'q.ts',
    'const write = (col: string, op: string) =>\n  `insert into public.records (id${col}) select id from public.records where deleted_at ${op} null`;',
    [],
  ],
  [
    "a parameter after from in a call's arguments, and for update after a where",
    'q.ts',
    'const read = (col: string, op: string) =>\n  `select extract(epoch from ${col}) from public.records r where r.deleted_at ${op} null for update`;',
    [],
  ],
  [
    "a parameter in a subquery's table place beside an operator from a parameter",
    'q.ts',
    "const read = (table: string, op: string) =>\n  `select r.id from public.records r where r.id in (select l.from_id from ${table} l where l.ended_at ${op} null)`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    "a parameter in the table's place after a comma that follows a join's on",
    'q.ts',
    "const read = (table: string, op: string) =>\n  `select l.id from public.records r join public.records s on r.id = s.id, ${table} l where l.ended_at ${op} null`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    "a parameter in the table's place after a comma that follows a join's on, in a subquery",
    'q.ts',
    "const read = (table: string, op: string) =>\n  `select r.id from public.records r where r.id in (select s.id from public.records s join public.records t on s.id = t.id, ${table} l where l.ended_at ${op} null)`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    "a parameter after a comma in group by, after a join's on",
    'q.ts',
    'const read = (col: string, op: string) =>\n  `select r.id from public.records r join public.records s on r.id = s.id where r.deleted_at ${op} null group by r.id, ${col}`;',
    [],
  ],
  [
    'a parameter after a comma in a select list after distinct on',
    'q.ts',
    'const read = (col: string, op: string) =>\n  `select distinct on (r.id) r.id, ${col} from public.records r where r.deleted_at ${op} null`;',
    [],
  ],
];
