#!/usr/bin/env bash
# Turns a tag (v1.0.3) or a typed version (1.0.3) into 1.0.3. Anything else stops the build.
set -euo pipefail
v="${1:-}"
if [[ "$v" =~ ^v?([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
  echo "${BASH_REMATCH[1]}"
else
  echo "::error::Version must look like 1.0.3 or v1.0.3, got '$v'." >&2
  exit 1
fi
