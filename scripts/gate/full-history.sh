#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# A nightly recheck of a pinned main, with no receipt or baseline exclusions.
# STEP runs one half alone, so the nightly can wait, limit and defer between
# them (#3750): content (the pre-push scans) or secrets (Gitleaks). Without it,
# both run.
set -eu
repo=${1:?usage: full-history.sh REPO COMMIT [content|secrets]}
tip=${2:?usage: full-history.sh REPO COMMIT [content|secrets]}
step=${3:-both}
case "$step" in both|content|secrets) ;; *) echo "nightly: no history scan step '$step'" >&2; exit 1 ;; esac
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
if [ "$step" != secrets ]; then
  zero=$(printf '%s' "$tip" | tr '0123456789abcdef' '0000000000000000')
  printf 'refs/heads/main %s refs/heads/main %s\n' "$tip" "$zero" |
    sh -e "$hook" --full-history
fi
if [ "$step" != content ]; then
  gitleaks git --no-banner --redact --exit-code 1 --config .gitleaks.toml --log-opts="$tip" .
fi
if [ "$step" = both ]; then echo 'nightly: history scan passed'; else echo "nightly: history scan step $step passed"; fi
