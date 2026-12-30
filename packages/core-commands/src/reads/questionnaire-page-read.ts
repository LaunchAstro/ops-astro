// SPDX-License-Identifier: AGPL-3.0-only
//
// `voice_pack.page` (#4234): what publishing a client's edited voice pack page would change, part by
// part, against the latest round, for the person about to publish it. `questionnaire:manage` at the
// client the page's own key names, a staff member's only, asked as `questionnaire.handoff` asks it:
// a page out of reach, one that is no voice pack's and an id naming nothing are one answer. A
// page that could not be published is refused here in the publish's own words.

import { isUuid, readPackPage } from '../../../core-records/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { NO_PAGE, judgedPage } from '../commands/questionnaire-page.ts';
import { isCommandRefusal } from '../commands/refusal.ts';
import { managesQuestionnaire } from './questionnaire-handoff.ts';
import type { ReadRow } from './read-row.ts';

/** No client's id: a page that names none is judged as one at a client nobody has. */
const NOBODY = '00000000-0000-0000-0000-000000000000';

export const QUESTIONNAIRE_PAGE_READS: {
  readonly 'voice_pack.page': ReadRow<'voice_pack.page'>;
} = {
  'voice_pack.page': {
    identifiers: ['pageId'],
    parse: ({ pageId }) =>
      isUuid(pageId)
        ? { ok: true, operands: { pageId: pageId.toLowerCase() } }
        : { ok: false, refusal: invalid('pageId', 'Send pageId as the page.') },
    spine: false,
    authority: 'holds-any-grant',
    outsiderNotFound: false,
    disclosed: (answer) => ('changes' in answer ? answer.clientId : undefined),
    async serve(tx, session, { pageId }) {
      const page = await readPackPage(tx, pageId);
      const denied = await managesQuestionnaire(tx, session, page?.clientId ?? NOBODY);
      if (denied !== undefined) return denied.code === 'NOT_FOUND' ? NO_PAGE : denied;
      if (page === undefined) return NO_PAGE;
      const judged = await judgedPage(tx, page);
      if (isCommandRefusal(judged)) return judged;
      return {
        ok: true,
        clientId: page.clientId,
        pageId,
        version: page.version,
        packId: judged.latest.packId,
        round: judged.latest.round + 1,
        finished: judged.latest.finished,
        changes: judged.edited.changes,
      };
    },
  },
};
