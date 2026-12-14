// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access in plain words on a page: what someone may do now, per
// place it reaches, and a set of keys as one line per permission at its level
// (`levels.ts`). A Custom line has Details listing exactly the actions held.
// The `collection:action` code sits small beside the words, for support only.
// A client is named only from the read's own records (`scopeWords`).

import type { ReactElement } from 'react';
import type { AccessPermission, ClientView } from '../../../../../packages/core-wire/src/index.ts';
import { scopeWords } from './rows.tsx';
import { levelLines, type LevelLine } from './levels.ts';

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

/** One permission at its level, its codes small beside; a Custom one with Details listing the actions held and their codes. */
function Line(props: { readonly line: LevelLine; readonly after?: string }): ReactElement {
  const { line } = props;
  return (
    <>
      {line.words}
      {props.after ?? ''}
      {line.level === 'custom' ? (
        <details data-custom-details>
          <summary>Details</summary>
          <span data-actions>{line.actions}</span>
          <Codes codes={line.codes} />
        </details>
      ) : (
        <Codes codes={line.codes} />
      )}
    </>
  );
}

/** Keys as lines of plain words, one per permission at its level. */
export function AccessLines(props: { readonly keys: readonly AccessPermission[] }): ReactElement {
  return (
    <div className="stack">
      {levelLines(props.keys).map((line) => (
        <span key={line.collection} data-level-line={line.level}>
          <Line line={line} />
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
  // A place is its scope, not its name: two clients of one name stay two places.
  const places = new Map<string, (AccessPermission & { readonly stepUp?: boolean })[]>();
  for (const each of props.permissions) {
    const place = `${each.scope.kind} ${each.scope.id ?? ''}`;
    places.set(place, [...(places.get(place) ?? []), each]);
  }
  return (
    <ul className="stack" data-access="may-do">
      {[...places].map(([key, held]) => (
        <Place key={key} held={held} clients={props.clients} stepUpWords={props.stepUpWords} />
      ))}
    </ul>
  );
}

/** One place someone may act, named in words, with what they may do there. */
function Place(props: {
  readonly held: readonly (AccessPermission & { readonly stepUp?: boolean })[];
  readonly clients: readonly ClientView[];
  readonly stepUpWords: string | undefined;
}): ReactElement {
  const { held } = props;
  const place = held[0] === undefined ? '' : scopeWords(held[0].scope, props.clients);
  return (
    <li>
      <strong>{place.charAt(0).toUpperCase() + place.slice(1)}</strong>
      <ul>
        {levelLines(held).map((line) => {
          const stepUp = held.some((x) => x.collection === line.collection && x.stepUp === true);
          return (
            <li key={line.collection} data-level-line={line.level}>
              <Line
                line={line}
                after={stepUp && props.stepUpWords !== undefined ? `, ${props.stepUpWords}` : ''}
              />
            </li>
          );
        })}
      </ul>
    </li>
  );
}
