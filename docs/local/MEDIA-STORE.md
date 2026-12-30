# Media storage read-back

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

Media uploads remain off in the shipped API. `MEDIA_STORE` unset or `off`
starts no storage custody. `MEDIA_STORE=on` refuses startup until the scan
can verify the completed file's digest.

An operator can set `MEDIA_STORE=readback` to check a binding while uploads
stay off. It requires:

- `MEDIA_STORE_CREDENTIAL`, the name of a `sigv4` custody entry;
- `MEDIA_STORE_CREDENTIALS_FILE`, its absolute file path;
- `MEDIA_STORE_DESTINATIONS`, the listed storage destination as JSON.

The API passes the path to its own custody child. It does not read the
credential file. The bucket, region and key pair belong to that entry.
Custody checks the location and an enabled abort-incomplete rule covering
every key, with a duration of one to seven days. A missing, disabled,
filtered or unreadable rule stops startup. Off-machine destinations require
HTTPS.

`media.store_read_back`, with `{ "hint": "oc" }`, records a fresh observation
for the caller's business. It needs business-wide `settings:manage` and is
never available to agents. A review grant cannot reach it. The command writes
the bucket from custody's binding, the declared hint, the reported location,
the abort duration and the observation time. The normal command envelope
records the attempt in the audit chain. The API and command line expose the
same command.

A [Cloudflare location hint](https://developers.cloudflare.com/r2/reference/data-location/)
is an operator declaration, not proof of jurisdiction. A changed binding
needs a fresh read-back. Recording it does not enable uploads.

Each media command gives all its storage calls one absolute deadline,
starting at its first store call. The current budget is provisionally
30 seconds, with a one-second custody grace. An expired custody generation
is killed before a later call starts its replacement. A timeout is an unknown
outcome, never proof that an upload or object is gone. An authorised abandon
can remove a completed object whose completion was not recorded. The final
budget and automatic recovery remain unfinished in #2796 and #2775.

The R2 adapter reports a null digest after completion. Until the scan digest
check lands, completion removes that object and refuses `UPLOAD_UNVERIFIED`;
no revision is written. If deletion cannot be confirmed, it refuses
`STORE_REFUSED` and leaves the upload available for recovery.

The hosted API has no custody process of its own. Its way to the store is the
[hosted media gate](MEDIA-GATE.md), which alone holds the store's key there
(#4003). The API's client for it exists and nothing in the shipped API uses it
yet, so every upload command still answers `MEDIA_STORE_OFF`.

An object carries a tag, the store's own strong ETag. The store's `head`
answers it beside the length, or `absent` on the store's word that it has no
such key; a missing bucket is an unavailable store. A signed read can name the
tag it expects, and is refused as `OBJECT_CHANGED` when another object lies
there.

The remaining activation work is PR 2b of #2773, with or after #2127. R2
versioning and backups in the operator plan's step 16 remain prerequisites
for switching uploads on. This change creates no live bucket, key or token.
