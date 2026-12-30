# File scanner

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

The file scanner runs on the M5. It asks the database for the next uploaded
reference that waits to be checked, fetches it by a link that lives five
minutes, gives it to ClamAV and reports the verdict. The cloud never calls the
M5. While the scanner is off, files wait and nobody can open them.

It says `clean` only of the bytes it read: the length and SHA-256 must be the
declared ones, the engine must have read those same bytes, and the store's
answer must carry a strong tag, which is kept with the verdict. The database
judges the same again before a file becomes ready.

| What happened                                            | What is reported               |
| -------------------------------------------------------- | ------------------------------ |
| Nothing found                                            | clean                          |
| A virus                                                  | refused, `virus`               |
| Locked by a password, or past one of the engine's limits | refused, `unreadable`          |
| Another length or digest than declared                   | refused, `mismatch`            |
| The store has no such object                             | deferred; the fifth is refused |
| Out of time, a lost link, the engine gone, anything else | deferred, never clean          |

A scan may take 120 seconds. The engine's own time limit counts as out of
time. A deferred file is tried again after 1, 5 and 15 minutes, then every
hour, and others are scanned meanwhile. But each try of a slow file may take
two minutes, so about thirty files that always run out of time fill the hour
and keep every other file waiting. The alert `stored-file-waiting`, for a file
that has waited over an hour, is what tells of it.

## What it holds

One file, readable by its owner alone and named by
`FILE_SCANNER_SETTINGS_FILE`, holds every setting. Any other name in it stops
the start, and so does another process's login, key or secret in the
environment. `deploy/m5/file-scanner.env.example` is the form.

| Setting                      | What it is                                                          |
| ---------------------------- | ------------------------------------------------------------------- |
| `FILE_SCANNER`               | `on` or `off`; unset is off                                         |
| `DATABASE_FILE_SCANNER_URL`  | a login that is a member of `ops_astro_scanner` and of nothing else |
| `GOTRUE_URL`                 | the hosted sign-in issuer, whose host carries the media gate too    |
| `MEDIA_GATE_SCANNER_SECRET`  | the scanner's caller secret of the [media gate](MEDIA-GATE.md)      |
| `FILE_SCANNER_BUSINESSES`    | the business ids it scans for, separated by commas                  |
| `FILE_SCANNER_HEARTBEAT_URL` | the off-box watcher's address, a secret; unset, no watcher is told  |

The login reads no table. It may call four functions: claim, land, defer and
beat. The scanner asks the database at the start whether the login is that
one, and stops if it is any other.

## The engine

`deploy/m5/file-scanner.compose.yml` runs two containers of one ClamAV image,
pinned by digest. `clamd` scans: it has no network, a read-only root, no
rights and only its own memory to write to. `freshclam` fetches signatures
into a volume that `clamd` reads and can't write. `clamd` looks there every
ten minutes. Before the first signatures are there it ends and is started
again.

The scanner reaches the engine by `docker exec` and gives it the file by
standard input. A socket shared between a Linux container and a macOS process
is not to be relied on. So the scanner needs the right to use Docker, which
reaches every container and volume on that machine. Run it under the account
that runs the containers already, and no other: that account gains nothing by
it. No container has the right. The closed list of settings guards against a
mistake in the setup. It does not hold a scanner that has been taken over.

The memory limits are 4 GB for `clamd` and 2 GB for `freshclam`, inside
Docker's virtual machine. Measure what they use beside the machine's other
work before the scanner is placed there.

## Proven before each claim

At the start, each hour and on new signatures, the harmless EICAR test text
must be refused by its name and a clean text must pass. With a failed test, or
signatures 47 hours old, no file is taken. Each minute the scanner tells the
database its engine, the date of its signatures and its last self-test. Uploads
can't be switched on without them, and a scanner that falls silent shows there
first. The off-box watcher is
pinged every five and a half hours, as its plan counts each ping, and only after a round in which the database answered, the test stood and the
signatures were fresh.

## Start it on the M5

Deploying is the operator's step.

1. Start the engine: `docker compose -f deploy/m5/file-scanner.compose.yml up -d`.
   Wait until `docker compose -f deploy/m5/file-scanner.compose.yml ps` shows
   `clamd` up for a minute.
2. Fill in the settings file, mode 0600, with `FILE_SCANNER=on`.
3. Fill in the `@…@` places of `deploy/m5/ops-astro-file-scanner.plist` and load
   it with launchd. Its log must say `ready`.

To stop it, unload the job; it finishes the file in hand. A line in the log
names a scan's id and its verdict, never a file, a key or a client.
