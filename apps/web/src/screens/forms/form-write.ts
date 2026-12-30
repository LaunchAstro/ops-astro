// SPDX-License-Identifier: AGPL-3.0-only
//
// The Forms page's writes (#4206), by the web-writes rule (`data/owned.ts`): one operation id for
// an intent, sent again when its answer never arrived, so a form is made or published once. An
// answer for a business or person the page has left is dropped.

import { useCallback } from 'react';
import type { CommandName } from '../../../../../packages/core-wire/src/index.ts';
import { ownerOf, useDesk } from '../../data/owned.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';

export type FormWriteName = Extract<
  CommandName,
  'form.create' | 'form.save_draft' | 'form.publish' | 'form.close' | 'form.reopen'
>;

/** Why a write did nothing: in words, and the fields of the form it is about. */
export interface Problem {
  readonly words: string;
  readonly fields: readonly string[];
  /** Somebody else saved the form meanwhile. */
  readonly stale: boolean;
}

export type FormAnswer =
  | {
      readonly kind: 'done';
      readonly revision: number;
      readonly detail: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: 'refused'; readonly problem: Problem }
  | { readonly kind: 'left' };

export type FormSend = (
  intent: string,
  name: FormWriteName,
  body: Readonly<Record<string, unknown>>,
) => Promise<FormAnswer>;

const CHANGED_ELSEWHERE =
  'Somebody changed this form since you opened it, so nothing was saved. Your words are still here: copy what you need, then show the newer version.';

/** A field as the page names it: `draft.notice.purpose` and `notice.purpose` are one. */
const fieldOf = (name: string): string => name.replace(/^draft\./u, '');

export function useFormWrite(client: OperationsClient, grantKey: string): FormSend {
  const desk = useDesk(ownerOf(client, grantKey));
  return useCallback<FormSend>(
    async (intent, name, body) => {
      const tag = desk.save();
      const { id } = desk.intents.attempt(intent, body, null);
      const result = await client.mutate(name, body, { operationId: id });
      if (!desk.owns(tag)) return { kind: 'left' };
      if (isUnavailable(result)) {
        return {
          kind: 'refused',
          problem: { words: result.because, fields: [], stale: false },
        };
      }
      desk.intents.answered(intent, id);
      if (isRefusal(result)) {
        const stale = result.code === 'VERSION_STALE';
        const words = stale ? CHANGED_ELSEWHERE : result.fixes.join(' ') || result.code;
        return {
          kind: 'refused',
          problem: { words, fields: stale ? [] : result.names.map(fieldOf), stale },
        };
      }
      return {
        kind: 'done',
        revision: result.value.revision,
        detail: result.value.detail ?? {},
      };
    },
    [client, desk],
  );
}
