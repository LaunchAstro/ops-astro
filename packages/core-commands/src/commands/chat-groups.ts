// SPDX-License-Identifier: AGPL-3.0-only
// Staff groups and open channels share conversation records and membership windows.
// Every write uses the command envelope's audit transaction, without names or messages.
// Sends, joins and member changes serialise on the conversation lock. Creation and
// channel rename also lock the normalised name, then recheck authority before writing.
// Creators and chat:manage holders may edit metadata; only members read messages.

import {
  allStaff,
  availableChannelName,
  channelAboutOf,
  channelNameOf,
  changeGroupMembers,
  checkAuthority,
  GROUP_NAME_LIMIT,
  groupNameOf,
  lockGroup,
  renameGroup,
  startGroup,
  subjectsOf,
  type ConversationTypes,
  type GroupMembership,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { isInternalReader } from '../reads/tasks.ts';
import type { CommandContext } from './context.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { conversationTypesFor, standsNow, writeMessage } from './chat.ts';
import { commentBodyOf, mentionsOf } from './tasks-comment.ts';

/** More people than a team conversation is for; past it, the list is refused. */
const MEMBER_LIMIT = 100;

const NAME_FIXES: readonly string[] = [
  `Send name as text of 1 to ${String(GROUP_NAME_LIMIT)} characters, with no control character.`,
];
const CHANNEL_NAME_FIXES = ['Use 1 to 80 letters, digits or hyphens for a channel name.'];
const MEMBERS_FIXES: readonly string[] = [
  'Send members as a list of two or more teammates’ person ids, each once, yourself not among them.',
];
const CHANGE_FIXES: readonly string[] = [
  'Send add, remove or both as lists of person ids: add people not in it, remove people in it, yourself in neither.',
  'To leave a conversation yourself, send chat.leave.',
];

function invalid(field: string, fixes: readonly string[]): HandlerOutcome {
  return refused(refuseCommand('FIELD_VALUE_INVALID', [field], fixes));
}

/** A list of distinct person ids, lower-cased; undefined for anything else. */
function peopleOf(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length > MEMBER_LIMIT) return undefined;
  if (!value.every((one) => typeof one === 'string')) return undefined;
  const people = (value as readonly string[]).map((one) => one.toLowerCase());
  return new Set(people).size === people.length ? people : undefined;
}

type Locked =
  | { readonly types: ConversationTypes; readonly group: GroupMembership }
  | { readonly refusal: HandlerOutcome };

/** The types and a live group of this business, locked; or NOT_FOUND. */
async function lockedGroup(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
): Promise<Locked> {
  const types = await conversationTypesFor(tx, context);
  if (!('conversationTypeId' in types)) return { refusal: types };
  const group = await lockGroup(tx, types, conversationId);
  return group === undefined ? { refusal: refused(refuseNotFound()) } : { types, group };
}

/** The caller's own group, locked: a current member's; to anyone else NOT_FOUND. */
async function ownGroup(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
): Promise<Locked> {
  const found = await lockedGroup(tx, context, conversationId);
  if ('refusal' in found || found.group.members.includes(context.session.personId)) return found;
  return { refusal: refused(refuseNotFound()) };
}

/**
 * A group the caller may rename or change the members of, locked: its creator
 * while a member, or a holder of `chat:manage` over the business, in it or
 * not. A member who is neither gets the grant refusal; anyone else outside it
 * NOT_FOUND, as for a group never issued, a lost standing included.
 */
async function managedGroup(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
): Promise<Locked> {
  const found = await lockedGroup(tx, context, conversationId);
  if ('refusal' in found) return found;
  return await mayManageGroup(tx, context, found);
}

async function mayManageGroup(
  tx: TenantQuery,
  context: CommandContext,
  found: Exclude<Locked, { readonly refusal: HandlerOutcome }>,
): Promise<Locked> {
  const { session } = context;
  const member = found.group.members.includes(session.personId);
  // A lost standing tells an outsider nothing of the group: NOT_FOUND.
  const lost = await standsNow(tx, context, null);
  if (lost !== undefined) return { refusal: refused(member ? lost : refuseNotFound()) };
  if (member && found.group.creator === session.personId) return found;
  const asked = await checkAuthority(tx, subjectsOf(session), {
    collection: 'chat',
    action: 'manage',
    scope: { kind: 'business', id: null },
  });
  if (asked.ok) return found;
  return { refusal: refused(member ? asked.refusal : refuseNotFound()) };
}

export async function startGroupConversation(
  tx: TenantQuery,
  context: CommandContext,
  name: unknown,
  members: unknown,
  open?: unknown,
): Promise<HandlerOutcome> {
  const { session } = context;
  if (!isInternalReader(session.roleKey)) return refused(refuseNotFound());
  if (open !== undefined && typeof open !== 'boolean')
    return invalid('open', ['Send open as true or false.']);
  const named = open === true ? channelNameOf(name) : groupNameOf(name);
  if (named === undefined) return invalid('name', open === true ? CHANNEL_NAME_FIXES : NAME_FIXES);
  const teammates = peopleOf(members);
  if (
    teammates === undefined ||
    (open !== true && teammates.length < 2) ||
    teammates.includes(session.personId)
  ) {
    return invalid('members', MEMBERS_FIXES);
  }
  const types = await conversationTypesFor(tx, context);
  if (!('conversationTypeId' in types)) return types;
  if (open === true && !(await availableChannelName(tx, types, named))) {
    return invalid('name', [
      'Choose an unused channel name with lowercase letters, digits and hyphens.',
    ]);
  }
  const lost = await standsNow(tx, context, null);
  if (lost !== undefined) return refused(lost);
  if (!(await allStaff(tx, teammates))) return refused(refuseNotFound());
  const conversationId = await startGroup(
    tx,
    types,
    session.personId,
    named,
    teammates,
    open === true ? 'channel' : 'group',
  );
  return applied(conversationId, null, { conversationId });
}

export async function sendGroupMessage(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
  body: unknown,
  mentions?: unknown,
  parentId?: unknown,
): Promise<HandlerOutcome> {
  if (!isInternalReader(context.session.roleKey)) return refused(refuseNotFound());
  const words = commentBodyOf(body);
  if (typeof words !== 'string') return words;
  const named = mentionsOf(mentions);
  if (!Array.isArray(named)) return named as HandlerOutcome;
  const own = await ownGroup(tx, context, conversationId);
  if ('refusal' in own) return own.refusal;
  const lost = await standsNow(tx, context, null);
  if (lost !== undefined) return refused(lost);
  return await writeMessage(
    tx,
    context,
    own.types,
    conversationId,
    'group',
    words,
    named,
    parentId,
  );
}

export async function renameGroupConversation(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
  name: unknown,
  about?: unknown,
): Promise<HandlerOutcome> {
  if (!isInternalReader(context.session.roleKey)) return refused(refuseNotFound());
  if (name === undefined && about === undefined)
    return invalid('name', ['Send name, about or both.']);
  const description = about === undefined ? undefined : channelAboutOf(about);
  if (about !== undefined && description === undefined)
    return invalid('about', [
      'Send at most 2,000 characters of plain text, with no control characters except newlines.',
    ]);
  const managed = await managedGroup(tx, context, conversationId);
  if ('refusal' in managed) return managed.refusal;
  const named =
    name === undefined
      ? undefined
      : managed.group.kind === 'channel'
        ? channelNameOf(name)
        : groupNameOf(name);
  if (name !== undefined && named === undefined)
    return invalid('name', managed.group.kind === 'channel' ? CHANNEL_NAME_FIXES : NAME_FIXES);
  if (named !== undefined && managed.group.kind === 'channel') {
    if (!(await availableChannelName(tx, managed.types, named, conversationId)))
      return invalid('name', ['Choose an unused channel name.']);
    const current = await mayManageGroup(tx, context, managed);
    if ('refusal' in current) return current.refusal;
  }
  await renameGroup(tx, conversationId, {
    ...(named === undefined ? {} : { name: named }),
    ...(description === undefined ? {} : { about: description }),
  });
  return applied(conversationId, null, { conversationId });
}

export async function joinChannel(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
): Promise<HandlerOutcome> {
  if (!isInternalReader(context.session.roleKey)) return refused(refuseNotFound());
  const found = await lockedGroup(tx, context, conversationId);
  if ('refusal' in found) return found.refusal;
  if (found.group.kind !== 'channel') return refused(refuseNotFound());
  const lost = await standsNow(tx, context, null);
  if (lost !== undefined) return refused(lost);
  if (!found.group.members.includes(context.session.personId)) {
    await changeGroupMembers(tx, conversationId, { add: [context.session.personId], remove: [] });
  }
  return applied(conversationId, null, { conversationId });
}

export async function changeGroupConversationMembers(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
  change: { readonly add?: unknown; readonly remove?: unknown },
): Promise<HandlerOutcome> {
  const { session } = context;
  if (!isInternalReader(session.roleKey)) return refused(refuseNotFound());
  const add = change.add === undefined ? [] : peopleOf(change.add);
  const remove = change.remove === undefined ? [] : peopleOf(change.remove);
  if (add === undefined) return invalid('add', CHANGE_FIXES);
  if (remove === undefined || remove.includes(session.personId)) {
    return invalid('remove', CHANGE_FIXES);
  }
  if (add.length + remove.length === 0 || add.some((one) => remove.includes(one))) {
    return invalid('add', CHANGE_FIXES);
  }
  const managed = await managedGroup(tx, context, conversationId);
  if ('refusal' in managed) return managed.refusal;
  const { members } = managed.group;
  if (add.some((one) => one === session.personId || members.includes(one))) {
    return invalid('add', CHANGE_FIXES);
  }
  if (!remove.every((one) => members.includes(one))) {
    return refused(refuseNotFound());
  }
  if (!(await allStaff(tx, add))) return refused(refuseNotFound());
  await changeGroupMembers(tx, conversationId, { add, remove });
  return applied(conversationId, null, { conversationId });
}

export async function leaveGroupConversation(
  tx: TenantQuery,
  context: CommandContext,
  conversationId: string,
): Promise<HandlerOutcome> {
  const { session } = context;
  if (!isInternalReader(session.roleKey)) return refused(refuseNotFound());
  const own = await ownGroup(tx, context, conversationId);
  if ('refusal' in own) return own.refusal;
  await changeGroupMembers(tx, conversationId, { add: [], remove: [session.personId] });
  return applied(conversationId, null, { conversationId });
}
