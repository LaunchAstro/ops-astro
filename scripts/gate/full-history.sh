#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# A nightly recheck of a pinned main, with no receipt or baseline exclusions.
set -eu
repo=${1:?usage: full-history.sh REPO COMMIT}
tip=${2:?usage: full-history.sh REPO COMMIT}
hook=$(cd "$(dirname "$0")/../.." && pwd)/.husky/pre-push
cd "$repo"
export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null
case "$tip" in
  *[!0-9a-f]*|'') echo 'nightly: a full commit ID is required' >&2; exit 1 ;;
esac
case ${#tip} in 40|64) ;; *) echo 'nightly: a full commit ID is required' >&2; exit 1 ;; esac
if [ "$(git rev-parse --is-shallow-repository)" != false ] ||
  [ "$(git cat-file -t "$tip" 2>/dev/null)" != commit ]; then
  echo 'nightly: a complete history and a commit are required' >&2
  exit 1
fi
zero=$(printf '%s' "$tip" | tr '0123456789abcdef' '0000000000000000')
printf 'refs/heads/main %s refs/heads/main %s\n' "$tip" "$zero" |
  sh -e "$hook" --full-history
gitleaks git --no-banner --redact --exit-code 1 --config .gitleaks.toml --log-opts="$tip" .
echo 'nightly: history scan passed'
