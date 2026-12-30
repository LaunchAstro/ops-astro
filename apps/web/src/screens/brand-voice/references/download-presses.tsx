// SPDX-License-Identifier: AGPL-3.0-only
import { useLayoutEffect, useRef, useState } from 'react';
import { Banner } from '@launchastro/ui';
import type { ReadState } from '../../../data/authorised-read.ts';
import { refusedReader } from '../../clients/questionnaire-parts.tsx';
import type { ReferenceListResult } from './api.ts';

/**
 * What the list's page keeps of a download press while a failed read has the file's card off the
 * page (#3931). `stands` is false once the page is left or its read is refused; `missed` names the
 * file whose download did not arrive with no card to say so, or null at a new press.
 */
export interface DownloadPresses {
  readonly stands: () => boolean;
  readonly missed: (name: string | null) => void;
}

/** Whether the page is still on the screen, asked when an answer lands. */
export function useActiveOwner() {
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return active;
}

/** The page's side of a download press (`DownloadPresses`), and its word on one that did not arrive. */
export function useDownloadPresses(state: ReadState<ReferenceListResult>) {
  const active = useActiveOwner();
  const refused = useRef(false);
  refused.current = refusedReader(state);
  const [name, setName] = useState<string | null>(null);
  const [presses] = useState<DownloadPresses>(() => ({
    stands: () => active.current && !refused.current,
    missed: setName,
  }));
  const missed =
    name === null || refused.current ? null : (
      <Banner tone="bad" lead="File not downloaded.">
        {name} did not arrive. Press Download again once the files are back.
      </Banner>
    );
  return { presses, missed };
}
