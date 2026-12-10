// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's Docs opened from its address (#2930): `/docs/?client=<id>`. Once the tree has
// settled, a client with a folder in it is simply marked there. A client with none yet has it
// made by `docs.create_folder` with that `clientId`, once per client the screen is opened at, by a
// session that may write Docs; the tree is then read again. A session that may only read is told
// the folder is not made yet, and a refusal is shown in the server's own words.

import { useEffect, useRef, useState } from 'react';
import type { DocsTreeResult } from '../../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import type { DocsSend } from './docs-write.ts';

export const NO_CLIENT_FOLDER_YET =
  'This client has no Docs folder yet. Someone who may write Docs makes it by opening this page.';

/** The tree's folders once it has settled, or null while it has not. */
function settledFolders(state: ReadState<DocsTreeResult>): DocsTreeResult['folders'] | null {
  if (state.outcome === 'empty') return [];
  return state.outcome === 'ready' ? state.value.folders : null;
}

/**
 * Opens the client's folder for the screen at `at`: what to tell the reader, or null. `mayWrite`
 * is null until the session's capabilities have answered.
 */
export function useClientFolder(props: {
  readonly at: string | null;
  readonly state: ReadState<DocsTreeResult>;
  readonly mayWrite: boolean | null;
  readonly send: DocsSend;
  readonly changed: () => void;
}): string | null {
  const { at, state, mayWrite, send, changed } = props;
  const [note, setNote] = useState<{ readonly at: string; readonly words: string } | null>(null);
  const asked = useRef<string | null>(null);
  const folders = settledFolders(state);
  const present = folders?.some((folder) => folder.clientId === at) ?? false;
  useEffect(() => {
    if (at === null || folders === null || present || mayWrite === null) return;
    if (!mayWrite) {
      setNote({ at, words: NO_CLIENT_FOLDER_YET });
      return;
    }
    if (asked.current === at) return;
    asked.current = at;
    const opening = async (): Promise<void> => {
      const answer = await send(`client-folder:${at}`, 'docs.create_folder', { clientId: at });
      if (answer.kind === 'refused') setNote({ at, words: answer.words });
      if (answer.kind === 'done') changed();
    };
    void opening();
  }, [at, folders, present, mayWrite, send, changed]);
  return note !== null && note.at === at && !present ? note.words : null;
}
