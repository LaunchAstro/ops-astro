// SPDX-License-Identifier: AGPL-3.0-only
//
// C35's and C57's rows of the refusal register (`../register.ts`, #2011), beside its records so the
// register stays under the per-file size cap; the register reads them with its own table. The media
// upload commands' rows (U89, #2123) follow them.

export const REVIEW_ROWS = [
  {
    code: 'PAGE_OUTSIDE_HOLDER_SITE',
    status: 409,
    meaning: "The review's page and file are not one pair its task's own site binds",
    source: 'C35, the bound pages (R6-S2)',
  },
  {
    code: 'CAPTURE_ALREADY_ASKED',
    status: 409,
    meaning: "The revision's capture is asked already",
    source: 'C35, the review record',
  },
  {
    code: 'CAPTURE_NOT_CLAIMABLE',
    status: 409,
    meaning: 'Another live lease holds the capture, or it has landed',
    source: 'C35, the capture claim',
  },
  {
    code: 'CAPTURE_NOT_CLAIMED',
    status: 409,
    meaning: 'The capture is not claimed by the lease and fence that land it',
    source: 'C35, the capture land',
  },
  {
    code: 'PICTURE_TOO_LARGE',
    status: 422,
    meaning: 'The picture is past the storage cap',
    source: 'C35, the storage seam',
  },
  {
    code: 'CLIENT_REVIEW_OFF',
    status: 409,
    meaning: 'Client review is switched off; a pin for the client is refused',
    source: 'C35, the pin (DECISIONS 43)',
  },
  {
    code: 'CHANGE_REQUEST_ALREADY_FILED',
    status: 409,
    meaning: 'The pin is filed as a change request already',
    source: 'C57, the change-request record',
  },
  {
    code: 'CHANGE_REQUEST_ALREADY_DECIDED',
    status: 409,
    meaning: 'The change request is approved or refused already',
    source: 'C57, the change-request record',
  },
  {
    code: 'CARRY_NOT_READY',
    status: 409,
    meaning: 'The revision has not landed at every width, so its pins cannot be carried yet',
    source: 'C35-X, the pin carry',
  },
  {
    code: 'REVIEW_ALREADY_DECIDED',
    status: 409,
    meaning: "The review's latest revision is approved already",
    source: 'C35-X, the review decision',
  },
  {
    code: 'MEDIA_STORE_OFF',
    status: 501,
    meaning: 'This installation has no media store set up yet',
    source: 'U89 #2123, the media store port',
  },
  {
    code: 'CAMERA_ORIGINAL',
    status: 422,
    meaning:
      'A video that is not H.264 or HEVC in an MP4 is a camera original; send a review render',
    source: 'U89 #2038, the media store',
  },
  {
    code: 'TYPE_UNSUPPORTED',
    status: 422,
    meaning: "The declared type is not one the asset's kind takes",
    source: 'U89 #2039, the upload contract',
  },
  {
    code: 'TOO_LARGE_FOR_CLASS',
    status: 422,
    meaning: "The declared size is past the asset kind's limit",
    source: 'U89 #2039, the upload contract',
  },
  {
    code: 'UPLOAD_NOT_OPEN',
    status: 409,
    meaning: 'The upload is completed or abandoned already',
    source: 'U89 #2038, the media store',
  },
  {
    code: 'UPLOAD_INCOMPLETE',
    status: 409,
    meaning: 'The store does not hold every part of the upload yet',
    source: 'U89 #2038, the media store',
  },
  {
    code: 'UPLOAD_MISMATCH',
    status: 409,
    meaning: "The store's size or digest is not the declared one; nothing became a revision",
    source: 'U89 #2038, the media store',
  },
  {
    code: 'UPLOAD_UNVERIFIED',
    status: 409,
    meaning: 'The stored file has no verified checksum; nothing became a revision',
    source: 'U89, the media store',
  },
  {
    code: 'UPLOAD_GONE',
    status: 409,
    meaning: 'The store no longer knows the upload; abandon it and start again',
    source: 'U89 #2123, the media upload recovery',
  },
  {
    code: 'STORE_REFUSED',
    status: 502,
    meaning: 'The media store refused or did not answer; nothing was recorded',
    source: 'U89 #2038, the media store',
  },
  {
    code: 'STORE_ANSWER_REFUSED',
    status: 502,
    meaning:
      'The media store answered a read with other bytes than asked; nothing became a revision',
    source: 'U89 #2039, the upload contract',
  },
  {
    code: 'POOL_REVIEW_ALREADY_RECORDED',
    status: 409,
    meaning: 'This capture pool review is already recorded; its evidence stays as first recorded',
    source: 'C35, the capture pool reviews (#2018, D17-14)',
  },
] as const;
