#!/usr/bin/env bash
# Writes the signing keystore to a private temp file and points later steps at it. Never prints the value.
set -euo pipefail
umask 077
path="$RUNNER_TEMP/ippe-release.jks"
if ! printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 -d > "$path" 2>/dev/null || [ ! -s "$path" ]; then
  rm -f "$path"
  echo "::error::ANDROID_KEYSTORE_BASE64 is not valid base64. Re-copy the output of the base64 command (docs/android-app-setup.md)."
  exit 1
fi
echo "ANDROID_KEYSTORE_PATH=$path" >> "$GITHUB_ENV"
