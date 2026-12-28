# Hosted login administration

The Supabase `auth-admin` Edge Function holds the provider service key. The
API and the endings worker send recorded job identifiers with a separate
caller secret. The function re-reads each job under its business before
provisioning a login, ending its sessions and banning it, or clearing its
recorded second factor. A completed client ending also gives up its address
under the existing release rules.

For a password change, the API spends the presented token and opens the C40
reset window first. Only that token receives a dispatch receipt. The function
claims it once, within one minute of the spend, before contacting the provider.
It checks access, second-factor status and the open window again under locks.
A lost response consumes the attempt. Session ending and audit settlement
remain in the API's existing C40 path. The function's answer carries when the
provider set the password in the `x-provider-time` header. Deploy the function
before the API that reads it: without the header, a person's own sign-in is
refused for a minute after their reset.

## Prepare an installation

Run `node scripts/build-auth-admin.mjs` from the committed checkout. It builds
the function with the repository's patched dependencies under
`.local/auth-admin/supabase/` and writes its function configuration. This command
does not deploy or change settings. Use that directory as the Supabase CLI
workdir when the deployment is authorised.

Prove the built file in Supabase's own runtime before a deployment. This needs
Docker and nothing hosted:

```sh
pnpm vitest run tests/ci/the-built-functions-answer-in-supabases-runtime.test.ts
```

It builds the function again, starts it in the pinned `supabase/edge-runtime`
image and carries each of the four jobs between a throwaway Postgres and a
stand-in for the login service. A run in Node or in plain Deno is not a proof.
Both have names the runtime lacks, and both ran a build that could not start
there (#4014).

Apply `20261211103521_hosted_password_dispatch.sql` before enabling this code.
Keep these settings in their named processes:

| Process        | Settings                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edge Function  | Supabase's default `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; `AUTH_ADMIN_DATABASE_URL` using the application login with `sslmode=require`; `AUTH_ADMIN_SECRET` |
| Hosted API     | `GOTRUE_URL`, the same `AUTH_ADMIN_SECRET`, `PASSWORD_SET=on`, and the existing `RECOVERY_BUSINESS_KEYS` deployment scope                                            |
| Endings worker | `DATABASE_URL` and `DATABASE_LOOKUP_URL` on its own two logins, `GOTRUE_URL`, and the same `AUTH_ADMIN_SECRET`                                                       |

The hosted endings worker holds no owner's login. It reads the businesses' ids
as the business lookup and each one's recorded jobs on the application login,
inside that business. It refuses `DATABASE_ADMIN_URL`, and before its first
pass it asks the database what each of its two logins is: one that may become
anything but its own group, or that is, or may become, a superuser, a maker of
roles or an owner of tables, or that passes row security beyond the lookup's
own, stops the start. It asks once for each start, so a login given more later
is caught at the next one. A database on another machine is reached with
`sslmode=require` or `verify-full`, named once, and a loopback `GOTRUE_URL` beside such a database is
refused, so a wrong issuer never turns a hosted worker into a local one. Each
pass prints how many
businesses it asked; none at all fails the pass.

`node scripts/ops/endings-logins.ts make [--production]` makes its logins and
no other, with the settings `staging-logins.mjs` takes, and refuses if one is
there. `end` drops them, once the worker is stopped: a session that is still
open keeps working without its login. Do not run
`staging-logins.mjs after-reset` for it on a live installation: that gives
every other login of its step a new password. The application login still reads
and writes every business's records, so whoever holds the worker's settings
can record a job and have the function carry it out: guard the machine's
account accordingly.

Generate the caller secret as 32 random bytes encoded as base64url. Transfer
it through the installation's secret store; do not put its value in a ticket,
command history or repository. The API derives the function endpoint from its
HTTPS auth issuer. No setting accepts a separate destination.

The generated configuration disables Supabase's JWT gateway check for this
function. Its handler instead requires the caller secret on every request and
admits only its exact four job shapes. Never put either provider service-key
setting in Vercel or the hosted endings worker. Loopback provider tests retain
their synthetic local key path.

Deploy the prepared function and configure its secrets before enabling the
API switch. Keep `PASSWORD_SET` unset until that authorised deployment is
verified. The existing mail worker delivers the invitation and first-password
messages; moving mail hosting and scheduling is tracked separately in #2907.

## Fresh links

After accepting an invitation, a person has 72 hours to use the first-password
link. An authorised owner can use **Send password link** on the accepted
invitation or client login when its link has expired or a delivery has remained
uncertain beyond the delivery fence. A spent unsuccessful attempt can be renewed
after six minutes, beyond the reset window. The action retires the old token
and requests a new generation on the same link record. It preserves mail
ceilings, gate checks and the five automatic unsent retries per generation.
Completed password setup recorded after this upgrade does not offer this action.
Historical password audits name a person rather than a login, so the upgrade
does not infer completion from them. Existing token and mail observations still
prevent automatic resend; an authorised owner can explicitly renew an eligible
historical link.

To verify an authorised deployment, invite a synthetic teammate and a client,
accept each invitation, set each first password and sign in. Confirm that reuse
of the old link fails and that the owner's fresh-link action makes only the new
link usable. Retain counts and outcomes only, never token URLs or passwords.
A 401 for a wrong caller secret verifies nothing beyond the start: the function
gives it before it reads a body, opens the database or asks the login service.

Turning `PASSWORD_SET` off removes the public password route. Queued provision,
ban and factor work remains durable; the endings worker retries those jobs.
Password dispatch is never retried automatically after an uncertain result.
