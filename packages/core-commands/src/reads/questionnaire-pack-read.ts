// SPDX-License-Identifier: AGPL-3.0-only
//
// `voice_pack.get` (#4205): where one client's brand voice pack stands and the latest published
// pack, for the client's own login and for a teammate who may read the client's answers.
//
// `questionnaire:read` is asked at that client's party scope inside `serve`, as
// `questionnaire.get` asks it, and never at the door: a client person holds the key at their own
// client only. A caller holding the key at no client is SCOPE_NOT_GRANTED whatever id it sends;
// one holding it elsewhere is answered NOT_FOUND for a client its grants do not reach, a client
// of another business and an id naming nothing alike. An agent has no row for it.
//
// The client's own login also gets its review of that pack as saved (#2740), which it goes on
// from. A teammate is told there is none here.

import {
  checkAuthority,
  heldScopes,
  isUuid,
  readClientVoicePack,
  readVoiceReview,
  subjectsOf,
} from '../../../core-records/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseCommand, refuseNotFound } from '../commands/refusal.ts';
import { isClientLogin } from '../commands/questionnaire-review.ts';
import type { ReadRow } from './read-row.ts';

const KEY = { collection: 'questionnaire', action: 'read' } as const;

const NO_KEY_ANYWHERE = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['no live grant covers it', 'ask a holder who may delegate'],
);

export const QUESTIONNAIRE_PACK_READS: {
  readonly 'voice_pack.get': ReadRow<'voice_pack.get'>;
} = {
  'voice_pack.get': {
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
    outsiderNotFound: true,
    disclosed: (answer) => ('standing' in answer ? answer.clientId : undefined),
    async serve(tx, session, { clientId }) {
      const subjects = subjectsOf(session);
      const asked = await checkAuthority(tx, subjects, {
        ...KEY,
        scope: { kind: 'party', id: clientId },
      });
      if (!asked.ok) {
        const elsewhere = await heldScopes(tx, subjects, KEY);
        return elsewhere.length === 0 ? NO_KEY_ANYWHERE : refuseNotFound(['clientId']);
      }
      const read = await readClientVoicePack(tx, clientId);
      if (read === undefined) return refuseNotFound(['clientId']);
      const { pack } = read;
      const packReview =
        pack === null || !isClientLogin(session)
          ? null
          : await readVoiceReview(tx, clientId, pack.packId);
      return { ok: true, clientId, ...read, packReview };
    },
  },
};
