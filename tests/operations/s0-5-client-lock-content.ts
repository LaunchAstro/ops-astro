// SPDX-License-Identifier: AGPL-3.0-only
//
// The task-content commands `s0-5-client-lock.test.ts` runs, read from the
// catalogue: every command that writes a client-scoped kind, less the ones
// below that are not content on an existing task. Split from
// `s0-5-client-lock-world.ts` so each stays under the per-file cap.

import {
  COMMAND_EFFECTS,
  COMMAND_SURFACE,
  type CommandDeclaration,
} from '../../packages/core-wire/src/index.ts';

/** Commands that write a client-scoped kind but are not content on an existing task. */
const NOT_CONTENT: Readonly<Record<string, string>> = {
  'reference.upload_start': 'a private client reference',
  'reference.upload_parts': 'a private client reference',
  'reference.upload_complete': 'a private client reference',
  'reference.annotate': 'a private client reference',
  'reference.remove': 'a private client reference',

  'task.create': 'the creation itself',
  'task.duplicate': 'creates a new task from the shell; the old task is untouched (MP-4-8)',
  'task.set_party': 'a client change, which the lock allows while the task is empty',
  // WF-1: `task-content.ts` excludes it from content alongside `task.set_party`.
  'map.scope': "a map's client change, which the lock allows while the map is empty",
  // WF-2: a chart files a new map and its tickets; it names no existing task.
  'map.chart': 'the creation of a map and its tickets, as task.create',
  'client.create': 'writes a client, not a task',
  'client.import': 'creates clients and contacts through CRM commands, not task content',
  'record.create': "writes a client, or a client's contact (#2644), not a task",
  'onboarding.start': "lays a template out as new tasks on the client, each one's creation",
  'client.set_privacy': "a client's privacy settings, not a task",
  'client.set_ai_permission': "a client's own AI permission choice, not a task",
  'client.bind_site': "a client's site and its pages, not a task",
  'client.archive': 'a client set aside, not a task',
  'client.unarchive': 'a client brought back, not a task',
  'record.update': "a client's facts on its record, or a contact's card (#2644), not a task",
  // #2644: a client's contact links, from the client's record to a person's, never a task's.
  'record.link': "a client's contact brought back, not a task",
  'record.unlink': "a client's contact ended, not a task",
  'record.set_main_contact': "a client's main contact, not a task",
  'record.set_external_id': "a client's Xero contact on its record, not a task",
  'client_tag.rename': "the business's shared client tag vocabulary, not a task",
  'client_tag.delete': 'a shared client tag and its client links, not a task',
  // #2715: a client's brand voice answer, on the client's own record.
  'questionnaire.answer': "a client's brand voice answer, not a task",
  'questionnaire.submit': "a client's brand voice submission, not a task",
  'questionnaire.upgrade': "a client's brand voice answers moved to a later release, not a task",
  'voice_pack.publish': "a client's voice pack published, not a task",
  'voice_review.verdict': "a client's grade of its voice pack, not a task",
  'voice_review.feedback': "a client's feedback on its voice pack, not a task",
  'voice_review.request_refinement': "a client's ask for a refined voice pack, not a task",
  'voice_review.finish': "a client's voice pack finished, not a task",
  'voice_pack.portrait': "a client's brand portrait, not a task",
  'voice_pack.publish_page': "a client's edited voice pack page published, not a task",
  'voice_pack.mark_ready': "a client's voice pack finished by the team, not a task",
  // #2880: first-password renewal writes login rows, never content on a task.
  'invitation.resend': 'a team invitation or first-password link sent again, not a task',
  // A client's login: its invitation names the client, never a task.
  'client_login.invite': "a client's login invited, not a task",
  'client_login.resend': "a client's login invitation sent again, not a task",
  'client_login.revoke': "a client's login ended, not a task",
  'questionnaire.import': "a client's brand voice answers copied from the voice app, not a task",
  'secret.set': 'a key held for a client or the business, not a task (C31)',
  // MP-14-10a: a client's standing mandates and graduation rows, not a task.
  'mandate.file': "a client's standing mandate, not a task",
  'mandate.revoke': "a client's standing mandate, not a task",
  'graduation.promote': "a client's graduation row and mandate, not a task",
  'graduation.demote': "a client's graduation row and mandate, not a task",
  'task.share_with_client': 'a share grant: who sees the task, not what it holds',
  // #1623 R1 (T5): its authority loss stops the work under the grant, which is leased work.
  'grant.revoke': 'a grant: who may act; the work its loss stops already gave the task content',
  'task.purge': 'removes the task; nothing is left to change the client of',
  'inbox.seen': "the caller's own seen stamp on an item, not the task's content",
  'inbox.mark_read': "the caller's own inbox entries, not the task's content",
  'task.mark_read': "the caller's own inbox entries about the task, not its content",
  // SL12 (batch 3a): a conversation is its owner's; citing a task writes nothing on it.
  'conversation.start': "the caller's own conversation, which may cite a task",
  'conversation.message': "a message in the caller's own conversation",
  'conversation.rename': "the caller's own conversation's title",
  'conversation.set_scope': "the page the caller's own conversation is about",
  'conversation.set_model': "the model the caller's own conversation runs on",
  'conversation.archive': "whether the caller's own conversation is on their tab row",
  'conversation.unarchive': "whether the caller's own conversation is on their tab row",
  'chat.send_direct': 'a team conversation message (C71-D), a record beside tasks naming none',
  'chat.react': 'a reaction to a team conversation message, written with no task',
  'chat.mark_read': "the reader's own member row in a team conversation (C71-D)",
  // C71-G: a group is a team conversation too; its commands write it and its members.
  'chat.start_group': 'a team group and its members, written with no task',
  'chat.send_group': 'a message in a team group, written with no task',
  'chat.rename_group': "a team group's own name",
  'chat.change_members': "a team group's member rows",
  'chat.leave': "the caller's own member row in a team group",
  'chat.join': "the caller's own member row in an open team channel",
  'model.call':
    'the agent prefix only (the person path refuses it), under a lease: the task already has content',
  // SL11 (batch 3b): AW-11's two, agent-only like `model.call`.
  'run.delegate_child':
    "the agent prefix only, under the parent's lease: the task already has content",
  'run.child_handback':
    "the agent prefix only, on a child the parent's lease made: the task already has content",
  'task.take_launch':
    'the agent login only (the person path refuses it), on a launch: the task already has content',
  // #1623 R1: the worker's own stop, agent-only like `model.call`.
  'run.end':
    'the agent prefix only (the person path refuses it), under a lease: the task already has content',
  // #2532: an independent agent's run verdict, agent-only like `model.call`.
  'review.record_run_review':
    'the agent prefix only (the person path refuses it), under a lease: the task already has content',
  // #2550: a Docs row names the task an agent filed it under (#2524) and is no content on it.
  'docs.create_folder': "a Docs folder, the business's own, beside tasks",
  'docs.create_page': "a Docs page and its first version, the business's own, beside tasks",
  'docs.update_page': "a Docs page's next version, the business's own, beside tasks",
  'docs.rename_folder': "a Docs folder's own name",
  'docs.move_folder': "a Docs folder's place in the tree",
};

export const CONTENT: readonly CommandDeclaration[] = COMMAND_SURFACE.filter(
  ({ name }) =>
    !(name in NOT_CONTENT) && COMMAND_EFFECTS[name].writes.some((kind) => kind.scope === 'client'),
);
