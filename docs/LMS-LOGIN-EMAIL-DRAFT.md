# LMS Username or Email: draft release gate

## Scope
- LMS has one user account, password and Firebase UID. The private email binding and identifier claims are lookup metadata in the existing Firestore database, not another user directory. Do not copy passwords or create a SiteTalent account.
- Leave `LMS_LOGIN_EMAIL_ENABLED` unset in production. When enabled in staging, ordinary new user creation and imports require a valid Email; the existing onboarding authorization remains in place. Existing users can still sign in with Username and can add an email without creating a user. Both identifiers use the existing password verifier and custom-token exchange. There is no new public registration flow.
- An address is pending until independent ownership proof is completed. An edit by an LMS administrator must not mark it as verified. The backend-only `confirmLoginEmail` hook binds the exact proven address, UID and enrollment generation; this draft exposes no verification endpoint or email delivery service. It also does not wire the SiteTalent UI to LMS.
- Private collection reads/writes are denied to clients. Do not store pending or verified email metadata in the client-readable user profile. The UI lets an authorized administrator re-enter an email, but does not add the address to list/export responses.
- Add the `Email` column at the end of a user import template. Case-folded duplicates and an address that collides with another user's legacy Username are not eligible. A person must not lose their existing Username just to add an email.

## Before merge or deployment
1. Connect an approved ownership-proof workflow to the server-only confirmation hook. Add expiry and one-time consumption to that workflow; no password reset or role changes are part of this patch. Never call the hook because a form simply contained an email address.
2. Review actual deployed Firestore rules and every out-of-band account writer. This patch is tested using the rule file in this repository, not the deployed rules. Reconcile legacy aliases/collisions without guessing from names or usernames; old systems sometimes used email-shaped usernames. Exercise emergency flag-off and rollback procedures without creating collisions on old writers.
3. Stage the real LMS UI registration, existing-user edit and CSV import with fictional accounts. Verify both forms of login reach the same UID and role/scope. Test disabled/archived users, old username credentials, suspended account and a rejected pending/duplicate email.
4. After the LMS sign-in and proof workflow is approved, wire SiteTalent in a separate PR and test the assess flow. Do not shut off SiteTalent's original sign-in until a verified LMS GOD and each authorized site role can enter through the new path. No data migration, access change or rollout is included here.

## Test
`bash tests/run-lms-login-email-emulator.sh` needs the existing backend dependencies, Node 20+, Java supported by Firebase CLI and a local Firebase CLI. Use a clean checkout without credentials. It uses a demo project with local Auth and Firestore, does not deliver mail and writes no cloud data.
