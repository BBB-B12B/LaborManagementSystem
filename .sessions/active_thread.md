task: T-055 Restore LMS -> After-Sale cross-project sync
phase: done
next: user deploys (push to main runs CI) then checks projectSync logs + After-Sale admin list

Root cause: the 3 gen-1 cross-project functions required '../after-sale-key.json', a
gitignored file. Commit b634d7c (2026-10-27) moved them from manual deploy into CI,
which builds from a clean checkout -> MODULE_NOT_FOUND on every invocation, thrown
outside the try/catch so nothing was logged. ERR-093.

Shipped (code only, NOT deployed):
- functions/src/after-sale-app.ts (NEW) — env AFTER_SALE_KEY_BASE64 -> local file -> loud throw
- labor-projectSync / labor-dailyContractorSync / labor-dailyContractorReconcile rewired to it
- labor-projectSync payload now mirrors the Labor doc's createdAt
- .github/workflows/firebase-deploy.yml restores the key from the secret, fails if empty
- functions/src/labor-projectReconcile.ts (NEW) — daily backstop, also backfills P017+
  and heals After-Sale docs missing createdAt; orphans logged, never deleted
- exported from functions/src/index.ts + added to the CI deploy --only list

Verified: tsc EXIT=0 · no code-level key require remains in src or lib · YAML parses.
NOT verified: nothing deployed, no live After-Sale query (no credentials on this machine).
