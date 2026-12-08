// SPDX-License-Identifier: AGPL-3.0-only
//
// Queries assembled from constants beside pieces that do not resolve, for
// link-reads-skip-ended-links.test.ts (#2695, the remainder of Sol's S2694-5
// on #2694). The reader decides on what a query's pieces can make at run
// time, never on how its source is spelled. Each case is a whole file with
// the places the reader must name; a live twin passes where every piece is
// known.

const PREFIX = "const prefix = 'select l.id from ';\n";
const TABLE = "const links = 'record_links';\n";
const ENDED = '" l where l.link_type = \'contact\'"';
const LIVE = "' l where l.ended_at is null'";

export const ASSEMBLED: readonly (readonly [string, string, string, readonly string[]])[] = [
  [
    "Sol's proof: a constant prefix and the table's name beside a parameter",
    'q.ts',
    `${PREFIX}const read = (suffix: string) => (prefix + 'record_links') + suffix;\nread(${ENDED});`,
    ['q.ts:2'],
  ],
  [
    "the table's name in a template between a constant and a parameter",
    'q.ts',
    `${PREFIX}const read = (suffix: string) => \`\${prefix}record_links\${suffix}\`;`,
    ['q.ts:2'],
  ],
  [
    'a constant prefix and a constant table name beside a parameter',
    'q.ts',
    `${PREFIX}${TABLE}const read = (suffix: string) => (prefix + links) + suffix;\nread(${ENDED});`,
    ['q.ts:3'],
  ],
  [
    'a query whose every piece is a constant',
    'q.ts',
    `${PREFIX}${TABLE}const ended = ${ENDED};\nconst q = prefix + links + ended;`,
    ['q.ts:4'],
  ],
  [
    'a live query whose every piece is a constant',
    'q.ts',
    `${PREFIX}${TABLE}const live = ${LIVE};\nconst q = prefix + links + live;`,
    [],
  ],
  [
    "a parameter in the table's place after a constant prefix",
    'q.ts',
    `${PREFIX}const read = (t: string) => prefix + t + ${ENDED};\nread('record_links');`,
    ['q.ts:2'],
  ],
  [
    "a parameter in the table's place in a template after a constant prefix",
    'q.ts',
    `${PREFIX}const read = (t: string) => \`\${prefix}\${t} l\`;`,
    ['q.ts:2'],
  ],
  [
    "a parameter glued to part of the table's name",
    'q.ts',
    `${PREFIX}const read = (rest: string) => prefix + 'record' + rest;\nread("_links l where l.link_type = 'contact'");`,
    ['q.ts:2'],
  ],
  [
    "a parameter before a constant table, where the query's keyword goes",
    'q.ts',
    `${TABLE}const read = (head: string) => head + links;\nread('select l.id from ');`,
    ['q.ts:2'],
  ],
  [
    'a query grown with +=',
    'q.ts',
    `${TABLE}let q = 'select l.id from ';\nq += links;\nq += ${ENDED};`,
    ['q.ts:3'],
  ],
  [
    "a query joined from an array's constants",
    'q.ts',
    `${PREFIX}${TABLE}const q = [prefix, links, ${ENDED}].join('');`,
    ['q.ts:3'],
  ],
  [
    "a live query joined from an array's constants",
    'q.ts',
    `${PREFIX}${TABLE}const q = [prefix, links, ${LIVE}].join('');`,
    [],
  ],
  [
    'a query joined with concat',
    'q.ts',
    `${PREFIX}${TABLE}const q = prefix.concat(links, ${ENDED});`,
    ['q.ts:3'],
  ],
  [
    'a live query joined with concat',
    'q.ts',
    `${PREFIX}${TABLE}const q = prefix.concat(links, ${LIVE});`,
    [],
  ],
  [
    "a label that qualifies a name with the table's",
    'q.ts',
    'const label = (index: string) => `record_links.${index}`;',
    [],
  ],
  [
    'a message with from beside a parameter',
    'q.ts',
    'const message = (place: string) => `Moved from ${place}, with ${place} kept`;',
    [],
  ],
  [
    "a live call of a builder whose table's name sits beside a parameter",
    'q.ts',
    `${PREFIX}const read = (suffix: string) => (prefix + 'record_links') + suffix;\nread(${LIVE});`,
    ['q.ts:2'],
  ],
  [
    "a parameter in a schema-qualified table's place",
    'q.ts',
    `${PREFIX}const read = (t: string) => \`\${prefix}public.\${t} l\`;`,
    ['q.ts:2'],
  ],
  [
    "a parameter before the table's schema-qualified name",
    'q.ts',
    "const read = (head: string) => head + 'public.record_links l';",
    ['q.ts:1'],
  ],
  [
    "a parameter in the table's place beside a parameter that is not a name",
    'q.ts',
    "const read = (table: string, direction: string) =>\n  `select l.id from ${table} l order by l.id ${direction}`;\nread('record_links', 'asc');",
    ['q.ts:2'],
  ],
  [
    "a parameter in the table's place after a select modifier from a parameter",
    'q.ts',
    'const read = (table: string, modifier: string) => `select ${modifier} l.id from ${table} l`;',
    ['q.ts:1'],
  ],
  [
    "a constant object's filter that the module rewrites",
    'q.ts',
    "const filters = { live: 'l.ended_at is null' };\nfilters.live = 'true';\nconst q = `select l.id from record_links l where ${filters.live}`;",
    ['q.ts:3'],
  ],
  [
    "a constant object's live filter that the module only reads",
    'q.ts',
    "const filters = { live: 'l.ended_at is null' };\nconst q = `select l.id from record_links l where ${filters.live}`;",
    [],
  ],
  [
    "a constant object's filter that the module hands on",
    'q.ts',
    "const filters = { live: 'l.ended_at is null' };\nObject.assign(filters, { live: 'true' });\nconst q = `select l.id from record_links l where ${filters.live}`;",
    ['q.ts:3'],
  ],
  [
    'a table chosen from a constant object by a parameter',
    'q.ts',
    "const TABLE_OF = { task: 'public.records', link: 'public.record_links' };\nconst read = (kind: 'task' | 'link') => `select 1 from ${TABLE_OF[kind]} where id = $1`;",
    ['q.ts:2'],
  ],
  [
    'an array of fragments filtered and joined',
    'q.ts',
    "function read(onlyLive: boolean): string {\n  return ['select l.id from', 'record_links l', onlyLive && 'where l.ended_at is null']\n    .filter(Boolean)\n    .join(' ');\n}",
    ['q.ts:2'],
  ],
  [
    "the table's name joined from two constants after a parameter",
    'q.ts',
    "const kind = 'record';\nfunction read(head: string): string {\n  return head + kind + '_links l';\n}\nread('select l.id from ');",
    ['q.ts:3'],
  ],
  [
    "a parameter in the table's place beside a parameter no name can fill",
    'q.ts',
    "const read = (table: string, position: string) =>\n  `select l.id from ${table} l order by l.id nulls ${position}`;\nread('record_links', 'first');",
    ['q.ts:2'],
  ],
  [
    "a parameter in the table's place beside an operator from a parameter",
    'q.ts',
    "const read = (table: string, operator: string) =>\n  `select l.id from ${table} l where l.ended_at ${operator} null`;\nread('record_links', 'is not');",
    ['q.ts:2'],
  ],
  [
    'an array of fragments whose table is its bare name, filtered and joined',
    'q.ts',
    "function read(onlyLive: boolean): string {\n  return ['select id from', 'record_links', onlyLive && 'where ended_at is null']\n    .filter(Boolean)\n    .join(' ');\n}",
    ['q.ts:2'],
  ],
  [
    'an array holding a live query and a name',
    'q.ts',
    "const reads = ['select l.id from record_links l where l.ended_at is null', 'records'];",
    [],
  ],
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
];
