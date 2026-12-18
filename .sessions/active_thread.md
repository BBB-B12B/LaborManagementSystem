task: audit the users collection across LMS and After-Sale Firestore
phase: done
next: user decides - full side-by-side report, or fix the duplicate admin login first

findings (read-only queries, no writes):
- two separate Firestore projects each hold their own `users` collection:
  labor-management-system-33b06 (50 docs) and after-sale-system (26 docs)
- no sync code exists in either direction; backend only ever reads db.collection('users')
  on project A. afterSaleDb is used for workOrders / lms_notifications / system_counters /
  categories / DailyEmployeeTimesheets only. So the two user lists are maintained by hand.
- 22 employee ids exist in BOTH, 4 only in After-Sale, 28 only in LMS
- 5 of the 22 disagree between databases:
  100051 roleId LD vs AM + different passwordHash + name spelling
  100286 roleId AM vs FM
  101356 roleId PD vs FM + systemCode + different passwordHash
  101359 username pongsada.fm101359 vs pongsada.p
  101424 name spelling only
- real duplicate accounts inside ONE database:
  LMS: ADM001 (GOD) and admin (AM) BOTH carry username "admin"
  After-Sale: admin (AM) and admin1 (GOD) both carry username "admin"
  both DBs: 101540 wanicha.n (FM) and S008 wanicha.y (AM) are the same person
  LMS: 101395 username=pongsada.p name=pongsada.p roleId=MD looks like a test record
- After-Sale leftovers: 101458 testfmsite, user1 (no roleId at all)
- code risk: UserService.findByUsername returns users[0] from an UNORDERED Firestore
  query (services/auth/UserService.ts:31-47). With two docs sharing username "admin"
  the account that wins the login is not pinned by anything.
- security: a plaintext `password` field sits next to passwordHash on 18 LMS docs and
  21 After-Sale docs (checked by prefix only, values never printed)
- service-account keys are gitignored and untracked - not exposed

scripts used (scratchpad, read-only, safe to delete):
  C:/Users/101527/AppData/Local/Temp/claude/s/080589685195/scratchpad/dbcheck/

--- follow-up: full comparison report ---
phase: done
generated (read-only, no Firestore writes):
  reports/user-audit-2026-12-17.xlsx  (6 sheets, blank decision column per row)
  reports/user-audit-2026-12-17.md    (short summary)
generator script: scratchpad/dbcheck/report.js (not added to the repo)
reports/ is untracked and holds employee names + usernames (no passwords, no hashes).
Not gitignored yet - ask before committing or ignoring it.
site assignment (projectLocationIds) also drifts on 100286 and 101356, not just roleId.

--- CORRECTION (same session): there IS a cross-project write ---
Earlier in this session I told the user the two user lists are unconnected. That was wrong
about the mechanism, though right that nothing in THIS repo does it.
Proof (read-only, 2026-12-17):
- 15/22 shared user docs written to both databases within 60s of each other (most <10s)
- 19/21 shared docs share an IDENTICAL bcrypt passwordHash -> copied, not re-hashed
- those LMS docs lack createdBy/updatedBy (the backend always stamps them) and carry a
  plaintext `password` field (UserService.createUser deletes it) -> not written by this app
- the only 3 role mismatches are the ones ADM001 / import-csv edited by hand afterwards
- activityLogs only records login/logout, so no audit trail of the overwrite exists
Conclusion: the After-Sale codebase (not in this repo) writes Labor's users collection.
The user's report - AM in Labor flipped to FM after the person was added as FM in
After-Sale - is consistent with every piece of evidence.

--- ROOT CAUSE: 18 users exist in Firestore but can never render in the UI ---
UserService.getAllUsers (backend/src/services/auth/UserService.ts:186) paginates with
  queryRef.orderBy('createdAt', 'desc')
Firestore EXCLUDES any document that lacks the orderBy field. The After-Sale `userSync`
payload writes only updatedAt, never createdAt, so all 18 synced docs are unreachable.
Verified against live data: collection size 50 · count() 50 · orderBy('createdAt') 32.
All 18 missing docs carry systemCode='AS'. FM list: 31 in Firestore, 18 reachable.
The member page (frontend/src/pages/member-management/index.tsx:495) shows
rowCount={data.total} from count() = 50, so the pager promises 50 rows and the later
pages come back short or empty.
Fix options (not applied): write createdAt in userSync's payload; or backfill
createdAt on the 18 docs; or order by a field every doc has (e.g. __name__) with a
fallback. Cheapest durable fix is both: backfill + change the payload.
No backend code ever READS after-sale users - the push is one-way from the After-Sale side.
