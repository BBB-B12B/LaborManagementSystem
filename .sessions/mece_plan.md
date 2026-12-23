# MECE Plan — T-055 Restore LMS -> After-Sale cross-project sync
date: 2026-12-23
task: LMS -> After-Sale project sync broken (new projects P017+ do not flow)
skill: editor
status: task-complete

## Phase 0 — Boot (once per session · keep [X] on resume · reset on topic switch only)
- [X] B1: compact_state.md checked · SESSION_TOTAL=0 · CHAT_TOTAL=11070 · CFP_COUNT=47
- [X] B2-B3: skill=editor identified · SKILL.md loaded
- [X] C0-C3: routing confirmed · continuation of the Phase 1 diagnosis

---

## Phase 1 — Info Gather
- [X] G0: task clarity gate — user named the symptom + the two systems · skip
- [X] G1: ALL sections scanned in 1 pass
- [X] G2: batch greps · targeted reads · [post-read] verdicts emitted
- [X] G3: every section -> file/symbol + Verify-N draft · [✓ gather] emitted
- [X] gather_complete.md written today

### Files Read — Phase 1
| File | Why | Lines read |
|---|---|---|
| functions/src/labor-projectSync.ts | the broken trigger | 1-93 |
| functions/src/labor-dailyContractorReconcile.ts | backstop pattern to mirror | 1-70 |
| backend/src/services/projectService.ts | confirm LMS still writes Firestore Project/{id} | 120-200 |
| backend/src/config/firebaseProjectB.ts | correct credential pattern | 1-55 |
| .github/workflows/firebase-deploy.yml | confirm CI never materialises the key | full |
| firebase.json | confirm key file is not in functions ignore list | 1-30 |

---

## Phase 2 — Plan
- [X] M1.5: reasoning pass
       dependency_map: [after-sale-app.ts -> labor-projectSync.ts, after-sale-app.ts -> labor-dailyContractorSync.ts, after-sale-app.ts -> labor-dailyContractorReconcile.ts, after-sale-app.ts -> labor-projectReconcile.ts, firebase-deploy.yml -> all four]
       risk_flags: [cross-project writes to a live production DB, scheduled function creates/deletes After-Sale docs, secret handling in CI]
- [X] M2: plan 1:1 with editor sections · Verify-N per section
- [X] M3: plan confirmed by user ("แก้เลย", 2026-12-23)
- [X] M4: roadmap T-055 registered
- [X] M5: mece_plan.md written using the template · [✓ MECE]

---

## Phase 3 — Execute

### Cycle grouping
Cycle 1 — serial · agents: 1 → S1   (shared helper must exist first)
Cycle 2 — serial · agents: 1 → S2   (all three callers rewired in one pass, shared import)
Cycle 3 — serial · agents: 1 → S3
Cycle 4 — serial · agents: 1 → S4, S5

### Per-Section Invariants
- mece_plan.md dated today + T-055 roadmap [/] REQUIRED before any file edit
- [pre-edit] emit before every Edit · [✓ written] grep verify after every change
- imageUrl stays OWNED by After-Sale — never written by any sync payload
- all cross-project writes keep { merge: true }
- Marking rule: [X] only when [✓ written] + Verify-N both pass this turn

### S1 — Shared After-Sale credential loader
- [X] S1
File: functions/src/after-sale-app.ts (NEW)
Context: the three gen-1 functions each require('../after-sale-key.json'); that file is gitignored so a CI bundle has none and every invocation dies with MODULE_NOT_FOUND.
Skill: editor · Model: medium · Tool: Write · Avoid: touching the callers in this section
Input_From: backend/src/config/firebaseProjectB.ts (pattern to mirror)
Do: export getAfterSaleDb() — reuse named app if present; else load credential in order
    (1) process.env.AFTER_SALE_KEY_BASE64 (base64 JSON)
    (2) functions/after-sale-key.json via fs.existsSync
    (3) throw a loud, named error — NEVER fall back to default credentials
Verify-1: `test -f functions/src/after-sale-app.ts && echo OK`
Verify-2: `grep -c "AFTER_SALE_KEY_BASE64\|existsSync\|throw new Error" functions/src/after-sale-app.ts` -> >=3

### S2 — Rewire the three callers + add createdAt to projectSync
- [X] S2
File: functions/src/labor-projectSync.ts · functions/src/labor-dailyContractorSync.ts · functions/src/labor-dailyContractorReconcile.ts
Context: remove the duplicated local getAfterSaleDb from each file and import the shared one. projectSync's payload also writes updatedAt but never createdAt, so After-Sale lists that orderBy('createdAt') drop every synced doc (same defect class as the userSync bug).
Skill: editor · Model: medium · Tool: Edit · Avoid: changing any synced field name or the merge semantics
Input_From: S1
Do: (a) each file imports getAfterSaleDb from './after-sale-app' and deletes its local copy
    (b) projectSync payload gains createdAt: after.createdAt ?? serverTimestamp()
        — mirrors the Labor doc so repeat writes stay idempotent, never overwrites a real createdAt
Verify-1: `grep -c "after-sale-key.json" functions/src/labor-*.ts` -> 0
Verify-2: `grep -n "createdAt" functions/src/labor-projectSync.ts` -> 1 hit in payload
Verify-3: `grep -c "from './after-sale-app'" functions/src/labor-*.ts` -> 3

### S3 — CI must supply the key before deploy
- [X] S3
File: .github/workflows/firebase-deploy.yml
Context: commit b634d7c (2026-10-27) moved the three gen-1 functions from manual deploy into CI; the workflow never writes functions/after-sale-key.json, which is the moment the sync died. Secret AFTER_SALE_KEY_BASE64 already exists (deploy-backend.yml:41). firebase.json ignore[] does not exclude the file, so it ships with the bundle.
Skill: editor · Model: medium · Tool: Edit · Avoid: echoing the secret to the log
Input_From: S1 (env var name must match)
Do: add a step before "Deploy to Firebase" that base64-decodes the secret into functions/after-sale-key.json, and fails loudly if the secret is empty
Verify-1: `grep -n "after-sale-key.json" .github/workflows/firebase-deploy.yml` -> 1 hit
Verify-2: `grep -n "AFTER_SALE_KEY_BASE64" .github/workflows/firebase-deploy.yml` -> >=1 hit

### S4 — projectReconcile scheduled backstop (also backfills P017+)
- [X] S4
File: functions/src/labor-projectReconcile.ts (NEW) · functions/src/index.ts (export) · .github/workflows/firebase-deploy.yml (deploy name)
Context: the onWrite trigger only fires on write, so fixing the key alone leaves P017-P022 permanently missing — nothing re-triggers them. dailyContractorSync already has exactly this backstop; projectSync has none, which is why the outage ran silently for ~2 months.
Skill: editor · Model: medium · Tool: Write + Edit · Avoid: deleting After-Sale docs that have no Labor counterpart in this first version (log them instead — safer than the contractor version)
Input_From: S1, S2
Do: scheduled every 24 hours, asia-southeast1 — read all Labor Project docs, diff against After-Sale projects by doc id, create missing / update drifted, preserve imageUrl via merge, log orphans without deleting
Verify-1: `test -f functions/src/labor-projectReconcile.ts && echo OK`
Verify-2: `grep -c "projectReconcile" functions/src/index.ts` -> 1
Verify-3: `grep -c "functions:projectReconcile" .github/workflows/firebase-deploy.yml` -> 1

### S5 — Build + verify + index sync
- [X] S5
File: none (verification only)
Context: nothing ships unless the functions codebase compiles clean.
Skill: editor · Model: low · Tool: Bash · Avoid: deploying — deploy is the user's call
Input_From: S1-S4
Verify-1: `npm --prefix functions run build 2>&1 | tail -20` -> no TS error
Verify-2: `grep -c "after-sale-key.json" functions/lib/labor-*.js` -> 0
Verify-3: R8 index sync run · [r8-sync-check] emitted
Verify-4: [scope-creep] check against the File: declarations above

### Phase 3 Close Checklist
- [X] all S1-S5 marked [X]
- [X] roadmap T-055 marked [X]
- [X] error_index ERR-XXX written
- [X] active_thread.md phase: done
- [ ] deploy instructions handed to user (deploy is NOT done by the agent)
