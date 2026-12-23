# Gather Complete — LMS -> After-Sale project sync broken
date: 2026-12-23
task: diagnose why new LMS projects (P017+) no longer appear in After-Sale admin

## Scope
Investigation only. No src/ edit requested this turn.

## Files read
- functions/src/labor-projectSync.ts (93L) — gen-1 Firestore trigger, Project/{id} onWrite -> AS `projects`
- functions/src/index.ts:23-26 — projectSync / dailyContractorSync / dailyContractorReconcile exported
- backend/src/services/projectService.ts — createProject writes Firestore Project/{CODE} with createdAt (trigger path is fine)
- backend/src/config/firebaseProjectB.ts — CORRECT cross-project credential pattern (env base64 -> file -> throw)
- .github/workflows/firebase-deploy.yml — deploys the 3 gen-1 functions by name; never materialises after-sale-key.json
- .gitignore:161 — **/after-sale-key.json

## Root cause (high confidence)
labor-projectSync.ts:46 does require(path.resolve(__dirname, '../after-sale-key.json')).
That file is gitignored and absent from a CI checkout.
Commit b634d7c (2026-10-27) "ci(deploy): add 3 gen1 functions to deploy --only list"
moved projectSync/dailyContractorSync/dailyContractorReconcile from MANUAL deploy
(dev machine, key present) into CI (clean checkout, key absent).
Since the first push to main after 2026-10-27 the deployed bundle has no key ->
require throws MODULE_NOT_FOUND. getAfterSaleDb() is called at line 61 OUTSIDE the
try/catch, so the whole invocation dies before any write. Nothing reaches After-Sale.
Pre-existing AS project docs are untouched, which is why old projects still show.

## Blast radius
Same require pattern, same breakage:
- labor-dailyContractorSync.ts:56
- labor-dailyContractorReconcile.ts:33
So WH worker sync + its daily self-heal backstop are down too, same date.

## Secondary defect (independent, confirm after the key is restored)
projectSync payload (lines 77-85) writes updatedAt but NEVER createdAt.
Identical to the userSync createdAt bug recorded in active_thread.md: After-Sale
lists that orderBy('createdAt') silently drop sync-created docs. Fixing the key
alone may make projects reachable by doc id but still invisible in an ordered list.

## Fix template already in repo
backend/src/config/firebaseProjectB.ts: AFTER_SALE_KEY_BASE64 env -> local file ->
throw loudly. The secret already exists in CI (deploy-backend.yml:41).

## Not verified
No After-Sale credentials present locally, so no live query was run.
Confirm via Cloud Logging: gcloud functions logs read projectSync --region asia-southeast1
