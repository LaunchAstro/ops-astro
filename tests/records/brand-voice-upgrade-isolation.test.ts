// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: brand-voice upgrade isolation: two businesses and two clients with one grant each, plus a same-business wrong client: through questionnaire.upgrade, on the route and the command line, no other client's answers are moved, read or counted, and each caller's own upgrade changes its own client alone.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Brand voice upgrade isolation, a security proof: two businesses and two clients in the first,
// each answered on the first made-up release with a canary of its own. A teammate holds
// `questionnaire:manage` at one client of the first business only, and the second business's
// owner holds it across that business alone. Through `questionnaire.upgrade`, over the person
// route and the shipped command line, no caller moves, reads or counts the answers of another
// business's client or of the other client in their own business: a foreign client is answered
// exactly as an id that names nothing, and its rows are unchanged. The one upgrade each caller
// may make changes its own client alone. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { cliAs, cliCode } from './brand-voice-world.ts';
import { SECOND_VERSION } from './brand-voice-upgrade-releases.ts';
import {
  clientVoiceRows,
  grantManageAtClient,
  onFirstRelease,
  releaseFirst,
  releaseSecond,
  upgrade,
  type AnsweredClient,
} from './brand-voice-upgrade-world.ts';

useClientsWorld();

interface Side extends AnsweredClient {
  readonly canary: string;
}

interface Caller {
  readonly name: string;
  readonly token: string;
  readonly key: 'alpha' | 'bravo';
}

async function side(key: 'alpha' | 'bravo', name: string): Promise<Side> {
  const canary = `CANARY-upgrade-${key}-${randomUUID().slice(0, 8)}`;
  return { ...(await onFirstRelease(name, canary, key)), canary };
}

describe.skipIf(serverUrl === undefined)('brand-voice upgrade isolation', () => {
  let a: Side;
  let a2: Side;
  let b: Side;
  let teammate: Caller;
  let bravoOwner: Caller;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    releaseFirst();
    a = await side('alpha', 'Upgrade Iso Alpha One');
    a2 = await side('alpha', 'Upgrade Iso Alpha Two');
    b = await side('bravo', 'Upgrade Iso Bravo');
    releaseSecond();
    await grantManageAtClient(tia, a.clientId);
    await grantManageAtClient(harness.world.bea, undefined, 'bravo');
    teammate = { name: 'alpha teammate', token: tiaToken, key: 'alpha' };
    bravoOwner = { name: 'bravo owner', token: harness.world.bea.token, key: 'bravo' };
  }, 180_000);

  /** Each caller and a client it holds no key at: the other business's, then its own other. */
  const crossings = (): readonly (readonly [Caller, Side])[] => [
    [teammate, a2],
    [teammate, b],
    [bravoOwner, a],
    [bravoOwner, a2],
  ];

  it("an upgrade of another client is refused exactly as an id naming nothing, on the person route and the command line, and that client's rows are unchanged", async () => {
    const rows = await Promise.all(
      [a, a2, b].map(async (one) => await clientVoiceRows(one.clientId)),
    );
    for (const [caller, target] of crossings()) {
      const name = `${caller.name} -> ${target.canary}`;
      const options = { token: caller.token, key: caller.key };
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await upgrade(target.clientId, SECOND_VERSION, options);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await upgrade(fake, SECOND_VERSION, options);
      expect(foreign.status, name).toBeGreaterThanOrEqual(400);
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      expect(foreign.text, name).not.toContain(target.canary);
      // oxlint-disable-next-line no-await-in-loop -- the command line, the same caller
      const cli = await cliAs(caller.token, caller.key).run('questionnaire.upgrade', {
        operationId: randomUUID(),
        clientId: target.clientId,
        toVersion: SECOND_VERSION,
      });
      expect([cli.status, cliCode(cli)], name).toEqual([foreign.status, foreign.code]);
      expect(JSON.stringify(cli.body), name).not.toContain(target.canary);
    }
    expect(
      await Promise.all([a, a2, b].map(async (one) => await clientVoiceRows(one.clientId))),
    ).toEqual(rows);
  });

  it('a person of one business is refused on the other business’s route, whatever client it names', async () => {
    const rows = await clientVoiceRows(b.clientId);
    const refused = await upgrade(b.clientId, SECOND_VERSION, { token: tiaToken, key: 'bravo' });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.text).not.toContain(b.canary);
    expect(await clientVoiceRows(b.clientId)).toBe(rows);
  });

  it('each caller upgrades the one client its key reaches, and every other client is unchanged', async () => {
    const untouched = await clientVoiceRows(a2.clientId);
    const bravoRows = await clientVoiceRows(b.clientId);
    const mine = await upgrade(a.clientId, SECOND_VERSION, { token: tiaToken });
    expect(outcome(mine)).toEqual({ status: 200, code: 'ok' });
    expect(mine.text).not.toContain(a2.canary);
    expect(mine.text).not.toContain(b.canary);
    expect(await clientVoiceRows(a2.clientId)).toBe(untouched);
    expect(await clientVoiceRows(b.clientId)).toBe(bravoRows);

    const alphaRows = await clientVoiceRows(a.clientId);
    const theirs = await upgrade(b.clientId, SECOND_VERSION, bravoOwner);
    expect(outcome(theirs)).toEqual({ status: 200, code: 'ok' });
    expect(theirs.text).not.toContain(a.canary);
    expect(await clientVoiceRows(a.clientId)).toBe(alphaRows);
    expect(await clientVoiceRows(a2.clientId)).toBe(untouched);
  });
});
