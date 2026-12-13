// SPDX-License-Identifier: AGPL-3.0-only

import { aroundAll } from 'vitest';
import {
  configuredCredentialKeys,
  withCredentialKeys,
} from '../../packages/core-records/src/authority/credential-keys.ts';

// Direct-call suites are composition roots too. API fixtures hand over their own keys inside
// this scope, including explicit missing-key cases, just as the deployed app does.
aroundAll(async (runSuite) => {
  await withCredentialKeys(configuredCredentialKeys({ ...process.env }), runSuite);
}, 0);
