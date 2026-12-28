// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: its reason is in tests/db/suites-history.json
//
// S0-1e and S0-6d: `S0-1 operator only`, continued: the promotion's saved
// report and arguments, Sol's criterion 14 proof, the operator's staging
// deploy and the operator's promotion. The fixtures are
// operator-only.fixture.ts; the refused callers are in operator-only.test.ts.

import { lstatSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  serverUrl,
  token,
  subjects,
  environment,
  operatorOnlyHooks,
} from './operator-only.fixture.ts';
import {
  PROMOTE,
  STAGED,
  LINE,
  manager,
  store,
  spawn,
  marks,
  COMMANDS,
  stagedInto,
} from './operator-only-commands.fixture.ts';
import type { FreshDatabase } from '../support/fresh-database.ts';
import { markMadeUp } from '../../scripts/ops/made-up-only.ts';
import { storedArtefact } from '../../scripts/ops/promotion.ts';
import { outputDigest } from '../../scripts/ops/build-output.ts';

let db: FreshDatabase;
let operatorPerson = '';

describe.skipIf(serverUrl === undefined)('S0-1 operator only', () => {
  operatorOnlyHooks((state) => ({ db, operatorPerson } = state));

  operatorOnlyCases6();
  operatorOnlyCases7();
});

/**
 * A docker that answers the deploy's own calls: Compose and inspects. The
 * unit's containers run their pinned images, `running` as Docker reports a
 * container's status, only once `compose up` has run.
 */
function fakeDocker(path: string, calls: string): void {
  const pinned = `sha256:${'e'.repeat(64)}`;
  const bin = join(path.split(':')[0]!);
  const up = `${calls}.up`;
  writeFileSync(
    join(bin, 'docker'),
    [
      '#!/bin/sh',
      `echo "docker $*" >> '${calls}'`,
      'case "$1 $2" in',
      `  "compose "*) case "$*" in *" up --detach --wait"*) touch '${up}' ;; esac ;;`,
      `  "image inspect") echo ${pinned} ;;`,
      '  "inspect --format")',
      '    shift 3',
      `    [ -f '${up}' ] && for c in "$@"; do echo "/$c ${pinned} running"; done ;;`,
      `  "ps "*) echo ${'a'.repeat(64)} ;;`,
      `  "inspect "*) printf '%s\\n' '[{"Name":"/prod-api","State":{"Running":true,"StartedAt":"t1"},"HostConfig":{}}]' ;;`,
      '  *) exit 2 ;;',
      'esac',
      '',
    ].join('\n'),
  );
}

function operatorOnlyCases6() {
  it('the operator deploys the staging unit without building an image: one record names the version and the operator', async () => {
    const fake = manager(false);
    const at = marks(fake);
    fakeDocker(fake.path, at.calls);
    // Staging's database, as its seed leaves it: marked made-up, so the preflight passes.
    await markMadeUp(db.admin, []);
    const signIn = await token(subjects.operator);
    const result = COMMANDS['the staging deploy']!(
      environment(at, fake.path, { OPS_ASTRO_TOKEN: signIn }),
      at,
    );
    expect(result.status, result.out).toBe(0);
    const calls = readFileSync(at.calls, 'utf8');
    expect(calls).not.toMatch(/^docker build/mu);
    expect(calls).toMatch(/^docker compose .*compose\.json.* up --detach --wait/mu);
    const records = readFileSync(join(at.records, 'deployments.jsonl'), 'utf8').trim().split('\n');
    expect(records).toHaveLength(1);
    expect(JSON.parse(records[0]!)).toMatchObject({
      action: 'deploy recorded',
      version: STAGED,
      business: 'alpha',
      operator: operatorPerson,
    });
    expect(JSON.parse(records[0]!)).not.toHaveProperty('image');
    expect(records[0]).not.toContain(signIn);
    expect(result.out).not.toContain(signIn);
  }, 60_000);
}

function operatorOnlyCases7() {
  it('the operator promotes a stopped app: migrated, pointed, started, and one record names the operator', async () => {
    const fake = manager(false);
    const at = marks(fake);
    // The migration runner refuses while anything else is connected, so the
    // test's own sessions end first; the gate closes its own before it migrates.
    await db.closeSessions();
    await db.admin.close();
    const signIn = await token(subjects.operator);
    const artefacts = store();
    const selected = storedArtefact(STAGED, artefacts);
    if (typeof selected === 'string') throw new Error(selected);
    const staged = stagedInto(at.records, artefacts);
    const result = spawn(
      PROMOTE,
      [
        '--version',
        STAGED,
        '--artefacts',
        artefacts,
        '--line',
        LINE,
        '--api',
        'docker:prod-api',
        '--auth',
        'launchd:org.example.prod-auth',
        '--current',
        at.current,
      ],
      environment(at, fake.path, { OPS_ASTRO_TOKEN: signIn }),
    );
    expect(result.status, result.out).toBe(0);
    const served = readlinkSync(at.current);
    expect(served).toBe(
      join(dirname(at.current), 'served', selected.digest.slice('sha256:'.length)),
    );
    expect(lstatSync(served).isDirectory()).toBe(true);
    expect(outputDigest(served)).toBe(selected.digest);
    expectPromotionRecorded(at.records, staged, signIn);
  }, 60_000);
}

/** Staging's record, which the selection read, then the promotion's own: one line, naming the operator. */
function expectPromotionRecorded(folder: string, staged: string, signIn: string): void {
  const written = readFileSync(join(folder, 'deployments.jsonl'), 'utf8');
  expect(written.startsWith(staged)).toBe(true);
  const records = written.slice(staged.length).trim().split('\n');
  expect(records).toHaveLength(1);
  expect(JSON.parse(records[0]!)).toMatchObject({
    action: 'promotion recorded',
    version: STAGED,
    line: LINE,
    dryRun: false,
    business: 'alpha',
    operator: operatorPerson,
  });
  expect(records[0]).not.toContain(signIn);
}
