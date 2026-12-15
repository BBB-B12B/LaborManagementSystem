#!/usr/bin/env bash
# Firestore emulator + Auth emulator, synthetic accounts only.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${FIREBASE_TOKEN:-}${GOOGLE_APPLICATION_CREDENTIALS:-}${FIREBASE_SERVICE_ACCOUNT_KEY:-}${K_SERVICE:-}" ]]; then
  echo 'Refusing inherited Firebase credentials.' >&2
  exit 2
fi
if [[ -e .env || -e backend/.env || -e backend/.env.local ]]; then
  echo 'Run in a clean copy without .env files.' >&2
  exit 2
fi
firebase_cmd="${FIREBASE_EMULATOR_CLI:-firebase}"
"$firebase_cmd" emulators:exec --project demo-lms-login-email --only auth,firestore \
  --config "$PWD/firebase.login-email.emulator.json" \
  'cd backend && env -u FIREBASE_CONFIG FIREBASE_PROJECT_ID=demo-lms-login-email FIREBASE_EMULATOR_ENABLED=true FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:46999 FIRESTORE_EMULATOR_HOST=127.0.0.1:46880 node --require ts-node/register --test test-support/login-email-emulator.ts'
