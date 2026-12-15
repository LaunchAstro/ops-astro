// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access in plain words: every grantable permission under a plain
// name and one line saying what it lets a person do, grouped into areas, with
// each action as a level word. The screen shows these as its main text; the
// `collection:action` code sits small beside them, for support only. A key the
// catalogue gains before this file does is still shown, under its code, in
// the area "Other", so nothing the server grants is ever hidden.

import { GRANTABLE_KEYS } from '../../../../../packages/core-wire/src/index.ts';

/** One permission row: a collection, its plain name and what it lets you do. */
export interface Permission {
  readonly collection: string;
  readonly name: string;
  readonly line: string;
}

/** An area of permissions, as the grant screen groups them. */
export interface Area {
  readonly id: string;
  readonly name: string;
  readonly permissions: readonly Permission[];
}

const p = (collection: string, name: string, line: string): Permission => ({
  collection,
  name,
  line,
});

const NAMED: readonly Area[] = [
  {
    id: 'tasks',
    name: 'Tasks',
    permissions: [
      p('task', 'Tasks', 'See, make and change tasks, comment on them, assign and share them.'),
      p('tag', 'Tags', 'Label tasks with tags, and keep the list of tags tidy.'),
      p('review', 'Reviews', 'Read, comment on and sign off reviews of work before it ships.'),
      p('proposal', 'Proposals', 'Draft proposals, comment on them and approve them.'),
    ],
  },
  {
    id: 'time',
    name: 'Time',
    permissions: [p('time', 'Time', 'Time their own work with the timer.')],
  },
  {
    id: 'clients',
    name: 'Clients',
    permissions: [
      p('record', 'Client records', 'Add to client records and their files, share and tidy them.'),
      p(
        'questionnaire',
        'Brand questionnaire',
        "Read a client's brand voice answers; Full access also moves them to a later questionnaire and imports them.",
      ),
      p('privacy', 'Client privacy', "Set what a client's data may be used for."),
      p('meeting', 'Meetings', 'Book and record meetings.'),
      p('form', 'Forms', 'Build forms, publish them and approve changes to them.'),
      p('report', 'Reports', 'Read, write and share client reports.'),
    ],
  },
  {
    id: 'docs',
    name: 'Docs and files',
    permissions: [
      p('docs', 'Docs', "Read and write Docs pages, and approve agents' changes to them."),
      p('library', 'Library', 'Add to and change the shared library.'),
      p('export', 'Exports', 'Download lists and records as a file.'),
    ],
  },
  {
    id: 'money',
    name: 'Billing and money',
    permissions: [
      p('billing', 'Billing', 'Work with invoices, payment links and billing settings.'),
      p('finance', 'Finance', "See the business's financial figures."),
      p('offer', 'Offers and quotes', 'Send priced offers and quotes, and record an acceptance.'),
      p('spend', 'Ad spend', 'Approve ad spend and budgets.'),
      p('mandate', 'Spending limits', 'Set the spending limits agents work within.'),
    ],
  },
  {
    id: 'access',
    name: 'Access and people',
    permissions: [
      p('access', 'Access', 'Invite people, and give and end access on this page.'),
      p('person', 'People', 'See people and pick them, for example to assign a task.'),
      p('session', 'Signed-in details', 'See details of who is signed in.'),
      p('preset', 'Presets', "Plan and apply the business's ready-made setups."),
    ],
  },
  {
    id: 'settings',
    name: 'Settings and operations',
    permissions: [
      p('settings', 'Settings', "See and change the business's settings, and approve changes."),
      p('operations', 'Operations', 'See and run the Operations page: jobs, health and alerts.'),
      p('custody', 'Keys and secrets', 'Look after the stored keys and secrets.'),
      p('connection', 'Connections', 'Connect outside services and read what they send.'),
    ],
  },
  {
    id: 'agents',
    name: 'Automations and agents',
    permissions: [
      p('agent', 'Agents', "Direct any agent in the business, not only one's own."),
      p('automation', 'Automations', 'Turn automations on or off, and promote what they build.'),
      p('run', 'Agent runs', 'Start agent runs and correct them while they run.'),
      p('skill', 'Skills', 'Read, write and approve the skills agents work from.'),
      p('experiment', 'Experiments', 'Run experiments and decide on their results.'),
      p('gate', 'Approvals', 'Approve or refuse work waiting for a person to sign it off.'),
      p('conversation', 'Assistant', 'Talk with the assistant and read past conversations.'),
    ],
  },
  {
    id: 'chat',
    name: 'Chat and inbox',
    permissions: [
      p('chat', 'Team chat', 'Post in team chat and look after its conversations.'),
      p('inbox', 'Inbox', 'Act on the items in the inbox.'),
    ],
  },
];

/** Each grantable collection's actions, in the catalogue's order. */
const ACTIONS: ReadonlyMap<string, readonly string[]> = GRANTABLE_KEYS.reduce((map, key) => {
  const [collection = '', action = ''] = key.split(':');
  map.set(collection, [...(map.get(collection) ?? []), action]);
  return map;
}, new Map<string, string[]>());

const NAMED_COLLECTIONS = new Set(
  NAMED.flatMap((area) => area.permissions.map((x) => x.collection)),
);

/** Every area, with "Other" last for any grantable collection not yet named here. */
export const AREAS: readonly Area[] = [
  ...NAMED,
  {
    id: 'other',
    name: 'Other',
    permissions: [...ACTIONS.keys()]
      .filter((collection) => !NAMED_COLLECTIONS.has(collection))
      .map((collection) => p(collection, collection, 'Not yet described on this page.')),
  },
].filter((area) => area.permissions.length > 0);

/** Level words, lowest first. */
const ORDER = ['read', 'comment', 'write', 'assign', 'share', 'decide', 'manage'];
const LEVEL: Readonly<Record<string, string>> = {
  read: 'Read',
  comment: 'Comment',
  write: 'Edit',
  assign: 'Assign',
  share: 'Share',
  decide: 'Approve',
  manage: 'Manage',
};

/** Actions in level order, lowest first; one not named sorts last. */
export const byLevel = (actions: readonly string[]): readonly string[] =>
  actions.toSorted(
    (a, b) =>
      (ORDER.includes(a) ? ORDER.indexOf(a) : ORDER.length) -
      (ORDER.includes(b) ? ORDER.indexOf(b) : ORDER.length),
  );

/** The levels a grant may carry for a collection, as the server's catalogue allows. */
export const levelsOf = (collection: string): readonly string[] =>
  byLevel(ACTIONS.get(collection) ?? []);

/** Where a level means something narrower than its word, the plain word for it. */
const LEVEL_FOR: Readonly<Record<string, string>> = {
  'access:share': 'Invite',
  'access:manage': 'Give and end',
  'agent:assign': 'Direct',
};

/** A level's plain word: `Edit` for `write`, or the action itself for one not named. */
export const levelWord = (collection: string, action: string): string =>
  LEVEL_FOR[`${collection}:${action}`] ?? LEVEL[action] ?? action;

const BY_COLLECTION: ReadonlyMap<string, Permission> = new Map(
  AREAS.flatMap((area) => area.permissions.map((x) => [x.collection, x] as const)),
);

/** A permission's plain name, or its code when it is none the catalogue grants. */
export const permissionName = (collection: string): string =>
  BY_COLLECTION.get(collection)?.name ?? collection;

/** One key in plain words: "Tasks: Read". */
export const keyWords = (collection: string, action: string): string =>
  `${permissionName(collection)}: ${levelWord(collection, action)}`;

/** Keys in plain words, one entry per permission: "Tasks: Read, Edit". */
export function accessWords(
  keys: readonly { readonly collection: string; readonly action: string }[],
): readonly {
  readonly collection: string;
  readonly words: string;
  readonly codes: readonly string[];
}[] {
  const actions = new Map<string, string[]>();
  for (const { collection, action } of keys) {
    const held = actions.get(collection) ?? [];
    if (!held.includes(action)) actions.set(collection, [...held, action]);
  }
  return [...actions].map(([collection, held]) => {
    const levels = byLevel(held);
    return {
      collection,
      words: `${permissionName(collection)}: ${levels.map((a) => levelWord(collection, a)).join(', ')}`,
      codes: levels.map((a) => `${collection}:${a}`),
    };
  });
}

/** Whether a key asks the money step-up: every billing key, offer:decide, mandate:manage, spend:decide. */
export const asksStepUp = (key: string): boolean =>
  key.startsWith('billing:') || ['offer:decide', 'mandate:manage', 'spend:decide'].includes(key);

/** The money step-up as the person meets it: a team member's second factor, a client's sign-in. */
export const STEP_UP_WORDS = {
  team: 'needs a second factor in the last hour',
  clients: 'needs a fresh sign-in in the last hour',
};
