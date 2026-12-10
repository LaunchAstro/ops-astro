// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nonPrivateRealtimeSends } from '../support/private-realtime-sends.ts';

const migrations = new URL('../../migrations/', import.meta.url);
const call = (argument: string) => `realtime.send('{}', 'event', 'topic'${argument})`;

// eslint-disable-next-line max-lines-per-function -- one static contract with adversarial SQL fixtures
describe('private Realtime sends', () => {
  it('every migration call passes literal true as its fourth argument', () => {
    const failures = readdirSync(migrations)
      .filter((name) => name.endsWith('.sql'))
      .flatMap((name) =>
        nonPrivateRealtimeSends(readFileSync(new URL(name, migrations), 'utf8')).map(
          (expression) => `${name}: ${expression}`,
        ),
      );
    expect(failures).toStrictEqual([]);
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
