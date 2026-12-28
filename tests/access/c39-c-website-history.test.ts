// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A client login's website onboarding answer history names no teammate, as its brand voice history does
//
// What a client's own login reads of its website onboarding answers' history names no
// teammate, as for its brand voice answers: its own changes carry its name, the team's carry
// none, and the team's own read still names the teammate. Every name and answer is made up.

import { describe, expect, it } from 'vitest';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/index.ts';
import { grantTo } from '../commands/fixture.ts';
import {
  asLogin,
  c,
  codeOf,
  enrol,
  invitedLogin,
  noDatabase,
  placed,
  readAs,
  signedIn,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';

useClientLoginWorld();

const PHONE = WEBSITE_V1.questions.find((question) => question.sourceId === 'w-facts-phone')?.code;
const FORM = { form: 'website_onboarding' } as const;

/** A person's display name. */
const nameOf = async (personId: string): Promise<string> =>
  (await one<{ n: string }>('select display_name as n from people where id = $1', [personId])).n;

/** The teammate granted the questionnaire at the client, to answer beside its login. */
async function answersFor(clientId: string): Promise<void> {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    for (const action of ['read', 'write'] as const) {
      // eslint-disable-next-line no-await-in-loop -- two grants in turn
      await grantTo(tx, c.admin, action, { kind: 'party', id: clientId }, false, 'questionnaire');
    }
  });
}

const phone = (main: string) => ({
  ...FORM,
  version: WEBSITE_V1.version,
  questionCode: PHONE,
  value: { main, followup: '', note: '' },
});

type History = Record<string, { by: string | null; byKind: string }[]>;

describe.skipIf(noDatabase)("a client's login reading its website answers' history", () => {
  it("names no teammate in the history of the client's own website answers, and names the client's own changes", async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const login = await signedIn(invitationId, at.business);
    await answersFor(at.clientId);
    const body = { clientId: at.clientId };
    for (const [who, main] of [
      [c.admin, 'Made-up one'],
      [login, 'Made-up two'],
      [c.admin, 'Made-up three'],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- the changes in their order
      const done = await asLogin(who, w.alpha, 'questionnaire.answer', { ...body, ...phone(main) });
      expect(codeOf(done)).toBe('applied');
    }
    const teammate = await nameOf(c.admin.personId);
    const own = await nameOf(at.personId);

    const theirs = await readAs(login, w.alpha, 'questionnaire.get', {
      ...body,
      ...FORM,
      history: true,
    });
    const changes = (theirs as unknown as { questionnaire: { history: History } }).questionnaire
      .history[PHONE ?? ''];
    expect(JSON.stringify(theirs)).not.toContain(teammate);
    expect(changes?.map((change) => change.by)).toContain(own);
    expect(changes?.some((change) => change.by === null && change.byKind === 'person')).toBe(true);

    // The team's view is unchanged: the teammate is named there.
    const team = await readAs(c.admin, w.alpha, 'questionnaire.get', {
      ...body,
      ...FORM,
      history: true,
    });
    expect(JSON.stringify(team)).toContain(teammate);
  });
});
