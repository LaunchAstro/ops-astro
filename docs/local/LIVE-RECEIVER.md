# Live receive role and page connections

The hosted API mints live tokens with `role: ops_astro_live_receiver`.
This non-login role reads `realtime.messages` under the `ops_live_receive`
policy. Its token lists the business and topics it may hear. It cannot publish
messages or become an application, Data API or Storage identity. Carriage keeps
its separate `authenticated` policy.

Apply the database migrations before releasing the API that mints this role.
Hosted Realtime connects as the superuser `supabase_admin`, which can switch
to the receiver natively. The migration never grants membership to a reserved
platform role. A non-superuser connection must already have a permitted SET
path. The migrator must hold schema USAGE and messages SELECT with grant
option; an older provider level is refused before any pending work commits.

Hosted postgres cannot revoke PUBLIC EXECUTE on the provider's 19 Realtime
routines. The receiver retains that inherited permission. The census pins each
signature, `supabase_realtime_admin` ownership, caller execution and PUBLIC ACL;
an unlisted routine is refused. The only executable application helper is
`public.ops_live_may_receive(text)`, pinned by owner, ACL, definition and path.
It returns a boolean from its argument and request claims and reads no rows.

Receive-only therefore relies on reachability: the receiver cannot log in,
Data API and Storage identities cannot become it, Realtime is outside the
API's exposed schemas, and message INSERT privileges and policies are absent.
The replay check verifies the catalogue conditions. Real service tests must
also prove that a receiver token cannot broadcast on its admitted private
channel or call the send RPC. A successful void result from a provider routine
is insufficient: send catches denied inserts as warnings.

The production catalogue read on 15 December 2026 found PostgreSQL 17.11 and
101 Realtime migrations through `20261208120000`. The provider fixture uses
Realtime v2.190.20, whose real bootstrap contains exactly that migration set,
instead of the earlier 98-migration v2.177.1 or a focused ACL shim.
LIVE-CATALOG-B-4 independently found `public, graphql_public` as production's
exposed API schemas through PGRST106. External service configuration is outside
SQL visibility and must continue to agree with the replay checks.

A SQL session running as the receiver could forge request claims or the topic and read all businesses' broadcast metadata, because the SELECT policy judges the session topic rather than the row topic; this pre-existing shape relies on reachability proofs (a), (b) and (c) to keep that session from existing.

## Provider routines retained through PUBLIC

The following residual risks assume somebody has already obtained a SQL
session as the receiver. The five reachability checks prevent that session
from being obtained through the supported token paths. These routines run
with the caller's privileges. A provider change, extra receiver grant or new
route requires a fresh review, even when the routine's name stays the same.
Exact signatures are in `tests/support/hosted-realtime-functions.json`.

| Routine                             | Residual risk if a SQL call becomes reachable                                                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `apply_rls`                         | Processes supplied WAL and evaluates row visibility. Role and filter handling could expose supplied record material.                         |
| `authorize`                         | Selects request role and claim context, then probes read and write permission. Any new role-switch authority would widen its effects.        |
| `broadcast_changes`                 | Constructs a change payload and attempts publication. Extra message-write access could permit fabricated notifications.                      |
| `build_prepared_statement_sql`      | Builds a row-lookup statement from relation and column arguments. Its output and downstream execution need the caller's normal restrictions. |
| `cast`                              | Invokes type conversion on supplied text. Type input functions and large inputs can consume resources or run caller-authorised code.         |
| `check_equality_op`, four arguments | Evaluates a typed operator on supplied values. Custom operators and input functions run with the caller's authority.                         |
| `check_equality_op`, five arguments | The same operator evaluation with caller-selected negation. It has the same conversion and resource risks.                                   |
| `filters_hash`                      | Hashes supplied filter arrays. Large inputs can consume CPU and memory.                                                                      |
| `is_visible_through_filters`        | Evaluates supplied values and filters through cast and operator helpers. It inherits their type and computation risks.                       |
| `list_changes`                      | Requests logical changes for a publication and slot. Replication or slot privileges added later could expose or consume a change stream.     |
| `list_changes_sync`                 | Requests synchronous logical changes. It has the same stream-access and resource risks.                                                      |
| `quote_wal2json`                    | Resolves a supplied relation and formats its identity. Catalogue names can be disclosed.                                                     |
| `send`                              | Attempts message insertion and catches failure as a warning. Extra INSERT access could permit arbitrary broadcasts.                          |
| `send_binary`                       | Attempts binary broadcast insertion. Extra INSERT access could permit arbitrary broadcasts and large payloads.                               |
| `settled_changes`                   | Requests replication changes with slot and option arguments. Replication access added later could consume or expose a stream.                |
| `subscription_check_filters`        | Validates subscription filters as a trigger. A new subscription-write or trigger path would need review.                                     |
| `to_regrole`                        | Resolves supplied role names and can disclose their existence.                                                                               |
| `topic`                             | Reads the current transaction's topic setting. It does not authorise a topic.                                                                |
| `wal2json_escape_identifier`        | Transforms supplied identifier text. Large inputs and any consumer of the result remain review concerns.                                     |

The sole application exception, `public.ops_live_may_receive(text)`, is an
orchestrator decision subject to the director's review. Its exact definition,
owner, ACL and `pg_catalog` search path are pinned. It returns only a boolean
from its topic argument and signed request claims and reads no application
rows. The restricted-caller receive tests check admitted and foreign topics.

## Release and page connections

Moving the policy ends old live tokens' receive access. The new API mints the
new role, and old tokens expire within five minutes. The page's existing
30-second re-read continues during the transition. Roll back the policy and
minting code together.

The release serves the immutable entry document through a Sydney Node
function. Its runtime Content Security Policy allows connections to the page's
own origin, the origin of `GOTRUE_URL`, and the exact WSS origin of
`SUPABASE_REALTIME_URL` when configured. It refuses malformed settings before
serving scripts. API routing and static assets retain their own routes. HTML
responses are private and are not cached; each document load invokes the page
function. The build contains no deployment URLs or signing keys.

Local service and browser proofs do not establish hosted acceptance. Before
hosted activation, prove the actual Realtime identity switches to the role and
joins an admitted private channel, and prove the same minted token is refused
by the hosted Data API and Storage service. Hosted Storage HTTP verification
remains held pending an authorised environment.
