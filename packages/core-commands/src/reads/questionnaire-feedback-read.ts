// SPDX-License-Identifier: AGPL-3.0-only
//
// `voice_pack.feedback` (#4209): every round of one client's voice pack with the client's grades,
// notes and feedback on it, for the operator who writes the next one. `questionnaire:manage` at
// that client, a staff member's only, asked as `questionnaire.handoff` asks it: a client login and
// a teammate who may only read are refused, and a client out of reach is an id naming nothing.

import { isUuid, readVoiceRounds } from '../../../core-records/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseNotFound } from '../commands/refusal.ts';
import { managesQuestionnaire } from './questionnaire-handoff.ts';
import type { ReadRow } from './read-row.ts';

export const QUESTIONNAIRE_FEEDBACK_READS: {
  readonly 'voice_pack.feedback': ReadRow<'voice_pack.feedback'>;
} = {
  'voice_pack.feedback': {
    identifiers: ['clientId'],
    parse: ({ clientId }) =>
      isUuid(clientId)
        ? { ok: true, operands: { clientId: clientId.toLowerCase() } }
        : {
            ok: false,
            refusal: invalid('clientId', 'Send clientId as a client’s id from client.list.'),
          },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: false,
    disclosed: (answer) => ('rounds' in answer ? answer.clientId : undefined),
    async serve(tx, session, { clientId }) {
      const denied = await managesQuestionnaire(tx, session, clientId);
      if (denied !== undefined) return denied;
      const rounds = await readVoiceRounds(tx, clientId);
      return rounds === undefined ? refuseNotFound(['clientId']) : { ok: true, clientId, rounds };
    },
  },
};
