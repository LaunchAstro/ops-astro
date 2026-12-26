#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
exec python3 -I -B "$(cd -- "$(dirname -- "$0")" && pwd)/beta-build.py" "$@"
