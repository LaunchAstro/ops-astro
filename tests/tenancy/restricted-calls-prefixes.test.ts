// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: its reason is in tests/db/suites-history.json
// I06 and M02 at every migration prefix, part 1 of 4. The suite, and why it
// runs in parts, is restricted-calls-prefixes.suite.ts.
import { describeRestrictedPrefixes } from './restricted-calls-prefixes.suite.ts';

describeRestrictedPrefixes(1);
