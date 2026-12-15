// SPDX-License-Identifier: AGPL-3.0-only
//
// The chosen Docs page (#2493 piece 2), read on its own so a slow page never holds the tree,
// drawn read-only by the shared rich text renderer. With docs:write (#2515), Edit opens the editor
// on the version it read (`PageEditor.tsx`) and Move opens the page's move act; after a save the
// page and the tree are read again. The draft is the screen's (`Drafting`), so a re-read that
// redraws this page brings the editor back with it.

import type { ReactElement } from 'react';
import type { DocsPageResult } from '../../../../../packages/core-wire/src/index.ts';
import { useRead } from '../../data/use-read.ts';
import { hubOf } from '../../data/live.ts';
import type { RollupFloor } from '../../data/rollup-floor.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { RichTextView } from '@launchastro/ui';
import { PageEditor, type Drafting } from './PageEditor.tsx';
import type { Writing } from './DocsTree.tsx';

type Document = DocsPageResult['document'];

/** Edit and Move on a page. */
function PageActs(props: {
  readonly document: Document;
  readonly writing: Writing;
  readonly onEdit: () => void;
}): ReactElement {
  const { document, writing } = props;
  return (
    <div className="row">
      <button type="button" className="btn" data-docs-act="edit" onClick={props.onEdit}>
        Edit
      </button>
      <button
        type="button"
        className="btn"
        data-docs-act="move-page"
        onClick={() =>
          writing.open({
            kind: 'move-page',
            pageId: document.id,
            version: document.version,
            folderId: document.folderId,
          })
        }
      >
        Move
      </button>
    </div>
  );
}

/** One read page: its title, then the editor or the rendered Markdown. */
function PageBody(props: {
  readonly document: Document;
  readonly writing: Writing | null;
  readonly drafting: Drafting;
  readonly onSaved: () => void;
}): ReactElement {
  const { document, writing, drafting } = props;
  const { draft } = drafting;
  const open = writing !== null && draft?.pageId === document.id;
  const edit = () =>
    drafting.set({
      opened: crypto.randomUUID(),
      pageId: document.id,
      version: document.version,
      text: document.body,
      words: null,
    });
  return (
    <article className="card stack" aria-label={document.title}>
      <h2>{document.title}</h2>
      {writing !== null && !open ? (
        <PageActs document={document} writing={writing} onEdit={edit} />
      ) : null}
      {open ? (
        <PageEditor
          key={draft.opened}
          draft={draft}
          set={drafting.set}
          send={writing.send}
          onSaved={props.onSaved}
        />
      ) : (
        <RichTextView source={document.body} audience="team" />
      )}
    </article>
  );
}

export function DocsPage(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly rollup: RollupFloor;
  readonly pageId: string;
  readonly writing: Writing | null;
  readonly drafting: Drafting;
  readonly onChanged: () => void;
}): ReactElement {
  const { client, grantKey, pageId } = props;
  const { state, reload } = useRead<DocsPageResult>({
    grantKey,
    run: () => client.read<DocsPageResult>('docs.page', { pageId }),
    deps: [client, pageId],
    rollup: props.rollup,
    live: { hub: hubOf(client), floor: false, topic: () => 'docs' },
  });
  return (
    <RecordState state={state} subject="page" onRetry={reload} keep>
      {({ document }) => (
        <PageBody
          document={document}
          writing={props.writing}
          drafting={props.drafting}
          onSaved={() => {
            reload();
            props.onChanged();
          }}
        />
      )}
    </RecordState>
  );
}
