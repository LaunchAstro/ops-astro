// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Moving a client's brand voice answers to a later release: a new client starts on the current release; an upgrade carries unchanged answers with option codes translated, leaves changed questions unanswered, keeps the earlier answers read only and submissions untouched; a resend changes nothing; unknown, older and unconnected releases refused by name with nothing written; client login, teammate without the key, agent and archived client refused; the command line alike.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Moving a client's brand voice answers to a later questionnaire release, on two made-up
// releases of a small definition. A new client starts on the current release. An upgrade
// carries each answer whose question is unchanged, option codes translated through the
// release's mapping, and leaves changed questions unanswered; the earlier release's answers
// stay on the record and read back unchanged, and submissions are untouched. A resend of one
// operation changes nothing; an unknown, older or unconnected release is refused by name and
// writes nothing. Only a person holding `questionnaire:manage` at the client upgrades: a client
// login, a teammate without the key and an agent are refused, and an archived client is
// refused. The command line does what the route does. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  detailOf,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import {
  LINE,
  answer,
  answersOf,
  asAgent,
  cliAs,
  cliCode,
  clientPerson,
  grantAtClient,
  voiceDelegation,
  voiceStored,
} from './brand-voice-world.ts';
import { submissionsOf, submit } from './brand-voice-submit-world.ts';
import {
  FIRST_VERSION,
  HUMOUR_FIRST,
  NAME,
  REACH_SECOND,
  SECOND_VERSION,
  WORDS,
  said,
} from './brand-voice-upgrade-releases.ts';
import {
  answeredClient,
  clientVoiceRows,
  grantManageAtClient,
  onFirstRelease,
  releaseFirst,
  releaseSecond,
  upgrade,
  upgradeAuditOf,
  type AnsweredClient,
} from './brand-voice-upgrade-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
const UNKNOWN = 'madeup-2026-12-09-v9';

describe.skipIf(serverUrl === undefined)(
  "moving a client's brand voice answers to a later release",
  () => {
    let onFive: AnsweredClient;
    const first: Record<string, AnsweredClient> = {};

    beforeAll(async () => {
      if (serverUrl === undefined) return;
      // Before any made-up release: a client on the shipped release, which no mapping reaches.
      onFive = await answeredClient('Upgrade On Five', VOICE_V5.version, {
        [LINE]: said('Made-up Five'),
      });
      releaseFirst();
      for (const name of ['carry', 'resend', 'refused', 'roles', 'archived', 'cli', 'teammate']) {
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        first[name] = await onFirstRelease(`Upgrade ${name}`, `CANARY-upgrade-${name}`);
      }
      releaseSecond();
    }, 180_000);

    const on = (name: string): AnsweredClient => {
      const client = first[name];
      if (client === undefined) throw new Error(`no client ${name}`);
      return client;
    };

    it('a new client starts on the current release, and is refused an answer on an earlier one', async () => {
      const client = await freshClient('Upgrade New');
      const person = await clientPerson(client.id);
      const older = await answer(client.id, NAME, said('Made-up Newcomer'), {
        token: person.token,
        version: FIRST_VERSION,
      });
      expect(outcome(older)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
      const saved = await answer(client.id, NAME, said('Made-up Newcomer'), {
        token: person.token,
        version: SECOND_VERSION,
      });
      expect(outcome(saved)).toEqual(OK);
      const read = await answersOf(client.id, person.token);
      expect(read['version']).toBe(SECOND_VERSION);
      expect(read['answers']).toEqual({ [NAME]: said('Made-up Newcomer') });
      expect(read['earlier']).toEqual([]);
    });

    it('an upgrade carries the unchanged answers with option codes translated, leaves changed questions unanswered, keeps the earlier answers read only, and leaves submissions untouched', async () => {
      const { clientId, person } = on('carry');
      const before = await answersOf(clientId, person.token);
      expect(before['version']).toBe(FIRST_VERSION);
      expect(outcome(await submit(clientId, { token: person.token }))).toEqual(OK);
      const submitted = await submissionsOf(clientId, person.token, 'alpha', true);
      const operationId = randomUUID();

      const moved = await upgrade(clientId, SECOND_VERSION, { operationId });
      expect(outcome(moved)).toEqual(OK);
      expect(detailOf(moved)).toMatchObject({
        clientId,
        fromVersion: FIRST_VERSION,
        toVersion: SECOND_VERSION,
        carried: 2,
        notCarried: 3,
      });
      expect(moved.text).not.toContain('CANARY-upgrade-carry');

      const after = await answersOf(clientId, person.token);
      expect(after['version']).toBe(SECOND_VERSION);
      expect(after['answers']).toEqual({
        [NAME]: said('Made-up Joinery CANARY-upgrade-carry'),
        [REACH_SECOND]: said('opt_madeup_b2', '', 'Mostly email'),
      });
      expect(after['earlier']).toEqual([
        {
          version: FIRST_VERSION,
          recordId: before['recordId'],
          answers: before['answers'],
        },
      ]);
      expect(after['recordId']).not.toBe(before['recordId']);
      expect(await submissionsOf(clientId, person.token, 'alpha', true)).toEqual(submitted);
      // Each answer's history is read for the release the client is on, its carry the latest.
      const read = await as(
        '/questionnaire/get',
        { clientId, history: true },
        person.token,
        'alpha',
      );
      const history = (read.body['questionnaire'] as Record<string, unknown>)['history'] as Record<
        string,
        readonly Record<string, unknown>[]
      >;
      expect(Object.keys(history).toSorted()).toEqual([NAME, REACH_SECOND].toSorted());
      expect(history[REACH_SECOND]?.[0]?.['to']).toEqual(said('opt_madeup_b2', '', 'Mostly email'));

      const audit = await upgradeAuditOf(operationId);
      expect(audit.outcomes).toEqual(['applied']);
      expect(audit.text).not.toContain('CANARY-upgrade-carry');

      // The earlier release reads only: an answer naming it is refused, one naming the new lands.
      const stale = await answer(clientId, HUMOUR_FIRST, said('No'), {
        token: person.token,
        version: FIRST_VERSION,
      });
      expect(outcome(stale)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
      const fresh = await answer(clientId, WORDS, said(['opt_madeup_w2']), {
        token: person.token,
        version: SECOND_VERSION,
      });
      expect(outcome(fresh)).toEqual(OK);
      const last = await answersOf(clientId, person.token);
      expect(last['earlier']).toEqual(after['earlier']);
      expect((last['answers'] as Record<string, unknown>)[WORDS]).toEqual(said(['opt_madeup_w2']));
    });

    it('a resend of one operation answers as the first did and changes nothing; a second upgrade to the same release is refused by name', async () => {
      const { clientId } = on('resend');
      const operationId = randomUUID();
      const moved = await upgrade(clientId, SECOND_VERSION, { operationId });
      expect(outcome(moved)).toEqual(OK);
      const rows = await clientVoiceRows(clientId);
      const stored = await voiceStored();

      const again = await upgrade(clientId, SECOND_VERSION, { operationId });
      expect(outcome(again)).toEqual(OK);
      expect(detailOf(again)).toEqual(detailOf(moved));
      expect(await clientVoiceRows(clientId)).toBe(rows);

      const twice = await upgrade(clientId, SECOND_VERSION);
      expect(outcome(twice)).toEqual({ status: 409, code: 'VOICE_UPGRADE_REFUSED' });
      expect(twice.text).toContain(SECOND_VERSION);
      expect(await voiceStored()).toEqual(stored);
    });

    it('an upgrade to an unknown, an older or an unconnected release, or of a client with no answers, is refused by name and writes nothing', async () => {
      const { clientId } = on('refused');
      const empty = await freshClient('Upgrade Empty');
      const stored = await voiceStored();
      const unknown = await upgrade(clientId, UNKNOWN);
      expect(outcome(unknown)).toEqual({ status: 422, code: 'VOICE_VERSION_UNKNOWN' });
      expect(unknown.text).toContain(UNKNOWN);
      const same = await upgrade(clientId, FIRST_VERSION);
      expect(outcome(same)).toEqual({ status: 409, code: 'VOICE_UPGRADE_REFUSED' });
      expect(same.text).toContain(FIRST_VERSION);
      const unconnected = await upgrade(onFive.clientId, SECOND_VERSION);
      expect(outcome(unconnected)).toEqual({ status: 409, code: 'VOICE_UPGRADE_REFUSED' });
      expect(unconnected.text).toContain(VOICE_V5.version);
      const none = await upgrade(empty.id, SECOND_VERSION);
      expect(outcome(none)).toEqual({ status: 409, code: 'VOICE_UPGRADE_REFUSED' });
      const shapeless = await upgrade(clientId, 7);
      expect(outcome(shapeless)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
      expect(await voiceStored()).toEqual(stored);

      // Upgraded, the client is refused a move back to the release it came from.
      expect(outcome(await upgrade(clientId, SECOND_VERSION))).toEqual(OK);
      const rows = await clientVoiceRows(clientId);
      const back = await upgrade(clientId, FIRST_VERSION);
      expect(outcome(back)).toEqual({ status: 409, code: 'VOICE_UPGRADE_REFUSED' });
      expect(back.text).toContain(FIRST_VERSION);
      expect(await clientVoiceRows(clientId)).toBe(rows);
    });

    it('a client login, a teammate holding questionnaire:read and record:write but not questionnaire:manage, and an agent are refused, and nothing is written', async () => {
      const { clientId, person } = on('roles');
      await grantAtClient(tia, clientId, 'questionnaire', 'read');
      await grantAtClient(tia, clientId, 'record', 'write');
      const stored = await voiceStored();
      for (const token of [person.token, tiaToken]) {
        // oxlint-disable-next-line no-await-in-loop -- one caller after another
        const refused = await upgrade(clientId, SECOND_VERSION, { token });
        expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
      }
      const delegation = await voiceDelegation(clientId, 'voice_upgrade', ['read', 'write']);
      for (const credential of [delegation, undefined]) {
        // oxlint-disable-next-line no-await-in-loop -- one route after another
        const refused = await asAgent(
          '/questionnaire/upgrade',
          { clientId, toVersion: SECOND_VERSION },
          credential,
        );
        expect(outcome(refused), String(credential)).toEqual({
          status: 403,
          code: 'DELEGATION_EXCLUDES_OPERATION',
        });
      }
      expect(await voiceStored()).toEqual(stored);
      expect((await answersOf(clientId, person.token))['version']).toBe(FIRST_VERSION);
    });

    it("an archived client's upgrade is refused CLIENT_ARCHIVED and writes nothing", async () => {
      const { clientId } = on('archived');
      const archived = await as('/client/archive', { operationId: randomUUID(), clientId });
      expect(outcome(archived)).toEqual(OK);
      const stored = await voiceStored();
      const refused = await upgrade(clientId, SECOND_VERSION);
      expect(outcome(refused)).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
      expect(await voiceStored()).toEqual(stored);
    });

    it('a teammate granted questionnaire:manage at the client upgrades it, on the command line as on the route', async () => {
      const { clientId, person } = on('teammate');
      await grantManageAtClient(tia, clientId);
      const cli = await cliAs(tiaToken).run('questionnaire.upgrade', {
        operationId: randomUUID(),
        clientId,
        toVersion: SECOND_VERSION,
      });
      expect([cli.status, cliCode(cli)]).toEqual([200, 'ok']);
      expect((await answersOf(clientId, person.token))['version']).toBe(SECOND_VERSION);

      const owner = on('cli');
      const refused = await cliAs(harness.world.ada.token).run('questionnaire.upgrade', {
        operationId: randomUUID(),
        clientId: owner.clientId,
        toVersion: UNKNOWN,
      });
      expect([refused.status, cliCode(refused)]).toEqual([422, 'VOICE_VERSION_UNKNOWN']);
      const done = await cliAs(harness.world.ada.token).run('questionnaire.upgrade', {
        operationId: randomUUID(),
        clientId: owner.clientId,
        toVersion: SECOND_VERSION,
      });
      expect([done.status, cliCode(done)]).toEqual([200, 'ok']);
      expect(
        Object.keys((await answersOf(owner.clientId, owner.person.token))['answers'] as object),
      ).toEqual(expect.arrayContaining([NAME, REACH_SECOND]));
    });
  },
);
