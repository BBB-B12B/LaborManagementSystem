# SiteTalent handoff to the native LMS project editor

The canonical row is `Project/{id}` in LMS Firestore. SiteTalent opens
`/project-management/?editor=create` or
`/project-management/?editor=edit&projectId=<LMS document ID>` in a normal LMS
tab. The link never carries a credential or submits a form. LMS sign-in keeps
only a validated editor action and immutable document ID; no received return URL
is used. The project page opens its existing create modal or edit drawer only
after native authentication, native role checks and (for edit) an exact match in
the accessible LMS project list. An unknown or out-of-scope edit target does not
open a drawer. Closing the modal does not save; return to SiteTalent by closing
or switching from the LMS tab. The native create form defaults to active and
allows explicitly selecting `ระงับชั่วคราว` before saving.

The only bridge endpoint is
`POST /api/auth/sitetalent/projects/query`, with a fresh LMS Firebase bearer
token and JSON `{ "ids": ["P003"] }` (at most 100 IDs). It returns
`{ "success": true, "data": { "projects": [...] } }`, with only immutable
`id`, `projectName`, `projectCode`, `referenceCode`, `department`, `status` and
opaque string `revision`. Nonexistent IDs and IDs outside an AM/FM account's
actual assigned IDs are omitted. A canonical active GOD account also needs its
UID in `LMS_SITETALENT_GOD_UIDS`. No SiteTalent write endpoint, data proxy, new
storage or new downstream integration is needed.

## Activation and verification

- Deploy the LMS backend and static LMS frontend together, leaving
  `LMS_SITETALENT_PROJECTS_ENABLED` off initially. Verify both the native
  project list drawer and the existing direct edit screen use the revision
  from the snapshot shown to the user. Activate the backend gate only after
  the new frontend is available; an older editor window should close/reopen.
- With the gate on, the read bridge is enabled, canonical native metadata
  fields are checked against LMS values, revision is required for normal native
  project updates, and backend project service memory caching is bypassed to
  avoid serving old metadata across instances. Measure read impact if needed.
  Native create/update use transaction checks for duplicate reference codes;
  native stale revision returns HTTP 409 instead of overwriting a newer edit.
- Both form saves are ordinary LMS `Project` writes, so the existing
  `Project/{projectId}` Firestore trigger remains the After Sale propagation
  path. Verify the deployed trigger independently; this release neither runs
  nor changes it. Querying or opening an editor does not write any project,
  SiteTalent routing assignment, or After Sale data.
- Local acceptance is in
  `backend/test-support/sitetalent-project-editor-emulator.ts`. Run against
  intentionally isolated loopback Firebase Auth/Firestore emulators only. It
  checks route/role/allowlist, re-read scope, no bridge write, native revision
  conflicts, and two native writes racing for the same reference code.
