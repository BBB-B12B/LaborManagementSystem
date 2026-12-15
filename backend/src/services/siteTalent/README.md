# Shared LMS company transfer core (not enabled)

The standard LMS registry in source commit 81d58cd is `dailyContractors`; the normal create path uses `DC-{employeeId}`. Canonical LMS assignment is `projectLocationId`, with `department` maintained alongside it. Resolve legacy IDs without guessing and use the LMS project's stable location document ID, not human project codes. `import_staging` is not a roster. Existing LMS roles and normal PII/payroll fields are not exported to SiteTalent.

This isolated candidate does not register an API route, alter Firestore rules, grant IAM, copy the roster, or touch deployment. It provides a transaction for single and group requests using the LMS registry itself, with separate SiteTalent-owned order/lock collections in the same LMS Firestore so placement and receipt commit atomically. It takes the existing LMS database client and no external credential. The core exposes only status and never sends the employee record or payroll fields to a caller.

## Integration and release gates (not yet passed)

- Confirm the live LMS backend serves this schema and confirm the intended LMS/SiteTalent site map on stable, active location IDs. Reject ambiguous and missing mappings.
- Route company listing and add via a restricted LMS backend interface that projects only allowed fields, uses LMS's authoritative worker creation, and authenticates both the SiteTalent service and its human actor. Existing SiteTalent company endpoints must not continue writing a second roster. Keep contractor operations unchanged.
- Derive allowed LMS sites and actor identity server-side. Never take allowed sites, IDs for impersonation, role, or credentials from browser input. Keep ordinary guest assessment routes out of this integration. Stub and verify denial for unauthenticated callers, cross-site callers, stale requests, duplicate requests, and concurrent acceptance.
- Use a stable LMS document identity for SiteTalent skills and approved images. Wire pending-proposal checks to the integrated request path before admission. Test edit, archive/restore permission and worker-life-cycle rules separately from assignment and LMS employment status. Existing group UI and audit must use the same committed receipt, including retry handling, idempotent response reconciliation, and cache invalidation.
- Check the official writer paths in LMS before enablement, including how competing site edits interact with pending transfer locks. Audit downstream attendance behavior: LMS absence generation uses the current worker home project; existing past records must retain their historical site. Test same-day cutover, downstream warehouse/After-Sale sync if applicable, payroll, and attendance reports. Do not test by moving a real employee.
- In a shared Firestore test environment, go through actual UI/API on both apps: before receipt both show the source; after receipt both show the destination for one unchanged identity; source rejects unauthorized receipt; rejection leaves the source; retry does not move or duplicate anyone; one stale member prevents partial group changes; contractor and compensation data stay unchanged. Test generated history and actual reads rather than relying on the memory tests below.
- No new billing commitment or live enablement as part of this patch. Existing public or broad partner staging credentials are not authorized for this.
 
## Candidate evidence

Three synthetic transaction tests passed: atomic group receipt and replay; reject and lock release; stale member and inactive destination. These tests use one serialized in-memory store, not Firestore or the deployed applications.
