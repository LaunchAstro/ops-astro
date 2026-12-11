// SPDX-License-Identifier: AGPL-3.0-only

import type { ClientAiPermissionResult } from '../../packages/core-wire/src/index.ts';
import { HARBOUR } from './made-up-access.ts';

export const AI_PERMISSION_READS: { readonly 'client.ai_permission': ClientAiPermissionResult } = {
  'client.ai_permission': {
    ok: true,
    permission: {
      clientId: HARBOUR.clientId,
      modelEgress: false,
      providers: [],
      handlesHealth: false,
      noAgentEdits: false,
      archived: false,
      canChange: false,
      requests: [],
    },
  },
};
