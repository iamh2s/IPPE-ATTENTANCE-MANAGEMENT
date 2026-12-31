#!/usr/bin/env bash
# Spec S (D2): the APK is signed only when all four signing secrets are set. Prints names, never values.
set -euo pipefail
missing=()
for name in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD; do
  [ -n "${!name:-}" ] || missing+=("$name")
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "::error::Signing secrets missing: ${missing[*]}. Add them under the android environment (docs/android-app-setup.md)."
  exit 1
fi
echo "Signing secrets are set."
