// SPDX-License-Identifier: AGPL-3.0-only
//
// node scripts/ops/agent-model-binding.mjs bind --agent <actor id> --provider claude|chatgpt
// node scripts/ops/agent-model-binding.mjs revoke --agent <actor id>
// Add --production only for production's configured project. Uses the same
// operator sign-in, database and project settings as agent-login, without a
// provider administration key. One identity per provider: this records the
// operator's declaration and cannot attest the model behind its bearer.

import { runAgentModelBinding } from './agent-model-binding.ts';

const { status, lines } = await runAgentModelBinding(process.env, process.argv.slice(2));
for (const line of lines) {
  if (status === 0) console.log(line);
  else console.error(line);
}
process.exitCode = status;
