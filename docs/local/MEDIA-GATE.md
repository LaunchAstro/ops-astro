# Hosted media gate

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

The Supabase `media-gate` Edge Function holds the file store's key for the
hosted installation. The hosted API and the file scanner ask it for store
calls with a caller secret each. Neither ever holds the key, and the hosted
API refuses to start beside it. The gate has no database login and keeps no
state. Nothing in the shipped API calls it yet, so uploads remain off
(see [Media storage read-back](MEDIA-STORE.md)).

The gate runs custody's own code to build, sign and read each store call. Only
the sender differs: custody's process on a machine of ours pins the addresses
its socket may take, and the gate sends with `fetch` to the one HTTPS origin
its settings name. It follows no redirect, cuts an answer at its limit and
sends nothing twice.

## Who may ask what

A request is `POST { op, operands, budgetMs }`, at most 4,096 bytes, with
exactly those keys and exactly the operation's own operands.

| Caller  | Operations                                                                               |
| ------- | ---------------------------------------------------------------------------------------- |
| API     | `open`, `sign_part`, `list`, `complete`, `head`, `range`, `abort`, `remove`, `sign_read` |
| Scanner | `sign_read`, for at most 300 seconds                                                     |

- An object is named by its key alone, four lower-case ids. No caller names a
  bucket, an origin, a method or a header.
- `head` answers an object's length and its tag, the store's own strong ETag
  without the quotes. It answers `absent` only on the store's word that it has
  no such key.
- The API's `sign_read` must ask for an attachment and name the tag the object
  is expected to have. The gate asks the store for the tag now, and answers
  `changed` with no link when it is another. A longer life is cut to 60
  seconds.
- The bucket's settings are not offered to anyone. An operator reads its place
  and its rule for unfinished uploads by hand.

`budgetMs`, from 1 to 60,000, covers the whole request from its arrival. The
API's client turns its own deadline into the budget and waits one second past
it. A call that was sent and not answered has an unknown outcome, never a
failed one: the reference's own state decides what follows.

| Status | Body                                                | Meaning                                    |
| ------ | --------------------------------------------------- | ------------------------------------------ |
| 200    | `{ "type": "object_answer", "answer": … }`          | the operation's checked answer             |
| 200    | `{ "type": "object_fault", "fault": …, "sent": … }` | the store did not answer as it must        |
| 4xx    | `{ "type": "refused", "code": … }`                  | refused, and nothing was sent to the store |
| 503    | `{ "type": "unavailable" }`                         | the gate failed; what it did is unknown    |

## Prepare an installation

Run `node scripts/build-media-gate.mjs` from the committed checkout. It writes
one file and its configuration under `.local/media-gate/supabase/`. It does not
deploy or change settings. The build holds a closed list of the source files
and modules that may be in that file, and stops on any other. Use the directory
as the Supabase CLI workdir when the deployment is authorised.

| Process      | Settings                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Media gate   | `MEDIA_R2_KEY_ID`, `MEDIA_R2_SECRET`, `MEDIA_R2_ORIGIN`, `MEDIA_R2_BUCKET`, `MEDIA_GATE_API_SECRET`, `MEDIA_GATE_SCANNER_SECRET` |
| Hosted API   | `GOTRUE_URL` and the same `MEDIA_GATE_API_SECRET`, once the store is wired                                                       |
| File scanner | the same `MEDIA_GATE_SCANNER_SECRET`                                                                                             |

`MEDIA_R2_ORIGIN` is the store's bare HTTPS origin, by name. The key pair is
one bucket's, for reading and writing its objects. Generate each caller secret
as 32 random bytes encoded as base64url. The two must differ, or the gate does
not start. Transfer values through the installation's secret store; do not put
one in a ticket, command history or repository.

The generated configuration disables Supabase's JWT gateway check for this
function. The gate instead judges the caller secret on every request, before
it reads the body.

Deploy the gate before the API that calls it. Before uploads are switched on,
two things are checked against the real store with a made-up file: that its
tag is the same on a download, on `head` and an hour later, and that an upload
link is refused once its upload is finished.

`tests/custody/the-built-media-gate-holds-nothing-but-its-own.test.ts` builds
the file and runs it. Where Deno is installed it also carries a file's whole
way through it. Prove the file in Supabase's actual runtime before the first
deployment; a run elsewhere is not enough.
