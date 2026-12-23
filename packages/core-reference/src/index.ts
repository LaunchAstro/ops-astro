// SPDX-License-Identifier: AGPL-3.0-only
//
// The reference export file's and import request's one way in: their shapes and the schemas that
// check them, which the server and the command line share. It imports nothing of the product. It
// is its own package, apart from the wire contract, because it loads a schema library and the
// web, which takes the wire contract, must not.

export {
  referenceExportFileSchema,
  referenceExportIdSchema,
  referenceImportDetailSchema,
  referenceImportPayloadSchema,
  referenceImportUploadSchema,
  type ReferenceExportFile,
  type ReferenceImportDetail,
  type ReferenceImportPayload,
  type ReferenceImportUpload,
} from './reference-import.ts';
