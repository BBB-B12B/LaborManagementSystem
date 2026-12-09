# สำรวจโครงสร้างระบบ LMS — ฉบับเต็ม

> สำรวจเมื่อ 2026-12-08 · อ่านข้อมูลจริงจาก Firestore ทั้ง 2 โปรเจกต์ (อ่านอย่างเดียว ไม่ได้เขียนอะไร)
> ใช้เป็นเอกสารตั้งต้นก่อนพัฒนาต่อ

---

## 1. ภาพรวม

ระบบนี้มี **3 ส่วนโค้ด** และ **2 ฐานข้อมูล** ที่แยกกันคนละโปรเจกต์ Firebase

| ส่วน | เทคโนโลยี | ไฟล์ | บรรทัด |
|---|---|---|---|
| `backend/` | Express + TypeScript | 187 | 37,367 |
| `frontend/` | Next.js 14 + MUI 5 (static export) | 152 | 58,659 |
| `functions/` | Firebase Cloud Functions (Node 22) | 5 | 2,860 |

รวมราว **98,000 บรรทัด**

### แผนผังการเชื่อมต่อ

```
                    frontend (Next.js static → Firebase Hosting)
                                 │ HTTP /api/*
                                 ▼
                    backend (Express บน Cloud Run)
                        │                    │
      ┌─────────────────┘                    └──────────────────┐
      ▼                                                         ▼
 Firestore #1: labor-management-system-33b06          Firestore #2: after-sale-system
 (แรงงาน · ค่าแรง · สแกนนิ้ว)                          (ใบงาน · งานย่อย · รายงานหน้างาน)
      ▲                                                         ▲
      │                                                         │
      └──────── Cloud Functions ซิงก์ข้อมูลหลักข้ามฐาน ─────────┘
```

**จุดสำคัญ:** โค้ดฝั่ง backend เชื่อม Firestore 2 ตัวพร้อมกัน ผ่าน 2 ไฟล์ config คนละตัว
- `backend/src/config/firebase.ts` → ฐานหลัก (labor) ตัวแปรชื่อ `db`
- `backend/src/config/firebaseProjectB.ts` → ฐานใบงาน (after-sale) ตัวแปรชื่อ `afterSaleDb`

ไฟล์ที่เรียก `afterSaleDb` มีแค่ 12 ไฟล์ หลักๆ คือ `tasks.routes.ts`, `notifications.routes.ts`, `TaskService.ts`, `ProjectConfigService.ts`

---

## 2. Backend

### API 17 กลุ่ม (ทั้งหมดขึ้นต้น `/api`)

| เส้นทาง | ใช้ฐานไหน |
|---|---|
| `/auth` `/users` | labor |
| `/daily-reports` `/overtime` `/projects` | labor |
| `/daily-contractors` `/wage-periods` `/scan-data` | labor |
| `/social-security-rules` `/company-holidays` | labor |
| `/imported-wage-system` `/reconciliation` | labor |
| `/late-records` `/activity` | labor |
| `/tasks` `/notifications` | **after-sale** |
| `/media` | ทั้งคู่ (Storage) |

### Models 23 ตัว
`User` `Role` `DailyReport` `DailyContractor` `DCIncomeDetails` `DCExpenseDetails` `WagePeriod` `ApprovedTimesheet` `ScanData` `LateRecord` `ReconciliationRecord` `SocialSecurityRule` `SocialSecurityCalculation` `CompanyHoliday` `ProjectLocation` `Task` `WorkOrderCategory` `Notification` `FileAttachment` `EditHistory` `AdditionalIncome` `AdditionalExpense` `ImportedWageSystem`

### Services 30 ตัว แบ่งเป็นกลุ่ม
`auth/` · `wage/` · `scanData/` · `dailyReport/` · `dailyContractor/` · `reconciliation/` · `project/` · `activity/` · `companyHoliday/` · `external/` · `base/`

หัวใจของระบบคือ `services/reconciliation/segmentEngine.ts` (1,012 บรรทัด) ทำหน้าที่จับคู่เวลาสแกนนิ้วกับรายงานประจำวัน

---

## 3. Frontend

### 33 หน้า

| กลุ่ม | หน้า |
|---|---|
| เข้าระบบ | `login` `unauthorized` |
| รายงานประจำวัน | `daily-reports` (index · list · edit · history) |
| ใบงาน | `workspace` `workspace/requests` |
| ค่าแรง | `wage-calculation` (index · รายคน) |
| แรงงานรายวัน | `dc-management` (index · new · edit) |
| พนักงาน | `member-management` (index · new · edit) |
| โครงการ | `project-management` (index · new · edit) |
| ล่วงเวลา | `overtime` (index · new · edit · history) |
| สแกนนิ้ว | `scan-data-monitoring` (index · รายคน) |
| ติดตามชั่วโมง | `work-hour-monitoring` |
| ติดตามกิจกรรม | `activity-monitor` |
| ตั้งค่า | `management` · `company-holidays` · `social-security-rules` |

### State
Zustand 5 store: `authStore` `uiStore` `feedbackStore` `taskCacheStore` `workspaceRequestsCacheStore`

### ไฟล์ที่ใหญ่ผิดปกติ

| ไฟล์ | บรรทัด |
|---|---|
| `pages/daily-reports/index.tsx` | 5,685 |
| `page-components/daily-reports/daily_report_ui_aftersale_reference.tsx` | 4,191 |
| `pages/workspace/index.tsx` | 4,045 |
| `components/work-hour-monitoring/WorkHourComparisonTable.tsx` | 3,435 |
| `pages/workspace/requests.tsx` | 2,304 |

5 ไฟล์นี้รวมกัน 19,660 บรรทัด = **หนึ่งในสามของ frontend ทั้งหมด**

---

## 4. Cloud Functions

| ฟังก์ชัน | ชนิด | ทำงานเมื่อ |
|---|---|---|
| `onScanDataChanged` | Firestore trigger | `scanData/{docId}` เปลี่ยน |
| `onEmployeeChanged` | Firestore trigger | `dailyContractors/{docId}` เปลี่ยน |
| `onWagePeriodApproved` | Firestore trigger | `wagePeriods/{id}` ถูกแก้ |
| `onReconciliationChanged` | Firestore trigger | `reconciliationRecords/{id}` เปลี่ยน |
| `scheduledAbsenceCheck` | ตั้งเวลา | ตรวจคนขาดงาน |
| `webhookTimesheetChanged` | HTTP | ให้ระบบใบงานเรียกเข้ามา |
| `dailyContractorSync` | Firestore trigger | ซิงก์แรงงาน labor → after-sale |
| `projectSync` | Firestore trigger | ซิงก์โครงการ labor → after-sale |
| `dailyContractorReconcile` | ตั้งเวลา ทุก 24 ชม. | ตรวจซ้ำว่าซิงก์ครบไหม |

ทั้งหมดอยู่ region `asia-southeast1`

---

## 5. ฐานข้อมูล #1 — labor-management-system-33b06

12 collection ชั้นบนสุด

| Collection | จำนวน | หน้าที่ |
|---|---|---|
| `reconciliationRecords` | 23,839 | ผลจับคู่สแกนนิ้ว ↔ รายงานประจำวัน รายคนรายวัน |
| `scanData` | 11,948 | ข้อมูลดิบจากเครื่องสแกนนิ้ว |
| `activityLogs` | 1,600 | บันทึกการใช้งานระบบ |
| `dailyContractors` | 138 | แรงงานรายวัน (+ `dcIncomeDetails` `dcExpenseDetails`) |
| `users` | 50 | ผู้ใช้ระบบ |
| `presence` | 34 | ใครออนไลน์อยู่ |
| `system_counters` | 18 | ตัวนับเลขที่เอกสาร |
| `Project` | 16 | โครงการ (+ `categoryConfigs` `workOrderConfigs`) |
| `reconciliationTriggers` | 12 | คิวสั่งให้คำนวณใหม่ |
| `wagePeriods` | 7 | งวดจ่ายค่าแรง |
| `socialSecurityRules` | 1 | กฎหักประกันสังคม |
| `companyHolidays` | **0** | วันหยุดบริษัท — **ว่างเปล่า** |

---

## 6. ฐานข้อมูล #2 — after-sale-system

13 collection ชั้นบนสุด

| Collection | จำนวน | หน้าที่ |
|---|---|---|
| `activity_logs` | 11,838 | บันทึกการใช้งาน (คนละตัวกับฐานแรก) |
| `DailyEmployeeTimesheets` | 6,086 | ใบลงเวลารายคนรายวัน |
| `lms_notifications` | 1,966 | แจ้งเตือนของฝั่ง LMS |
| `laborDayLocks` | 1,094 | ล็อกไม่ให้ลงแรงงานซ้ำวัน/กะเดียวกัน |
| `notifications` | 825 | แจ้งเตือนอีกชุด (คนละตัวกับ `lms_notifications`) |
| `workOrders` | 444 | ใบงาน |
| `system_counters` | 146 | ตัวนับเลขที่เอกสาร |
| `dailyContractors` | 135 | แรงงาน (ซิงก์มาจากฐานแรก) |
| `contractors` | 39 | ผู้รับเหมา |
| `users` | 26 | ผู้ใช้ (ซ้ำกับฐานแรกบางส่วน) |
| `projects` | 16 | โครงการ (ซิงก์มาจากฐานแรก) |
| `customerCases` | 3 | เคสจากลูกค้า |
| `system_config` | 1 | เรตค่าแรงตามสถานะ |

### โครงสร้างใบงาน — ซ้อนลึก 6 ชั้น

```
workOrders/{woId}                                  444
  └ categories/{catId}                             605
      └ tasks/{taskId}                             760
          └ subtasks/{subtaskId}                   921
              └ revisions/{revId}                  976
                  ├ dailyReports/{reportId}      1,294
                  └ requests/{requestId}           284
```

ตัวอย่างเส้นทางจริง:
`workOrders/ART-2026-ARC-0002/categories/ARC-0001/tasks/ARC-0001-001/subtasks/ARC-0001-001-0001/revisions/rev00/dailyReports/{id}`

เพราะซ้อนลึกขนาดนี้ โค้ดเลยต้องใช้ `collectionGroup()` แทบทุกครั้งที่ค้นหา

---

## 7. สิ่งที่เจอ — เรียงตามความสำคัญ

### 🔴 1. รหัสผ่านจริงถูกเก็บเป็นตัวอักษรธรรมดาใน DB

| ฐาน | บัญชีทั้งหมด | มี field `password` (ตัวจริง อ่านออก) | มี `passwordHash` |
|---|---|---|---|
| labor | 50 | **19** | 49 |
| after-sale | 26 | **21** | 25 |

รวม **40 บัญชี** ที่รหัสผ่านจริงนอนอยู่ใน Firestore อ่านได้ตรงๆ

**ข่าวดี:** ตอน login ระบบใช้ `bcrypt.compare()` เทียบกับ `passwordHash` เท่านั้น (`UserService.ts:68-70`) และตอนสร้าง/แก้ user ก็ `delete` field `password` ทิ้งแล้ว — แปลว่า field นี้เป็น**ของตกค้างจากโค้ดรุ่นเก่า** ไม่ได้ถูกใช้ login

**ข่าวร้าย:** ยังเป็นข้อมูลรั่วอยู่ดี ใครก็ตามที่เปิด Firebase Console ได้ จะเห็นรหัสผ่านจริงของพนักงาน 40 คน และคนส่วนใหญ่ใช้รหัสผ่านเดียวกันหลายที่

**ควรทำ:** เขียนสคริปต์ลบ field `password` ออกจากทุก document (ต้องมี backup ก่อน)

---

### 🔴 2. ระบบจับคู่เวลาทำงานสำเร็จแค่ 4.4%

`reconciliationRecords` ทั้งหมด 23,839 รายการ แยกตามสถานะ:

| สถานะ | จำนวน | % | ความหมาย |
|---|---|---|---|
| `ABSENT` | 9,069 | 38.0% | ไม่มีข้อมูลทั้งสแกนและรายงาน |
| `MISSING_DAILY` | 7,280 | 30.5% | มีสแกน แต่ไม่มีรายงานประจำวัน |
| `MISSING_SCAN` | 2,800 | 11.7% | มีรายงาน แต่ไม่มีสแกน |
| `UNREGISTERED_EMPLOYEE` | 2,034 | 8.5% | มีสแกน แต่รหัสพนักงานไม่มีในระบบ |
| `CONFLICTED` | 1,585 | 6.6% | มีทั้งคู่ แต่ชั่วโมงไม่ตรง |
| **`MATCHED`** | **1,048** | **4.4%** | **ตรงกัน** |
| `LEAVE` | 19 | 0.1% | ลา |
| `PENDING_LEAVE_REVIEW` | 4 | 0.0% | รอตรวจใบรับรองแพทย์ |

ระบบนี้สร้างมาเพื่อจับคู่ข้อมูล 2 แหล่ง แต่ 95.6% จบลงที่สถานะ "มีปัญหา"

ตัวที่น่าสงสัยที่สุดคือ `UNREGISTERED_EMPLOYEE` 2,034 รายการ = มีคนสแกนนิ้วเข้างานจริง แต่รหัสนั้นไม่มีในฐานข้อมูลพนักงาน

**ยังไม่รู้ว่า** เป็นปัญหาข้อมูล (คนไม่สแกน / ไม่ลงรายงาน) หรือปัญหาโค้ด (จับคู่ผิด) — ต้องเจาะดูก่อนตัดสิน

---

### 🟠 3. ผู้ใช้มี 2 ชุด อยู่คนละฐาน ไม่มีแหล่งความจริงเดียว

- labor มี 50 บัญชี
- after-sale มี 26 บัญชี
- ซ้ำกัน (รหัสพนักงานเดียวกัน) **22 บัญชี**
- มีเฉพาะใน after-sale 4 บัญชี

แปลว่าคนคนเดียวมี 2 record 2 รหัสผ่าน แก้ที่หนึ่งอีกที่ไม่เปลี่ยน และไม่มี Cloud Function ซิงก์ `users` (ซิงก์แค่ `dailyContractors` กับ `Project`)

**โครงสร้าง field ก็ไม่ตรงกัน** — ฝั่ง after-sale มี `role` และ `password` เพิ่มมา ที่ฝั่ง labor ไม่มี

---

### 🟠 4. สถานะใบงานปนกันหลายรูปแบบ

`workOrders` 444 ใบ:

| สถานะ | จำนวน |
|---|---|
| `Draft` | 144 |
| `Complete` | 104 |
| `Assigned` | 97 |
| `Cancelled` | 32 |
| `Evaluating` | 32 |
| `pending_delivery` | 17 |
| `In Progress` | 7 |
| `For Checking` | 1 |
| `Rejected` | 1 |
| **ไม่มีค่า** | **9** |

ปัญหา 2 อย่าง:
1. **ตั้งชื่อคนละแบบ** — ส่วนใหญ่เป็น `Title Case` แต่มี `pending_delivery` ตัวเดียวที่เป็น snake_case
2. **9 ใบไม่มีสถานะเลย** — หน้าจอที่กรองตามสถานะจะมองไม่เห็นใบพวกนี้

---

### 🟠 5. วันที่เก็บคนละชนิดในที่เดียวกัน

| ที่ | `createdAt` เป็น |
|---|---|
| labor / `users` | timestamp 32 · ไม่มีเลย 18 |
| labor / `dailyContractors` | timestamp ครบ |
| labor / `Project` | timestamp ครบ |
| after-sale / `users` | **timestamp 4 · string 22** |
| after-sale / `workOrders` | **string 45 · ไม่มีเลย 5** |
| after-sale / `dailyContractors` | **ไม่มีเลย** |
| after-sale / `projects` | **ไม่มีเลย** |

การเรียงตามวันที่จะผิด เพราะ Firestore เรียง string กับ timestamp แยกกลุ่มกัน

---

### 🟡 6. ซิงก์แรงงานขาด 3 คน

labor มี `dailyContractors` 138 คน · after-sale มี 135 คน · ตรงกัน 135

3 คนที่หายไปน่าจะถูกสร้างตอน Cloud Function มีปัญหา — มีฟังก์ชัน `dailyContractorReconcile` ที่รันทุก 24 ชม. เพื่อตามเก็บอยู่แล้ว แต่ยังไม่เก็บครบ

---

### 🟡 7. มีแจ้งเตือนและ log อย่างละ 2 ชุด

- แจ้งเตือน: `notifications` (825) + `lms_notifications` (1,966) อยู่ฐานเดียวกัน โครงสร้างคนละแบบ
- log: `activityLogs` ที่ labor (1,600) + `activity_logs` ที่ after-sale (11,838)

ยังไม่ชัดว่าตั้งใจแยกหรือเป็นของเก่าที่ลืมลบ

---

### 🟡 8. `companyHolidays` ว่างเปล่า ทั้งที่มีฟีเจอร์ครบ

มี route · service · model · หน้าจอตั้งค่า ครบทุกชั้น แต่ใน DB มี 0 record

และ `Project` ทุกโครงการมี field `followCompanyHoliday` อยู่ — ถ้ามีโครงการตั้งเป็น `true` แปลว่าอ้างอิงตารางที่ว่างเปล่า

---

### 🟡 9. ไฟล์ใหญ่เกินจะดูแลไหว

5 ไฟล์ = 1 ใน 3 ของ frontend (ดูตาราง §3) ไฟล์ใหญ่สุด 5,685 บรรทัด

---

### 🟡 10. ขยะในโฟลเดอร์หลัก ~40 ไฟล์

`temp_*.tsx` `scratch_*.js` `test.js` `diff.txt` `output.txt` `backend_logs*.txt` `wsl_update_x64.msi` `*.csv` `users.json` `wageSchema_old.ts` ฯลฯ

`REPO_MAP.md` เองก็มีบรรทัด `_(TODO: describe)_` เต็มไปหมด เพราะสคริปต์ auto-generate ไปเจอไฟล์พวกนี้

---

## 8. ข้อเสนอลำดับการพัฒนาต่อ

| ลำดับ | งาน | เหตุผล |
|---|---|---|
| 1 | ลบ field `password` ออกจาก DB ทั้ง 2 ฐาน | ความปลอดภัย · ทำได้เร็ว · ไม่กระทบ login |
| 2 | เจาะหาสาเหตุ reconciliation 95% ไม่ match | เป็นหัวใจของระบบ · ถ้าตัวเลขไม่น่าเชื่อถือ ค่าแรงก็ไม่น่าเชื่อถือ |
| 3 | รวม `users` ให้เหลือแหล่งเดียว | ตอนนี้แก้รหัสผ่านที่หนึ่ง อีกที่ไม่เปลี่ยน |
| 4 | ทำความสะอาดสถานะใบงาน + เติม 9 ใบที่ไม่มีสถานะ | ข้อมูลหาย ผู้ใช้มองไม่เห็น |
| 5 | แปลง `createdAt` ให้เป็น timestamp ทั้งหมด | การเรียง/กรองตามวันที่ผิดอยู่เงียบๆ |
| 6 | ย้ายไฟล์ขยะออกจาก root | ลดความสับสน · REPO_MAP จะอ่านรู้เรื่อง |
| 7 | ซอยไฟล์ใหญ่ 5 ไฟล์ | ทำทีหลังได้ แต่ยิ่งช้ายิ่งแก้ยาก |

---

## หมายเหตุวิธีสำรวจ

- ข้อมูล Firestore ทั้งหมดได้จากการ **อ่านอย่างเดียว** ใช้ `count()` และ `limit(3)` ไม่มีการเขียน/แก้/ลบ
- ตัวเลขจำนวน document เป็นค่า ณ 2026-12-08
- โครงสร้าง field ได้จากการสุ่มอ่าน 3 document แรกของแต่ละ collection — collection ที่ข้อมูลไม่เป็นมาตรฐานอาจมี field อื่นนอกเหนือจากที่ระบุ
- **ไม่มีการอ่านหรือแสดงค่ารหัสผ่าน** นับแค่ว่า field มีอยู่หรือไม่
