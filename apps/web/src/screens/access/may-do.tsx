// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access in plain words on a page: what someone may do now, per
// place it reaches, and a set of keys as one line per permission. The
// `collection:action` code sits small beside the words, for support only. A
// client is named only from the read's own records (`scopeWords`).

import type { ReactElement } from 'react';
import type { AccessPermission, ClientView } from '../../../../../packages/core-wire/src/index.ts';
import { scopeWords } from './rows.tsx';
import { accessWords } from './words.ts';

/** A small support code beside the plain words: never the main text. */
export const Code = (props: { readonly children: string }): ReactElement => (
  <span className="card__sub" data-code>
    {props.children}
  </span>
);

/** Each code of a line, small, one after another. */
export const Codes = (props: { readonly codes: readonly string[] }): ReactElement => (
  <>
    {props.codes.map((code) => (
      <span key={code}>
        {' '}
        <Code>{code}</Code>
      </span>
    ))}
  </>
);

/** Keys as lines of plain words, one per permission, the codes small beside them. */
export function AccessLines(props: { readonly keys: readonly AccessPermission[] }): ReactElement {
  return (
    <div className="stack">
      {accessWords(props.keys).map((line) => (
        <span key={line.collection}>
          {line.words} <Codes codes={line.codes} />
        </span>
      ))}
    </div>
  );
}

/** What someone may do now, per place it reaches, with the money step-up in words. */
export function MayDo(props: {
  readonly permissions: readonly (AccessPermission & { readonly stepUp?: boolean })[];
  readonly clients: readonly ClientView[];
  readonly stepUpWords?: string;
}): ReactElement {
  if (props.permissions.length === 0)
    return (
      <p className="card__sub" data-access="may-do">
        Nothing yet.
      </p>
    );
  const places = new Map<string, (AccessPermission & { readonly stepUp?: boolean })[]>();
  for (const each of props.permissions) {
    const place = scopeWords(each.scope, props.clients);
    places.set(place, [...(places.get(place) ?? []), each]);
  }
  return (
    <ul className="stack" data-access="may-do">
      {[...places].map(([place, held]) => (
        <li key={place}>
          <strong>{place.charAt(0).toUpperCase() + place.slice(1)}</strong>
          <ul>
            {accessWords(held).map((line) => {
              const stepUp = held.some(
                (x) => x.collection === line.collection && x.stepUp === true,
              );
              return (
                <li key={line.collection}>
                  {line.words}
                  {stepUp && props.stepUpWords !== undefined ? `, ${props.stepUpWords}` : ''}{' '}
                  <Codes codes={line.codes} />
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}
