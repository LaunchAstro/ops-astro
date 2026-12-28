// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C authority: an accepted client login holds exactly two questionnaire grants at its client, answers and submits there, and every other write is refused as an external party
/* eslint-disable max-lines-per-function -- the walk keeps its steps in one place */
//
// A client contact given a login, end to end on made-up data: invited by a
// teammate, the link in the mock outbox, accepted on the enrolment route,
// then signed in as the login the accept made. It holds exactly the
// questionnaire's read and write at its own client, answers and submits
// there, and every other write is refused it as an external party.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { COMMAND_SURFACE, EXTERNAL_WRITES } from '../../packages/core-wire/src/index.ts';
import { readAccess } from '../../packages/core-commands/src/reads/people.ts';
import {
  asLogin,
  codeOf,
  enrol,
  grantsOf,
  invitedLogin,
  noDatabase,
  placed,
  readAs,
  signedIn,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';

useClientLoginWorld();

const READY_AT = Math.ceil((VOICE_V5.questions.length * 80) / 100);
const LINE = 'q_9b3091711feb';

describe.skipIf(noDatabase)('a client login seated by its invitation', () => {
  it('walks from invite to its own questionnaire: the mail in the outbox, two grants, answer and submit', async () => {
    const at = await placed();
    const before = w.provider.outbox.length;
    const { invitationId, token } = await invitedLogin(at);
    expect(w.provider.outbox.length).toBe(before + 1);
    expect(w.provider.outbox.at(-1)?.body).toContain(at.address);
    expect((await enrol(token)).status).toBe(200);
    expect(await grantsOf(at.personId)).toStrictEqual([
      `questionnaire:read@party:${at.clientId}`,
      `questionnaire:write@party:${at.clientId}`,
    ]);
    const login = await signedIn(invitationId, at.business);

    const read = await readAs(login, at.business, 'questionnaire.get', { clientId: at.clientId });
    expect(codeOf(read)).toBe('applied');
    const answered = await asLogin(login, at.business, 'questionnaire.answer', {
      clientId: at.clientId,
      version: VOICE_V5.version,
      questionCode: LINE,
      value: { main: 'Made-up Bakery', followup: '', note: '' },
    });
    expect(codeOf(answered)).toBe('applied');

    // Enough answers for a submit, through the store as the login's own actor.
    await w.db.app.withBusiness(at.business, async (tx) => {
      for (const question of VOICE_V5.questions.slice(0, READY_AT)) {
        // oxlint-disable-next-line no-await-in-loop -- one answer after another, one transaction
        const saved = await saveVoiceAnswer(tx, {
          clientId: at.clientId,
          version: VOICE_V5.version,
          questionCode: question.code,
          value: { main: '', followup: '', note: 'made-up note' },
          actorId: login.actorId,
          operationId: randomUUID(),
        });
        if (!saved.ok) throw new Error(`fill ${question.code}: ${saved.refusal.code}`);
      }
    });
    const submitted = await asLogin(login, at.business, 'questionnaire.submit', {
      clientId: at.clientId,
    });
    expect(codeOf(submitted)).toBe('applied');
  });

  it("reaches no other client's questionnaire, in its business or another, to read, answer or submit", async () => {
    const at = await placed();
    const neighbour = await placed();
    const bravo = await placed(w.bravo);
    const { invitationId, token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const login = await signedIn(invitationId, at.business);
    const value = { main: 'Made-up', followup: '', note: '' };
    for (const clientId of [neighbour.clientId, bravo.clientId, randomUUID()]) {
      // eslint-disable-next-line no-await-in-loop -- one crossing at a time
      const read = await readAs(login, at.business, 'questionnaire.get', { clientId });
      // eslint-disable-next-line no-await-in-loop
      const wrote = await asLogin(login, at.business, 'questionnaire.answer', {
        clientId,
        version: VOICE_V5.version,
        questionCode: LINE,
        value,
      });
      // eslint-disable-next-line no-await-in-loop
      const submitted = await asLogin(login, at.business, 'questionnaire.submit', { clientId });
      expect(codeOf(read), `read ${clientId}`).not.toBe('applied');
      expect(codeOf(wrote), `answer ${clientId}`).not.toBe('applied');
      expect(codeOf(submitted), `submit ${clientId}`).not.toBe('applied');
      expect(JSON.stringify([read, wrote, submitted])).not.toContain(neighbour.address);
    }
  });

  it('is refused every write outside the external allowlist, including self writes, and nothing moves', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const login = await signedIn(invitationId, at.business);
    const writes = COMMAND_SURFACE.filter(
      (declaration) => declaration.kind !== 'read' && !EXTERNAL_WRITES.includes(declaration.name),
    );
    const applied: string[] = [];
    const notAuthority: string[] = [];
    for (const declaration of writes) {
      // No identifiers, so nothing is refused on its body before the external-party check.
      // eslint-disable-next-line no-await-in-loop -- one attempt at a time
      let code = codeOf(await asLogin(login, at.business, declaration.name, {}));
      // A write that carries a revision asks for it first; sent one, it meets the party check.
      if (code === 'EXPECTED_REVISION_REQUIRED') {
        // eslint-disable-next-line no-await-in-loop
        code = codeOf(await asLogin(login, at.business, declaration.name, { expectedRevision: 1 }));
      }
      if (code === 'applied') applied.push(declaration.name);
      else if (code !== 'SCOPE_NOT_GRANTED') notAuthority.push(`${declaration.name} ${code}`);
    }
    expect(applied).toStrictEqual([]);
    expect(notAuthority).toStrictEqual([]);
    const moved = await w.db.admin.execute<{ n: number }>(
      `select count(*)::int as n from audit_events
        where actor_id = $1 and outcome = 'applied'`,
      [login.actorId],
    );
    expect(moved[0]?.n).toBe(0);
  });

  it('capabilities and the administrator preview retain only the two own-client questionnaire grants', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const login = await signedIn(invitationId, at.business);
    const capabilities = await readAs(login, at.business, 'session.capabilities', {});
    expect(capabilities).toMatchObject({
      grants: [
        { collection: 'questionnaire', action: 'read' },
        { collection: 'questionnaire', action: 'write' },
      ],
    });
    const preview = await w.db.app.withBusiness(at.business, readAccess);
    expect(preview.clients.find((client) => client.personId === at.personId)?.permissions).toEqual([
      {
        collection: 'questionnaire',
        action: 'read',
        scope: { kind: 'party', id: at.clientId },
        stepUp: false,
      },
      {
        collection: 'questionnaire',
        action: 'write',
        scope: { kind: 'party', id: at.clientId },
        stepUp: false,
      },
    ]);
    expect(await grantsOf(at.personId)).toEqual([
      `questionnaire:read@party:${at.clientId}`,
      `questionnaire:write@party:${at.clientId}`,
    ]);
  });
});
