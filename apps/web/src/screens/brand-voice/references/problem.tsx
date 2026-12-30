// SPDX-License-Identifier: AGPL-3.0-only
//
// What a reference file's card says when something asked of the file did not happen.
import type { ReactElement } from 'react';
import { Banner } from '@launchastro/ui';
import { uploadMessages } from './upload.ts';

export type FileAction = 'download' | 'finish' | 'remove';
type UploadProblem = 'unavailable' | 'rejected' | 'denied';
export type FileFailure =
  FileAction | UploadProblem | 'removal-unavailable' | 'removal-denied' | 'unopened';

export function CardProblem(props: {
  readonly failure: FileFailure | null;
  readonly ready: boolean;
  readonly uploadProblem: UploadProblem | null;
  readonly canRetry: boolean;
}): ReactElement | null {
  const { failure, uploadProblem } = props;
  if (failure === 'removal-unavailable' || failure === 'removal-denied')
    return (
      <Banner tone="bad" lead="File not removed.">
        {failure === 'removal-denied'
          ? "You don't have permission to remove this file."
          : 'File storage is unavailable.'}
      </Banner>
    );
  // Said only while the list still calls the file ready: any other state says why itself.
  if (failure === 'unopened' && props.ready)
    return (
      <Banner tone="bad" lead="Not downloaded.">
        This file can&apos;t be opened now. We&apos;ve been told.
      </Banner>
    );
  if (uploadProblem !== null)
    return (
      <Banner tone="bad" lead="Not uploaded.">
        {uploadMessages[uploadProblem]}
      </Banner>
    );
  return props.canRetry ? (
    <Banner tone="bad" lead="Try again.">
      The file could not be updated. Retry the notes or try the action again.
    </Banner>
  ) : null;
}
