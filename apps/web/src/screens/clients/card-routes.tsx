// SPDX-License-Identifier: AGPL-3.0-only
//
// The client card's route cards and Next up (DOCK.md section 3). Unbuilt
// doors are drawn and cannot be pressed, each saying in its tooltip what it
// comes with (R56): Portal comes with the full client view.
// Docs opens the client's folder. Tasks opens the client's work on the
// board, with its open count when the reader may read it, and Next up names
// the client's open task due soonest.

import type { ReactElement } from 'react';
import { Icon, clientFacetId } from '@launchastro/ui';
import type { ClientRecordView } from '../../../../../packages/core-wire/src/index.ts';
import { pathTo } from '../../routes.ts';
import { clientDocsAt } from '../../client-address.ts';
import type { ClientWork } from './card-reads.ts';
import { nextLine } from './card-facts.ts';

export const PORTAL_SOON = 'Coming with the full client view';

/** A route card that is not built yet: drawn, legible, and pressing it does nothing. */
function Soon(props: {
  readonly label: string;
  readonly icon: 'home' | 'document';
  readonly soon: string;
}): ReactElement {
  return (
    <button
      className="clcard__route"
      type="button"
      disabled
      title={props.soon}
      aria-label={`${props.label}: ${props.soon}`}
    >
      <Icon name={props.icon} size="sm" />
      <span className="clcard__rl">{props.label}</span>
    </button>
  );
}

/** The client's Docs and Tasks, with the open task count; Portal is not built yet. */
export function Routes(props: {
  readonly record: ClientRecordView;
  readonly work: ClientWork;
}): ReactElement {
  const { record, work } = props;
  const board = `${pathTo('agency:projects-board')}?${new URLSearchParams({ f: clientFacetId(record.name) }).toString()}`;
  return (
    <div className="clcard__go">
      <Soon label="Portal" icon="home" soon={PORTAL_SOON} />
      <a
        className="clcard__route"
        href={board}
        data-dock-open="todos"
        data-dock-place={board}
        aria-label={`Open Tasks, ${record.name}'s work`}
      >
        <Icon name="briefcase" size="sm" />
        <span className="clcard__rl">Tasks</span>
        {work.open === null ? null : (
          <span className="clcard__n" data-open-count>
            {String(work.open)}
          </span>
        )}
      </a>
      <a
        className="clcard__route"
        href={clientDocsAt(record.recordId)}
        data-dock-open="docs"
        data-dock-place={clientDocsAt(record.recordId)}
        aria-label={`Open Docs, ${record.name}'s folder`}
      >
        <Icon name="document" size="sm" />
        <span className="clcard__rl">Docs</span>
      </a>
    </div>
  );
}

/** The client's open task due soonest, from its tasks (meetings join it with the calendar). */
export function NextUp(props: { readonly work: ClientWork }): ReactElement | null {
  const { work } = props;
  if (!work.known) return null;
  return (
    <div className="clcard__next" data-next-up>
      <Icon name="calendar" size="sm" />
      <div className="clcard__nextw">
        <p className="clcard__nextk">Next up · from tasks</p>
        <p className="clcard__nextv">
          {work.next === null ? 'No open task has a due day.' : nextLine(work.next)}
        </p>
      </div>
      {work.next === null ? null : (
        <a
          className="btn btn--secondary btn--sm"
          href={pathTo('agency:task-detail', { key: work.next.key })}
        >
          View task
          <Icon name="arrow-small-right" size="sm" />
        </a>
      )}
    </div>
  );
}
