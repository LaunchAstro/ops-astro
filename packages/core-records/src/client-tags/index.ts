// SPDX-License-Identifier: AGPL-3.0-only
//
// The client tag type and a client's tags (#2928), as one export for the
// command layer.

export { CLIENT_TAG_LINK, CLIENT_TAG_NAME_MOST, CLIENT_TAG_TYPE_KEY } from './client-tag-type.ts';
export {
  addClientTag,
  addClientTagNamed,
  isClientTag,
  listBusinessClientTags,
  listClientTags,
  noClientTag,
  removeClientTag,
  type ClientTagCall,
  type ClientTagView,
} from './client-tags.ts';
