# API schema metadata inventory

The Data API stays on. Removing table privileges protects rows, but does not
hide PostgreSQL catalogue metadata. This inventory records synthetic probes,
not a new metadata guard or a production read. Fixes belong in separate PRs
coordinated with the API hardening owner.

## Boundary and proof

`tests/tenancy/api-metadata-disclosure.test.ts` creates its own containers,
installs every repository migration as Supabase's non-superuser `postgres`,
then plants made-up metadata. It does not accept a database URL, contact a
hosted project, retrieve a project JWT key or print planted contents. Each SQL
probe checks the effective API role. The plants have no table SELECT or
routine EXECUTE grant, and a second schema has no API-role USAGE.

The cached images are `public.ecr.aws/supabase/postgres:17.6.1.134` and
`postgrest/postgrest:v14.18`. The image supplies pg_graphql **1.5.11**.
That version matters. Current [pg_graphql documentation](https://supabase.github.io/pg_graphql/configuration/)
describes introspection disabled by default from 1.6.0; this proof does not
claim to exercise that later version. It installs the extension locally even
though the production inventory reported it absent.

Run the characterisation, which passes when these gaps remain reproducible:

```sh
pnpm exec vitest run tests/tenancy/api-metadata-disclosure.test.ts --maxWorkers=2
```

Run the same probes as refusal tests:

```sh
API_METADATA_REQUIRE_CLOSED=1 pnpm exec vitest run tests/tenancy/api-metadata-disclosure.test.ts --maxWorkers=2
```

The refusal run expects marker absence in direct observations. It records
exposure witnesses, separately from the green characterisation command.
It is not a conformance proof for a migration-time guard. Each fix must add a
refusal test at its actual enforcement point; changing a witness expectation
does not prove that control. A missing cached image, failed migration,
wrong role or HTTP error is a failed setup, never evidence of a closed channel.
The type-USAGE withdrawal control deliberately also requires catalogue enum
readability. A later catalogue control needs a separately reviewed boundary
expectation for that assertion.
The test creates and removes only its own containers and anonymous database
volume. No external service, secret store or paid model is used.

## Channels and disposition

| Metadata                                                   | Catalogue SQL without table grants                    | OpenAPI with follow-privileges                                       | GraphQL 1.5.11                                                  | Disposition                                                                                                        |
| ---------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Column defaults                                            | `pg_attrdef`, `pg_get_expr`                           | Published for an admitted table, even with no visible rows           | No column default marker observed by the introspection query    | Review exact default expressions; never place confidential values in DDL                                           |
| Routine defaults                                           | `pg_proc`, `pg_get_function_arguments`                | An ungranted routine is omitted                                      | No general claim from this proof                                | Review defaults with the routine identity; test any newly admitted routine separately                              |
| Enum labels                                                | `pg_enum`                                             | Published for an admitted enum column                                | Enumerated with type USAGE, even without a table grant          | Revoke unneeded type USAGE or pin the reviewed labels; table revocation alone is insufficient                      |
| Schema, table, column, routine and argument names          | `pg_namespace`, `pg_class`, `pg_attribute`, `pg_proc` | Admitted table/column names visible; ungranted table/routine omitted | Table name visible with SELECT; no table name without its grant | Treat names as public metadata; review identities rather than relying on row policies                              |
| Role and database descriptions                             | `pg_shdescription`, `shobj_description`               | Not present in the observed document                                 | Not claimed                                                     | A shared-object description baseline must bind exact identity and text; the schema-comment guard does not cover it |
| Extension and cast descriptions                            | `pg_description`, `obj_description`                   | Not present in the observed document                                 | Not claimed                                                     | Review exact catalogue class, identity and content; schema membership cannot identify these objects                |
| Constraint, policy and index expressions; view definitions | `pg_constraint`, `pg_policy`, `pg_index`, `pg_get_*`  | No HTTP claim from the SQL proof                                     | No HTTP claim from the SQL proof                                | Include stored expressions in any reviewed metadata baseline                                                       |
| Routine bodies and settings                                | `pg_proc.prosrc`, `proconfig`                         | Routine body marker absent from the observed document                | No HTTP claim from the SQL proof                                | Catalogue access can read source even without EXECUTE; source and settings must contain no confidential literals   |
| Role settings                                              | `pg_db_role_setting.setconfig`                        | No HTTP claim from the SQL proof                                     | No HTTP claim from the SQL proof                                | Inventory setting names and review configuration; never collect arbitrary setting values from production           |

The fixture also grants a fixed SQL-invoker `catalogue_metadata()` RPC. Real
PostgREST requests under all three API roles retrieve the planted default,
enum labels and role description through it, despite the missing table grant.
The function has no caller-supplied SQL and reads no application rows.

A catalogue SELECT is not an HTTP request. This proof gives the API roles SQL
inside the disposable database; it does not establish that production offers
an arbitrary SQL endpoint. A callable invoker or definer routine that returns
catalogue fields can relay those fields over an API. Any such callable route
needs its own reviewed identity and result contract. Disabling OpenAPI or
GraphQL introspection does not close SQL catalogue reads.

The comment guard in [PR #3118](https://github.com/LaunchAstro/ops-astro/pull/3118)
addresses declared schema-object comments only. It makes no claim about these
other fields. An object owner can write metadata without being a superuser;
a privileged routine can copy row content into that metadata. Revoking API
writes therefore does not replace checks on what owners and routines may do.

## Deployment inventory

The deployment owner records these facts without retrieving JWT keys,
passwords, connection strings, routine bodies, expression text or unrelated
configuration values:

- Dashboard exposed schema names and extra search path, with an observation
  time and project identity. A missing `pg_db_role_setting` override does not
  prove the dashboard has no setting.
- PostgREST version, effective `db-schemas`, `db-extra-search-path`,
  `openapi-mode`, `db-config`, and the identities of any `db-root-spec`,
  `db-pre-config` or `db-pre-request` routine. Use a whitelist of these
  non-secret settings rather than dumping provider configuration.
- Per-database and per-role overrides for authenticator and each API role,
  reporting setting names and the approved schema/search-path values only.
- pg_graphql presence and exact version, effective role search paths,
  schema USAGE, type USAGE, table privileges and any reviewed GraphQL comment
  directives. API SQL access and routine EXECUTE must be inventoried separately.
- The guard migration identities and hashes, followed by a clean hosted
  rehearsal and non-superuser planted refusals for each fix being deployed.

PR #3118's dated production inventory reported `public,graphql_public` as
exposed schemas, `public,extensions` as the extra path, no installed pg_graphql
and no stored API-role/authenticator overrides. These are prior observations,
not a fresh deployment receipt. The live dashboard-only values still require
the deployment owner's readback. No production change is authorised here.

[PostgREST's OpenAPI documentation](https://docs.postgrest.org/en/v14/references/api/openapi.html)
and [configuration reference](https://docs.postgrest.org/en/v14/references/configuration.html#openapi-mode)
describe the privilege-following and privilege-ignoring modes. This proof
covers `follow-privileges`; it does not assume `ignore-privileges` is safe.

## Follow-up work

[Declaration metadata and callable catalogue relays, #3150](https://github.com/LaunchAstro/ops-astro/issues/3150),
[shared and unnamespaced descriptions, #3151](https://github.com/LaunchAstro/ops-astro/issues/3151)
and [effective hosted configuration and GraphQL types, #3152](https://github.com/LaunchAstro/ops-astro/issues/3152)
carry the remaining decisions and fixes. This inventory adds no production
refusal or acceptance of confidential metadata disclosure.
