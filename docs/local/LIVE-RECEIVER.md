# Live receive role and page connections

The hosted API mints live tokens with `role: ops_astro_live_receiver`.
This non-login role reads `realtime.messages` under the `ops_live_receive`
policy. Its token lists the business and topics it may hear. It cannot publish
messages or become an application, Data API or Storage identity. Carriage keeps
its separate `authenticated` policy.

Apply the database migrations before releasing the API that mints this role.
The migration grants explicit `SET ROLE` membership to installed
`supabase_realtime_admin` and `supabase_admin` identities, without inheritance
or administration rights. It checks the membership rows directly, including
when a connection identity is a superuser. An installed identity whose grant
fails stops the migration. Plain Postgres may have neither platform identity.
The actual hosted Realtime connection identity must be verified before enabling
live updates there. The final catalogue check includes PUBLIC grants and
refuses extra relation or routine access, schema usage outside its profile,
and ownership. An installation exposing additional Realtime helpers must
correct those grants before enabling this role.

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
