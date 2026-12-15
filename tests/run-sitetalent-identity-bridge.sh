#!/usr/bin/env bash
# Use sibling clean worktrees named lms and site. Emulators only.
set -euo pipefail
cd "$(dirname "$0")/.."
test -e ../site/package.json
for f in .env backend/.env backend/.env.local ../site/.env ../site/.env.local ../site/serviceAccount.json; do
  if [[ -e "$f" ]]; then echo 'Credential-bearing workspace; stop.' >&2; exit 2; fi
done
if [[ -n "${FIREBASE_TOKEN:-}${GOOGLE_APPLICATION_CREDENTIALS:-}${FIREBASE_SERVICE_ACCOUNT_KEY:-}${K_SERVICE:-}" ]]; then
  echo 'Refusing inherited Firebase credentials.' >&2; exit 2
fi
"${FIREBASE_EMULATOR_CLI:-firebase}" emulators:exec --project labor-management-system-33b06 --only auth,firestore \
  --config "$PWD/firebase.login-email.emulator.json" \
  'cd backend && env -u FIREBASE_CONFIG FIREBASE_PROJECT_ID=labor-management-system-33b06 FIREBASE_EMULATOR_ENABLED=true FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:46999 FIRESTORE_EMULATOR_HOST=127.0.0.1:46880 LMS_LOGIN_EMAIL_ENABLED=true LMS_SITETALENT_REGISTRATION_ENABLED=true LMS_SITETALENT_GOD_UIDS=BRIDGE-GOD node --require ts-node/register test-support/sitetalent-bridge.ts'
