#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Bring up the working slice's own Supabase Auth (GoTrue), idempotently.
#
# Three things this script is careful about.
#
# It never touches the Hub's `supabase_*` containers. The only names it will
# create or start are the two the local slice contract names, and the Hub's
# stack keeps its own ports.
#
# It owns the `auth` schema in the slice's Postgres and nothing else. GoTrue
# runs its own migrations there, which is why the schema is created here and
# then handed over rather than described by a migration of ours.
#
# It is convergent with SLICE-DATA's `db-up.sh`. If the Postgres container is
# already running on the pinned digest with the named volume, this script
# reads `.local/db.env` and uses it. A container on another image or volume
# (one made before S0-7 moved the local database to Postgres 17) is replaced
# as `db-up.sh` replaces it: only the container goes, every volume is kept.
# Otherwise this script starts the same container, at the same pinned digest,
# on the same port, with the same named volume, so whichever script runs first
# the other finds what it expects.
# GoTrue is labelled with the id of the Postgres container it migrated, so
# whichever script replaced that container, GoTrue is started again on the new one.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOCAL="${ROOT}/.local"
mkdir -p "${LOCAL}"

PG_CONTAINER=ops-astro-local-pg
PG_IMAGE=postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24
PG_VOLUME=ops-astro-local-pgdata-17
PG_DATA_MOUNT=/var/lib/postgresql/data
PG_PORT=54390
PG_DATABASE=ops_astro_local

AUTH_CONTAINER=ops-astro-local-auth
# The tag is for people; the digest decides what runs. scripts/pins-check.mjs
# refuses a tag alone here and a digest docs/supply-chain-pins.md does not record.
AUTH_IMAGE=public.ecr.aws/supabase/gotrue:v2.192.0@sha256:b252efb680be37d4a8bf77c210cf0439c19b63a4b51929233a65dd101d25bdab
AUTH_PORT=54391

NETWORK=ops-astro-local

running() { [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || echo false)" = true ]; }
exists() { docker inspect "$1" >/dev/null 2>&1; }
# A start under a limit of its own: a frozen Docker is named within a minute (#3752).
docker_start() { node "${ROOT}/scripts/ops/docker-ready.mjs" --start "$@"; }

# ---------------------------------------------------------------- the network
# Both containers share a user-defined network so GoTrue reaches Postgres by
# container name. The published ports stay on 127.0.0.1 for people.
docker network inspect "${NETWORK}" >/dev/null 2>&1 || docker network create "${NETWORK}" >/dev/null

# --------------------------------------------------------------- the database
# A container on another image or volume is never reused, running or not.
if exists "${PG_CONTAINER}"; then
  pg_mount=$(docker inspect "${PG_CONTAINER}" \
    --format '{{range .Mounts}}{{if eq .Destination "'"${PG_DATA_MOUNT}"'"}}{{.Name}}{{end}}{{end}}' 2>/dev/null || true)
  pg_image=$(docker inspect "${PG_CONTAINER}" --format '{{.Config.Image}}' 2>/dev/null || true)
  if [ "${pg_mount}" != "${PG_VOLUME}" ] || [ "${pg_image}" != "${PG_IMAGE}" ]; then
    echo "auth-up: replacing ${PG_CONTAINER}: it is on ${pg_image} with ${PG_DATA_MOUNT} from '${pg_mount:-nothing}'"
    echo "auth-up: every volume is kept; only the container is removed"
    docker rm -f "${PG_CONTAINER}" >/dev/null
    pg_replaced=yes
  fi
fi
if [ "${pg_replaced:-no}" = yes ] || ! running "${PG_CONTAINER}"; then
  if [ "${pg_replaced:-no}" = no ] && exists "${PG_CONTAINER}"; then
    echo "auth-up: starting the existing ${PG_CONTAINER}"
    docker_start start "${PG_CONTAINER}" >/dev/null
  else
    echo "auth-up: ${PG_CONTAINER} is absent; starting it with the contract's identity"
    pg_new=yes
    docker volume inspect "${PG_VOLUME}" >/dev/null 2>&1 || docker volume create "${PG_VOLUME}" >/dev/null
    docker_start run -d \
      --name "${PG_CONTAINER}" \
      --network "${NETWORK}" \
      -p "127.0.0.1:${PG_PORT}:5432" \
      -v "${PG_VOLUME}:${PG_DATA_MOUNT}" \
      -e POSTGRES_PASSWORD=ops_astro_local \
      -e POSTGRES_DB="${PG_DATABASE}" \
      "${PG_IMAGE}" >/dev/null
  fi
fi

# Additive, and safe to repeat: whoever started the container, it has to be
# reachable by name from GoTrue.
docker network connect "${NETWORK}" "${PG_CONTAINER}" >/dev/null 2>&1 || true

echo -n "auth-up: waiting for Postgres"
for _ in $(seq 1 60); do
  # Over TCP: a fresh volume's init server answers the socket before TCP is up.
  if docker exec "${PG_CONTAINER}" pg_isready -h 127.0.0.1 -U postgres -d "${PG_DATABASE}" >/dev/null 2>&1; then
    echo " ready"
    break
  fi
  echo -n .
  sleep 1
done
docker exec "${PG_CONTAINER}" pg_isready -h 127.0.0.1 -U postgres -d "${PG_DATABASE}" >/dev/null 2>&1 || {
  echo
  echo "BLOCKER: ${PG_CONTAINER} did not become ready" >&2
  exit 1
}

# `.local/db.env` belongs to SLICE-DATA's db-up.sh. It is written here only
# when it does not exist yet, so the two lanes converge on one file rather than
# overwriting each other's.
if [ ! -f "${LOCAL}/db.env" ]; then
  cat > "${LOCAL}/db.env" <<ENV
# Written by scripts/local/auth-up.sh because SLICE-DATA's db-up.sh had not run.
# Local only, gitignored. The application role is created by the migrations.
DATABASE_ADMIN_URL=postgres://postgres:ops_astro_local@127.0.0.1:${PG_PORT}/${PG_DATABASE}
DATABASE_URL=postgres://app:ops_astro_local@127.0.0.1:${PG_PORT}/${PG_DATABASE}
ENV
  echo "auth-up: wrote ${LOCAL}/db.env"
fi

# GoTrue owns schema `auth` and migrates it itself; it does not create it.
docker exec "${PG_CONTAINER}" psql -U postgres -d "${PG_DATABASE}" -v ON_ERROR_STOP=1 \
  -c 'create schema if not exists auth' >/dev/null

# ------------------------------------------------------------ the signing key
# GoTrue signs ES256 with a key generated once and kept: a new one would end
# every session already issued. It is owner-only and never in auth.env, which
# the API reads: the API fetches the public half from GoTrue instead (LF-4).
# Each run writes its own temporary file and hard-links it into place, which
# fails if the key is there: two first runs at once keep the first key.
KEY_FILE="${LOCAL}/auth-signing-key.json"
if [ ! -s "${KEY_FILE}" ]; then
  KEY_NEW="${KEY_FILE}.$$"
  (umask 077 && node "${ROOT}/scripts/local/signing-key.mjs" > "${KEY_NEW}")
  [ -s "${KEY_NEW}" ] || { rm -f "${KEY_NEW}"; echo "BLOCKER: no signing key was generated" >&2; exit 1; }
  if ln "${KEY_NEW}" "${KEY_FILE}" 2>/dev/null; then
    echo "auth-up: wrote ${KEY_FILE}"
  else
    # An empty file left by an interrupted run holds no key, so it is replaced:
    # under a lock, and only while still empty, so a key another run placed (and
    # may already have started GoTrue with) is never replaced.
    KEY_LOCK="${KEY_FILE}.lock"
    tries=0
    until mkdir "${KEY_LOCK}" 2>/dev/null; do
      tries=$((tries + 1))
      [ "${tries}" -lt 100 ] || { rm -f "${KEY_NEW}"; echo "BLOCKER: ${KEY_LOCK} is held; remove it if no auth-up is running" >&2; exit 1; }
      sleep 0.1
    done
    if [ ! -s "${KEY_FILE}" ] && ln -f "${KEY_NEW}" "${KEY_FILE}"; then
      echo "auth-up: wrote ${KEY_FILE}"
    fi
    rmdir "${KEY_LOCK}"
  fi
  rm -f "${KEY_NEW}"
fi
GOTRUE_JWT_KEYS="$(cat "${KEY_FILE}")"
KEY_LABEL="$(shasum -a 256 "${KEY_FILE}" | cut -c1-16)"

# Rewritten every run, so an auth.env from before the switch-over loses the
# shared secret it held.
GOTRUE_URL="http://127.0.0.1:${AUTH_PORT}"
cat > "${LOCAL}/auth.env" <<ENV
# Written by scripts/local/auth-up.sh. Local only, gitignored.
GOTRUE_URL=${GOTRUE_URL}
ENV

# ------------------------------------------------------------------- the auth
# GoTrue must stamp GOTRUE_URL as `iss` and sign with this key, so a container
# that does not (one from before the switch-over included) is replaced.
signs_with_key() {
  [ "$(docker inspect -f '{{index .Config.Labels "ops-astro.signing-key"}}' "$1" 2>/dev/null)" = "${KEY_LABEL}" ]
}
# GoTrue migrates schema `auth` when it starts, so a Postgres container this run
# started (a new cluster, or one on the 17 volume it has never served) gets a
# new GoTrue too, however right the old one's issuer and key are.
if [ "${pg_new:-no}" = yes ] && exists "${AUTH_CONTAINER}"; then
  echo "auth-up: ${PG_CONTAINER} was started afresh; replacing ${AUTH_CONTAINER} so it migrates it"
  docker rm -f "${AUTH_CONTAINER}" >/dev/null
fi
# The same holds when db-up.sh replaced the Postgres container before this run:
# GoTrue carries the id of the container it migrated, and one started against
# any other container (or carrying none) is replaced.
PG_ID="$(docker inspect -f '{{.Id}}' "${PG_CONTAINER}" 2>/dev/null || true)"
serves_this_postgres() {
  [ "$(docker inspect -f '{{index .Config.Labels "ops-astro.postgres"}}' "$1" 2>/dev/null)" = "${PG_ID}" ]
}
if exists "${AUTH_CONTAINER}" && ! serves_this_postgres "${AUTH_CONTAINER}"; then
  echo "auth-up: ${AUTH_CONTAINER} was started against another ${PG_CONTAINER}; replacing it so it migrates this one"
  docker rm -f "${AUTH_CONTAINER}" >/dev/null
fi
# One started before the one-verified-factor limit (below) is replaced too.
if running "${AUTH_CONTAINER}" && { ! docker inspect "${AUTH_CONTAINER}" | grep -qF "GOTRUE_JWT_ISSUER=${GOTRUE_URL}\"" ||
  ! docker inspect "${AUTH_CONTAINER}" | grep -qF 'GOTRUE_MFA_MAX_VERIFIED_FACTORS=1"' || ! signs_with_key "${AUTH_CONTAINER}"; }; then
  docker rm -f "${AUTH_CONTAINER}" >/dev/null
fi
if running "${AUTH_CONTAINER}"; then
  echo "auth-up: ${AUTH_CONTAINER} already running"
else
  if exists "${AUTH_CONTAINER}"; then
    # A stopped container may hold an older key in its environment, so it is
    # replaced rather than started. Its state lives in Postgres, not here.
    docker rm -f "${AUTH_CONTAINER}" >/dev/null
  fi
  # GoTrue will not start without a JWT secret. It signs with the key above, so
  # this one is made for the container and kept nowhere.
  #
  # GoTrue's own MFA endpoints take the app's bearer directly, so GoTrue
  # refuses a new enrolment once a login has a verified factor. It checks
  # only at enrolment: factors enrolled before any is verified can each be
  # verified, and an orphan the record refused blocks a fresh enrolment until
  # #300 reconciles it. The enrolled-factor limit stays GoTrue's default until
  # #300: one could refuse a retried enrolment.
  # The MFA rate is per minute, tighter than GoTrue's 15, as defence in depth
  # only. GoTrue counts it per address with a fixed burst of 30, so it cannot
  # match the app's five wrong codes in fifteen minutes, which stays the real
  # guard. Without a forwarded-address setting (GOTRUE_RATE_LIMIT_HEADER) it
  # counts nothing at all, as here: the API sends GoTrue no forwarded address,
  # so the header would only add a warning to every request.
  docker_start run -d \
    --name "${AUTH_CONTAINER}" \
    --network "${NETWORK}" \
    --label "ops-astro.signing-key=${KEY_LABEL}" \
    --label "ops-astro.postgres=${PG_ID}" \
    -p "127.0.0.1:${AUTH_PORT}:9999" \
    -e GOTRUE_API_HOST=0.0.0.0 \
    -e PORT=9999 \
    -e API_EXTERNAL_URL="http://127.0.0.1:${AUTH_PORT}" \
    -e GOTRUE_SITE_URL="http://127.0.0.1:5190" \
    -e GOTRUE_DB_DRIVER=postgres \
    -e GOTRUE_DB_NAMESPACE=auth \
    -e DATABASE_URL="postgres://postgres:ops_astro_local@${PG_CONTAINER}:5432/${PG_DATABASE}?sslmode=disable&search_path=auth" \
    -e GOTRUE_JWT_KEYS="${GOTRUE_JWT_KEYS}" \
    -e GOTRUE_JWT_SECRET="$(openssl rand -hex 32)" \
    -e GOTRUE_JWT_AUD=authenticated \
    -e GOTRUE_JWT_ISSUER="${GOTRUE_URL}" \
    -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated \
    -e GOTRUE_JWT_ADMIN_ROLES=service_role \
    -e GOTRUE_JWT_EXP=3600 \
    -e GOTRUE_DISABLE_SIGNUP=false \
    -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true \
    -e GOTRUE_MAILER_AUTOCONFIRM=true \
    -e GOTRUE_MAILER_AUTOCONFIRM_ENABLED=true \
    -e GOTRUE_SMTP_HOST= \
    -e GOTRUE_MFA_MAX_VERIFIED_FACTORS=1 \
    -e GOTRUE_MFA_RATE_LIMIT_CHALLENGE_AND_VERIFY=5 \
    -e GOTRUE_LOG_LEVEL=info \
    "${AUTH_IMAGE}" >/dev/null
  echo "auth-up: started ${AUTH_CONTAINER}"
fi

echo -n "auth-up: waiting for GoTrue"
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${AUTH_PORT}/health" >/dev/null 2>&1; then
    echo " ready"
    curl -fsS "http://127.0.0.1:${AUTH_PORT}/health"; echo
    exit 0
  fi
  echo -n .
  sleep 1
done

echo
echo "BLOCKER: GoTrue did not answer /health on 127.0.0.1:${AUTH_PORT}" >&2
docker logs --tail 40 "${AUTH_CONTAINER}" >&2 || true
exit 1
