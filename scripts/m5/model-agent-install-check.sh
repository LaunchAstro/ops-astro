#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Before optional provider keys are added (docs/local/model-agent.md): Ollama listens
# on loopback only, the settings and credential files are readable by their
# owner alone, and the credential file holds no secret. Prints no value.
#
# Usage: scripts/m5/model-agent-install-check.sh <settings file> <credential file>

set -eu

fault() {
  printf 'model agent install check: %s\n' "$1" >&2
  exit 1
}

listening=$(lsof -nP -iTCP:11434 -sTCP:LISTEN 2>/dev/null | awk 'NR > 1 { print $9 }' | sort -u)
[ -n "$listening" ] || fault 'Ollama is not listening on port 11434'
for address in $listening; do
  case $address in
    127.0.0.1:11434 | '[::1]:11434') ;;
    *) fault 'Ollama listens beyond loopback: set OLLAMA_HOST=127.0.0.1:11434' ;;
  esac
done

for file in "${1:?settings file}" "${2:?credential file}"; do
  [ "$(stat -f '%Lp' "$file")" = 600 ] || fault 'a file is missing or readable by others'
done

root=$(cd "${0%/*}/../.." && pwd)
node --input-type=module - "$root" "$2" <<'JS' || fault 'invalid or keyed credential file: this is an Ollama-only check; see docs/local/model-agent.md'
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [root, file] = process.argv.slice(2);
const { parseCredentials } = await import(pathToFileURL(`${root}/packages/core-custody/src/credentials.ts`).href);
let entries;
try {
  entries = JSON.parse(readFileSync(file, 'utf8'));
} catch {
  process.exit(1);
}
const parsed = parseCredentials(entries);
const none = parsed.ok && parsed.credentials.size > 0 &&
  [...parsed.credentials.values()].every((entry) => entry.scheme === 'none');
process.exit(none ? 0 : 1);
JS
echo 'model agent install check: passed'
