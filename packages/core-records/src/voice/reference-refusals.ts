// SPDX-License-Identifier: AGPL-3.0-only
import { refuseCommand, type CommandRefusal } from '../register.ts';

export const referenceMissing = (): CommandRefusal =>
  refuseCommand('NOT_FOUND', [], ['No reference available to this person has that id.']);

export const referenceArchived = (): CommandRefusal =>
  refuseCommand(
    'CLIENT_ARCHIVED',
    ['clientId'],
    ['Unarchive the client before changing references.'],
  );

/** The store no longer has the upload a reference still names: nothing can be sent to it. */
export const referenceUploadGone = (): CommandRefusal =>
  refuseCommand(
    'UPLOAD_GONE',
    [],
    ['The store no longer has this upload. Remove this reference and upload the file again.'],
  );

export const referenceInvalid = (fields: readonly string[]): CommandRefusal =>
  refuseCommand('FIELD_VALUE_INVALID', fields, ['Send a valid reference declaration or note.']);
