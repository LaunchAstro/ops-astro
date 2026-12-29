// SPDX-License-Identifier: AGPL-3.0-only
//
// The hosted auth-admin function's entry into the commands
// (`apps/auth-admin/`): the four settlements it carries, and not the index,
// which brings every command into its one file, the reader of a server's
// settings file among them. Supabase's runtime cannot load that one (#4014;
// cruiser `index-only`).

export { settleAccessEndings } from './commands/access-end.ts';
export { releaseEndedAddresses } from './commands/ended-address-release.ts';
export { settleFactorResets } from './commands/factor-reset-settle.ts';
export type { LoginProvider } from './commands/login-provider.ts';
export { settleLoginProvisions } from './commands/login-provision-settle.ts';
