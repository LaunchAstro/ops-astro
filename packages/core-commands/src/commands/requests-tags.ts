// SPDX-License-Identifier: AGPL-3.0-only
//
// The tag shapes of `CommandRequest` (MP-4-11), beside it in `requests.ts`,
// which joins them to its one union with its own envelope. A new tag names
// only itself, as an archive names only the tag; adding and removing name the
// task and the tag.

export type TagRequest<Envelope> =
  | ({
      readonly command: 'client_tag.rename';
      readonly tagRecordId: string;
      readonly name: unknown;
      readonly expectedRevision?: unknown;
    } & Envelope)
  | ({
      readonly command: 'client_tag.delete';
      readonly tagRecordId: string;
      readonly expectedRevision?: unknown;
    } & Envelope)
  | ({ readonly command: 'tag.create'; readonly name: string } & Envelope)
  // #2209: a tag set aside and brought back, named by itself.
  | ({ readonly command: 'tag.archive' | 'tag.unarchive'; readonly tagId: string } & Envelope)
  // A person's own agent (Assign to AI), named the same way a tag is.
  | ({ readonly command: 'agent.create'; readonly name: unknown } & Envelope)
  | ({
      readonly command: 'agent.rename';
      readonly agentId: string;
      readonly name: unknown;
    } & Envelope)
  | ({
      readonly command: 'task.add_tag' | 'task.remove_tag';
      readonly recordId: string;
      readonly tagId: string;
    } & Envelope);
