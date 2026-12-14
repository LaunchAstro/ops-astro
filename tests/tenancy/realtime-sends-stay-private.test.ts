// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nonPrivateRealtimeSends } from '../support/private-realtime-sends.ts';

const migrations = new URL('../../migrations/', import.meta.url);
// Read by a person: these catalogue checks only select from pg_db_role_setting
// (search_path, lo_compat_privileges and PostgREST schema settings) and write
// no setting. Pinned by content, so any edit loses the exemption.
const storeReadsReviewed = new Map([
  [
    '20261211144531_api_roles_outside_public_policies_check.sql',
    'd787b7164b3d7144c8be71a03ccc315f2188809ba83da9d863f7e898e9e58bd9',
  ],
  [
    '20261213171414_api_roles_catalogue_state_check.sql',
    'ed84008ae7efde72a1a60e4b6e724c610e4d9489fdf5f3e0eb2cabd6faa5492f',
  ],
  [
    '20261213201527_api_roles_exposed_comments_check.sql',
    '3af6ad528d381803a6fcfd1ecadc686cdada0cf0b9fd3515ea31c4b74a80adc8',
  ],
]);
const reviewed = (name: string, sql: string) =>
  storeReadsReviewed.get(name) === createHash('sha256').update(sql).digest('hex');
const call = (argument: string) => `realtime.send('{}', 'event', 'topic'${argument})`;

// eslint-disable-next-line max-lines-per-function -- one static contract with adversarial SQL fixtures
describe('private Realtime sends', () => {
  it('every migration call passes literal true as its fourth argument', () => {
    const failures = readdirSync(migrations)
      .filter((name) => name.endsWith('.sql'))
      .flatMap((name) => {
        const sql = readFileSync(new URL(name, migrations), 'utf8');
        return nonPrivateRealtimeSends(sql, reviewed(name, sql)).map(
          (expression) => `${name}: ${expression}`,
        );
      });
    expect(failures).toStrictEqual([]);
  });

  it('lifts only the setting-store refusal for a reviewed file', () => {
    const read = 'select setconfig from pg_db_role_setting;';
    expect(() => nonPrivateRealtimeSends(read)).toThrow(/setting storage/u);
    expect(nonPrivateRealtimeSends(read, true)).toStrictEqual([]);
    expect(nonPrivateRealtimeSends(`${read} select ${call(', false')};`, true)).toHaveLength(1);
    expect(() => nonPrivateRealtimeSends('set standard_conforming_strings = off;', true)).toThrow(
      /standard_conforming_strings/u,
    );
  });

  it('pins each reviewed file to a migration that still exists', () => {
    for (const name of storeReadsReviewed.keys()) {
      expect(reviewed(name, readFileSync(new URL(name, migrations), 'utf8'))).toBe(true);
    }
  });

  it.each([
    '',
    ', false',
    ', null',
    ', $4',
    ', private_flag',
    ', true or false',
    ", 'true'::boolean",
    ', true::boolean',
    ', private => true',
    ', true, false',
  ])('refuses a missing or non-literal fourth argument: %s', (argument) => {
    expect(nonPrivateRealtimeSends(`select ${call(argument)}`)).toHaveLength(1);
  });

  it.each(['true', 'TRUE', '(true)', '/* private */ true'])(
    'accepts a literal boolean: %s',
    (argument) => {
      expect(nonPrivateRealtimeSends(`select ${call(`, ${argument}`)}`)).toStrictEqual([]);
    },
  );

  it.each([
    'REALTIME . SEND',
    '"realtime" /* schema */ . "send"',
    String.raw`U&"realtim\0065".send`,
    String.raw`realtime.U&"s\0065nd"`,
    String.raw`U&"realtim!0065" UESCAPE '!'.U&"s@0065nd" UESCAPE '@'`,
    String.raw`U&"\+000072ealtime".U&"\0073end"`,
  ])('resolves the PostgreSQL function name: %s', (name) => {
    expect(nonPrivateRealtimeSends(`select ${name}(1, 2, 3, false)`)).toHaveLength(1);
    expect(nonPrivateRealtimeSends(`select ${name}(1, 2, 3, true)`)).toStrictEqual([]);
  });

  it.each(['send', '"send"', String.raw`U&"s!0065nd" UESCAPE '!'`])(
    'checks an unqualified call that search_path can resolve to Realtime: %s',
    (name) => {
      const sql = `create function f() returns void language plpgsql
        set search_path = pg_catalog, realtime as $$
        begin perform ${name}('{}', 'e', 't', false); end $$;`;
      expect(nonPrivateRealtimeSends(sql)).toHaveLength(1);
      expect(nonPrivateRealtimeSends(sql.replace('false', 'true'))).toStrictEqual([]);
      expect(nonPrivateRealtimeSends(`select ${name}(1, 2, 3)`)).toHaveLength(1);
      expect(nonPrivateRealtimeSends(`select ${name}(1, 2, 3, private_flag)`)).toHaveLength(1);
    },
  );

  it('keeps nested expressions and string punctuation inside their arguments', () => {
    const payload = `jsonb_build_object('r', coalesce(revision, 0), 'text', 'a,b)')`;
    expect(
      nonPrivateRealtimeSends(`select realtime.send(${payload}, event, topic, false)`),
    ).toHaveLength(1);
    expect(
      nonPrivateRealtimeSends(`select realtime.send(${payload}, event, topic, true)`),
    ).toStrictEqual([]);
    expect(
      nonPrivateRealtimeSends(`select realtime.send(${call(', false')}, 'e', 't', true)`),
    ).toHaveLength(1);
  });

  it.each([
    `do $body$ begin perform ${call(', false')}; end $body$;`,
    `create function send_it() returns void language plpgsql as $$
      begin perform ${call(', false')}; end $$;`,
    `create function send_it() returns void language sql as '${call(', false').replaceAll("'", "''")}';`,
    String.raw`do $$ begin execute E'select realtime.send(\'{}\', \'e\', \'t\', false)'; end $$;`,
    `do $$ begin execute $sql$select ${call(', false')}$sql$; end $$;`,
    String.raw`do $$ begin execute U&'select realtim!0065.send(1,2,3,false)' UESCAPE '!'; end $$;`,
    String.raw`do U&'begin perform realtim\0065.send(1,2,3,false); end';`,
    `do $$ begin execute 'select real'\n 'time.send(1,2,3,false)'; end $$;`,
    String.raw`do E'begin perform U&"realtim\\0065".send(1,2,3,false); end';`,
  ])('checks function bodies and literal dynamic SQL: %s', (sql) => {
    expect(nonPrivateRealtimeSends(sql)).toHaveLength(1);
    expect(nonPrivateRealtimeSends(sql.replaceAll('false', 'true'))).toStrictEqual([]);
  });

  it('ignores comments and different names, including escaped quotes', () => {
    expect(
      nonPrivateRealtimeSends(`-- ${call(', false')}
      /* outer /* nested */ ${call(', false')} */
      select other.send(1,2,3,false), realtime.send_other(false),
        "REALTIME".send(1,2,3,false), "real""time".send(1,2,3,false),
        realtime."se""nd"(1,2,3,false)`),
    ).toStrictEqual([]);
  });

  it.each([
    'set standard_conforming_strings = off;',
    'set local standard_conforming_strings to false;',
    'set session "standard_conforming_strings" = 0;',
    String.raw`set U&"standard_conforming_string\0073" = off;`,
    'alter database example set standard_conforming_strings = off;',
    'alter role example set standard_conforming_strings = off;',
    'alter function example() set standard_conforming_strings = off;',
    "select set_config('standard_conforming_strings', 'off', false);",
    String.raw`select pg_catalog.set_config(E'standard_conforming_string\163', 'off', true);`,
    String.raw`select set_config(U&'standard_conforming_string!0073' UESCAPE '!', 'off', true);`,
    "do $$ begin execute 'set standard_conforming_strings = off'; end $$;",
    'reset standard_conforming_strings;',
    'set standard_conforming_strings = on;',
  ])('refuses a reference that can change the string interpretation: %s', (setting) => {
    for (const flag of ['false', 'true']) {
      expect(() => nonPrivateRealtimeSends(`${setting} select ${call(`, ${flag}`)};`)).toThrow(
        /standard_conforming_strings/u,
      );
    }
  });

  it('refuses function-local non-default strings before inspecting an escaped body', () => {
    const sql = String.raw`create function example() returns void
      set standard_conforming_strings = off language plpgsql as $body$
      begin execute 'select realtime.send(\'{}\', \'event\', \'topic\', false)'; end
      $body$;`;
    expect(() => nonPrivateRealtimeSends(sql)).toThrow(/standard_conforming_strings/u);
  });

  it.each([
    "'{standard_conforming_strings=off,x=don''t}'",
    "'{STANDARD_CONFORMING_STRINGS=off,x=don''t}'",
    String.raw`'{standard\_conforming_strings=off,x=don''t}'`,
    `'{"standard_conforming_strings=off","x=don''t"}'`,
    String.raw`E'{standard_conforming_string\163=off,x=don''t}'`,
    String.raw`U&'{standard_conforming_string!0073=off,x=don''t}' UESCAPE '!'`,
    "'{standard_conforming_'\n 'strings=off,x=don''t}'",
  ])('refuses stored setting text before trying to lex it as SQL: %s', (literal) => {
    expect(() => nonPrivateRealtimeSends(`select ${literal}::text[];`)).toThrow(
      /standard_conforming_strings/u,
    );
  });

  it.each([
    'pg_db_role_setting',
    'pg_settings',
    'proconfig',
    'setconfig',
    '"pg_db_role_setting"',
    'PG_SETTINGS',
    String.raw`U&"pg_db_role_settin!0067" UESCAPE '!'`,
    String.raw`U&"proconfi\0067"`,
  ])('refuses direct setting-store references even without a literal setting: %s', (name) => {
    expect(() => nonPrivateRealtimeSends(`select ${name};`)).toThrow(/setting storage/u);
  });

  it.each([
    `insert into pg_catalog.pg_db_role_setting values (1, 2, source());`,
    `update only pg_db_role_setting set setconfig = source();`,
    `copy pg_db_role_setting from stdin;`,
    `with changed as (update pg_settings set setting = source() returning *) select * from changed;`,
    `update pg_proc set proconfig = source();`,
    `do $$ begin update pg_db_role_setting set setconfig = source(); end $$;`,
    `do $$ begin execute $sql$update pg_db_role_setting set setconfig = source()$sql$; end $$;`,
    `do $$ begin execute 'update pg_db_role_setting set setconfig = ''{'
      || 'value}'' where true'; end $$;`,
    `do $$ begin execute format('%s%s', 'update PG_SETTINGS set setting = ''', 'off'''); end $$;`,
    `select 'update pg_proc set proconfig = ''{';`,
    `select 'setconfig = ''{';`,
  ])('refuses catalog writes and non-lexing dynamic fragments: %s', (sql) => {
    expect(() => nonPrivateRealtimeSends(sql)).toThrow(/setting storage/u);
  });

  it('keeps unrelated catalog reads, data and commented setting stores supported', () => {
    expect(
      nonPrivateRealtimeSends(`select proname from pg_catalog.pg_proc;
        select '{x=don''t}'::text[];
        -- pg_db_role_setting standard_conforming_strings
        /* proconfig pg_settings /* setconfig */ */
        select ${call(', true')};`),
    ).toStrictEqual([]);
  });

  it.each(['plpython3u', 'plpythonu', 'plv8', 'plperl', 'c', 'internal'])(
    'refuses unsupported executable language %s even when its body cannot lex as SQL',
    (language) => {
      for (const flag of ['false', 'true']) {
        const comment = language.startsWith('plpython') ? '#' : '//';
        const execute = language.startsWith('plpython') ? 'plpy.execute' : 'plv8.execute';
        const body = `${comment} don't parse this as SQL\n${execute}("select ${call(`, ${flag}`)}")`;
        for (const sql of [
          `create function example() returns void language ${language} as $b$${body}$b$;`,
          `create procedure example() as $b$${body}$b$ language '${language}';`,
          `do language "${language}" $b$${body}$b$;`,
          `do $b$${body}$b$ language ${language};`,
        ]) {
          expect(() => nonPrivateRealtimeSends(sql)).toThrow(/Unsupported executable language/u);
        }
      }
    },
  );

  it.each([
    String.raw`U&"plpyt!0068on3u" UESCAPE '!'`,
    String.raw`E'plpyt\150on3u'`,
    "'plpy'\n 'thon3u'",
  ])('decodes unsupported language names: %s', (language) => {
    expect(() =>
      nonPrivateRealtimeSends(`do language ${language} $$ // don't\n ${call(', false')} $$;`),
    ).toThrow(/Unsupported executable language/u);
  });

  it('refuses unsupported languages inside literal dynamic SQL', () => {
    const sql = `do $$ begin execute $ddl$create function example() returns void
      language plv8 as $js$// don't\n plv8.execute("select ${call(', false')}")$js$;$ddl$; end $$;`;
    expect(() => nonPrivateRealtimeSends(sql)).toThrow(/Unsupported executable language/u);
  });

  it.each(['sql', 'plpgsql', 'SQL', '"sql"', "'plpgsql'", String.raw`U&"plpgsq\006c"`])(
    'keeps public-send mutations visible in supported language %s',
    (language) => {
      const sql = `create function example() returns void as $$select ${call(', false')};$$
        language ${language};`;
      expect(nonPrivateRealtimeSends(sql)).toHaveLength(1);
      expect(nonPrivateRealtimeSends(sql.replace('false', 'true'))).toStrictEqual([]);
    },
  );

  it('ignores unsupported declarations in SQL comments', () => {
    expect(
      nonPrivateRealtimeSends(`-- set standard_conforming_strings = off;
      /* language plpython3u /* language plv8 */ */ select ${call(', true')}`),
    ).toStrictEqual([]);
  });

  it('uses UTF-8 token boundaries after non-ASCII text', () => {
    expect(nonPrivateRealtimeSends(`select 'é🛰'; select ${call(', false')}`)).toHaveLength(1);
  });

  it('reports separate non-private calls', () => {
    expect(
      nonPrivateRealtimeSends(`select ${call(', false')}; select ${call(', null')}`),
    ).toHaveLength(2);
  });

  it.each([
    ['20261013010200_model_call_carriers.sql', 'realtime.send($1, $2, $3, true)'],
    [
      '20261207100000_live_realtime_publish.sql',
      "realtime.send(jsonb_build_object('r', revision), event, topic, true)",
    ],
  ])('detects public-send mutations in the existing caller: %s', (name, original) => {
    const source = readFileSync(new URL(name, migrations), 'utf8');
    expect(source.split(original)).toHaveLength(2);
    for (const argument of ['', ', false', ', private_flag']) {
      const replacement = original.replace(/, true\)$/u, `${argument})`);
      expect(nonPrivateRealtimeSends(source.replace(original, replacement))).toHaveLength(1);
    }
  });
});
