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
// #2581: the open page is in the address (`docs/docs-address.ts`), so a reload or a pasted link
// opens it. Choosing a page goes to its address; in a dock panel, whose place is not the
// screen's to write, the choice is held on the screen instead.

import { useEffect, useState, type Dispatch, type ReactElement, type SetStateAction } from 'react';
import { Empty } from '@launchastro/ui';
import type {
  CapabilitiesResult,
  DocsTreeResult,
} from '../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../data/authorised-read.ts';
import { useRead } from '../data/use-read.ts';
import type { RollupFloor } from '../data/rollup-floor.ts';
import type { OperationsClient } from '../operations/client.ts';
import { RecordState } from '../views/record-state.tsx';
import { DocsActForm, type DocsAct } from './docs/DocsActs.tsx';
import { DocsPage } from './docs/DocsPage.tsx';
import { docsAt, pageNamedIn } from './docs/docs-address.ts';
import { DocsTree, type Writing } from './docs/DocsTree.tsx';
import type { Draft } from './docs/PageEditor.tsx';
import { useDocsWrite } from './docs/docs-write.ts';

/** Whether the session holds `docs:write`, as `session.capabilities` answers it. */
const holdsDocsWrite = (state: ReadState<CapabilitiesResult>): boolean =>
  state.outcome === 'ready' &&
  state.value.grants.some((grant) => grant.collection === 'docs' && grant.action === 'write');

interface DocsProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly rollup: RollupFloor;
  /** The whole address the screen is drawn at: its query names the open page. */
  readonly address?: string | undefined;
  /** Goes to an address; absent, or in a dock panel, the open page is held on the screen. */
  readonly navigate?: (path: string) => void;
  readonly inPanel?: boolean | undefined;
}

/**
 * Which owner (business and sign-in) each Docs screen now drawn was drawn for, by its address. A
 * switch draws the screen afresh at the same address, and the new screen's first render runs
 * before the old one is cleared, so a page in that address was the old owner's choice and is not
 * opened again. A reload, or a link followed after leaving Docs, finds no entry.
 */
const DRAWN = new Map<string, string>();

function useDrawnFor(address: string, owner: string): boolean {
  const [switched] = useState(() => {
    const before = DRAWN.get(address);
    return before !== undefined && before !== owner;
  });
  useEffect(() => {
    DRAWN.set(address, owner);
    return () => {
      if (DRAWN.get(address) === owner) DRAWN.delete(address);
    };
  }, [address, owner]);
  return switched;
}

/** The open page: the address's where the screen may write it, else the screen's own choice. */
function useChosenPage(props: DocsProps): readonly [string | null, (pageId: string) => void] {
  const address = props.address ?? '';
  const switched = useDrawnFor(address, `${props.client.businessKey}:${props.grantKey}`);
  // The address a switch arrived at names the old owner's page until a page is chosen here.
  const [stale, setStale] = useState<string | null>(switched ? address : null);
  const [held, setHeld] = useState<string | null>(() => (switched ? null : pageNamedIn(address)));
  const { navigate } = props;
  if (navigate === undefined || props.inPanel === true) return [held, setHeld];
  return [
    address === stale ? null : pageNamedIn(address),
    (pageId) => {
      setStale(null);
      navigate(docsAt(pageId));
    },
  ];
}

/** The tree, whether this session may write, the open act, and a count of answered changes. */
function useDocsScreen(props: DocsProps) {
  const { client, grantKey } = props;
  const [act, setAct] = useState<DocsAct | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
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
    isEmpty: (value) => value.folders.length === 0,
  });
  const writing: Writing | null = holdsDocsWrite(capabilities.state)
    ? { send, open: setAct }
    : null;
  const changed = () => {
    tree.reload();
    setChanges((n) => n + 1);
  };
  return { act, setAct, drafting: { draft, set: setDraft }, changes, changed, tree, writing };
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
  return (
    <DocsActForm
      key={JSON.stringify(act)}
      act={act}
      folders={state.outcome === 'ready' ? state.value.folders : []}
      noFolder={noFolder}
      send={props.writing.send}
      onDone={() => {
        setAct((open) => (open === act ? null : open));
        props.changed();
      }}
      onCancel={() => setAct(null)}
      onOpen={setAct}
    />
  );
}

const EMPTY_TREE: DocsTreeResult = { ok: true, folders: [], pages: [] };

/** The screen for one business and sign-in: its tree, its page, and what it may write. */
function DocsFor(props: DocsProps): ReactElement {
  const [chosen, setChosen] = useChosenPage(props);
  const { act, setAct, drafting, changes, changed, tree, writing } = useDocsScreen(props);
  const { state, reload } = tree;
  return (
    <section className="stack" aria-label="Docs">
      {writing === null || act === null ? null : (
        <ActPanel act={act} writing={writing} state={state} setAct={setAct} changed={changed} />
      )}
      {writing !== null && state.outcome === 'empty' ? (
        <DocsTree tree={EMPTY_TREE} chosen={null} onChoose={setChosen} writing={writing} />
      ) : null}
      <RecordState
        state={state}
        subject="docs"
        onRetry={reload}
        empty={
          <Empty
            title="No docs yet."
            description="Folders and pages your team files appear here."
          />
        }
      >
        {(value) => (
          <div className="docs">
            <DocsTree tree={value} chosen={chosen} onChoose={setChosen} writing={writing} />
            <div className="docs__page">
              {chosen === null ? (
                <Empty title="Choose a page." description="Pick a page in a folder to read it." />
              ) : (
                <DocsPage
                  key={`${chosen}:${String(changes)}`}
                  client={props.client}
                  grantKey={props.grantKey}
                  rollup={props.rollup}
                  pageId={chosen}
                  writing={writing}
                  drafting={drafting}
                  onChanged={changed}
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
