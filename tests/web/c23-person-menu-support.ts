// SPDX-License-Identifier: AGPL-3.0-only
//
// The stand-in transport and fixtures the C23 person-menu tests share.

import { vi } from 'vitest';
import { SESSION_HEADER } from '../../packages/core-wire/src/index.ts';
import { json } from './mp-2-1-support.tsx';
import type { Mounted } from '../surfaces/mount.tsx';

/** Held open: a call nobody answers. */
export const never = (): Promise<Response> =>
  new Promise<Response>(() => {
    /* never answers */
  });

export const trigger = (view: Mounted): Element | null => view.find('.appbar .who__trigger');

export interface Asked {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  /** The sign-in the call names (S0-6c): the API reads that session's cookie only. */
  readonly session: string | null;
  readonly body: Readonly<Record<string, unknown>>;
}

/** Signed in as `sid-alpha`, the id the API gave this tab's sign-in (S0-6c). */
export const SIGNED_IN = {
  seed: {
    'ops-astro.session': JSON.stringify({
      portal: null,
      businessKey: 'alpha',
      email: 'mia@alpha.local',
      sessionId: 'sid-alpha',
    }),
  },
};

/**
 * A transport answering the person's name, the sign-out and the API's clearing
 * of the session cookie, each by `answers`, and holding every other call.
 */
export function transport(
  answers: {
    readonly person?: () => Promise<Response>;
    readonly end?: () => Promise<Response>;
    readonly clear?: () => Promise<Response>;
  } = {},
) {
  const asked: Asked[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const answer = url.endsWith('/session/person')
      ? (answers.person ?? (() => Promise.resolve(json({ person: { name: 'Mia Hart' } }))))
      : url === '/api/session/end'
        ? (answers.clear ?? (() => Promise.resolve(json({ ok: true }))))
        : url.endsWith('/account/sessions/sign-out')
          ? () => Promise.resolve(json({ ok: true }))
          : url.endsWith('/session/end')
            ? (answers.end ??
              (() => Promise.resolve(json({ recordId: null, detail: { ended: 'sign-out' } }))))
            : null;
    if (answer === null) return await never();
    asked.push({
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('authorization'),
      session: headers.get(SESSION_HEADER),
      body,
    });
    return await answer();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked };
}

export const TRIGGER = '.appbar .who__trigger';
