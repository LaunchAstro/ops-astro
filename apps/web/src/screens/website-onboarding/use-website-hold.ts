// SPDX-License-Identifier: AGPL-3.0-only
//
// What the website form holds above its read (#3356): the open section, the save queue, and a
// submit with its operation id. A background read that fails takes the form off the page and none
// of these, so a submit still out, or whose answer was lost, goes again under its first id, and
// one save follows another through the outage. While the form is away nothing new is sent.

import { useRef, useState } from 'react';
import { WEBSITE_V1 } from '../../../../../packages/core-records/src/voice/website-definition.ts';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import type { OperationsClient } from '../../operations/client.ts';
import type { WebsiteData } from './model.ts';
import { useWebsiteActions } from './use-website-actions.ts';
import { useWebsiteOwner } from './use-website-owner.ts';
import { useWebsiteSaves, type WebsiteSaves } from './use-website-saves.ts';

/** A good read, and when it was asked for on the tab's own count (`moment`). */
export interface WebsiteRead {
  readonly questionnaire: WebsiteData;
  readonly asked: number;
}

export interface WebsiteHoldOptions {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly storage: Storage | null;
  /** The read the form is drawn from, or null while there is none to draw. */
  readonly read: WebsiteRead | null;
  readonly writes: boolean | null;
  readonly reload: () => void;
}

export interface WebsiteHold {
  readonly open: number | null;
  readonly setOpen: (index: number | null) => void;
  readonly saves: WebsiteSaves;
  readonly actions: ReturnType<typeof useWebsiteActions>;
  readonly answers: VoiceAnswers;
  readonly writable: boolean;
  readonly current: () => boolean;
}

/**
 * The answers as drawn: what was read, under what this page saved since that read was asked for,
 * under what is typed and waiting. A later read shows a colleague's later answer; typing stays.
 */
function drawnAnswers(read: WebsiteRead | null, saves: WebsiteSaves): VoiceAnswers {
  if (read === null) return {};
  const since = [...saves.landed].filter(([, { at }]) => at > read.asked);
  return {
    ...read.questionnaire.answers,
    ...Object.fromEntries(since.map(([code, { answer }]) => [code, answer])),
    ...saves.drafts,
  };
}

/** For one person at one client: its owner is keyed by both, so a change of either starts empty. */
export function useWebsiteHold(options: WebsiteHoldOptions): WebsiteHold {
  const { client, grantKey, clientId, storage, read } = options;
  const [open, setOpen] = useState<number | null>(null);
  // Whether the last good read takes answers; a failed one says nothing about it.
  const takes = useRef(false);
  if (read !== null) {
    const { archived, version } = read.questionnaire;
    takes.current = !archived && version === WEBSITE_V1.version;
  }
  const writable = options.writes === true && takes.current;
  const current = useWebsiteOwner();
  const saves = useWebsiteSaves({
    client,
    grantKey,
    clientId,
    version: WEBSITE_V1.version,
    storage,
    enabled: writable,
    paused: read === null,
  });
  const answers = drawnAnswers(read, saves);
  const actions = useWebsiteActions({
    client,
    clientId,
    version: read?.questionnaire.version ?? WEBSITE_V1.version,
    answers,
    asked: read?.asked,
    writable,
    current,
    flush: saves.flush,
    reload: options.reload,
  });
  return { open, setOpen, saves, actions, answers, writable, current };
}
