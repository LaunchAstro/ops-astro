// SPDX-License-Identifier: AGPL-3.0-only
//
// The business's Docs (#2493 piece 2): the folder tree on the left from `docs.tree`, and the
// chosen page drawn read-only on the right from `docs.page`. Both are `docs:read` on the
// business, so a reader without it sees the plain refusal, never an empty tree. The page's
// Markdown is drawn by the task brief's renderer: nothing the text says becomes markup. The
// two columns sit inside the read state, which wraps what it draws, so the grid is its child.
//
// Piece 4b (#2515): a session whose `session.capabilities` list `docs:write` also sees Edit and
// Move on the page, New folder and New document above the tree, and Rename and Move beside each
// folder (`docs/PageEditor.tsx`, `docs/DocsActs.tsx`); the server still asks `docs:write` on
// every write. After an answer the tree and the page are read again. Everything held for one
// business and sign-in, a draft included, is keyed to them, so a switch starts the screen anew.
//
// #2581: with no folder yet, New document says "Make a folder first" (`docs/DocsActs.tsx`). That
// shows only when the last settled tree held no folder, so a refresh never swaps out the form.
//
// #2930: at `/docs/?client=<id>` the screen opens that client's own folder, made the first time
// (`docs/client-folder.ts`), and marks it in the tree under Clients.
//
// #4234: a client's voice pack page is published to the client from here (`docs/PublishPack.tsx`).

import { useState, type Dispatch, type ReactElement, type SetStateAction } from 'react';
import { Empty } from '@launchastro/ui';
import type {
  CapabilitiesResult,
  DocsTreeResult,
} from '../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../data/authorised-read.ts';
import { useRead } from '../data/use-read.ts';
import { hubOf } from '../data/live.ts';
import type { RollupFloor } from '../data/rollup-floor.ts';
import type { OperationsClient } from '../operations/client.ts';
import { RecordState } from '../views/record-state.tsx';
import { DocsActForm, type DocsAct } from './docs/DocsActs.tsx';
import { DocsPage } from './docs/DocsPage.tsx';
import { DocsTree, type Writing } from './docs/DocsTree.tsx';
import { useClientFolder } from './docs/client-folder.ts';
import { useDrafting } from './docs/PageEditor.tsx';
import { useDocsWrite } from './docs/docs-write.ts';
import { docsAt, pageNamedIn } from './docs/docs-address.ts';

/** Whether the session holds `docs:write`, as `session.capabilities` answers it. */
const holdsDocsWrite = (state: ReadState<CapabilitiesResult>): boolean =>
  state.outcome === 'ready' &&
  state.value.grants.some((grant) => grant.collection === 'docs' && grant.action === 'write');

/** `holdsDocsWrite`, or null while `session.capabilities` has not answered. */
const mayWriteDocs = (state: ReadState<CapabilitiesResult>): boolean | null =>
  state.outcome === 'loading' ? null : holdsDocsWrite(state);

interface DocsProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly rollup: RollupFloor;
  readonly address?: string | undefined;
  readonly navigate?: ((address: string) => void) | undefined;
  readonly inPanel?: boolean | undefined;
  /** The client whose own folder the address opens (`?client=`), if any. */
  readonly at?: string | undefined;
}

/** The tree, whether this session may write, the open act, and a count of answered changes. */
function useDocsScreen(props: DocsProps) {
  const { client, grantKey } = props;
  const [act, setAct] = useState<DocsAct | null>(null);
  const [changes, setChanges] = useState(0);
  const send = useDocsWrite(client, grantKey);
  const capabilities = useRead<CapabilitiesResult>({
    grantKey,
    run: () => client.read<CapabilitiesResult>('session.capabilities', {}),
    deps: [client],
  });
  const tree = useRead<DocsTreeResult>({
    grantKey,
    run: () => client.read<DocsTreeResult>('docs.tree', {}),
    deps: [client],
    rollup: props.rollup,
    live: { hub: hubOf(client), floor: false, topic: () => 'docs' },
    isEmpty: (value) => value.folders.length === 0,
  });
  const writing: Writing | null = holdsDocsWrite(capabilities.state)
    ? { send, open: setAct }
    : null;
  const changed = () => {
    tree.reload();
    setChanges((n) => n + 1);
  };
  const drafting = useDrafting(send, changed);
  const opening = useClientFolder({
    at: props.at ?? null,
    state: tree.state,
    mayWrite: mayWriteDocs(capabilities.state),
    send,
    changed,
  });
  return {
    act,
    setAct,
    drafting,
    changes,
    changed,
    tree,
    writing,
    opening,
  };
}

/**
 * Whether the business is known to hold no folder: the last settled tree's answer, kept through
 * a refresh, so a read in flight never swaps an open form for "Make a folder first".
 */
function useNoFolder(state: ReadState<DocsTreeResult>): boolean {
  const settled =
    state.outcome === 'empty'
      ? true
      : state.outcome === 'ready'
        ? state.value.folders.length === 0
        : null;
  const [known, setKnown] = useState(settled ?? false);
  if (settled !== null && settled !== known) setKnown(settled);
  return settled ?? known;
}

/**
 * The open act's form. A done act closes only while it is still the open one, so a cancelled
 * form's late answer closes nothing opened since (S2527-3); the screen reads again either way.
 */
function ActPanel(props: {
  readonly act: DocsAct;
  readonly writing: Writing;
  readonly state: ReadState<DocsTreeResult>;
  readonly setAct: Dispatch<SetStateAction<DocsAct | null>>;
  readonly changed: () => void;
}): ReactElement {
  const { act, state, setAct } = props;
  const noFolder = useNoFolder(state);
  // The last answer fills the list while the next is read (#3870); a refusal or outage holds none.
  const tree = state.outcome === 'loading' ? state.previous : state.value;
  return (
    <DocsActForm
      key={JSON.stringify(act)}
      act={act}
      folders={tree?.folders ?? []}
      send={props.writing.send}
      onDone={() => {
        setAct((open) => (open === act ? null : open));
        props.changed();
      }}
      onCancel={() => setAct(null)}
      onOpen={setAct}
      noFolder={noFolder}
    />
  );
}

const EMPTY_TREE: DocsTreeResult = { ok: true, folders: [], pages: [] };

/** Tab choices live in the address; an embedded panel keeps only its own choice. */
function usePageChoice(props: DocsProps) {
  const [localChoice, setLocalChoice] = useState<string | null>(null);
  const addressed =
    props.inPanel !== true && props.address !== undefined && props.navigate !== undefined;
  const chosen = addressed ? pageNamedIn(props.address ?? '') : localChoice;
  const choose = (pageId: string) => {
    if (addressed) props.navigate?.(docsAt(pageId, props.address ?? ''));
    else setLocalChoice(pageId);
  };
  return { chosen, choose };
}

/** Above the tree: the client folder's note, the open act's form, and an empty tree's acts. */
function DocsHead(props: {
  readonly screen: ReturnType<typeof useDocsScreen>;
  readonly onChoose: (pageId: string) => void;
}): ReactElement {
  const { act, setAct, changed, tree, writing, opening } = props.screen;
  const { state } = tree;
  return (
    <>
      {opening === null ? null : (
        <p className="muted" role="status" data-docs-note="client-folder">
          {opening}
        </p>
      )}
      {writing === null || act === null ? null : (
        <ActPanel act={act} writing={writing} state={state} setAct={setAct} changed={changed} />
      )}
      {writing !== null && state.outcome === 'empty' ? (
        <DocsTree tree={EMPTY_TREE} chosen={null} onChoose={props.onChoose} writing={writing} />
      ) : null}
    </>
  );
}

/** Whether the page is a client's voice pack's own (#4234). */
const isPackPage = (tree: DocsTreeResult, pageId: string): boolean =>
  tree.pages.some((page) => page.id === pageId && page.clientId !== undefined);

/** The screen for one business and sign-in: its tree, its page, and what it may write. */
function DocsFor(props: DocsProps): ReactElement {
  const { chosen, choose } = usePageChoice(props);
  const screen = useDocsScreen(props);
  const { drafting, changes, tree, writing } = screen;
  return (
    <section className="stack" aria-label="Docs">
      <DocsHead screen={screen} onChoose={choose} />
      <RecordState
        state={tree.state}
        subject="docs"
        keep
        onRetry={tree.reload}
        empty={
          <Empty
            title="No docs yet."
            description="Folders and pages your team files appear here."
          />
        }
      >
        {(value) => (
          <div className="docs">
            <DocsTree
              tree={value}
              chosen={chosen}
              onChoose={choose}
              writing={writing}
              openClientId={props.at ?? null}
            />
            <div className="docs__page">
              {chosen === null ? (
                <Empty title="Choose a page." description="Pick a page in a folder to read it." />
              ) : (
                <DocsPage
                  key={chosen}
                  changes={changes}
                  packPage={isPackPage(value, chosen)}
                  {...props}
                  pageId={chosen}
                  writing={writing}
                  drafting={drafting}
                  onChoose={choose}
                />
              )}
            </div>
          </div>
        )}
      </RecordState>
    </section>
  );
}

export function DocsScreen(props: DocsProps): ReactElement {
  // A business or person switch starts the screen anew: no draft, act or choice carries over.
  return <DocsFor key={`${props.client.businessKey}:${props.grantKey}`} {...props} />;
}
