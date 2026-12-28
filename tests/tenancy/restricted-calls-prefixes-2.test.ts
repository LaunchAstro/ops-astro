// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: part 2 of 4 of I06/M02 at every migration prefix (restricted-calls-prefixes.suite.ts), split out of restricted-calls-prefixes.test.ts so the parts run side by side
// I06 and M02 at every migration prefix, part 2 of 4. The suite, and why it
// runs in parts, is restricted-calls-prefixes.suite.ts.
import { describeRestrictedPrefixes } from './restricted-calls-prefixes.suite.ts';

describeRestrictedPrefixes(2);
